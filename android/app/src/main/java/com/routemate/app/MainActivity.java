package com.routemate.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

public class MainActivity extends BridgeActivity {

    private static final Set<String> UPI_PAYMENT_SCHEMES = new HashSet<>(Arrays.asList(
            "upi", "tez", "phonepe", "paytmmp", "paytm", "gpay",
            "bhim", "credpay", "amazonpay", "mobikwik", "freecharge"
    ));
    private boolean hasPromptedNotifThisLaunch = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RoutemateAuthPlugin.class);
        super.onCreate(savedInstanceState);
        configurePersistentWebStorage();
        configureUpiWebViewClient();
        ensureNotificationChannels();
        handleAuthIntent(getIntent());
        handlePushIntent(getIntent());
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!hasPromptedNotifThisLaunch) {
            hasPromptedNotifThisLaunch = true;
            new Handler(Looper.getMainLooper()).postDelayed(this::requestNotificationPermissionIfNeeded, 1200);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleAuthIntent(intent);
        handlePushIntent(intent);
    }

    @Override
    public void onPause() {
        flushCookies();
        super.onPause();
    }

    @Override
    public void onStop() {
        flushCookies();
        super.onStop();
    }

    @Override
    public void onDestroy() {
        flushCookies();
        super.onDestroy();
    }

    private void configurePersistentWebStorage() {
        try {
            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView webView = getBridge().getWebView();
                cookieManager.setAcceptThirdPartyCookies(webView, true);
                WebSettings settings = webView.getSettings();
                settings.setDomStorageEnabled(true);
                settings.setDatabaseEnabled(true);
                settings.setJavaScriptCanOpenWindowsAutomatically(true);
                settings.setSupportMultipleWindows(false);
                // Strip Android "; wv" token so Razorpay Standard Checkout exposes full Mobile Chrome UPI Intent, QR, and Collect options
                String ua = settings.getUserAgentString();
                if (ua != null && ua.contains("; wv")) {
                    settings.setUserAgentString(ua.replace("; wv)", ")").replace("; wv", ""));
                }
            }
            cookieManager.flush();
        } catch (Exception ignored) {
            // Best-effort configuration; native SharedPreferences backup guarantees session persistence.
        }
    }

    private void configureUpiWebViewClient() {
        try {
            if (getBridge() == null || getBridge().getWebView() == null) return;
            WebView webView = getBridge().getWebView();
            webView.setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri uri = request != null ? request.getUrl() : null;
                    if (uri != null && handleExternalPaymentUri(view, uri)) {
                        return true;
                    }
                    return super.shouldOverrideUrlLoading(view, request);
                }

                @SuppressWarnings("deprecation")
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    if (url != null) {
                        Uri uri = Uri.parse(url);
                        if (handleExternalPaymentUri(view, uri)) {
                            return true;
                        }
                    }
                    return super.shouldOverrideUrlLoading(view, url);
                }
            });
        } catch (Exception ignored) {
        }
    }

    private boolean handleExternalPaymentUri(WebView view, Uri uri) {
        String urlStr = uri.toString();
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";

        if ("intent".equals(scheme)) {
            try {
                Intent intent = Intent.parseUri(urlStr, Intent.URI_INTENT_SCHEME);
                if (intent != null) {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (intent.resolveActivity(getPackageManager()) != null) {
                        startActivity(intent);
                        return true;
                    }
                    String fallbackUrl = intent.getStringExtra("browser_fallback_url");
                    if (fallbackUrl != null && !fallbackUrl.isEmpty() && view != null) {
                        view.loadUrl(fallbackUrl);
                        return true;
                    }
                }
            } catch (Exception ignored) {
            }
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "No compatible UPI app found on this device.", Toast.LENGTH_SHORT).show());
            return true;
        }

        if (UPI_PAYMENT_SCHEMES.contains(scheme)) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (ActivityNotFoundException e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Selected UPI app is not installed. Try another UPI option or enter UPI ID.", Toast.LENGTH_SHORT).show());
            } catch (Exception ignored) {
            }
            return true;
        }

        if ("market".equals(scheme)) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (ActivityNotFoundException e) {
                try {
                    Intent fallback = new Intent(
                        Intent.ACTION_VIEW,
                        Uri.parse("https://play.google.com/store/apps/details?id=com.routemate.app")
                    );
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(fallback);
                } catch (Exception ignored) {
                }
            } catch (Exception ignored) {
            }
            return true;
        }

        return false;
    }

    private void requestNotificationPermissionIfNeeded() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2104);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void ensureNotificationChannels() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;

                NotificationChannel generalChannel = new NotificationChannel(
                        "routemate_high_priority",
                        "Routemate Notifications",
                        NotificationManager.IMPORTANCE_HIGH
                );
                generalChannel.setDescription("Ride updates, KYC alerts, and commute reminders");
                generalChannel.enableVibration(true);
                nm.createNotificationChannel(generalChannel);

                NotificationChannel rideChannel = new NotificationChannel(
                        "routemate_ride_alerts",
                        "Incoming Ride Requests",
                        NotificationManager.IMPORTANCE_HIGH
                );
                rideChannel.setDescription("Real-time incoming commuter ride alerts for online drivers");
                rideChannel.enableVibration(true);
                rideChannel.setVibrationPattern(new long[]{0, 300, 120, 300});
                nm.createNotificationChannel(rideChannel);
            }
        } catch (Exception ignored) {
        }
    }

    private void handlePushIntent(Intent intent) {
        if (intent == null) return;
        try {
            Bundle extras = intent.getExtras();
            if (extras == null) return;
            String actionRoute = extras.getString("action_route");
            String rideId = extras.getString("ride_id");
            String notifId = extras.getString("notification_id");
            String type = extras.getString("type");
            if ((actionRoute != null && !actionRoute.isEmpty()) || extras.containsKey("google.message_id")) {
                RoutemateAuthPlugin.emitPushRoute(actionRoute, rideId, notifId, type);
            }
        } catch (Exception ignored) {
        }
    }

    private void flushCookies() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
    }

    private void handleAuthIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data != null && "com.routemate.app".equals(data.getScheme()) && "auth-callback".equals(data.getHost())) {
            RoutemateAuthPlugin.emitAuthCallback(data.toString());
            // Clear consumed auth callback URI so Activity recreation / app reopen never replays an old login
            intent.setData(null);
            setIntent(intent);
        }
    }
}
