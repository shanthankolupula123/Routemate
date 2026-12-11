package com.routemate.app;

import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Settings;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.app.NotificationCompat;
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
import com.google.firebase.FirebaseApp;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

import java.security.MessageDigest;

@CapacitorPlugin(name = "RoutemateAuth")
public class RoutemateAuthPlugin extends Plugin {
    private static final String TAG = "RoutemateAuth";
    private static final String PREFS_NAME = "routemate_persistent_auth";
    private static RoutemateAuthPlugin activeInstance;
    private static volatile String pendingCallbackUrl;
    private static volatile JSObject pendingPushRoute;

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

    public static void emitPushRoute(String actionRoute, String rideId, String notifId, String type) {
        JSObject data = new JSObject();
        if (actionRoute != null) data.put("action_route", actionRoute);
        if (rideId != null) data.put("ride_id", rideId);
        if (notifId != null) data.put("notification_id", notifId);
        if (type != null) data.put("type", type);
        pendingPushRoute = data;
        if (activeInstance != null) {
            activeInstance.notifyListeners("pushRouteIntent", data, true);
        }
    }

    @PluginMethod
    public void consumePendingPushRoute(PluginCall call) {
        JSObject route = pendingPushRoute;
        pendingPushRoute = null;
        JSObject ret = new JSObject();
        ret.put("route", route);
        call.resolve(ret);
    }

