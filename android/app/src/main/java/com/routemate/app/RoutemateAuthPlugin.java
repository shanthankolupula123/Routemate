package com.routemate.app;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.CancellationSignal;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

@CapacitorPlugin(name = "RoutemateAuth")
public class RoutemateAuthPlugin extends Plugin {
    private static final String TAG = "RoutemateAuth";
    private static final String PREFS_NAME = "routemate_persistent_auth";
    private static RoutemateAuthPlugin activeInstance;
    private static volatile String pendingCallbackUrl;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    public static void emitAuthCallback(String url) {
        if (url == null || url.isEmpty()) return;
        pendingCallbackUrl = url;
        if (activeInstance != null) {
            JSObject data = new JSObject();
            data.put("url", url);
            activeInstance.notifyListeners("authCallback", data, true);
        }
    }

    @PluginMethod
    public void consumePendingAuthCallback(PluginCall call) {
        String url = pendingCallbackUrl;
        pendingCallbackUrl = null;
        JSObject ret = new JSObject();
        ret.put("url", url);
        call.resolve(ret);
    }

    @PluginMethod
    public void signInWithGoogle(PluginCall call) {
        final String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Missing Google Web Client ID (serverClientId).", "MISSING_CLIENT_ID");
            return;
        }

        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("Android Activity is unavailable for Google Sign-In.", "NO_ACTIVITY");
            return;
        }

        activity.runOnUiThread(() -> requestGoogleCredential(activity, serverClientId.trim(), false, call));
    }

    private void requestGoogleCredential(
            Activity activity,
            String serverClientId,
            boolean useButtonFlow,
            PluginCall call
    ) {
        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            GetCredentialRequest.Builder requestBuilder = new GetCredentialRequest.Builder();

            if (useButtonFlow) {
                GetSignInWithGoogleOption signInWithGoogleOption =
                        new GetSignInWithGoogleOption.Builder(serverClientId)
                                .build();
                requestBuilder.addCredentialOption(signInWithGoogleOption);
            } else {
                GetGoogleIdOption googleIdOption =
                        new GetGoogleIdOption.Builder()
                                .setFilterByAuthorizedAccounts(false)
                                .setServerClientId(serverClientId)
                                .setAutoSelectEnabled(false)
                                .build();
                requestBuilder.addCredentialOption(googleIdOption);
            }

            GetCredentialRequest request = requestBuilder.build();
            credentialManager.getCredentialAsync(
                    activity,
                    request,
                    new CancellationSignal(),
                    ContextCompat.getMainExecutor(activity),
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override
                        public void onResult(@NonNull GetCredentialResponse result) {
                            handleCredentialResult(result, call);
                        }

                        @Override
                        public void onError(@NonNull GetCredentialException e) {
                            String errType = e.getType();
                            String errMsg = e.getErrorMessage() != null
                                    ? e.getErrorMessage().toString()
                                    : (e.getMessage() != null ? e.getMessage() : "Google Credential Manager error");
                            Log.w(TAG, "CredentialManager error (" + errType + ", buttonFlow=" + useButtonFlow + "): " + errMsg);

                            if (!useButtonFlow && (e instanceof NoCredentialException)) {
                                Log.i(TAG, "No authorized credential found; retrying with SignInWithGoogle button flow.");
                                requestGoogleCredential(activity, serverClientId, true, call);
                                return;
                            }

                            if (e instanceof GetCredentialCancellationException) {
                                call.reject("Google sign-in was cancelled by user.", "USER_CANCELLED");
                                return;
                            }

                            call.reject(errMsg + " [" + errType + "]", errType);
                        }
                    }
            );
        } catch (Exception ex) {
            Log.e(TAG, "Unexpected CredentialManager failure", ex);
            call.reject(ex.getMessage() != null ? ex.getMessage() : "Failed to start native Google Sign-In.", "NATIVE_INIT_ERROR", ex);
        }
    }

    private void handleCredentialResult(GetCredentialResponse result, PluginCall call) {
        Credential credential = result.getCredential();
        if (credential instanceof CustomCredential
                && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
            try {
                GoogleIdTokenCredential googleCred = GoogleIdTokenCredential.createFrom(credential.getData());
                JSObject ret = new JSObject();
                ret.put("idToken", googleCred.getIdToken());
                ret.put("email", googleCred.getId());
                ret.put("displayName", googleCred.getDisplayName() != null ? googleCred.getDisplayName() : "");
                ret.put("givenName", googleCred.getGivenName() != null ? googleCred.getGivenName() : "");
                ret.put("familyName", googleCred.getFamilyName() != null ? googleCred.getFamilyName() : "");
                ret.put("profilePictureUri", googleCred.getProfilePictureUri() != null ? googleCred.getProfilePictureUri().toString() : "");
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "Invalid Google ID token response", e);
                call.reject("Received invalid Google ID token response: " + e.getMessage(), "INVALID_ID_TOKEN", e);
            }
        } else {
            call.reject("Unexpected credential type returned: " + credential.getType(), "UNEXPECTED_CREDENTIAL_TYPE");
        }
    }

    @PluginMethod
    public void openCustomTab(PluginCall call) {
        String url = call.getString("url");
        if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) {
            call.reject("Invalid OAuth URL for Custom Tab.", "INVALID_URL");
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Android Activity unavailable.", "NO_ACTIVITY");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                        .setShowTitle(true)
                        .build();
                customTabsIntent.launchUrl(activity, Uri.parse(url));
                call.resolve();
            } catch (Exception e) {
                Log.e(TAG, "Failed to launch Custom Tab", e);
                call.reject("Failed to open browser sign-in: " + e.getMessage(), "CUSTOM_TAB_ERROR", e);
            }
        });
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty()) {
            call.reject("Storage key is required.");
            return;
        }
        SharedPreferences.Editor editor = getPrefs().edit();
        if (value == null) {
            editor.remove(key);
        } else {
            editor.putString(key, value);
        }
        editor.commit();
        call.resolve();
    }

    @PluginMethod
    public void getItem(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Storage key is required.");
            return;
        }
        String value = getPrefs().getString(key, null);
        JSObject ret = new JSObject();
        ret.put("value", value);
        call.resolve(ret);
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Storage key is required.");
            return;
        }
        getPrefs().edit().remove(key).commit();
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        getPrefs().edit().clear().commit();
        call.resolve();
    }
}