    @PluginMethod
    public void isFirebaseConfigured(PluginCall call) {
        boolean configured = false;
        try {
            int resId = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
            configured = (resId != 0) || !FirebaseApp.getApps(getContext()).isEmpty();
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("configured", configured);
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.fromParts("package", ctx.getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Context ctx = getContext();
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? pi.getLongVersionCode()
                : pi.versionCode;
            ret.put("packageName", ctx.getPackageName());
            ret.put("versionName", pi.versionName != null ? pi.versionName : "");
            ret.put("versionCode", versionCode);
        } catch (Exception e) {
            ret.put("packageName", getContext().getPackageName());
            ret.put("versionName", "");
            ret.put("versionCode", 0);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void openPlayStore(PluginCall call) {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + pkg));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (android.content.ActivityNotFoundException e) {
            try {
                Intent fallback = new Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("https://play.google.com/store/apps/details?id=" + pkg)
                );
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
            } catch (Exception ignored) {
            }
        } catch (Exception ignored) {
        }
        call.resolve();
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
    public void getSigningInfo(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("packageName", getContext().getPackageName());
        ret.put("sha1", getCertificateFingerprint("SHA-1"));
        ret.put("sha256", getCertificateFingerprint("SHA-256"));
        call.resolve(ret);
    }

    private String getCertificateFingerprint(String algorithm) {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkg = getContext().getPackageName();
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                if (pi.signingInfo != null) {
                    sigs = pi.signingInfo.hasMultipleSigners()
                            ? pi.signingInfo.getApkContentsSigners()
                            : pi.signingInfo.getSigningCertificateHistory();
                }
            } else {
                @SuppressWarnings("deprecation")
                PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                sigs = pi.signatures;
            }
            if (sigs != null && sigs.length > 0) {
                MessageDigest md = MessageDigest.getInstance(algorithm);
                byte[] digest = md.digest(sigs[0].toByteArray());
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < digest.length; i++) {
                    if (i > 0) sb.append(":");
                    sb.append(String.format("%02X", digest[i]));
                }
                return sb.toString();
            }
        } catch (Exception e) {
            Log.w(TAG, "Unable to read signing certificate " + algorithm, e);
        }
        return "UNKNOWN";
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

        // For explicit "Continue with Google" button taps, start with GetSignInWithGoogleOption (explicit picker UI)
        // and fall back to GetGoogleIdOption if needed.
        activity.runOnUiThread(() -> requestGoogleCredential(activity, serverClientId.trim(), true, call));
    }

    private void requestGoogleCredential(
            Activity activity,
            String serverClientId,
            boolean useButtonFlow,
            PluginCall call
    ) {
        final long startMs = SystemClock.elapsedRealtime();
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
                            long elapsedMs = SystemClock.elapsedRealtime() - startMs;
                            String errClass = e.getClass().getSimpleName();
                            String errType = e.getType() != null ? e.getType() : "UNKNOWN_TYPE";
                            String rawMsg = e.getErrorMessage() != null
                                    ? e.getErrorMessage().toString()
                                    : (e.getMessage() != null ? e.getMessage() : "No message");
                            String sha1 = getCertificateFingerprint("SHA-1");
                            String detail = String.format(
                                    "%s [%s] (%dms, buttonFlow=%s, pkg=%s, sha1=%s): %s",
                                    errClass, errType, elapsedMs, useButtonFlow, getContext().getPackageName(), sha1, rawMsg
                            );
                            Log.e(TAG, "CredentialManager onError: " + detail);

                            // If explicit SignInWithGoogle button flow fails due to NoCredential or fast auto-cancel (<1500ms, e.g., SHA-1/account sheet glitch), retry GetGoogleIdOption once
                            if (useButtonFlow && (
                                    e instanceof NoCredentialException
                                    || rawMsg.toLowerCase().contains("no credential")
                                    || (e instanceof GetCredentialCancellationException && elapsedMs < 1500)
                            )) {
                                Log.i(TAG, "SignInWithGoogle failed (" + errClass + " in " + elapsedMs + "ms); retrying with GetGoogleIdOption.");
                                requestGoogleCredential(activity, serverClientId, false, call);
                                return;
                            }

                            // Distinguish genuine user tap dismiss vs instant/Play-Services programmatic cancel (e.g., SHA-1 mismatch or [16])
                            if (e instanceof GetCredentialCancellationException) {
                                boolean looksProgrammatic = elapsedMs < 2000
                                        || rawMsg.contains("16")
                                        || rawMsg.contains("10")
                                        || rawMsg.contains("28444")
                                        || rawMsg.toLowerCase().contains("developer")
                                        || rawMsg.toLowerCase().contains("reauth")
                                        || rawMsg.toLowerCase().contains("whitelist")
                                        || rawMsg.toLowerCase().contains("cannot find")
                                        || rawMsg.toLowerCase().contains("activity is cancelled");
                                String code = looksProgrammatic ? "CREDENTIAL_AUTO_CANCELLED" : "USER_CANCELLED";
                                call.reject(detail, code);
                                return;
                            }

                            call.reject(detail, errType);
                        }
                    }
            );
        } catch (Exception ex) {
            Log.e(TAG, "Unexpected CredentialManager failure", ex);
            call.reject(
                    "NATIVE_INIT_ERROR (" + ex.getClass().getSimpleName() + "): " + (ex.getMessage() != null ? ex.getMessage() : "Failed to start native Google Sign-In."),
                    "NATIVE_INIT_ERROR",
                    ex
            );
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
                call.reject("INVALID_ID_TOKEN: " + e.getMessage(), "INVALID_ID_TOKEN", e);
            }
        } else {
            call.reject("UNEXPECTED_CREDENTIAL_TYPE: " + credential.getType(), "UNEXPECTED_CREDENTIAL_TYPE");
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
        pendingCallbackUrl = null;
        getPrefs().edit().clear().commit();
        call.resolve();
    }

    @PluginMethod
    public void showIncomingRideNotification(PluginCall call) {
        String title = call.getString("title", "New Incoming Ride Request!");
        String body = call.getString("body", "Tap to view pickup, drop & accept ride.");
        String rideId = call.getString("rideId", String.valueOf(System.currentTimeMillis()));

        try {
            Context ctx = getContext();
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                call.resolve();
                return;
            }

            String channelId = "routemate_ride_alerts";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(
                        channelId,
                        "Incoming Ride Requests",
                        NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Real-time incoming commuter ride alerts for online drivers");
                channel.enableVibration(true);
                channel.setVibrationPattern(new long[]{0, 300, 120, 300});
                nm.createNotificationChannel(channel);
            }

            Intent launchIntent = new Intent(ctx, MainActivity.class);
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? (PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
                    : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pendingIntent = PendingIntent.getActivity(ctx, rideId.hashCode(), launchIntent, flags);

            int iconRes = ctx.getApplicationInfo().icon;
            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
                    .setSmallIcon(iconRes != 0 ? iconRes : android.R.drawable.ic_dialog_info)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setDefaults(NotificationCompat.DEFAULT_ALL)
                    .setAutoCancel(true)
                    .setContentIntent(pendingIntent);

            nm.notify(Math.abs(rideId.hashCode()) + 1000, builder.build());
            call.resolve();
        } catch (Exception e) {
            Log.w(TAG, "Unable to show local ride notification", e);
            call.resolve();
        }
    }
}
