/**
 * Routemate - Supabase Realtime & Auth Client (v36 OTP Verification Flow)
 * Passwordless 6-Digit Email OTP + Google OAuth + Realtime Postgres Changes
 */

(function (window) {
  'use strict';

  const SUPABASE_CONFIG = {
    url: 'https://hjieeilzfbvubkhmlmdg.supabase.co',
    publishableKey: 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a'
  };

  // Lazy-loading client getter
  let supabase = null;
  const NATIVE_PERSIST_KEYS = [
    'routemate_supabase_auth_token',
    'routemate_user',
    'routemate_auth_token',
    'routemate_driver_kyc',
    'routemate_driver_upi',
    'routemate_activity_cleared_at',
    'routemate_signed_out'
  ];

  function getNativeAuthPlugin() {
    try {
      if (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.RoutemateAuth) {
        return window.Capacitor.Plugins.RoutemateAuth;
      }
    } catch (e) {}
    return null;
  }

  function mirrorSetNative(key, value) {
    try {
      const plugin = getNativeAuthPlugin();
      if (plugin && typeof plugin.setItem === 'function' && value !== null && value !== undefined) {
        plugin.setItem({ key: String(key), value: String(value) }).catch(() => {});
      }
    } catch (e) {}
  }

  function mirrorRemoveNative(key) {
    try {
      const plugin = getNativeAuthPlugin();
      if (plugin && typeof plugin.removeItem === 'function') {
        plugin.removeItem({ key: String(key) }).catch(() => {});
      }
    } catch (e) {}
  }

  function syncLocalAuthToNative() {
    try {
      if (typeof window !== 'undefined' && window._isUserExplicitSignOut) return;
      const plugin = getNativeAuthPlugin();
      if (!plugin) return;
      NATIVE_PERSIST_KEYS.forEach((key) => {
        try {
          const val = window.localStorage.getItem(key);
          if (val !== null && val !== undefined) {
            mirrorSetNative(key, val);
          }
        } catch (e) {}
      });
    } catch (e) {}
  }

  if (typeof document !== 'undefined' && typeof window !== 'undefined' && !window._routemateNativeSyncBound) {
    window._routemateNativeSyncBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        syncLocalAuthToNative();
      }
    });
    window.addEventListener('pagehide', syncLocalAuthToNative);
  }

  function getSupabase() {
    if (!supabase && typeof window !== 'undefined' && window.supabase && typeof window.supabase.createClient === 'function') {
      try {
        const safeStorage = {
          getItem: function (key) {
            try {
              return window.localStorage.getItem(key);
            } catch (e) {
              return null;
            }
          },
          setItem: function (key, value) {
            try {
              window.localStorage.setItem(key, value);
              mirrorSetNative(key, value);
            } catch (e) {}
          },
          removeItem: function (key) {
            try {
              const protectedAuthKey = (key === 'routemate_supabase_auth_token' || key === 'routemate_user');
              const isExplicitLogout = Boolean(typeof window !== 'undefined' && (window._isUserExplicitSignOut || window.localStorage.getItem('routemate_signed_out') === '1'));
              if (protectedAuthKey && !isExplicitLogout) {
                return;
              }
              window.localStorage.removeItem(key);
              mirrorRemoveNative(key);
            } catch (e) {}
          }
        };

        const isNativeShell = Boolean(
          typeof window !== 'undefined' && (
            window.Capacitor?.isNativePlatform?.() ||
            /\bwv\b/i.test(navigator.userAgent || '')
          )
        );
        supabase = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.publishableKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: !isNativeShell,
            storageKey: 'routemate_supabase_auth_token',
            storage: safeStorage
          }
        });
        console.log('✅ [SUPABASE CLIENT] Initialized with Persistent Auth & Native SharedPreferences mirror.');
      } catch (e) {
        console.warn('⚠️ [SUPABASE CLIENT] Init warning:', e);
      }
    }
    return supabase;
  }

  // Pre-initialize
  getSupabase();

  const getSvgInitialsAvatar = (userName, bg = '#0052CC') => {
    const parts = String(userName || 'User').trim().split(/\s+/);
    const initials = (parts.length >= 2 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="60" fill="${bg}"/><text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-weight="800" font-size="48px">${initials}</text></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  };

  /**
   * Direct fetch helper to Supabase PostgREST
   */
  async function supabaseRest(endpoint, options = {}) {
    const url = `${SUPABASE_CONFIG.url}/rest/v1/${endpoint}`;
    const headers = {
      'apikey': SUPABASE_CONFIG.publishableKey,
      'Authorization': `Bearer ${SUPABASE_CONFIG.publishableKey}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    if (options.prefer) {
      headers['Prefer'] = options.prefer;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 8000);

    try {
      const resp = await fetch(url, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal
      });
      clearTimeout(timeout);

      const contentType = resp.headers.get('content-type') || '';
      let data = null;
      if (contentType.includes('application/json')) {
        data = await resp.json().catch(() => null);
      } else {
        data = await resp.text().catch(() => null);
      }

      return {
        ok: resp.ok,
        status: resp.status,
        data: data,
        error: resp.ok ? null : data
      };
    } catch (err) {
      clearTimeout(timeout);
      return {
        ok: false,
        status: 0,
        data: null,
        error: err.message
      };
    }
  }

  // =========================================================================
  // SUPABASE PASSWORDLESS OTP AUTHENTICATION MODULE
  // =========================================================================
  const auth = {
    /**
     * Send 6-digit OTP code to user's email inbox via high-speed Resend Email Gateway
     * Dispatches from auth@routemate.pro directly to user's Gmail/email inbox
     */
    async sendOtp(email, { name, role, phone } = {}) {
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        throw new Error('Please enter a valid email address.');
      }

      console.log('📧 [ROUTEMATE AUTH] Sending 6-digit OTP to:', cleanEmail);

      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      let lastError = null;

      // 1. Primary: Direct High-Deliverability Resend Email Gateway
      try {
        const resp = await fetch(`${apiBase}/api/send-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: cleanEmail,
            name: name || cleanEmail.split('@')[0],
            role: role || 'rider',
            phone: phone || ''
          })
        });

        const data = await resp.json().catch(() => ({}));

        if (resp.ok && data.success) {
          console.log('✅ [RESEND OTP] Successfully dispatched OTP to email:', cleanEmail);
          try {
            sessionStorage.setItem('routemate_otp_token', data.otpToken || '');
            sessionStorage.setItem('routemate_otp_expires', String(data.expiresAt || ''));
            sessionStorage.setItem('routemate_otp_email', cleanEmail);
          } catch (e) {}
          return { success: true, email: cleanEmail, provider: 'resend', data };
        } else {
          lastError = new Error(data.error || 'Failed to dispatch verification email.');
        }
      } catch (networkErr) {
        console.warn('⚠️ [ROUTEMATE AUTH] Gateway fetch notice:', networkErr.message);
        lastError = networkErr;
      }

      // 2. Secondary Fallback: Supabase Built-in Auth
      const client = getSupabase();
      if (client) {
        try {
          const { data, error } = await client.auth.signInWithOtp({
            email: cleanEmail,
            options: {
              shouldCreateUser: true,
              data: {
                name: name || cleanEmail.split('@')[0] || 'Verified Commuter',
                role: role || 'rider'
              }
            }
          });
          if (!error) {
            return { success: true, email: cleanEmail, provider: 'supabase', data };
          }
          console.warn('⚠️ [SUPABASE AUTH FALLBACK] Error:', error.message);
        } catch (supaErr) {
          console.warn('⚠️ [SUPABASE AUTH FALLBACK] Exception:', supaErr);
        }
      }

      throw lastError || new Error('Failed to send verification code. Please check your email and try again.');
    },

    /**
     * Verify 6-digit OTP code entered by the user
     */
    async verifyOtp(email, token, { name, role } = {}) {
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanToken = String(token || '').replace(/\D/g, '').trim();

      if (!cleanToken || cleanToken.length < 6) {
        throw new Error('Please enter the complete 6-digit OTP code.');
      }

      console.log('🔑 [ROUTEMATE AUTH] Verifying OTP for:', cleanEmail);

      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      let otpToken = '';
      let expiresAt = '';
      try {
        otpToken = sessionStorage.getItem('routemate_otp_token') || '';
        expiresAt = sessionStorage.getItem('routemate_otp_expires') || '';
      } catch (e) {}

      const getSvgInitialsAvatar = (userName, bg = '#0052CC') => {
        const parts = String(userName || 'User').trim().split(/\s+/);
        const initials = (parts.length >= 2 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="60" fill="${bg}"/><text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" fill="#FFFFFF" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-weight="800" font-size="48px">${initials}</text></svg>`;
        return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
      };

      // 1. Primary: Verify via Routemate API Gateway (Supabase DB + HMAC)
      try {
        const resp = await fetch(`${apiBase}/api/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: cleanEmail,
            code: cleanToken,
            name: name || '',
            role: role || 'rider',
            otpToken,
            expiresAt
          })
        });

        const data = await resp.json().catch(() => ({}));

        if (resp.ok && data.success && data.verified) {
          console.log('✅ [ROUTEMATE AUTH] OTP verified successfully!');
          return {
            user: data.user || {
              id: 'usr_' + Date.now(),
              email: cleanEmail,
              name: name || cleanEmail.split('@')[0],
              role: 'commuter',
              phone: cleanEmail,
              rating: 5.0,
              avatar: getSvgInitialsAvatar(name || cleanEmail)
            }
          };
        } else if (data && data.error && !data.error.includes('Server error')) {
          throw new Error(data.error);
        }
      } catch (gatewayErr) {
        if (gatewayErr.message && (gatewayErr.message.includes('Invalid') || gatewayErr.message.includes('expired'))) {
          throw gatewayErr;
        }
        console.warn('⚠️ [ROUTEMATE AUTH] Gateway verify notice:', gatewayErr.message);
      }

      // 2. Secondary Fallback: Supabase Client verifyOtp
      const client = getSupabase();
      if (client) {
        let { data, error } = await client.auth.verifyOtp({
          email: cleanEmail,
          token: cleanToken,
          type: 'email'
        });

        if (error && !error.message?.includes('expired')) {
          const signupAttempt = await client.auth.verifyOtp({
            email: cleanEmail,
            token: cleanToken,
            type: 'signup'
          });
          if (!signupAttempt.error) {
            data = signupAttempt.data;
            error = null;
          }
        }

        if (data?.user) {
          return data;
        }
        if (error) {
          throw error;
        }
      }

      throw new Error('Invalid verification code. Please check your email and try again.');
    },

    async restoreNativeStorage() {
      const plugin = getNativeAuthPlugin();
      if (!plugin || typeof plugin.getItem !== 'function') return false;
      try {
        const signedOutRes = await plugin.getItem({ key: 'routemate_signed_out' }).catch(() => null);
        if (signedOutRes && signedOutRes.value === '1') {
          window._isUserExplicitSignOut = true;
          try {
            window.localStorage.setItem('routemate_signed_out', '1');
            window.localStorage.removeItem('routemate_user');
            window.localStorage.removeItem('routemate_supabase_auth_token');
          } catch (e) {}
          return false;
        }
      } catch (e) {}

      let restoredAny = false;
      let restoredSupabaseToken = null;
      for (const key of NATIVE_PERSIST_KEYS) {
        if (key === 'routemate_signed_out') continue;
        try {
          const existing = window.localStorage.getItem(key);
          const nativeRes = await plugin.getItem({ key });
          const nativeVal = nativeRes && typeof nativeRes.value === 'string' ? nativeRes.value : null;
          if (!existing && nativeVal) {
            window.localStorage.setItem(key, nativeVal);
            restoredAny = true;
            if (key === 'routemate_supabase_auth_token') restoredSupabaseToken = nativeVal;
          } else if (existing && !nativeVal) {
            mirrorSetNative(key, existing);
          }
        } catch (e) {
          console.warn('Native storage sync warning for', key, e);
        }
      }
      if (restoredSupabaseToken && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        try {
          const parsedTok = JSON.parse(restoredSupabaseToken);
          const sessionObj = parsedTok?.currentSession || parsedTok;
          const client = getSupabase();
          if (client?.auth && sessionObj?.access_token && sessionObj?.refresh_token) {
            await client.auth.setSession({
              access_token: sessionObj.access_token,
              refresh_token: sessionObj.refresh_token
            }).catch(() => {});
          }
        } catch (e) {}
      }
      if (restoredAny) {
        console.log('🔐 [AUTH PERSIST] Restored session keys from Android SharedPreferences.');
      }
      return restoredAny;
    },

    persistLocalUser(user) {
      if (!user) return;
      try {
        const serialized = JSON.stringify(user);
        window.localStorage.setItem('routemate_user', serialized);
        mirrorSetNative('routemate_user', serialized);
      } catch (e) {}
    },

    async handleNativeAuthCallbackUrl(callbackUrl) {
      const client = getSupabase();
      if (!callbackUrl) return null;
      try {
        const parsed = new URL(callbackUrl);
        const searchParams = parsed.searchParams;
        const hashParams = new URLSearchParams((parsed.hash || '').replace(/^#/, ''));
        if (hashParams.get('cancelled') === '1' || searchParams.get('cancelled') === '1') {
          const cancelErr = new Error('Google sign-in was cancelled.');
          cancelErr.code = 'USER_CANCELLED';
          throw cancelErr;
        }

        const authTs = Number(hashParams.get('auth_ts') || searchParams.get('auth_ts') || 0);
        if (authTs > 0 && (Date.now() - authTs) > 120000) {
          console.warn('ℹ️ [GOOGLE AUTH] Ignoring stale replayed OAuth callback intent.');
          return null;
        }

        // User just completed a fresh OAuth login: clear any prior explicit sign-out flag before exchanging tokens
        const hasCredentialPayload = Boolean(
          hashParams.get('google_id_token') || searchParams.get('google_id_token') ||
          hashParams.get('google_access_token') || searchParams.get('google_access_token') ||
          searchParams.get('code') || hashParams.get('access_token')
        );
        if (hasCredentialPayload) {
          window._isUserExplicitSignOut = false;
          try { window.localStorage.removeItem('routemate_signed_out'); } catch (e) {}
          mirrorRemoveNative('routemate_signed_out');
        }

        const oauthError = searchParams.get('error_description') || searchParams.get('error') || hashParams.get('error_description') || hashParams.get('error');
        if (oauthError) {
          throw new Error(decodeURIComponent(oauthError));
        }

        const googleIdToken = hashParams.get('google_id_token') || searchParams.get('google_id_token');
        if (googleIdToken) {
          let jwtClaims = {};
          try {
            const base64Url = googleIdToken.split('.')[1];
            const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
            const jsonPayload = decodeURIComponent(
              atob(base64)
                .split('')
                .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
                .join('')
            );
            jwtClaims = JSON.parse(jsonPayload);
          } catch (e) {}

          const profile = {
            email: jwtClaims.email || '',
            name: jwtClaims.name || '',
            picture: jwtClaims.picture || '',
            sub: jwtClaims.sub || '',
            id_token: googleIdToken
          };
          if (!profile.email) {
            throw new Error('Google ID token did not include an email address.');
          }
          if (typeof window.handleGoogleProfileSuccess === 'function') {
            await window.handleGoogleProfileSuccess(profile);
          }
          syncLocalAuthToNative();
          return { user: profile };
        }

        const googleAccessToken = hashParams.get('google_access_token') || searchParams.get('google_access_token');
        if (googleAccessToken) {
          const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${googleAccessToken}` }
          });
          if (!res.ok) {
            throw new Error(`Failed to fetch Google profile (${res.status}).`);
          }
          const profile = await res.json();
          if (!profile || !profile.email) {
            throw new Error('Google userinfo response did not include an email.');
          }
          if (typeof window.handleGoogleProfileSuccess === 'function') {
            await window.handleGoogleProfileSuccess(profile);
          }
          syncLocalAuthToNative();
          return { user: profile };
        }

        if (!client) return null;

        const code = searchParams.get('code');
        if (code && typeof client.auth.exchangeCodeForSession === 'function') {
          const { data, error } = await client.auth.exchangeCodeForSession(code);
          if (error) throw error;
          syncLocalAuthToNative();
          return data;
        }

        const accessToken = hashParams.get('access_token');
        const refreshToken = hashParams.get('refresh_token');
        if (accessToken && refreshToken && typeof client.auth.setSession === 'function') {
          const { data, error } = await client.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken
          });
          if (error) throw error;
          syncLocalAuthToNative();
          return data;
        }
        throw new Error('OAuth callback did not contain a valid session code or tokens.');
      } catch (err) {
        console.error('❌ [GOOGLE AUTH] Native OAuth callback error:', err);
        throw err;
      }
    },

    /**
     * Sign in via Native Android Credential Manager / Custom Tab (Capacitor) or Google Identity Services (Web)
     */
    async signInWithGoogle() {
      const GOOGLE_WEB_CLIENT_ID = '667321797265-kcrogrinsipuk4n1c96ru71c0pocochm.apps.googleusercontent.com';
      const NATIVE_REDIRECT_URL = 'com.routemate.app://auth-callback';
      const nativePlugin = getNativeAuthPlugin();
      const isNativeShell = Boolean(
        typeof window !== 'undefined' && (
          window.Capacitor?.isNativePlatform?.() ||
          /\bwv\b/i.test(navigator.userAgent || '')
        )
      );

      const decodeJwtPayload = (jwtToken) => {
        try {
          const base64Url = jwtToken.split('.')[1];
          const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
          const jsonPayload = decodeURIComponent(
            atob(base64)
              .split('')
              .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
              .join('')
          );
          return JSON.parse(jsonPayload);
        } catch (e) {
          return {};
        }
      };

      if (isNativeShell && (!nativePlugin || typeof nativePlugin.signInWithGoogle !== 'function')) {
        const missingErr = new Error(
          'Installed Android APK/AAB is missing the native RoutemateAuth plugin (likely older v1.0.0 build). Please update to Routemate v1.0.2+ or use Email OTP.'
        );
        missingErr.code = 'NATIVE_PLUGIN_MISSING';
        console.error('❌ [GOOGLE AUTH] Native Android WebView detected without RoutemateAuth plugin.');
        throw missingErr;
      }

      // 1. Native Android Capacitor Flow (Google Play Production & Dev Builds)
      if (nativePlugin && typeof nativePlugin.signInWithGoogle === 'function') {
        let nativeErr = null;
        let signingInfo = null;
        let skipNativeCm = false;
        try {
          const skipUntil = Number(window.localStorage.getItem('routemate_cm_skip_until') || 0);
          if (skipUntil > Date.now()) {
            skipNativeCm = true;
          }
        } catch (e) {}

        if (!skipNativeCm) {
          try {
            if (typeof nativePlugin.getSigningInfo === 'function') {
              signingInfo = await nativePlugin.getSigningInfo().catch(() => null);
            }
            console.log('🔐 [GOOGLE AUTH] Launching Android Credential Manager...', {
              serverClientId: GOOGLE_WEB_CLIENT_ID,
              packageName: signingInfo?.packageName || 'com.routemate.app',
              sha1: signingInfo?.sha1 || 'unavailable'
            });
            const cred = await nativePlugin.signInWithGoogle({
              serverClientId: GOOGLE_WEB_CLIENT_ID
            });
            if (cred && cred.idToken) {
              try { window.localStorage.removeItem('routemate_cm_skip_until'); } catch (e) {}
              const jwtClaims = decodeJwtPayload(cred.idToken);
              const profile = {
                email: cred.email || jwtClaims.email || '',
                name: cred.displayName || jwtClaims.name || '',
                picture: cred.profilePictureUri || jwtClaims.picture || '',
                sub: jwtClaims.sub || '',
                id_token: cred.idToken
              };
              if (!profile.email) {
                throw new Error('Google Sign-In returned an ID token without an email claim.');
              }
              if (typeof window.handleGoogleProfileSuccess === 'function') {
                await window.handleGoogleProfileSuccess(profile);
              }
              syncLocalAuthToNative();
              return { user: profile };
            }
            throw new Error('Native Google Sign-In returned an empty credential.');
          } catch (err) {
            nativeErr = err;
            const errCode = err?.code || 'CREDENTIAL_ERROR';
            const errMsg = err?.message || String(err || 'Native Google Sign-In failed');
            console.error('❌ [GOOGLE AUTH] Android Credential Manager error:', {
              code: errCode,
              message: errMsg,
              sha1: signingInfo?.sha1,
              sha256: signingInfo?.sha256,
              err
            });

            // Detect legacy v1.0.1 masked cancellation ("Google sign-in was cancelled by user.") or fast programmatic
            // Play Services cancellation (< 2000ms) / SHA-1 mismatch so we fall back cleanly to Chrome Custom Tab OAuth.
            const isLegacyMaskedCancel = /^Google sign-in was cancelled by user\.?$/i.test(errMsg.trim());
            const elapsedMatch = errMsg.match(/\((\d+)ms,/i);
            const nativeElapsedMs = elapsedMatch ? Number(elapsedMatch[1]) : null;
            const isFastAutoCancel = nativeElapsedMs !== null && nativeElapsedMs < 2000;
            const hasConfigIndicator = /\[10\]|\[16\]|\[28444\]|16:|10:|developer|whitelist|sha1=|reauth|cannot find|no credential|activity is cancelled/i.test(errMsg);
            if (errCode === 'USER_CANCELLED' && !isLegacyMaskedCancel && !isFastAutoCancel && !hasConfigIndicator) {
              const userDismissErr = new Error(errMsg);
              userDismissErr.code = 'USER_CANCELLED';
              throw userDismissErr;
            }
            // Cache CM unavailability briefly (6h) so subsequent taps open Chrome Custom Tab immediately without 3s lag
            try {
              window.localStorage.setItem('routemate_cm_skip_until', String(Date.now() + 6 * 3600 * 1000));
            } catch (e) {}
            console.log('ℹ️ [GOOGLE AUTH] Credential Manager did not complete; continuing to Chrome Custom Tab OAuth fallback...', {
              errCode,
              isLegacyMaskedCancel,
              nativeElapsedMs,
              hasConfigIndicator
            });
          }
        }

        // 1b. Native Fallback: Open Routemate's own Chrome Custom Tab Google Sign-In bridge
        // (avoids Supabase Site URL localhost:3000 redirects completely and uses www.routemate.pro GIS Web Client)
        if (typeof nativePlugin.openCustomTab === 'function') {
          try {
            const bridgeUrl = `https://www.routemate.pro/google-app-auth?ts=${Date.now()}`;
            console.log('🌐 [GOOGLE AUTH] Falling back to Chrome Custom Tab Google Bridge:', bridgeUrl);

            return await new Promise((resolve, reject) => {
              let settled = false;
              let listenerHandle = null;
              let timeoutId = null;
              let resumeCheckTimer = null;

              const cleanup = () => {
                if (timeoutId) clearTimeout(timeoutId);
                if (resumeCheckTimer) clearTimeout(resumeCheckTimer);
                document.removeEventListener('visibilitychange', onVisibilityReturn);
                if (listenerHandle && typeof listenerHandle.remove === 'function') {
                  try { listenerHandle.remove(); } catch (e) {}
                }
              };

              const finishWithUrl = async (callbackUrl) => {
                if (settled) return;
                settled = true;
                cleanup();
                try {
                  const resData = await this.handleNativeAuthCallbackUrl(callbackUrl);
                  resolve(resData || { redirected: true });
                } catch (cbErr) {
                  reject(cbErr);
                }
              };

              const onVisibilityReturn = () => {
                if (document.visibilityState === 'visible' && !settled) {
                  if (resumeCheckTimer) clearTimeout(resumeCheckTimer);
                  resumeCheckTimer = setTimeout(async () => {
                    if (settled) return;
                    if (typeof nativePlugin.consumePendingAuthCallback === 'function') {
                      const pending = await nativePlugin.consumePendingAuthCallback().catch(() => null);
                      if (pending?.url) {
                        finishWithUrl(pending.url);
                        return;
                      }
                    }
                    settled = true;
                    cleanup();
                    const credReason = nativeErr?.message ? `CredentialManager: ${nativeErr.message}` : '';
                    const tabErr = new Error(
                      `Google browser sign-in closed before finishing.${credReason ? ' | ' + credReason : ''}`
                    );
                    tabErr.code = 'OAUTH_CALLBACK_MISSING';
                    reject(tabErr);
                  }, 450);
                }
              };

              document.addEventListener('visibilitychange', onVisibilityReturn);

              Promise.resolve(
                nativePlugin.addListener('authCallback', (payload) => {
                  if (payload?.url) finishWithUrl(payload.url);
                })
              ).then((handle) => {
                listenerHandle = handle;
              }).catch(() => {});

              timeoutId = setTimeout(() => {
                if (!settled) {
                  settled = true;
                  cleanup();
                  const toErr = new Error(`Google sign-in timed out (${nativeErr?.message || 'No OAuth callback received'}).`);
                  toErr.code = 'OAUTH_TIMEOUT';
                  reject(toErr);
                }
              }, 120000);

              nativePlugin.openCustomTab({ url: bridgeUrl }).catch((tabErr) => {
                if (!settled) {
                  settled = true;
                  cleanup();
                  const openErr = new Error(`Native CredentialManager (${nativeErr?.message || 'error'}) & Custom Tab (${tabErr?.message || tabErr}) both failed.`);
                  openErr.code = 'CUSTOM_TAB_FAILED';
                  reject(openErr);
                }
              });
            });
          } catch (customTabErr) {
            const nativeDetail = nativeErr?.message ? `[${nativeErr.code || 'NATIVE'}] ${nativeErr.message}` : '';
            const tabDetail = customTabErr?.message ? `[${customTabErr.code || 'OAUTH'}] ${customTabErr.message}` : '';
            console.error('❌ [GOOGLE AUTH] Native + Custom Tab OAuth failed:', nativeDetail, tabDetail);
            const combined = new Error([nativeDetail, tabDetail].filter(Boolean).join(' || ') || 'Google Sign-In failed on Android.');
            combined.code = customTabErr?.code || nativeErr?.code || 'ANDROID_GOOGLE_AUTH_FAILED';
            throw combined;
          }
        }

        throw nativeErr || new Error('Native Google Sign-In failed.');
      }

      return new Promise((resolve, reject) => {
        // 2. Web Browser: Modern Google Identity Services tokenClient (Popup window)
        if (typeof google !== 'undefined' && google.accounts && google.accounts.oauth2) {
          try {
            const tokenClient = google.accounts.oauth2.initTokenClient({
              client_id: GOOGLE_WEB_CLIENT_ID,
              scope: 'email profile openid',
              callback: async (tokenResponse) => {
                if (tokenResponse && tokenResponse.error) {
                  const gisErr = new Error(
                    `${tokenResponse.error}${tokenResponse.error_description ? ': ' + tokenResponse.error_description : ''}`
                  );
                  gisErr.code = 'GIS_' + String(tokenResponse.error).toUpperCase();
                  console.error('❌ [GOOGLE AUTH] GIS token response error:', tokenResponse);
                  return reject(gisErr);
                }
                if (tokenResponse && tokenResponse.access_token) {
                  try {
                    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                      headers: { Authorization: `Bearer ${tokenResponse.access_token}` }
                    });
                    const profile = await res.json();
                    if (profile && profile.email) {
                      if (typeof window.handleGoogleProfileSuccess === 'function') {
                        await window.handleGoogleProfileSuccess(profile);
                      }
                      syncLocalAuthToNative();
                      return resolve({ user: profile });
                    }
                    throw new Error('Google userinfo response did not include an email.');
                  } catch (fetchErr) {
                    console.error('❌ [GOOGLE AUTH] Userinfo fetch failed:', fetchErr);
                    return reject(fetchErr);
                  }
                }
                const emptyErr = new Error('Google Sign-In returned without an access token.');
                emptyErr.code = 'GIS_EMPTY_RESPONSE';
                reject(emptyErr);
              },
              error_callback: (err) => {
                console.error('❌ [GOOGLE AUTH] GIS tokenClient error_callback:', err);
                const errType = err?.type || 'unknown_error';
                const errDetail = err?.message || (errType === 'popup_closed' ? 'Popup closed before sign-in finished' : errType);
                const outErr = new Error(`[GIS_${errType}] ${errDetail}`);
                outErr.code = `GIS_${String(errType).toUpperCase()}`;
                reject(outErr);
              }
            });
            tokenClient.requestAccessToken({ prompt: 'select_account' });
            return;
          } catch (gisErr) {
            console.warn('Google Identity Services exception:', gisErr);
          }
        }

        // 3. Google One-Tap prompt fallback on Web
        if (typeof google !== 'undefined' && google.accounts && google.accounts.id) {
          google.accounts.id.prompt((notification) => {
            if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
              const oneTapErr = new Error(
                `Google One-Tap unavailable (${notification.getNotDisplayedReason?.() || notification.getSkippedReason?.() || 'skipped'}).`
              );
              oneTapErr.code = 'ONE_TAP_UNAVAILABLE';
              reject(oneTapErr);
            }
          });
          return;
        }

        const initErr = new Error('Google Sign-In script not loaded yet. Please check your network or use Email OTP.');
        initErr.code = 'GIS_NOT_LOADED';
        reject(initErr);
      });
    },

    /**
     * Complete Session & Local Storage Clear on Sign Out
     */
    async signOut() {
      if (typeof window !== 'undefined') {
        window._isUserExplicitSignOut = true;
      }
      // Best-effort non-blocking cleanup of current device FCM token before local sign-out
      try {
        const client = getSupabase();
        const latestTok = (typeof window !== 'undefined' && window._latestFcmToken) ? window._latestFcmToken : null;
        if (latestTok && client?.auth?.getSession) {
          const { data: sessData } = await Promise.race([
            client.auth.getSession(),
            new Promise(res => setTimeout(() => res({ data: null }), 400))
          ]);
          const uid = sessData?.session?.user?.id;
          if (uid) {
            await Promise.race([
              client.from('user_push_tokens').delete().eq('user_id', uid).eq('fcm_token', latestTok),
              new Promise(res => setTimeout(res, 500))
            ]).catch(() => {});
          }
          if (typeof window !== 'undefined') window._latestFcmToken = null;
        }
      } catch (_) {}

      // Clear local, native SharedPreferences, and session storages IMMEDIATELY before network requests
      // so closing the app quickly after sign-out can never preserve or re-mirror old auth tokens.
      const fallbackKeys = [
        'routemate_user',
        'routemate_supabase_auth_token',
        'routemate_auth_token',
        'routemate_driver_kyc',
        'routemate_driver_upi',
        'routemate_location_preferences',
        'routemate_user_rides',
        'routemate_activity_cleared_at',
        'routemate_admin_authorized',
        'routemate_active_ride'
      ];
      try {
        localStorage.clear();
      } catch (e) {}
      fallbackKeys.forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
      try { localStorage.setItem('routemate_signed_out', '1'); } catch (e) {}
      try { sessionStorage.clear(); } catch (e) {}

      try {
        const plugin = getNativeAuthPlugin();
        if (plugin) {
          if (typeof plugin.clear === 'function') {
            await plugin.clear();
          } else if (typeof plugin.removeItem === 'function') {
            await Promise.all(NATIVE_PERSIST_KEYS.map(k => plugin.removeItem({ key: k }).catch(() => {})));
          }
          if (typeof plugin.setItem === 'function') {
            await plugin.setItem({ key: 'routemate_signed_out', value: '1' }).catch(() => {});
          }
        }
      } catch (e) {}

      const client = getSupabase();
      if (client?.auth) {
        try {
          await Promise.race([
            client.auth.signOut({ scope: 'local' }),
            new Promise(res => setTimeout(res, 1500))
          ]);
        } catch (e) {
          console.warn('Supabase client signOut warning:', e);
        }
      }
      if (typeof window !== 'undefined' && window.google?.accounts?.id?.disableAutoSelect) {
        try { window.google.accounts.id.disableAutoSelect(); } catch (e) {}
      }
    },

    /**
     * Get Current Active Session
     */
    async getSession() {
      const client = getSupabase();
      if (!client) return null;
      try {
        const { data } = await client.auth.getSession();
        return data?.session || null;
      } catch (e) {
        return null;
      }
    },

    /**
     * Listen to Auth state changes
     */
    onAuthStateChange(callback) {
      const client = getSupabase();
      if (!client) return { data: { subscription: { unsubscribe: () => {} } } };
      return client.auth.onAuthStateChange((event, session) => {
        if (typeof callback === 'function') {
          callback(event, session);
        }
      });
    },

    /**
     * Fetch user profile from Supabase profiles table
     */
    async getUserProfile(userId, email = null) {
      if (!userId && !email) return null;
      const cleanEmail = email ? String(email).trim().toLowerCase() : '';
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      const unpackProfile = (row) => {
        if (!row) return null;
        let extra = {};
        try {
          if (row.role && typeof row.role === 'string' && (row.role.trim().startsWith('{') || row.role.includes('{'))) {
            extra = JSON.parse(row.role);
          }
        } catch (e) {}

        const parsedEmail = extra.email || (row.phone && row.phone.includes('@') ? row.phone : cleanEmail);
        const parsedPhone = (extra.phone && !extra.phone.includes('@'))
          ? extra.phone
          : ((row.phone && !row.phone.includes('@')) ? row.phone : '');
        const parsedName = (row.name && row.name !== 'User' && !row.name.includes('@'))
          ? row.name
          : (extra.name && extra.name !== 'User' && !extra.name.includes('@') ? extra.name : (row.name || ''));
        const parsedRole = extra.role || (row.role && !row.role.startsWith('{') ? row.role : 'Daily Commuter');
        const kycStatus = extra.kyc_status || 'not_submitted';
        const walletBal = extra.wallet_balance !== undefined ? Number(extra.wallet_balance) : (row.wallet_balance !== undefined ? Number(row.wallet_balance) : (kycStatus === 'approved' ? 100 : 0));
        const walletTxs = (Array.isArray(extra.wallet_transactions) && extra.wallet_transactions.length > 0)
          ? extra.wallet_transactions
          : (Array.isArray(row.wallet_transactions) ? row.wallet_transactions : []);
        const vehiclesList = (Array.isArray(extra.vehicles) && extra.vehicles.length > 0)
          ? extra.vehicles
          : (Array.isArray(row.vehicles) ? row.vehicles : []);
        const bonusCredited = (extra.welcome_bonus_credited !== undefined)
          ? extra.welcome_bonus_credited
          : (row.welcome_bonus_credited !== undefined ? row.welcome_bonus_credited : (kycStatus === 'approved'));

        const resolvedUpi = row.upi_id || row.vpa || extra.upi_id || extra.vpa || extra.upiId || '';

        return {
          id: row.id,
          name: parsedName,
          phone: parsedPhone,
          email: parsedEmail,
          gender: extra.gender || '',
          dob: extra.dob || '',
          role: parsedRole,
          rating: row.rating || 5.0,
          total_rides: row.total_rides || 0,
          avatar_url: row.avatar_url || null,
          is_verified: Boolean(row.is_verified === true && kycStatus === 'approved'),
          upi_id: resolvedUpi,
          upiId: resolvedUpi,
          vpa: resolvedUpi,
          kyc_status: kycStatus,
          wallet_balance: walletBal,
          wallet_transactions: walletTxs,
          welcome_bonus_credited: bonusCredited,
          vehicles: vehiclesList,
          notifications_cleared_at: Number(extra.notifications_cleared_at || row.notifications_cleared_at || 0),
          activity_cleared_at: Number(extra.activity_cleared_at || row.activity_cleared_at || 0),
          settings: extra.settings || {},
          _rawMeta: extra
        };
      };

      try {
        let profile = null;
        const candidateRows = [];
        const timeoutSig = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined;
        const restHeaders = {
          'apikey': SUPABASE_CONFIG.publishableKey,
          'Authorization': `Bearer ${SUPABASE_CONFIG.publishableKey}`
        };

        // Run ID lookup, email lookup, and KYC lookup IN PARALLEL to cut sign-in & startup latency by 3x
        const tasks = [];

        if (userId && isUUID(userId)) {
          tasks.push(
            fetch(`${SUPABASE_CONFIG.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`, {
              method: 'GET',
              headers: restHeaders,
              signal: timeoutSig
            }).then(r => (r.ok ? r.json() : [])).catch(() => [])
          );
        } else {
          tasks.push(Promise.resolve([]));
        }

        if (cleanEmail) {
          tasks.push(
            fetch(`${SUPABASE_CONFIG.url}/rest/v1/profiles?or=(role.ilike.*${encodeURIComponent(cleanEmail)}*,phone.eq.${encodeURIComponent(cleanEmail)})&select=*`, {
              method: 'GET',
              headers: restHeaders,
              signal: timeoutSig
            }).then(r => (r.ok ? r.json() : [])).catch(() => [])
          );
        } else {
          tasks.push(Promise.resolve([]));
        }

        if (cleanEmail || (userId && isUUID(userId))) {
          tasks.push(
            kyc.getDriverKyc(userId, cleanEmail).catch(() => null)
          );
        } else {
          tasks.push(Promise.resolve(null));
        }

        const [idRes, emailRes, kycRes] = await Promise.allSettled(tasks);
        const rowsById = idRes.status === 'fulfilled' && Array.isArray(idRes.value) ? idRes.value : [];
        const rowsByEmail = emailRes.status === 'fulfilled' && Array.isArray(emailRes.value) ? emailRes.value : [];
        const kycResp = kycRes.status === 'fulfilled' ? kycRes.value : null;

        candidateRows.push(...rowsById, ...rowsByEmail);

        // Prioritize the profile row that contains actual stored credentials (valid 10-digit phone and real name)
        if (candidateRows.length > 0) {
          const bestRow = candidateRows.find(r => {
            let extra = {};
            try { extra = JSON.parse(r.role); } catch (e) {}
            const p = (extra.phone && !extra.phone.includes('@')) ? extra.phone : ((r.phone && !r.phone.includes('@')) ? r.phone : '');
            const digits = p.replace(/\D/g, '');
            const hasGoodName = r.name && r.name !== 'User' && !r.name.includes('@');
            return digits.length >= 10 && hasGoodName;
          }) || candidateRows.find(r => {
            let extra = {};
            try { extra = JSON.parse(r.role); } catch (e) {}
            const p = (extra.phone && !extra.phone.includes('@')) ? extra.phone : ((r.phone && !r.phone.includes('@')) ? r.phone : '');
            return p.replace(/\D/g, '').length >= 10;
          }) || candidateRows[0];

          profile = unpackProfile(bestRow);
        }

        // Enrich or Fallback check from parallel driver_kyc result
        if (kycResp) {
          try {
            const kSub = kycResp?.submission || kycResp;
            const kStatus = kycResp?.status || kSub?.status;
            if (kStatus && kStatus !== 'not_submitted') {
              if (!profile) {
                profile = {
                  id: kSub?.user_id || userId || kSub?.id,
                  name: kSub?.driver_name || '',
                  phone: kSub?.driver_phone || '',
                  email: kSub?.driver_email || cleanEmail,
                  role: 'Driver / Commuter',
                  rating: 5.0,
                  total_rides: 0,
                  avatar_url: kSub?.driver_photo || null,
                  is_verified: kStatus === 'approved',
                  kyc_status: kStatus,
                  upi_id: kSub?.upi_id || kycResp?.upi?.id || '',
                  wallet_balance: (kycResp?.wallet?.balance !== undefined) ? Number(kycResp.wallet.balance) : ((kSub?.wallet_balance !== undefined) ? Number(kSub.wallet_balance) : (kStatus === 'approved' ? 100 : 0)),
                  wallet_transactions: (Array.isArray(kycResp?.wallet?.transactions) && kycResp.wallet.transactions.length > 0) ? kycResp.wallet.transactions : (Array.isArray(kSub?.wallet_transactions) ? kSub.wallet_transactions : []),
                  vehicles: (Array.isArray(kycResp?.vehicles) && kycResp.vehicles.length > 0) ? kycResp.vehicles : (Array.isArray(kSub?.vehicles) ? kSub.vehicles : []),
                  welcome_bonus_credited: kycResp?.wallet?.welcomeBonusCredited !== undefined ? kycResp.wallet.welcomeBonusCredited : Boolean(kSub?.welcome_bonus_credited),
                  settings: {},
                  _rawMeta: {}
                };
              } else {
                // Enrich existing profile with KYC and wallet records
                if (!profile.kyc_status || profile.kyc_status === 'not_submitted') {
                  profile.kyc_status = kStatus;
                }
                if (kStatus === 'approved') profile.is_verified = true;
                if (!profile.upi_id && (kSub?.upi_id || kycResp?.upi?.id)) {
                  profile.upi_id = kSub?.upi_id || kycResp?.upi?.id;
                }
                const kBal = (kycResp?.wallet?.balance !== undefined) ? Number(kycResp.wallet.balance) : ((kSub?.wallet_balance !== undefined) ? Number(kSub.wallet_balance) : undefined);
                if (profile.wallet_balance === undefined && kBal !== undefined) {
                  profile.wallet_balance = kBal;
                }
                const kTxs = (Array.isArray(kycResp?.wallet?.transactions) && kycResp.wallet.transactions.length > 0) ? kycResp.wallet.transactions : (Array.isArray(kSub?.wallet_transactions) && kSub.wallet_transactions.length > 0 ? kSub.wallet_transactions : null);
                if ((!profile.wallet_transactions || profile.wallet_transactions.length === 0) && kTxs) {
                  profile.wallet_transactions = kTxs;
                }
                const kVehs = (Array.isArray(kycResp?.vehicles) && kycResp.vehicles.length > 0) ? kycResp.vehicles : (Array.isArray(kSub?.vehicles) && kSub.vehicles.length > 0 ? kSub.vehicles : null);
                if ((!profile.vehicles || profile.vehicles.length === 0) && kVehs) {
                  profile.vehicles = kVehs;
                }
              }
            }
          } catch (kycErr) {
            console.warn('KYC check note in getUserProfile:', kycErr.message);
          }
        }

        if (profile) return profile;
      } catch (e) {
        console.warn('⚠️ [SUPABASE PROFILES] Fetch error:', e);
      }
      return null;
    },

    /**
     * Upsert user profile to Supabase profiles table & Auth metadata
     * Merges non-destructively so no wallet balance, KYC status, or settings are ever lost.
     */
    async saveUserProfile(userId, updates = {}) {
      const { name, phone, email, gender, dob, upiId, upi_id, kycStatus, kyc_status, walletBalance, wallet_balance, walletTransactions, wallet_transactions, vehicles, welcomeBonusCredited, welcome_bonus_credited, settings } = updates;
      if (!userId && !email) throw new Error('User ID or Email is required');
      const cleanEmail = String(email || '').trim().toLowerCase();
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      // Check if user already has an existing row in Supabase
      let existingProfile = null;
      try {
        existingProfile = await this.getUserProfile(userId, cleanEmail);
      } catch (e) {}

      const existingMeta = (existingProfile && existingProfile._rawMeta) || {};
      const cleanName = String(name || existingProfile?.name || '').trim();
      const cleanPhone = String(phone || existingProfile?.phone || '').trim();
      const cleanUpi = String(upiId || upi_id || existingProfile?.upi_id || existingMeta.upi_id || '').trim();
      const userGender = gender !== undefined ? gender : (existingProfile?.gender || existingMeta.gender || '');
      const userDob = dob !== undefined ? dob : (existingProfile?.dob || existingMeta.dob || '');
      const finalKycStatus = kycStatus || kyc_status || existingProfile?.kyc_status || existingMeta.kyc_status || 'not_submitted';
      const finalWalletBalance = (walletBalance !== undefined) ? Number(walletBalance) : ((wallet_balance !== undefined) ? Number(wallet_balance) : ((existingProfile?.wallet_balance !== undefined) ? Number(existingProfile.wallet_balance) : (existingMeta.wallet_balance !== undefined ? Number(existingMeta.wallet_balance) : 0)));
      const finalTransactions = (Array.isArray(walletTransactions) && walletTransactions.length > 0) ? walletTransactions : (Array.isArray(wallet_transactions) && wallet_transactions.length > 0 ? wallet_transactions : (Array.isArray(existingProfile?.wallet_transactions) && existingProfile.wallet_transactions.length > 0 ? existingProfile.wallet_transactions : (Array.isArray(existingMeta.wallet_transactions) ? existingMeta.wallet_transactions : [])));
      const finalVehicles = (Array.isArray(vehicles) && vehicles.length > 0) ? vehicles : (Array.isArray(existingProfile?.vehicles) && existingProfile.vehicles.length > 0 ? existingProfile.vehicles : (Array.isArray(existingMeta.vehicles) ? existingMeta.vehicles : []));
      const finalBonusCredited = (welcomeBonusCredited !== undefined) ? welcomeBonusCredited : ((welcome_bonus_credited !== undefined) ? welcome_bonus_credited : (existingProfile?.welcome_bonus_credited !== undefined ? existingProfile.welcome_bonus_credited : Boolean(existingMeta.welcome_bonus_credited)));
      const finalSettings = settings || existingProfile?.settings || existingMeta.settings || {};

      const metaObj = {
        ...existingMeta,
        role: existingMeta.role || existingProfile?.role || 'Daily Commuter',
        email: cleanEmail || existingMeta.email || '',
        phone: cleanPhone || existingMeta.phone || '',
        gender: userGender,
        dob: userDob,
        upi_id: cleanUpi,
        upiId: cleanUpi,
        vpa: cleanUpi,
        kyc_status: finalKycStatus,
        wallet_balance: finalWalletBalance,
        wallet_transactions: finalTransactions,
        vehicles: finalVehicles,
        welcome_bonus_credited: finalBonusCredited,
        settings: finalSettings
      };

      const payload = {
        name: cleanName,
        phone: cleanPhone,
        role: JSON.stringify(metaObj),
        is_verified: finalKycStatus === 'approved'
      };

      let finalId = (existingProfile && existingProfile.id) || (userId && isUUID(userId) ? userId : null);

      // 1. Update existing row or Upsert row in Supabase profiles
      try {
        if (existingProfile && existingProfile.id) {
          const resp = await fetch(`${SUPABASE_CONFIG.url}/rest/v1/profiles?id=eq.${encodeURIComponent(existingProfile.id)}`, {
            method: 'PATCH',
            headers: {
              'apikey': SUPABASE_CONFIG.publishableKey,
              'Authorization': `Bearer ${SUPABASE_CONFIG.publishableKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'return=representation'
            },
            body: JSON.stringify(payload)
          });
          if (resp.ok) {
            console.log('✅ [SUPABASE PROFILES] Successfully updated profile row without overwriting metadata:', existingProfile.id);
          }
        } else {
          const upsertPayload = { ...payload };
          if (finalId) upsertPayload.id = finalId;
          const resp = await fetch(`${SUPABASE_CONFIG.url}/rest/v1/profiles`, {
            method: 'POST',
            headers: {
              'apikey': SUPABASE_CONFIG.publishableKey,
              'Authorization': `Bearer ${SUPABASE_CONFIG.publishableKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'resolution=merge-duplicates,return=representation'
            },
            body: JSON.stringify(upsertPayload)
          });
          if (resp.ok) {
            const created = await resp.json().catch(() => []);
            if (created && created[0] && created[0].id) {
              finalId = created[0].id;
              console.log('✅ [SUPABASE PROFILES] Successfully upserted profile row:', finalId);
            }
          }
        }
      } catch (upsertErr) {
        console.warn('⚠️ [SUPABASE PROFILES] Upsert exception:', upsertErr);
      }

      // 2. Also persist in Supabase Auth user metadata
      const client = getSupabase();
      if (client) {
        try {
          const metaPayload = {
            name: cleanName,
            full_name: cleanName,
            phone: cleanPhone,
            gender: userGender,
            dob: userDob
          };
          if (cleanUpi) metaPayload.upi_id = cleanUpi;
          await client.auth.updateUser({
            data: metaPayload
          });
        } catch (metaErr) {
          console.warn('⚠️ [SUPABASE AUTH] updateUser metadata note:', metaErr.message);
        }
      }

      // 3. If UPI ID provided, update driver KYC / UPI
      if (cleanUpi && kyc.updateDriverUpi) {
        try {
          await kyc.updateDriverUpi(finalId || userId, cleanUpi);
        } catch (upiErr) {
          console.warn('⚠️ [DRIVER UPI] Note saving UPI ID:', upiErr.message);
        }
      }

      return {
        id: finalId || userId,
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        gender: userGender,
        dob: userDob,
        upi_id: cleanUpi,
        upiId: cleanUpi,
        vpa: cleanUpi,
        kyc_status: finalKycStatus,
        wallet_balance: finalWalletBalance,
        wallet_transactions: finalTransactions,
        vehicles: finalVehicles,
        welcome_bonus_credited: finalBonusCredited,
        is_verified: payload.is_verified,
        _rawMeta: metaObj
      };
    },

    /**
     * Delete user account, database-level purge (profiles, drivers, vehicles), and clean sign-out
     */
    async deleteAccount(userId, email = null) {
      if (!userId && !email) throw new Error('User ID or Email is required');
      const cleanUserId = userId;
      const cleanEmail = email ? String(email).trim().toLowerCase() : null;

      // 1. Direct Supabase PostgREST table deletions using auth.uid()
      try {
        if (cleanUserId) {
          await supabaseRest(`profiles?id=eq.${encodeURIComponent(cleanUserId)}`, { method: 'DELETE' });
        }
        if (cleanEmail) {
          await supabaseRest(`profiles?role.ilike.*${encodeURIComponent(cleanEmail)}*`, { method: 'DELETE' });
        }
      } catch (profErr) {
        console.warn('profiles delete notice:', profErr.message);
      }

      try {
        if (cleanUserId) {
          await supabaseRest(`drivers?or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`, { method: 'DELETE' });
        }
        if (cleanEmail) {
          await supabaseRest(`drivers?or=(email.eq.${encodeURIComponent(cleanEmail)},driver_email.eq.${encodeURIComponent(cleanEmail)})`, { method: 'DELETE' });
        }
      } catch (drvErr) {
        console.warn('drivers delete notice:', drvErr.message);
      }

      try {
        if (cleanUserId) {
          await supabaseRest(`vehicles?or=(user_id.eq.${encodeURIComponent(cleanUserId)},driver_id.eq.${encodeURIComponent(cleanUserId)})`, { method: 'DELETE' });
        }
      } catch (vehErr) {
        console.warn('vehicles delete notice:', vehErr.message);
      }

      try {
        if (cleanUserId) {
          await supabaseRest(`driver_kyc?or=(id.eq.${encodeURIComponent(cleanUserId)},user_id.eq.${encodeURIComponent(cleanUserId)})`, { method: 'DELETE' });
        }
        if (cleanEmail) {
          await supabaseRest(`driver_kyc?driver_email.eq.${encodeURIComponent(cleanEmail)}`, { method: 'DELETE' });
        }
      } catch (kycErr) {
        console.warn('driver_kyc delete notice:', kycErr.message);
      }

      try {
        if (cleanUserId) {
          await supabaseRest(`rides?or=(driver_id.eq.${encodeURIComponent(cleanUserId)},rider_id.eq.${encodeURIComponent(cleanUserId)})`, { method: 'DELETE' });
        }
        if (cleanEmail) {
          await supabaseRest(`rides?rider_email.eq.${encodeURIComponent(cleanEmail)}`, { method: 'DELETE' });
        }
      } catch (ridesErr) {
        console.warn('rides delete notice:', ridesErr.message);
      }

      // 2. Serverless API sync & local fallback purge
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      try {
        await fetch(`${apiBase}/api/driver-kyc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'delete_account',
            userId: cleanUserId,
            email: cleanEmail
          })
        });
      } catch (e) {
        console.warn('API delete account error:', e);
      }

      // 3. Complete Sign-Out & Session Clear
      await auth.signOut();

      return { success: true };
    }
  };

  // =========================================================================
  // DRIVER KYC VERIFICATION & SUPER ADMIN APPROVAL MODULE
  // =========================================================================
  const kyc = {
    /**
     * Get Driver KYC status for a user
     */
    async getDriverKyc(userId, email = null) {
      if (!userId && !email) return { status: 'not_submitted' };
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      // 1. Check API Gateway
      try {
        let q = `?userId=${encodeURIComponent(userId || '')}`;
        if (email) q += `&email=${encodeURIComponent(email)}`;
        const resp = await fetch(`${apiBase}/api/driver-kyc${q}`);
        if (resp.ok) {
          const data = await resp.json();
          if (data && data.success) {
            const sub = data.submission || {};
            const finalStatus = data.status || sub.status || 'not_submitted';
            return {
              status: finalStatus,
              submission: data.submission || null,
              wallet: data.wallet || null,
              vehicles: data.vehicles || [],
              notifications: data.notifications || [],
              upi: data.upi || null
            };
          }
        }
      } catch (e) {
        console.warn('KYC check API notice:', e.message);
      }

      // 2. Direct Supabase Fallback to profiles table
      try {
        const cleanEmail = email ? String(email).trim().toLowerCase() : '';
        const isAdmin = cleanEmail === 'shanthankolupula123@gmail.com' || (userId && String(userId).toLowerCase() === 'shanthankolupula123@gmail.com');
        let profFilter = userId && email
          ? `or=(id.eq.${encodeURIComponent(userId)},role.ilike.*${encodeURIComponent(email)}*,phone.eq.${encodeURIComponent(email)})`
          : (userId ? `or=(id.eq.${encodeURIComponent(userId)},role.ilike.*${encodeURIComponent(userId)}*)` : `or=(role.ilike.*${encodeURIComponent(email)}*,phone.eq.${encodeURIComponent(email)})`);
        const resp = await fetch(`${SUPABASE_CONFIG.url}/rest/v1/profiles?${profFilter}&select=*&limit=5`, {
          headers: {
            'apikey': SUPABASE_CONFIG.publishableKey,
            'Authorization': `Bearer ${SUPABASE_CONFIG.publishableKey}`
          }
        });
        if (resp.ok) {
          const rows = await resp.json();
          if (Array.isArray(rows) && rows.length > 0) {
            for (const r of rows) {
              let extra = {};
              try { extra = JSON.parse(r.role); } catch (e) {}
              const hasRealSubmission = Boolean(
                (extra.dl_number && extra.dl_number !== 'ADMIN-DL-001') ||
                (extra.vehicle_number && extra.vehicle_number !== 'TS08-RM-0001') ||
                (extra.kyc_status && extra.kyc_status !== 'not_submitted')
              );
              if (hasRealSubmission) {
                const kStatus = extra.kyc_status || 'pending';
                return {
                  status: kStatus,
                  submission: {
                    ...extra,
                    driver_name: extra.driver_name || r.name,
                    driver_phone: r.phone,
                    driver_email: extra.email || cleanEmail,
                    status: kStatus
                  },
                  wallet: {
                    balance: extra.wallet_balance !== undefined ? extra.wallet_balance : (kStatus === 'approved' ? 100 : 0),
                    transactions: extra.wallet_transactions || []
                  },
                  vehicles: extra.vehicles || [],
                  upi: {
                    id: extra.upi_id || '',
                    qr: extra.upi_qr || ''
                  }
                };
              }
            }
          }
        }
      } catch (e) {}

      return { status: 'not_submitted' };
    },

    /**
     * Submit Driver KYC documents (DL, Aadhaar, RC, Photo)
     */
    async submitDriverKyc(submissionData) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'submit', ...submissionData })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to submit Driver KYC documents.');
      }
      return data;
    },

    /**
     * Get All KYC submissions for Super Admin review
     */
    async getAllKycSubmissions(adminEmail = null) {
      const bundle = await this.getApprovalQueue(adminEmail);
      return bundle.submissions || [];
    },

    async getApprovalQueue(adminEmail = null) {
      const email = adminEmail || 'shanthankolupula123@gmail.com';
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const emailParam = encodeURIComponent(email);
      const resp = await fetch(`${apiBase}/api/driver-kyc?adminEmail=${emailParam}`, {
        headers: {
          'x-admin-email': email
        }
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Unauthorized or failed to load approval queue.');
      }
      return {
        submissions: data.submissions || [],
        approvalQueue: data.approvalQueue || []
      };
    },

    /**
     * Super Admin decision (Approve / Reject)
     * Supports both object payload and positional arguments
     */
    async reviewDriverKyc(targetIdOrPayload, statusArg, rejectionReasonArg, adminEmailArg) {
      let targetId, status, rejectionReason, adminEmail;
      if (targetIdOrPayload && typeof targetIdOrPayload === 'object') {
        targetId = targetIdOrPayload.id || targetIdOrPayload.userId || targetIdOrPayload.user_id;
        status = targetIdOrPayload.status;
        rejectionReason = targetIdOrPayload.rejectionReason || targetIdOrPayload.rejection_reason;
        adminEmail = targetIdOrPayload.adminEmail || targetIdOrPayload.admin_email;
      } else {
        targetId = targetIdOrPayload;
        status = statusArg;
        rejectionReason = rejectionReasonArg;
        adminEmail = adminEmailArg;
      }
      if (!adminEmail) {
        adminEmail = 'shanthankolupula123@gmail.com';
      }

      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-email': adminEmail
        },
        body: JSON.stringify({
          action: 'decision',
          id: targetId,
          userId: targetId,
          user_id: targetId,
          email: targetIdOrPayload?.email || targetIdOrPayload?.driverEmail || null,
          status,
          rejectionReason,
          rejection_reason: rejectionReason,
          adminEmail,
          admin_email: adminEmail
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to process admin review.');
      }
      return data;
    },

    /**
     * Add another secondary vehicle to driver's profile
     */
    async addDriverVehicle(payload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add_vehicle',
          user_id: payload.userId,
          driver_name: payload.driverName,
          driver_email: payload.driverEmail,
          driver_phone: payload.driverPhone,
          vehicle_number: payload.vehicleNumber,
          vehicle_type: payload.vehicleType,
          vehicle_name: payload.vehicleName,
          vehicle_color: payload.vehicleColor,
          vehicle_chassis: payload.vehicleChassis,
          resubmit_vehicle_id: payload.resubmitVehicleId || payload.vehicleId || null,
          car_seat_capacity: payload.carSeatCapacity || payload.car_seat_capacity,
          rc_photo: payload.rcPhoto,
          insurance_photo: payload.insurancePhoto || payload.insurance_photo || null,
          dl_photo: payload.dlPhoto
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to submit vehicle.');
      }
      return data;
    },

    /**
     * Switch active driving vehicle
     */
    async switchDriverVehicle(userId, vehicleId, email = null) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'switch_vehicle',
          user_id: userId,
          vehicle_id: vehicleId,
          email
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to switch vehicle.');
      }
      return data;
    },

    /**
     * Super Admin decision for secondary vehicle
     * Supports both object payload and positional arguments
     */
    async reviewDriverVehicle(payload, vehicleIdArg, statusArg, rejectionReasonArg, adminEmailArg) {
      let userId, vehicleId, status, rejectionReason, adminEmail;
      if (payload && typeof payload === 'object') {
        userId = payload.userId || payload.user_id;
        vehicleId = payload.vehicleId || payload.vehicle_id;
        status = payload.status;
        rejectionReason = payload.rejectionReason || payload.rejection_reason;
        adminEmail = payload.adminEmail || payload.admin_email;
      } else {
        userId = payload;
        vehicleId = vehicleIdArg;
        status = statusArg;
        rejectionReason = rejectionReasonArg;
        adminEmail = adminEmailArg;
      }
      if (!adminEmail) {
        adminEmail = 'shanthankolupula123@gmail.com';
      }

      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-email': adminEmail
        },
        body: JSON.stringify({
          action: 'vehicle_decision',
          adminEmail,
          admin_email: adminEmail,
          user_id: userId,
          userId: userId,
          email: payload?.email || payload?.driverEmail || null,
          vehicle_id: vehicleId,
          vehicleId: vehicleId,
          status,
          rejectionReason,
          rejection_reason: rejectionReason
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to review vehicle.');
      }
      return data;
    },

    /**
     * Driver UPI ID & QR Code configuration
     * Writes directly to both profiles and drivers tables in Supabase against auth.uid(),
     * and synchronizes with API Gateway.
     */
    async updateDriverUpi(userId, upiId, upiQr = null) {
      const cleanUpi = String(upiId || '').trim();
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      // 1. Direct Supabase write to `profiles` table against auth.uid()
      if (userId) {
        try {
          const profResp = await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
          if (profResp.ok && Array.isArray(profResp.data) && profResp.data[0]) {
            const p = profResp.data[0];
            let extra = {};
            try {
              if (p.role && typeof p.role === 'string' && p.role.includes('{')) {
                extra = JSON.parse(p.role);
              }
            } catch (e) {}
            extra.upi_id = cleanUpi;
            extra.vpa = cleanUpi;
            extra.upiId = cleanUpi;
            if (upiQr) extra.upi_qr = upiQr;
            await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
              method: 'PATCH',
              body: { role: JSON.stringify(extra) }
            });
            console.log('✅ [SUPABASE PROFILES] Synchronized UPI ID to profile role:', cleanUpi);
          }
        } catch (profErr) {
          console.warn('profiles table UPI sync notice:', profErr.message);
        }

        // Direct column update on profiles in case upi_id/vpa columns exist
        try {
          await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
            method: 'PATCH',
            body: { upi_id: cleanUpi, vpa: cleanUpi }
          });
        } catch (colErr) {}

        // 2. Direct Supabase write to `drivers` table against auth.uid()
        try {
          const drvPatch = await supabaseRest(`drivers?or=(id.eq.${encodeURIComponent(userId)},user_id.eq.${encodeURIComponent(userId)})`, {
            method: 'PATCH',
            body: {
              upi_id: cleanUpi,
              vpa: cleanUpi,
              updated_at: new Date().toISOString()
            }
          });
          if (!drvPatch.ok || (Array.isArray(drvPatch.data) && drvPatch.data.length === 0)) {
            await supabaseRest('drivers', {
              method: 'POST',
              prefer: 'resolution=merge-duplicates,return=representation',
              body: {
                id: userId,
                user_id: userId,
                upi_id: cleanUpi,
                vpa: cleanUpi,
                updated_at: new Date().toISOString()
              }
            });
          }
          console.log('✅ [SUPABASE DRIVERS] Synchronized UPI ID to drivers table:', cleanUpi);
        } catch (drvErr) {
          console.warn('drivers table UPI sync notice:', drvErr.message);
        }
      }

      // 3. API Gateway sync to driver-kyc store
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      try {
        const resp = await fetch(`${apiBase}/api/driver-kyc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update_upi',
            userId,
            upiId: cleanUpi,
            vpa: cleanUpi,
            upiQr
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.success) {
          return data;
        }
      } catch (apiErr) {
        console.warn('API Gateway update_upi notice:', apiErr.message);
      }

      return { success: true, upiId: cleanUpi, vpa: cleanUpi };
    },

    /**
     * Calculates distance & fare-slab based dynamic commission:
     * - Short (< ₹50 / <= 5km): Micro-commission (Bike: ₹2, Auto: ₹3, Car: ₹3)
     * - Medium (₹50 - ₹150): Scaled moderate commission
     * - Long (> ₹150 / Inter-city): Capped at standard (Bike: ₹5, Auto: ₹10, Car: ₹18)
     */
    calculateDynamicCommission({ fare, distance, vehicleType }) {
      const numFare = Math.max(0, Math.round(Number(fare) || 0));
      const numDist = Math.max(0, Number(distance) || 0);
      const vType = String(vehicleType || 'bike').toLowerCase();

      let category = 'bike';
      if (vType.includes('car')) category = 'car';
      else if (vType.includes('auto')) category = 'auto';

      let commission = 2;
      let slab = 'short';
      let label = 'Micro-Fee (Short Ride)';

      if (numFare < 50 || (numDist > 0 && numDist <= 5 && numFare < 75)) {
        slab = 'short';
        label = 'Micro-Fee (Short Ride)';
        commission = category === 'bike' ? 2 : 3;
      } else if (numFare <= 150) {
        slab = 'medium';
        label = 'Scaled Fee (Medium Ride)';
        if (category === 'bike') {
          commission = numFare <= 100 ? 3 : 4;
        } else if (category === 'auto') {
          commission = numFare <= 100 ? 6 : 8;
        } else {
          commission = numFare <= 100 ? 8 : 12;
        }
      } else {
        slab = 'long';
        label = 'Standard Cap (Long Ride)';
        commission = category === 'bike' ? 5 : (category === 'auto' ? 10 : 18);
      }

      const roundedCommission = Math.round(commission);
      const driverPayout = Math.max(0, numFare - roundedCommission);

      return {
        commission: roundedCommission,
        commission_amount: roundedCommission,
        fare: numFare,
        fare_amount: numFare,
        driver_payout: driverPayout,
        driverPayout: driverPayout,
        slab,
        category,
        label
      };
    },

    /**
     * Deducts distance & fare-slab dynamic platform fee from driver wallet upon verified ride completion
     */
    async deductDriverCommission(payload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'deduct_commission',
          ...payload
        })
      });
      const data = await resp.json().catch(() => ({}));
      return data;
    },

    /**
     * Recharges driver in-app wallet balance
     */
    async rechargeDriverWallet(payload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/driver-kyc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'recharge_wallet',
          ...payload
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to recharge wallet.');
      }
      return data;
    }
  };

  const kycManager = kyc;
  if (typeof window !== 'undefined') {
    window.kycManager = kyc;
  }

  /**
   * Post-Ride Rating & Safety Feedback Helper
   */
  const feedbacks = {
    /**
     * Shared Driver Composite Rating & Safety Score Calculator:
     * - Peer / Rider Star Ratings: Average of submitted reviews (0 reviews = clean "New" state / 5.0 ★).
     * - Completed Rides Bonus: Rewards consistency & reliability (+0.05 for 5+ rides, +0.10 for 10+, +0.15 for 25+, +0.20 for 50+).
     * - Penalties:
     *   - Unresolved Complaints / Severe negative reviews: -0.20 per complaint.
     *   - Official Compliance Warnings (active 48-hr window): -0.30 per warning.
     *   - Driver Suspensions / Strikes: -1.00 deduction.
     * - Final score clamped cleanly between 1.0 and 5.0, rounded to 1 decimal place.
     */
    calculateDriverRatingAndSafetyScore({
      reviews = [],
      completedRides = 0,
      warningsCount = 0,
      isSuspended = false,
      complaintsCount = null
    }) {
      const validReviews = Array.isArray(reviews) ? reviews.filter(r => {
        const stars = Number(r.rating !== undefined ? r.rating : r);
        return !isNaN(stars) && stars >= 1 && stars <= 5;
      }) : [];

      const totalReviews = validReviews.length;
      let peerAvg = 5.0;
      const isNew = totalReviews === 0 && Number(completedRides || 0) === 0;
      if (totalReviews > 0) {
        const sum = validReviews.reduce((acc, r) => acc + Number(r.rating !== undefined ? r.rating : r), 0);
        peerAvg = sum / totalReviews;
      }

      // Reliability bonus from completed rides
      const numDone = Math.max(0, Number(completedRides || 0));
      let completionBonus = 0.0;
      if (numDone >= 50) completionBonus = 0.20;
      else if (numDone >= 25) completionBonus = 0.15;
      else if (numDone >= 10) completionBonus = 0.10;
      else if (numDone >= 5) completionBonus = 0.05;

      // Penalties for complaints, warnings, and suspensions
      const numComplaints = complaintsCount !== null && complaintsCount !== undefined
        ? Math.max(0, Number(complaintsCount))
        : validReviews.filter(r => Boolean(r.is_safety_flag || r.is_flagged || Number(r.rating) <= 2)).length;

      const numWarnings = Math.max(0, Number(warningsCount || 0));
      const suspensionPenalty = isSuspended ? 1.00 : 0.00;

      const complaintPenalty = numComplaints * 0.20;
      const warningPenalty = numWarnings * 0.30;
      const totalPenalty = complaintPenalty + warningPenalty + suspensionPenalty;

      let composite = peerAvg + completionBonus - totalPenalty;
      if (isNew && totalPenalty === 0) {
        composite = 5.0;
      }

      const finalRating = Math.max(1.0, Math.min(5.0, Math.round(composite * 10) / 10));
      const formattedRating = finalRating.toFixed(1);

      let safetyTier = 'Excellent';
      if (isSuspended || finalRating < 3.0) {
        safetyTier = 'Critical Attention';
      } else if (numWarnings > 0 || numComplaints > 0 || finalRating < 4.0) {
        safetyTier = 'Moderate / Under Review';
      } else if (finalRating >= 4.7) {
        safetyTier = 'Top Rated & Verified';
      } else {
        safetyTier = 'Reliable & Safe';
      }

      return {
        rating: finalRating,
        formattedRating,
        rawPeerAvg: Math.round(peerAvg * 10) / 10,
        totalReviews,
        completedRides: numDone,
        completionBonus,
        complaintsCount: numComplaints,
        warningsCount: numWarnings,
        isSuspended: Boolean(isSuspended),
        totalPenalty,
        isNew,
        safetyTier,
        reviewsLabel: isNew ? ' (New)' : ` (${totalReviews} review${totalReviews === 1 ? '' : 's'})`
      };
    },

    async submitFeedback(payload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/feedbacks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to submit rating.');
      }
      return data;
    },

    async getAllFeedbacks() {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const resp = await fetch(`${apiBase}/api/feedbacks`);
      const data = await resp.json().catch(() => ({}));
      const rawList = data.feedbacks || [];
      // Strictly exclude any demo/mock test feedback so only real passenger reviews appear
      return rawList.filter(f => !f.id?.startsWith('FB-TEST') && f.driverId !== 'drv_sample_1' && f.driverId !== 'drv_sample_2');
    },

    async executeSafetyAction(payload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const adminEmail = payload.adminEmail || payload.admin_email || 'shanthankolupula123@gmail.com';

      const resp = await fetch(`${apiBase}/api/feedbacks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-email': adminEmail
        },
        body: JSON.stringify({
          action: 'safety_action',
          adminEmail,
          admin_email: adminEmail,
          ...payload
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || 'Failed to record safety action.');
      }
      return data;
    }
  };

  /**
   * Session Isolation Filter:
   * Prevents a user on Driver Mode from seeing or accepting their own booked ride.
   */
  function isSelfBookedRide(rideRow, currentUser) {
    if (!rideRow || !currentUser) return false;

    let notes = {};
    if (typeof rideRow.notes === 'string') {
      try { notes = JSON.parse(rideRow.notes || '{}'); } catch (e) {}
    } else if (rideRow.notes && typeof rideRow.notes === 'object') {
      notes = rideRow.notes;
    }

    const riderId = String(rideRow.rider_id || notes.riderId || notes.rider_id || '').trim();
    const riderEmail = String(rideRow.rider_email || notes.riderEmail || notes.rider_email || '').toLowerCase().trim();
    const riderPhone = String(rideRow.rider_phone || notes.riderPhone || notes.rider_phone || '').replace(/\D/g, '');
    const vehicleNumber = String(rideRow.vehicle_number || notes.id || '').trim();

    const driverId = String(currentUser.id || '').trim();
    const driverEmail = String(currentUser.email || '').toLowerCase().trim();
    const driverPhone = String(currentUser.phone || '').replace(/\D/g, '');

    // 1. Exclude if currently active booked ride on this device
    if (typeof window !== 'undefined' && window.state && window.state.activeRiderRequest) {
      const activeReq = window.state.activeRiderRequest;
      if (activeReq.id === vehicleNumber || activeReq.id === notes.id || (activeReq.dbId && activeReq.dbId === rideRow.id)) {
        return true;
      }
    }

    // 2. Exclude if rider ID matches driver user ID
    if (driverId && riderId && driverId === riderId) {
      return true;
    }

    // 3. Exclude if rider email matches driver email
    if (driverEmail && riderEmail && driverEmail === riderEmail) {
      return true;
    }

    // 4. Exclude if 10-digit mobile phone matches
    const GENERIC_PLACEHOLDERS = ['9848023145', '0000000000', '1234567890'];
    if (driverPhone.length >= 10 && riderPhone.length >= 10) {
      const d10 = driverPhone.slice(-10);
      const r10 = riderPhone.slice(-10);
      if (!GENERIC_PLACEHOLDERS.includes(d10) && d10 === r10) {
        return true;
      }
    }

    return false;
  }

  /**
   * Normalizes raw Supabase row into standard Routemate Ride Object
   */
  function normalizeRideData(row) {
    if (!row) return null;

    let notes = {};
    if (typeof row.notes === 'string') {
      try { notes = JSON.parse(row.notes || '{}'); } catch (e) {}
    } else if (row.notes && typeof row.notes === 'object') {
      notes = row.notes;
    }

    const rideId = row.vehicle_number || notes.id || row.id;
    const pickup = row.pickup || notes.pickup || 'Uppal Metro, Hyderabad';
    const drop = row.drop_location || notes.drop || 'Jangaon Bus Depot';
    const fare = Math.round(Number(row.per_seat_price || notes.fare || 110));
    const distance = Math.round(Number(notes.distance || 84));
    const pin = String(notes.pin || '4821');
    const vehicleType = notes.vehicleType || row.vehicle_type || 'bike';
    const status = notes.status || row.status || 'searching';
    const seatsBooked = Math.max(1, Number(notes.seatsBooked || notes.seats_booked || notes.seats || row.seats_booked || row.seats_available || 1));

    const riderName = notes.riderName || (row.driver_name ? String(row.driver_name).replace(/\s*\([^)]*\)/g, '').trim() : 'Commuter');
    const riderAvatar = (notes.riderAvatar && !notes.riderAvatar.includes('unsplash')) ? notes.riderAvatar : getSvgInitialsAvatar(riderName);
    const riderPhone = notes.riderPhone || '+91 98480 23145';
    const riderRating = (notes.riderRating !== undefined && notes.riderRating !== null) ? Number(notes.riderRating).toFixed(1) : (notes.rating ? Number(notes.rating).toFixed(1) : '5.0');

    const pickupLat = notes.pickupLat || notes.pickup_lat || 17.4018;
    const pickupLng = notes.pickupLng || notes.pickup_lng || 78.5602;
    const dropLat = notes.dropLat || notes.drop_lat || 17.7265;
    const dropLng = notes.dropLng || notes.drop_lng || 79.1554;

    return {
      id: rideId,
      dbId: row.id,
      pickup,
      drop,
      pickupLat,
      pickupLng,
      dropLat,
      dropLng,
      fare,
      distance,
      pin,
      vehicleType,
      seatsBooked,
      seats_booked: seatsBooked,
      seats: seatsBooked,
      status,
      riderId: notes.riderId || 'rider_1',
      riderName,
      riderAvatar,
      riderPhone,
      riderRating,
      driver: notes.driver || null,
      createdAt: row.created_at || notes.createdAt || new Date().toISOString()
    };
  }

  // -------------------------------------------------------------------------
  // USER PROFILE RECENT RIDES ACTIVITY SYNC HELPER
  // -------------------------------------------------------------------------
  async function appendProfileRecentRide(userId, rideItem) {
    if (!userId || !rideItem) return;
    try {
      const resp = await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
      if (resp.ok && Array.isArray(resp.data) && resp.data[0]) {
        const p = resp.data[0];
        let extra = {};
        try { extra = JSON.parse(p.role || '{}'); } catch(e){}
        const existingList = Array.isArray(extra.recent_rides) ? extra.recent_rides : [];
        const deduped = [rideItem, ...existingList.filter(r => r.id !== rideItem.id)].slice(0, 30);
        extra.recent_rides = deduped;
        await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          body: { role: JSON.stringify(extra) }
        });
        console.log('✅ [SUPABASE PROFILES] Appended completed ride activity for user:', userId);
      }
    } catch (err) {
      console.warn('appendProfileRecentRide notice:', err);
    }
  }

  /**
   * Calculates Haversine distance in kilometers between two GPS coordinates
   */
  function calculateProximityKm(lat1, lon1, lat2, lon2) {
    if (lat1 === null || lat1 === undefined || lon1 === null || lon1 === undefined ||
        lat2 === null || lat2 === undefined || lon2 === null || lon2 === undefined) {
      return null;
    }
    const nLat1 = Number(lat1), nLon1 = Number(lon1);
    const nLat2 = Number(lat2), nLon2 = Number(lon2);
    if (isNaN(nLat1) || isNaN(nLon1) || isNaN(nLat2) || isNaN(nLon2)) return null;

    const R = 6371; // Earth radius in km
    const dLat = (nLat2 - nLat1) * Math.PI / 180;
    const dLon = (nLon2 - nLon1) * Math.PI / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(nLat1 * Math.PI / 180) * Math.cos(nLat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round((R * c) * 10) / 10;
  }

  // =========================================================================
  // REALTIME MATCHING ENGINE (REALTIME CHANNELS + 1S POLLING FAILSAFE)
  // =========================================================================
  const matching = {
    _riderTimer: null,
    _driverTimer: null,
    _realtimeChannel: null,
    _riderChannel: null,
    _lastAlertRideId: null,

    /**
     * RIDER: Post a new instant ride request to Supabase
     */
    async createRequest(reqData) {
      const pin = reqData.pin || Math.floor(1000 + Math.random() * 9000).toString();
      const requestId = reqData.id || ('REQ-' + Math.floor(100000 + Math.random() * 900000));
      const fare = Math.round(Number(reqData.fare) || 110);
      const dist = Math.round(Number(reqData.distance) || 84);
      const vehicleType = String(reqData.vehicleType || reqData.vehicle_type || 'bike').trim().toLowerCase();
      const rName = reqData.riderName || 'Commuter';
      const seatsBooked = Math.max(1, Number(reqData.seatsBooked || reqData.seats_booked || reqData.seats || 1));

      let commInfo = null;
      if (reqData.commission_amount !== undefined && (reqData.driver_payout !== undefined || reqData.driverPayout !== undefined)) {
        commInfo = {
          commission: Math.round(Number(reqData.commission || reqData.commission_amount) || 0),
          commission_amount: Math.round(Number(reqData.commission_amount || reqData.commission) || 0),
          slab: reqData.commissionSlab || reqData.slab || 'short',
          driverPayout: Math.round(Number(reqData.driverPayout || reqData.driver_payout) || Math.max(0, fare - (reqData.commission_amount || 0))),
          driver_payout: Math.round(Number(reqData.driver_payout || reqData.driverPayout) || Math.max(0, fare - (reqData.commission_amount || 0)))
        };
      } else if (typeof kyc !== 'undefined' && typeof kyc.calculateDynamicCommission === 'function') {
        commInfo = kyc.calculateDynamicCommission({ fare, distance: dist, vehicleType });
      } else if (typeof window !== 'undefined' && typeof window.calculateDynamicCommission === 'function') {
        commInfo = window.calculateDynamicCommission({ fare, distance: dist, vehicleType });
      } else {
        const defaultComm = vehicleType === 'car' ? 8 : (vehicleType === 'auto' ? 5 : 2);
        commInfo = {
          commission: defaultComm,
          commission_amount: defaultComm,
          slab: 'short',
          driverPayout: Math.max(0, fare - defaultComm),
          driver_payout: Math.max(0, fare - defaultComm)
        };
      }

      const notesPayload = {
        isRequest: true,
        status: 'searching',
        id: requestId,
        riderId: reqData.riderId || ('rider_' + Date.now()),
        riderEmail: String(reqData.riderEmail || '').toLowerCase().trim(),
        riderPhone: reqData.riderPhone || '+91 98480 23145',
        riderName: rName,
        riderAvatar: (reqData.riderAvatar && !reqData.riderAvatar.includes('unsplash')) ? reqData.riderAvatar : getSvgInitialsAvatar(rName),
        riderRating: (reqData.riderRating !== undefined && reqData.riderRating !== null) ? Number(reqData.riderRating) : (reqData.rating ? Number(reqData.rating) : 5.0),
        fare: fare,
        fare_amount: fare,
        commission: commInfo.commission,
        commission_amount: commInfo.commission_amount,
        commissionSlab: commInfo.slab,
        driverPayout: commInfo.driverPayout,
        driver_payout: commInfo.driver_payout,
        distance: dist,
        pin: pin,
        pickup: reqData.pickup,
        drop: reqData.drop,
        pickupLat: reqData.pickupLat || 17.4018,
        pickupLng: reqData.pickupLng || 78.5602,
        dropLat: reqData.dropLat || 17.7265,
        dropLng: reqData.dropLng || 79.1554,
        vehicleType: vehicleType,
        seatsBooked: seatsBooked,
        seats_booked: seatsBooked,
        seats: seatsBooked,
        createdAt: new Date().toISOString()
      };

      const vehTypeStr = vehicleType === 'car' ? 'car' : (vehicleType === 'auto' ? 'auto' : 'bike');
      const vehNameStr = vehicleType === 'car' ? `Car (${seatsBooked} ${seatsBooked === 1 ? 'Seat' : 'Seats'})` : (vehicleType === 'auto' ? `Auto (${seatsBooked} ${seatsBooked === 1 ? 'Seat' : 'Seats'})` : 'Bike Pillion');

      const dbRow = {
        driver_name: `${notesPayload.riderName} (Rider Request)`,
        driver_role: 'Commuter',
        avatar: notesPayload.riderAvatar,
        vehicle_type: vehTypeStr,
        vehicle_name: vehNameStr,
        vehicle_number: requestId,
        pickup: reqData.pickup,
        drop_location: reqData.drop,
        departure_time: 'Immediate',
        seats_available: seatsBooked,
        seats_booked: seatsBooked,
        per_seat_price: fare,
        payment_preference: 'upi',
        verified: true,
        status: 'active',
        notes: JSON.stringify(notesPayload)
      };

      console.log('🚀 [ROUTEMATE RIDER] Writing to Supabase rides:', requestId);
      let resp = await supabaseRest('rides', {
        method: 'POST',
        body: dbRow,
        prefer: 'return=representation'
      });

      // Schema Compatibility & Constraint Fallback:
      // If remote Supabase instance schema cache does not have `seats_booked` column or rejects `auto` vehicle_type,
      // fallback cleanly to universal schema columns while preserving full data in `notesPayload` and `seats_available`
      if (!resp.ok) {
        console.warn('⚠️ [ROUTEMATE RIDER] Primary rides insert encountered schema discrepancy:', resp.error);
        const fallbackRow = { ...dbRow };
        delete fallbackRow.seats_booked;
        if (fallbackRow.vehicle_type === 'auto') {
          fallbackRow.vehicle_type = 'car';
        }
        resp = await supabaseRest('rides', {
          method: 'POST',
          body: fallbackRow,
          prefer: 'return=representation'
        });
        if (resp.ok) {
          console.log('✅ [ROUTEMATE RIDER] Fallback schema insert succeeded:', requestId);
        }
      }

      const activeRide = {
        id: requestId,
        ...notesPayload,
        dbId: resp.data?.[0]?.id || requestId
      };

      // Broadcast immediately across Supabase Realtime WebSockets to all active drivers
      const client = getSupabase();
      if (client) {
        try {
          const radarChannel = client.channel('routemate-radar-feed');
          const bcPayload = {
            type: 'broadcast',
            event: 'new_ride_broadcast',
            payload: {
              row: resp.data?.[0] || dbRow,
              ride: activeRide
            }
          };
          if (typeof radarChannel.httpSend === 'function') {
            radarChannel.httpSend('new_ride_broadcast', bcPayload.payload).catch(() => {});
          } else {
            radarChannel.subscribe((status) => {
              if (status === 'SUBSCRIBED') {
                radarChannel.send(bcPayload).catch(() => {});
              }
            });
          }
          console.log('⚡ [REALTIME BROADCAST SENT]:', requestId);
        } catch (bcErr) {
          console.warn('Realtime broadcast dispatch notice:', bcErr.message);
        }
      }

      // Non-blocking FCM Push Notification to matching approved drivers + matching scheduled drivers
      try {
        notifications.invokePushNotification({
          event_type: 'new_ride_request',
          rider_id: notesPayload.riderId,
          rider_email: notesPayload.riderEmail,
          vehicle_type: vehicleType,
          dedup_key: `ride_req_${requestId}`,
          title: `New ${vehTypeStr.toUpperCase()} Ride Request • ₹${fare}`,
          body: `${notesPayload.riderName}: ${reqData.pickup} → ${reqData.drop} (${dist} km)`,
          type: 'ride_request',
          action_route: 'drive',
          data: {
            ride_id: requestId,
            pickup: reqData.pickup,
            drop: reqData.drop,
            fare: String(fare),
            distance: String(dist),
            vehicle_type: vehTypeStr,
            rider_id: notesPayload.riderId,
            rider_email: notesPayload.riderEmail
          }
        });

        // Also notify any driver with a published scheduled ride matching this route/vehicle (deduplicated)
        scheduledRides.getScheduledRides({}).then((schedList) => {
          if (!Array.isArray(schedList)) return;
          const pNorm = String(reqData.pickup || '').toLowerCase();
          const dNorm = String(reqData.drop || '').toLowerCase();
          const seenDrivers = new Set();
          schedList.forEach((sr) => {
            if (!sr || !sr.driver_id || String(sr.driver_id) === String(notesPayload.riderId)) return;
            if (seenDrivers.has(String(sr.driver_id))) return;
            if (vehTypeStr && sr.vehicle_type && String(sr.vehicle_type).toLowerCase() !== vehTypeStr) return;
            const srP = String(sr.pickup || '').toLowerCase();
            const srD = String(sr.drop_location || sr.drop || '').toLowerCase();
            const pToken = pNorm.split(/[\s,]+/)[0];
            const dToken = dNorm.split(/[\s,]+/)[0];
            const routeMatch = (pToken && srP.includes(pToken) && dToken && srD.includes(dToken)) ||
              (srP.split(/[\s,]+/)[0] && pNorm.includes(srP.split(/[\s,]+/)[0]) && srD.split(/[\s,]+/)[0] && dNorm.includes(srD.split(/[\s,]+/)[0]));
            if (!routeMatch) return;
            seenDrivers.add(String(sr.driver_id));
            notifications.invokePushNotification({
              user_id: String(sr.driver_id),
              title: 'Matching Commuter on Your Route!',
              body: `${notesPayload.riderName} is looking for a ${vehTypeStr} ride: ${reqData.pickup} → ${reqData.drop}.`,
              type: 'ride_match',
              action_route: 'drive',
              recipient_role: 'driver',
              dedup_key: `match_sched_${sr.id}_req_${requestId}`,
              data: { ride_id: requestId, scheduled_ride_id: sr.id }
            });
          });
        }).catch(() => {});
      } catch (_) {}

      return {
        success: resp.ok || Boolean(resp.data?.[0]?.id),
        request: activeRide,
        error: resp.ok ? null : resp.error
      };
    },

    /**
     * RIDER: Start Realtime + Polling listener for driver acceptance, start, and completion
     */
    startRiderPolling(requestId, onStatusChange) {
      this.stopRiderPolling();
      console.log('📡 [ROUTEMATE RIDER] Subscribing to ride lifecycle updates:', requestId);

      let lastReportedStatus = null;
      let lastDriverData = null;

      const handleStatusPayload = (statusData) => {
        if (!statusData || !statusData.status) return;

        if (statusData.driver) lastDriverData = statusData.driver;
        if (!statusData.driver && lastDriverData) statusData.driver = lastDriverData;

        const isFinished = statusData.status === 'ride_completed' || statusData.status === 'completed';

        if (isFinished) {
          this.stopRiderPolling();
        } else if (statusData.status === lastReportedStatus) {
          return;
        }

        lastReportedStatus = statusData.status;
        console.log(`⚡ [ROUTEMATE RIDER] Status transition -> ${statusData.status}`);

        if (typeof onStatusChange === 'function') {
          onStatusChange(statusData);
        }
      };

      const client = getSupabase();
      if (client) {
        try {
          this._riderChannel = client
            .channel(`rider-ride-${requestId}`)
            .on(
              'postgres_changes',
              {
                event: 'UPDATE',
                schema: 'public',
                table: 'rides',
                filter: `vehicle_number=eq.${requestId}`
              },
              (payload) => {
                if (payload.new) {
                  let notes = {};
                  try { notes = JSON.parse(payload.new.notes || '{}'); } catch(e){}
                  const currentStatus = notes.status || (payload.new.status === 'completed' ? 'ride_completed' : 'driver_accepted');
                  if (Array.isArray(notes.chatMessages) && typeof window.syncRideChatMessages === 'function') {
                    window.syncRideChatMessages(requestId, notes.chatMessages);
                  }
                  handleStatusPayload({
                    status: currentStatus,
                    driver: notes.driver,
                    pin: notes.pin,
                    fare: payload.new.per_seat_price || notes.fare,
                    pickup: payload.new.pickup,
                    drop: payload.new.drop_location,
                    vehicleType: payload.new.vehicle_type || notes.vehicleType || 'bike'
                  });
                }
              }
            )
            .on(
              'broadcast',
              { event: 'driver_accepted' },
              (msg) => {
                if (msg.payload) handleStatusPayload(msg.payload);
              }
            )
            .on(
              'broadcast',
              { event: 'ride_started' },
              (msg) => {
                if (msg.payload) handleStatusPayload(msg.payload);
              }
            )
            .on(
              'broadcast',
              { event: 'ride_completed' },
              (msg) => {
                if (msg.payload) handleStatusPayload(msg.payload);
              }
            )
            .on(
              'broadcast',
              { event: 'driver_gps_update' },
              (msg) => {
                if (msg.payload && typeof window.handleLiveDriverGpsUpdate === 'function') {
                  window.handleLiveDriverGpsUpdate(msg.payload);
                }
              }
            )
            .on(
              'broadcast',
              { event: 'ride_chat_message' },
              (msg) => {
                if (msg.payload && typeof window.handleIncomingRideChatMessage === 'function') {
                  window.handleIncomingRideChatMessage(msg.payload);
                }
              }
            )
            .subscribe();
        } catch(e) {
          console.warn('Realtime rider channel error:', e);
        }
      }

      this._riderTimer = setInterval(async () => {
        try {
          const resp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
          if (resp.ok && Array.isArray(resp.data) && resp.data.length > 0) {
            const row = resp.data[0];
            let notes = {};
            try { notes = JSON.parse(row.notes || '{}'); } catch (e) {}

            const status = notes.status || (row.status === 'completed' ? 'ride_completed' : 'searching');
            if (Array.isArray(notes.chatMessages) && typeof window.syncRideChatMessages === 'function') {
              window.syncRideChatMessages(requestId, notes.chatMessages);
            }
            if (status === 'driver_accepted' || status === 'ride_started' || status === 'ride_completed' || row.status === 'completed') {
              handleStatusPayload({
                status: status === 'completed' ? 'ride_completed' : status,
                driver: notes.driver,
                pin: notes.pin,
                fare: row.per_seat_price || notes.fare,
                pickup: row.pickup,
                drop: row.drop_location,
                vehicleType: row.vehicle_type || notes.vehicleType || 'bike'
              });
            }
          }
        } catch (e) {
          console.warn('Rider poll notice:', e);
        }
      }, 1200);
    },

    stopRiderPolling() {
      if (this._riderTimer) {
        clearInterval(this._riderTimer);
        this._riderTimer = null;
      }
      const client = getSupabase();
      if (this._riderChannel && client) {
        client.removeChannel(this._riderChannel);
        this._riderChannel = null;
      }
    },

    /**
     * DRIVER: Realtime Channel + 1-second radar polling loop with Geo-Radius Proximity Filtering
     */
    startDriverPolling(currentUser, onRidesUpdated, options = {}) {
      this.stopDriverPolling();
      console.log('📡 [ROUTEMATE DRIVER] Starting Realtime + Radar Polling for user:', currentUser?.name);

      let activeSearchingRides = [];
      const maxRadiusKm = Number(options?.maxRadiusKm || 150);

      const getDriverLocation = () => {
        if (typeof options?.getDriverGPS === 'function') {
          return options.getDriverGPS();
        }
        if (options?.driverGPS) return options.driverGPS;
        if (currentUser?.gps) return currentUser.gps;
        if (typeof window !== 'undefined' && window._driverLiveGPS) return window._driverLiveGPS;
        return null;
      };

      const triggerUpdate = () => {
        if (typeof onRidesUpdated === 'function') {
          onRidesUpdated([...activeSearchingRides]);
        }
      };

      const notifyDriverArrival = (ride) => {
        const rideId = typeof ride === 'string' ? ride : ride?.id;
        if (!rideId || this._lastAlertRideId === rideId) return;
        this._lastAlertRideId = rideId;

        if (typeof window.playNotificationSound === 'function') {
          window.playNotificationSound();
        }
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          try { navigator.vibrate([300, 120, 300, 120, 400]); } catch (e) {}
        }
        if (typeof ride === 'object' && typeof window.showDriverIncomingRidePopup === 'function') {
          window.showDriverIncomingRidePopup(ride);
        }

        // System / background local notification (Android heads-up + Web Notification fallback)
        if (typeof ride === 'object') {
          const vehLabel = String(ride.vehicleType || 'bike').toUpperCase();
          const title = `🔔 New ${vehLabel} Ride Request (₹${ride.fare})`;
          const body = `${ride.pickup || 'Pickup'} ➔ ${ride.drop || 'Destination'} (${ride.distance || '--'} km)`;
          try {
            const nativePlugin = getNativeAuthPlugin();
            if (nativePlugin && typeof nativePlugin.showIncomingRideNotification === 'function') {
              nativePlugin.showIncomingRideNotification({ title, body, rideId: String(rideId) }).catch(() => {});
            } else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
              new Notification(title, { body, tag: `ride_${rideId}` });
            }
          } catch (e) {}
          if (typeof window.pushUserNotification === 'function') {
            window.pushUserNotification({
              id: `notif_incoming_${rideId}`,
              type: 'ride',
              title,
              message: body,
              timestamp: new Date().toISOString(),
              icon: 'radio',
              iconBg: 'bg-emerald-100 text-emerald-800',
              action: { label: 'View Ride', tab: 'drive' }
            });
          }
        }
      };

      const processIncomingRow = (row) => {
        if (!row) return;
        if (isSelfBookedRide(row, currentUser)) return;

        let notes = {};
        try { notes = typeof row.notes === 'string' ? JSON.parse(row.notes || '{}') : (row.notes || {}); } catch (e) {}

        // Guard against clock skew between rider and driver devices; expire cleanly after 120s
        const createdMs = new Date(row.created_at || notes.createdAt || Date.now()).getTime();
        const ageMs = Math.max(0, Date.now() - createdMs);
        const isExpired = ageMs > 120000;

        const isCompleted = isExpired || row.status === 'completed' || row.status === 'cancelled' ||
                            notes.status === 'driver_accepted' || notes.status === 'ride_started' ||
                            notes.status === 'ride_completed' || notes.status === 'cancelled' || notes.status === 'expired';
        if (isCompleted) {
          removeRideById(row.vehicle_number || notes.id || row.id);
          return;
        }

        const normalized = normalizeRideData(row);
        if (!normalized) return;

        // Strict Vehicle Mode Filter (case-insensitive normalization: 'Bike' === 'bike')
        const driverActiveType = String(options?.activeVehicleType || currentUser?.activeVehicleType || '').trim().toLowerCase();
        const reqVehicleType = String(normalized.vehicleType || 'bike').trim().toLowerCase();
        if (driverActiveType && reqVehicleType !== driverActiveType) {
          removeRideById(normalized.id);
          return;
        }

        // Remaining Seat Capacity Check (Multi-seat Pooling for Car & Auto):
        const maxAvailableSeats = Number(options?.remainingSeats !== undefined ? options.remainingSeats : 99);
        if (normalized.seatsBooked > maxAvailableSeats) {
          removeRideById(normalized.id);
          return;
        }

        // Corridor-Wide Geo Proximity (150km default) with distance badge
        const driverLoc = getDriverLocation();
        if (driverLoc && driverLoc.lat && driverLoc.lng && normalized.pickupLat && normalized.pickupLng) {
          const distKm = calculateProximityKm(driverLoc.lat, driverLoc.lng, normalized.pickupLat, normalized.pickupLng);
          normalized.proximityKm = distKm;
          if (distKm !== null && distKm > maxRadiusKm) {
            console.log(`📍 [PROXIMITY RADAR FILTER] Ride ${normalized.id} pickup is ${distKm} km away (> ${maxRadiusKm} km limit), filtered out.`);
            removeRideById(normalized.id);
            return;
          }
        }

        const existsIdx = activeSearchingRides.findIndex(r => r.id === normalized.id || (r.dbId && r.dbId === normalized.dbId));
        if (existsIdx === -1) {
          activeSearchingRides.unshift(normalized);
          triggerUpdate();
          notifyDriverArrival(normalized);
          console.log('⚡ [INSTANT CARD ADDED TO DRIVER FEED]:', normalized.id);
        } else {
          activeSearchingRides[existsIdx] = normalized;
          triggerUpdate();
        }
      };

      const removeRideById = (rideId) => {
        if (!rideId) return;
        const initialLen = activeSearchingRides.length;
        activeSearchingRides = activeSearchingRides.filter(r => r.id !== rideId && r.dbId !== rideId);
        if (activeSearchingRides.length !== initialLen) {
          triggerUpdate();
          console.log('⚡ [RIDE REMOVED FROM DRIVER FEED]:', rideId);
        }
      };

      const fetchRides = async () => {
        try {
          // Query active searching requests created within the last 3 minutes (avoids device clock-skew misses)
          const recentCutoff = new Date(Date.now() - 180000).toISOString();
          const resp = await supabaseRest(`rides?select=*&status=neq.cancelled&status=neq.completed&created_at=gte.${recentCutoff}&order=created_at.desc&limit=20`);

          if (!resp.ok || !Array.isArray(resp.data)) return;

          const now = Date.now();
          const freshRides = [];
          const driverLoc = getDriverLocation();

          for (const row of resp.data) {
            if (!row) continue;
            let notes = {};
            try { notes = JSON.parse(row.notes || '{}'); } catch (e) {}

            // Exclude if expired (older than 120s, clock-skew safe)
            const createdMs = new Date(row.created_at || notes.createdAt || 0).getTime();
            const ageMs = Math.max(0, now - createdMs);
            if (ageMs > 120000) continue;

            const isCompleted = row.status === 'completed' || row.status === 'cancelled' ||
                                notes.status === 'driver_accepted' || notes.status === 'ride_started' ||
                                notes.status === 'ride_completed' || notes.status === 'cancelled' || notes.status === 'expired';
            if (isCompleted) continue;

            // Strict Session Isolation: Exclude own rides
            if (isSelfBookedRide(row, currentUser)) {
              continue;
            }

            const normalized = normalizeRideData(row);
            if (!normalized) continue;

            // Strict Vehicle Mode Filter (case-insensitive normalization)
            const driverActiveType = String(options?.activeVehicleType || currentUser?.activeVehicleType || '').trim().toLowerCase();
            const reqVehicleType = String(normalized.vehicleType || 'bike').trim().toLowerCase();
            if (driverActiveType && reqVehicleType !== driverActiveType) {
              continue;
            }

            // Remaining Seat Capacity Check (Multi-seat Pooling for Car & Auto):
            const maxAvailableSeats = Number(options?.remainingSeats !== undefined ? options.remainingSeats : 99);
            if (normalized.seatsBooked > maxAvailableSeats) {
              continue;
            }

            // Corridor-Wide Geo Proximity (150km default) with distance badge
            if (driverLoc && driverLoc.lat && driverLoc.lng && normalized.pickupLat && normalized.pickupLng) {
              const distKm = calculateProximityKm(driverLoc.lat, driverLoc.lng, normalized.pickupLat, normalized.pickupLng);
              normalized.proximityKm = distKm;
              if (distKm !== null && distKm > maxRadiusKm) {
                continue;
              }
            }

            freshRides.push(normalized);
          }

          activeSearchingRides = freshRides;
          triggerUpdate();

          if (activeSearchingRides.length > 0) {
            notifyDriverArrival(activeSearchingRides[0]);
          }
        } catch (err) {
          console.warn('Driver poll error:', err);
        }
      };

      // Set up Instant Supabase Realtime Channel (Postgres Changes + WebSockets Broadcast)
      const client = getSupabase();
      if (client) {
        try {
          this._realtimeChannel = client
            .channel('routemate-radar-feed')
            .on(
              'postgres_changes',
              { event: 'INSERT', schema: 'public', table: 'rides' },
              (payload) => {
                console.log('⚡ [REALTIME POSTGRES INSERT DETECTED]:', payload.new?.vehicle_number || payload.new?.id);
                processIncomingRow(payload.new);
              }
            )
            .on(
              'postgres_changes',
              { event: 'UPDATE', schema: 'public', table: 'rides' },
              (payload) => {
                console.log('⚡ [REALTIME POSTGRES UPDATE DETECTED]:', payload.new?.vehicle_number || payload.new?.id);
                processIncomingRow(payload.new);
              }
            )
            .on(
              'broadcast',
              { event: 'new_ride_broadcast' },
              (msg) => {
                console.log('⚡ [INSTANT WEBSOCKET BROADCAST DETECTED]:', msg.payload?.ride?.id);
                if (msg.payload?.row) {
                  processIncomingRow(msg.payload.row);
                }
              }
            )
            .on(
              'broadcast',
              { event: 'cancel_ride_broadcast' },
              (msg) => {
                console.log('⚡ [INSTANT WEBSOCKET CANCEL DETECTED]:', msg.payload?.id);
                if (msg.payload?.id) {
                  removeRideById(msg.payload.id);
                }
              }
            )
            .subscribe((status) => {
              console.log('📡 [DRIVER REALTIME RADAR CHANNEL STATUS]:', status);
            });
        } catch (e) {
          console.warn('Realtime channel error:', e);
        }
      }

      fetchRides();
      this._driverTimer = setInterval(fetchRides, 1200);
    },

    stopDriverPolling() {
      if (this._driverTimer) {
        clearInterval(this._driverTimer);
        this._driverTimer = null;
      }
      const client = getSupabase();
      if (this._realtimeChannel && client) {
        client.removeChannel(this._realtimeChannel);
        this._realtimeChannel = null;
      }
    },

    /**
     * DRIVER: Accept a ride request atomically with race-condition prevention & state lock resolution
     */
    async acceptRequest(requestId, driverUser, optionalDbId) {
      console.log('⚡ [ROUTEMATE DRIVER] Accepting ride:', requestId, 'dbId:', optionalDbId);
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      // Check client-passed driver KYC & vehicle approval metadata (authoritative server check also runs on backend)
      const drvKycStatus = String(driverUser?.kyc_status || '').toLowerCase();
      if (drvKycStatus && drvKycStatus !== 'approved') {
        return {
          success: false,
          kycBlocked: true,
          message: 'Your Driver KYC must be approved by Admin before accepting rides.'
        };
      }

      // Dynamically resolve driver's registered UPI ID from driver profile
      let resolvedUpiId = driverUser.upi_id || driverUser.upiId || driverUser.upi?.id || '';
      let resolvedUpiQr = driverUser.upi_qr || driverUser.upiQr || driverUser.upi?.qr || '';

      if (!resolvedUpiId && driverUser.phone) {
        const cleanP = String(driverUser.phone).replace(/\D/g, '').slice(-10);
        if (cleanP.length === 10) resolvedUpiId = `${cleanP}@upi`;
      }

      const driverPayload = {
        id: driverUser.id,
        name: driverUser.name,
        phone: driverUser.phone,
        email: driverUser.email,
        avatar: (driverUser.avatar_url && !driverUser.avatar_url.includes('unsplash')) ? driverUser.avatar_url : (driverUser.avatar && !driverUser.avatar.includes('unsplash') ? driverUser.avatar : getSvgInitialsAvatar(driverUser.name || 'Driver', '#10B981')),
        vehicleName: driverUser.vehicleName || driverUser.vehicle_name || 'Verified Commuter Vehicle',
        vehicleNumber: driverUser.vehicleNumber || driverUser.vehicle_number || 'TG 08 AB 1234',
        vehicleType: driverUser.vehicleType || driverUser.vehicle_type || 'bike',
        upiId: resolvedUpiId,
        upi_id: resolvedUpiId,
        upiQr: resolvedUpiQr,
        upi_qr: resolvedUpiQr,
        rating: (driverUser.rating !== undefined && driverUser.rating !== null) ? Number(driverUser.rating) : 5.0
      };

      // 1. Fetch existing row by optionalDbId (UUID), vehicle_number, ID, or notes.id
      let existingNotes = {};
      let existingRow = null;
      try {
        if (optionalDbId && isUUID(optionalDbId)) {
          const fetchDb = await supabaseRest(`rides?id=eq.${encodeURIComponent(optionalDbId)}&select=*&limit=1`);
          if (fetchDb.ok && Array.isArray(fetchDb.data) && fetchDb.data[0]) {
            existingRow = fetchDb.data[0];
          }
        }

        if (!existingRow && isUUID(requestId)) {
          const fetchUuid = await supabaseRest(`rides?id=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
          if (fetchUuid.ok && Array.isArray(fetchUuid.data) && fetchUuid.data[0]) {
            existingRow = fetchUuid.data[0];
          }
        }

        if (!existingRow) {
          const fetchVeh = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
          if (fetchVeh.ok && Array.isArray(fetchVeh.data) && fetchVeh.data[0]) {
            existingRow = fetchVeh.data[0];
          }
        }

        if (!existingRow) {
          const fetchNotes = await supabaseRest(`rides?notes=ilike.*${encodeURIComponent(requestId)}*&select=*&limit=1`);
          if (fetchNotes.ok && Array.isArray(fetchNotes.data) && fetchNotes.data[0]) {
            existingRow = fetchNotes.data[0];
          }
        }

        if (existingRow) {
          if (typeof existingRow.notes === 'string') {
            try { existingNotes = JSON.parse(existingRow.notes || '{}'); } catch (e) {}
          } else if (existingRow.notes && typeof existingRow.notes === 'object') {
            existingNotes = existingRow.notes;
          }
        }
      } catch (e) {
        console.warn('Error fetching ride before acceptance:', e);
      }

      if (!existingRow) {
        // Fallback: Query backend serverless endpoint
        try {
          const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : 'https://www.routemate.pro';
          const apiRes = await fetch(`${apiBase}/api/driver-kyc`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'accept_ride',
              requestId,
              dbId: optionalDbId,
              driver: driverPayload
            })
          });
          const apiData = await apiRes.json().catch(() => ({}));
          if (apiRes.status === 403 || apiData.kycBlocked) {
            return {
              success: false,
              kycBlocked: true,
              message: apiData.error || apiData.message || 'Driver KYC and selected vehicle must both be approved by Admin before accepting rides.'
            };
          }
          if (apiData.success && apiData.row) {
            existingRow = apiData.row;
            return {
              success: true,
              ride: {
                ...normalizeRideData(existingRow),
                status: 'driver_accepted',
                driver: driverPayload
              }
            };
          }
        } catch (_) {}

        return { success: false, notFound: true, message: 'Ride request not found or has already expired.' };
      }

      // 2. Check current status & assignment
      const currentStatus = String(existingRow.status || existingNotes.status || '').toLowerCase();
      const assignedDriverId = existingRow.driver_id || existingNotes.driverId || existingNotes.driver?.id;
      const assignedDriverEmail = existingNotes.driverEmail || existingNotes.driver?.email;

      // Idempotency: If this driver ALREADY accepted it, treat as success!
      if (assignedDriverId && (assignedDriverId === driverUser.id || (driverUser.email && assignedDriverEmail === driverUser.email))) {
        console.log('✅ Driver already assigned to this ride, returning success.');
        return { success: true, alreadyAccepted: true, ride: normalizeRideData(existingRow) };
      }

      // If already accepted by someone else:
      if ((currentStatus === 'accepted' || existingNotes.status === 'driver_accepted' || existingNotes.status === 'ride_started') && assignedDriverId && assignedDriverId !== driverUser.id) {
        return { success: false, alreadyTaken: true, message: 'This ride has already been accepted by another driver.' };
      }

      if (currentStatus === 'cancelled' || existingNotes.status === 'cancelled') {
        return { success: false, cancelled: true, message: 'This ride was cancelled by the commuter.' };
      }

      // Check expiry with 90s grace window (allowing in-flight accepts without false timeout rejection)
      const createdMs = new Date(existingRow.created_at || existingNotes.createdAt || 0).getTime();
      const ageSec = Math.floor((Date.now() - createdMs) / 1000);
      if (ageSec > 90 && (existingNotes.status === 'expired' || currentStatus === 'expired')) {
        return { success: false, expired: true, message: 'This ride request has expired.' };
      }

      // Strict Vehicle Mode Compatibility Check (Bike cannot accept Car/Auto; Car/Auto cannot accept mismatched vehicles)
      const reqVehicleType = String(existingNotes.vehicleType || existingRow.vehicle_type || 'bike').toLowerCase();
      const driverVehicleType = String(driverPayload.vehicleType || driverPayload.vehicle_type || 'bike').toLowerCase();
      if (reqVehicleType && driverVehicleType && reqVehicleType !== driverVehicleType) {
        return {
          success: false,
          vehicleMismatch: true,
          message: `Vehicle mismatch: This ride requires a ${reqVehicleType}, but your active driving vehicle is ${driverVehicleType}.`
        };
      }

      const mergedNotes = {
        ...existingNotes,
        isRequest: true,
        status: 'driver_accepted',
        driverId: driverUser.id,
        driverName: driverUser.name,
        driverPhone: driverUser.phone,
        driverEmail: driverUser.email,
        driver: driverPayload,
        acceptedAt: new Date().toISOString()
      };

      // 3. ATOMIC UPDATE in Supabase
      const patchBody = {
        status: 'accepted',
        driver_name: driverUser.name || 'Verified Driver',
        driver_role: 'Driver',
        notes: JSON.stringify(mergedNotes)
      };
      if (isUUID(driverUser.id)) {
        patchBody.driver_id = driverUser.id;
      }

      let patchSuccess = false;
      let finalRow = existingRow;

      // Attempt 1: Call Atomic RPC Function (if installed in Supabase SQL editor)
      if (isUUID(existingRow.id)) {
        try {
          const rpcRes = await supabaseRest('rpc/accept_ride_request', {
            method: 'POST',
            body: {
              p_ride_id: existingRow.id,
              p_driver_id: isUUID(driverUser.id) ? driverUser.id : null,
              p_driver_name: driverUser.name || 'Verified Driver',
              p_driver_phone: driverUser.phone || '',
              p_driver_email: driverUser.email || '',
              p_driver_avatar: driverPayload.avatar || '',
              p_vehicle_number: driverPayload.vehicleNumber || 'TG 08 AB 1234',
              p_vehicle_type: driverPayload.vehicleType || 'bike',
              p_upi_id: resolvedUpiId,
              p_upi_qr: resolvedUpiQr
            }
          });
          if (rpcRes.ok && rpcRes.data) {
            if (rpcRes.data.alreadyAccepted) {
              return { success: true, alreadyAccepted: true, ride: normalizeRideData(existingRow) };
            }
            if (rpcRes.data.alreadyTaken) {
              return { success: false, alreadyTaken: true, message: rpcRes.data.message };
            }
            if (rpcRes.data.cancelled) {
              return { success: false, cancelled: true, message: rpcRes.data.message };
            }
            if (rpcRes.data.kycBlocked) {
              return { success: false, kycBlocked: true, message: rpcRes.data.message };
            }
            if (rpcRes.data.success) {
              patchSuccess = true;
              finalRow = { ...existingRow, ...patchBody, notes: mergedNotes };
              console.log('✅ [ATOMIC RPC SUCCESS] Ride accepted via public.accept_ride_request');
            }
          }
        } catch (rpcErr) {
          console.warn('RPC accept notice:', rpcErr.message);
        }
      }

      // Attempt 2: Direct REST PATCH with check-constraint safety
      if (!patchSuccess) {
        const patchResp = await supabaseRest(`rides?id=eq.${encodeURIComponent(existingRow.id)}`, {
          method: 'PATCH',
          prefer: 'return=representation',
          body: patchBody
        });

        if (patchResp.ok) {
          patchSuccess = true;
          if (Array.isArray(patchResp.data) && patchResp.data[0]) {
            finalRow = patchResp.data[0];
          } else {
            finalRow = { ...existingRow, ...patchBody, notes: mergedNotes };
          }
        } else if (patchResp.data?.code === '23514' || String(patchResp.data?.message || '').includes('check constraint')) {
          // If check constraint restricts status: 'accepted', safely update with status: 'active' and notes.status: 'driver_accepted'
          console.log('⚠️ Status check constraint hit on client, updating with status: active and notes.status: driver_accepted');
          patchBody.status = 'active';
          const retryPatch = await supabaseRest(`rides?id=eq.${encodeURIComponent(existingRow.id)}`, {
            method: 'PATCH',
            prefer: 'return=representation',
            body: patchBody
          });
          if (retryPatch.ok) {
            patchSuccess = true;
            finalRow = (Array.isArray(retryPatch.data) && retryPatch.data[0]) ? retryPatch.data[0] : { ...existingRow, ...patchBody, notes: mergedNotes };
          }
        }
      }

      // Attempt 3: Fallback using backend serverless API
      if (!patchSuccess) {
        try {
          const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : 'https://www.routemate.pro';
          const apiRes = await fetch(`${apiBase}/api/driver-kyc`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'accept_ride',
              requestId,
              dbId: existingRow.id,
              driver: driverPayload
            })
          });
          const apiData = await apiRes.json().catch(() => ({}));
          if (apiRes.status === 403 || apiData.kycBlocked) {
            return {
              success: false,
              kycBlocked: true,
              message: apiData.error || apiData.message || 'Driver KYC and selected vehicle must both be approved by Admin before accepting rides.'
            };
          }
          if (apiData.success) {
            patchSuccess = true;
            finalRow = apiData.row || { ...existingRow, ...patchBody, notes: mergedNotes };
          }
        } catch (apiErr) {
          console.warn('API fallback error:', apiErr);
        }
      }

      if (!patchSuccess) {
        return { success: false, message: 'Failed to update ride status in database. Please check your network and try again.' };
      }

      // 4. Broadcast acceptance to Rider and Radar channels via WebSockets
      const client = getSupabase();
      if (client) {
        try {
          const directChannels = [
            `rider-ride-${requestId}`,
            `rider-ride-${existingRow.vehicle_number}`,
            `rider-ride-${existingRow.id}`
          ];
          directChannels.forEach(chName => {
            try {
              const ch = client.channel(chName);
              ch.send({
                type: 'broadcast',
                event: 'driver_accepted',
                payload: {
                  status: 'driver_accepted',
                  requestId: existingRow.vehicle_number || requestId,
                  driver: driverPayload,
                  ...mergedNotes
                }
              });
            } catch (_) {}
          });

          // Broadcast removal to all other drivers' radars
          const radarChannel = client.channel('routemate-radar-feed');
          radarChannel.send({
            type: 'broadcast',
            event: 'cancel_ride_broadcast',
            payload: { id: requestId, vehicleNumber: existingRow.vehicle_number, takenBy: driverUser.id }
          });
        } catch (e) {}
      }

      // Non-blocking FCM + Bell Push Notification to Rider
      try {
        notifications.invokePushNotification({
          user_id: existingNotes.riderId || existingRow?.driver_id || '',
          user_email: existingNotes.riderEmail || '',
          title: 'Ride Accepted! Driver On The Way',
          body: `${driverPayload.name} (${driverPayload.vehicleNumber}) accepted your ride from ${existingNotes.pickup || existingRow?.pickup || 'Pickup'} to ${existingNotes.drop || existingRow?.drop_location || 'Drop'}.`,
          type: 'ride_accepted',
          action_route: 'book',
          recipient_role: 'commuter',
          data: {
            ride_id: requestId,
            driver_id: driverPayload.id,
            driver_name: driverPayload.name,
            vehicle_number: driverPayload.vehicleNumber
          }
        });
      } catch (_) {}

      return {
        success: true,
        ride: {
          ...normalizeRideData(finalRow),
          status: 'driver_accepted',
          driver: driverPayload
        }
      };
    },

    /**
     * Clean 60-Second Request Expiry in Backend & Radar
     */
    async expireRequest(requestId) {
      console.log('⏱️ [ROUTEMATE] Cleanly expiring ride request (60s timeout):', requestId);
      if (!requestId) return { success: false };
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      // 1. Broadcast expiry across realtime channels
      const client = getSupabase();
      if (client) {
        try {
          const radarChannel = client.channel('routemate-radar-feed');
          radarChannel.send({
            type: 'broadcast',
            event: 'cancel_ride_broadcast',
            payload: { id: requestId, expired: true }
          });

          const riderChannel = client.channel(`rider-ride-${requestId}`);
          riderChannel.send({
            type: 'broadcast',
            event: 'ride_expired',
            payload: { requestId, status: 'expired' }
          });
        } catch (e) {}
      }

      // 2. Mark as expired/cancelled in Supabase rides table & inspect rider info safely
      let expiredNotes = {};
      try {
        const filter = isUUID(requestId)
          ? `or=(id.eq.${encodeURIComponent(requestId)},vehicle_number.eq.${encodeURIComponent(requestId)})`
          : `vehicle_number=eq.${encodeURIComponent(requestId)}`;

        const existingRes = await supabaseRest(`rides?${filter}&select=notes&limit=1`);
        const rawNotes = existingRes?.data?.[0]?.notes;
        if (rawNotes) {
          expiredNotes = typeof rawNotes === 'string' ? JSON.parse(rawNotes || '{}') : rawNotes;
        }

        await supabaseRest(`rides?${filter}`, {
          method: 'PATCH',
          body: {
            status: 'cancelled',
            notes: JSON.stringify({ isRequest: true, status: 'expired', expiredAt: new Date().toISOString() })
          }
        });
      } catch (e) {}

      try {
        if (expiredNotes.riderId || expiredNotes.riderEmail) {
          notifications.invokePushNotification({
            user_id: expiredNotes.riderId || '',
            user_email: expiredNotes.riderEmail || '',
            title: 'No Drivers Available Right Now',
            body: `Your ride request (${expiredNotes.pickup || 'Pickup'} → ${expiredNotes.drop || 'Drop'}) timed out. Tap to retry.`,
            type: 'ride_cancelled',
            action_route: 'book',
            recipient_role: 'commuter',
            data: { ride_id: requestId, reason: 'expired' }
          });
        }
      } catch (_) {}

      // 3. API Gateway sync
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';
      try {
        await fetch(`${apiBase}/api/driver-kyc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'expire_ride', requestId })
        });
      } catch (e) {}

      return { success: true };
    },

    async cancelRequest(requestId) {
      console.log('🚫 [ROUTEMATE RIDER] Cancelling request:', requestId);
      this.stopRiderPolling();

      // Safe read of ride metadata so any assigned driver can be notified non-blockingly
      let cancelNotes = {};
      try {
        const existingRes = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=id,notes,pickup,drop_location&limit=1`);
        const row = existingRes.ok && Array.isArray(existingRes.data) ? existingRes.data[0] : null;
        if (row?.notes) {
          cancelNotes = typeof row.notes === 'string' ? JSON.parse(row.notes || '{}') : row.notes;
        }
      } catch (_) {}

      const client = getSupabase();
      if (client) {
        try {
          const radarChannel = client.channel('routemate-radar-feed');
          radarChannel.send({
            type: 'broadcast',
            event: 'cancel_ride_broadcast',
            payload: { id: requestId }
          });
        } catch (e) {}
      }

      const patchRes = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        body: {
          status: 'cancelled',
          notes: JSON.stringify({ isRequest: true, status: 'cancelled', chatMessages: [], cancelledAt: new Date().toISOString() })
        }
      });

      try {
        const assignedDriverId = cancelNotes.driverId || cancelNotes.driver?.id || '';
        const assignedDriverEmail = cancelNotes.driverEmail || cancelNotes.driver?.email || '';
        if (assignedDriverId || assignedDriverEmail) {
          notifications.invokePushNotification({
            user_id: assignedDriverId,
            user_email: assignedDriverEmail,
            title: 'Ride Request Cancelled',
            body: `The commuter cancelled the ride (${cancelNotes.pickup || 'Pickup'} → ${cancelNotes.drop || 'Drop'}).`,
            type: 'ride_cancelled',
            action_route: 'drive',
            recipient_role: 'driver',
            data: { ride_id: requestId }
          });
        }
      } catch (_) {}

      return patchRes;
    },

    /**
     * Automated profanity & spam moderation for temporary in-ride chat
     */
    moderateChatText(rawText) {
      const cleaned = String(rawText || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 250);
      if (!cleaned) return { text: '', moderated: false };
      const badWordsRegex = /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|slut|whore|scam|fraud|idiot|stupid|kill|threat)\w*\b/gi;
      let moderated = false;
      const filtered = cleaned.replace(badWordsRegex, (m) => {
        moderated = true;
        return '*'.repeat(Math.min(m.length, 5));
      });
      return { text: filtered, moderated };
    },

    /**
     * Send a temporary in-ride chat message between Rider and Driver
     */
    async sendRideChatMessage(requestId, msgData = {}) {
      if (!requestId) return { success: false, error: 'Missing ride ID' };
      const { text: safeText, moderated } = this.moderateChatText(msgData.text);
      if (!safeText) return { success: false, error: 'Message cannot be empty.' };

      const msgObj = {
        id: msgData.id || ('chat_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
        rideId: requestId,
        senderRole: msgData.senderRole === 'driver' ? 'driver' : 'rider',
        senderId: String(msgData.senderId || ''),
        senderName: String(msgData.senderName || (msgData.senderRole === 'driver' ? 'Driver' : 'Commuter')).slice(0, 60),
        text: safeText,
        moderated,
        timestamp: msgData.timestamp || new Date().toISOString()
      };

      const client = getSupabase();
      if (client) {
        try {
          const ch = client.channel(`rider-ride-${requestId}`);
          ch.send({
            type: 'broadcast',
            event: 'ride_chat_message',
            payload: msgObj
          });
        } catch (e) {}
      }

      try {
        const fetchResp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=id,notes&limit=1`);
        if (fetchResp.ok && Array.isArray(fetchResp.data) && fetchResp.data[0]) {
          let existingNotes = {};
          const rawNotes = fetchResp.data[0].notes;
          if (typeof rawNotes === 'string') {
            try { existingNotes = JSON.parse(rawNotes || '{}'); } catch (e) {}
          } else if (rawNotes && typeof rawNotes === 'object') {
            existingNotes = rawNotes;
          }
          const prevList = Array.isArray(existingNotes.chatMessages) ? existingNotes.chatMessages : [];
          if (!prevList.some(m => m.id === msgObj.id)) {
            const nextList = [...prevList, msgObj].slice(-40);
            const mergedNotes = { ...existingNotes, chatMessages: nextList };
            await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}`, {
              method: 'PATCH',
              body: { notes: JSON.stringify(mergedNotes) }
            });
          }
        }
      } catch (e) {
        console.warn('Ride chat persistence notice:', e.message);
      }

      return { success: true, message: msgObj };
    },

    /**
     * Fetch temporary in-ride chat messages for an active ride
     */
    async fetchRideChatMessages(requestId) {
      if (!requestId) return [];
      try {
        const fetchResp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=notes&limit=1`);
        if (fetchResp.ok && Array.isArray(fetchResp.data) && fetchResp.data[0]) {
          const rawNotes = fetchResp.data[0].notes;
          const notes = typeof rawNotes === 'string' ? JSON.parse(rawNotes || '{}') : (rawNotes || {});
          return Array.isArray(notes.chatMessages) ? notes.chatMessages : [];
        }
      } catch (e) {}
      return [];
    },

    async startRide(requestId) {
      let existingNotes = {};
      try {
        const fetchResp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
        if (fetchResp.ok && Array.isArray(fetchResp.data) && fetchResp.data[0]) {
          const r = fetchResp.data[0];
          if (typeof r.notes === 'string') {
            try { existingNotes = JSON.parse(r.notes || '{}'); } catch (e) {}
          } else if (r.notes && typeof r.notes === 'object') {
            existingNotes = r.notes;
          }
        }
      } catch (e) {}

      const mergedNotes = {
        ...existingNotes,
        status: 'ride_started',
        startedAt: new Date().toISOString()
      };

      const client = getSupabase();
      if (client) {
        try {
          const riderDirect = client.channel(`rider-ride-${requestId}`);
          riderDirect.send({
            type: 'broadcast',
            event: 'ride_started',
            payload: { status: 'ride_started', requestId, ...mergedNotes }
          });
        } catch (e) {}
      }

      const patchResp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        body: { status: 'in_progress', notes: JSON.stringify(mergedNotes) }
      });

      try {
        if (existingNotes.riderId || existingNotes.riderEmail) {
          notifications.invokePushNotification({
            user_id: existingNotes.riderId || '',
            user_email: existingNotes.riderEmail || '',
            title: 'Ride Started — Have a Safe Trip!',
            body: `Your trip from ${existingNotes.pickup || 'Pickup'} to ${existingNotes.drop || 'Drop'} has started.`,
            type: 'ride_started',
            action_route: 'book',
            recipient_role: 'commuter',
            data: { ride_id: requestId }
          });
        }
      } catch (_) {}

      return patchResp;
    },

    async notifyDriverPayment(requestId, paymentInfo = {}) {
      let existingNotes = {};
      try {
        const fetchResp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
        if (fetchResp.ok && Array.isArray(fetchResp.data) && fetchResp.data[0]) {
          const r = fetchResp.data[0];
          if (typeof r.notes === 'string') {
            try { existingNotes = JSON.parse(r.notes || '{}'); } catch (e) {}
          } else if (r.notes && typeof r.notes === 'object') {
            existingNotes = r.notes;
          }
        }
      } catch (e) {}

      const mergedNotes = {
        ...existingNotes,
        isRequest: true,
        paymentSettled: true,
        paymentMethod: paymentInfo.paymentMethod || 'upi',
        settledAt: new Date().toISOString(),
        ...paymentInfo
      };

      const client = getSupabase();
      if (client) {
        try {
          const riderDirect = client.channel(`rider-ride-${requestId}`);
          riderDirect.send({
            type: 'broadcast',
            event: 'rider_payment_ready',
            payload: {
              status: 'rider_payment_ready',
              requestId,
              ...mergedNotes
            }
          });
        } catch (e) {}
      }

      // Also persist payment settlement metadata in Supabase rides table
      try {
        await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}`, {
          method: 'PATCH',
          body: {
            notes: JSON.stringify(mergedNotes)
          }
        });
      } catch (e) {}

      return { success: true };
    },

    async completeRide(requestId, completedData = {}) {
      let existingNotes = {};
      let existingRow = null;
      try {
        const fetchResp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}&select=*&limit=1`);
        if (fetchResp.ok && Array.isArray(fetchResp.data) && fetchResp.data[0]) {
          existingRow = fetchResp.data[0];
          if (typeof existingRow.notes === 'string') {
            try { existingNotes = JSON.parse(existingRow.notes || '{}'); } catch (e) {}
          } else if (existingRow.notes && typeof existingRow.notes === 'object') {
            existingNotes = existingRow.notes;
          }
        }
      } catch (e) {}

      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));
      const completedAt = new Date().toISOString();

      const mergedNotes = {
        ...existingNotes,
        isRequest: true,
        status: 'completed',
        completedAt: completedAt,
        paymentVerifiedByDriver: true,
        riderId: completedData.riderId || existingNotes.riderId || '',
        riderName: completedData.riderName || existingNotes.riderName || 'Commuter',
        riderEmail: completedData.riderEmail || existingNotes.riderEmail || '',
        riderPhone: completedData.riderPhone || existingNotes.riderPhone || '',
        driverId: completedData.driverId || existingNotes.driverId || (existingNotes.driver && existingNotes.driver.id) || '',
        driverName: completedData.driverName || existingNotes.driverName || (existingNotes.driver && existingNotes.driver.name) || 'Verified Driver',
        driverPhone: completedData.driverPhone || existingNotes.driverPhone || (existingNotes.driver && existingNotes.driver.phone) || '',
        driverEmail: completedData.driverEmail || existingNotes.driverEmail || (existingNotes.driver && existingNotes.driver.email) || '',
        driver: {
          ...(existingNotes.driver || {}),
          ...(completedData.driver || {})
        },
        pickup: completedData.pickup || existingNotes.pickup || existingRow?.pickup || 'Pickup Location',
        drop: completedData.drop || existingNotes.drop || existingRow?.drop_location || 'Drop Location',
        fare: completedData.fare !== undefined ? completedData.fare : (existingNotes.fare !== undefined ? existingNotes.fare : existingRow?.per_seat_price || 110),
        fare_amount: completedData.fare_amount !== undefined ? completedData.fare_amount : (completedData.fare !== undefined ? completedData.fare : (existingNotes.fare_amount || existingNotes.fare || existingRow?.per_seat_price || 110)),
        distance: completedData.distance !== undefined ? completedData.distance : (existingNotes.distance !== undefined ? existingNotes.distance : 0),
        vehicleType: completedData.vehicleType || existingNotes.vehicleType || existingRow?.vehicle_type || 'bike',
        paymentMethod: completedData.paymentMethod || existingNotes.paymentMethod || 'upi',
        commissionDeducted: completedData.commissionDeducted !== undefined ? completedData.commissionDeducted : existingNotes.commissionDeducted,
        commission_amount: completedData.commission_amount !== undefined ? completedData.commission_amount : (completedData.commissionDeducted !== undefined ? completedData.commissionDeducted : existingNotes.commission_amount),
        driver_payout: completedData.driver_payout !== undefined ? completedData.driver_payout : (completedData.driverPayout !== undefined ? completedData.driverPayout : existingNotes.driver_payout),
        commissionSlab: completedData.commissionSlab || existingNotes.commissionSlab || 'standard',
        vehicleNumber: completedData.vehicleNumber || existingNotes.vehicleNumber || existingRow?.vehicle_number || '',
        chatMessages: []
      };

      const patchBody = {
        status: 'completed',
        driver_name: mergedNotes.driverName,
        per_seat_price: mergedNotes.fare,
        pickup: mergedNotes.pickup,
        drop_location: mergedNotes.drop,
        notes: JSON.stringify(mergedNotes)
      };
      if (isUUID(mergedNotes.driverId)) {
        patchBody.driver_id = mergedNotes.driverId;
      }

      // Update Supabase rides table
      const resp = await supabaseRest(`rides?vehicle_number=eq.${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        body: patchBody
      });

      // Broadcast ride completion across Realtime WebSockets to Commuter
      const client = getSupabase();
      if (client) {
        try {
          const riderDirect = client.channel(`rider-ride-${requestId}`);
          riderDirect.send({
            type: 'broadcast',
            event: 'ride_completed',
            payload: {
              status: 'ride_completed',
              requestId,
              ...mergedNotes
            }
          });
        } catch (e) {}
      }

      // Non-blocking FCM Push Notification to Rider on Ride Completion
      try {
        if (mergedNotes.riderId || mergedNotes.riderEmail) {
          notifications.invokePushNotification({
            user_id: mergedNotes.riderId || '',
            user_email: mergedNotes.riderEmail || '',
            title: `Ride Completed • ₹${mergedNotes.fare}`,
            body: `Thanks for riding on Routemate (${mergedNotes.pickup} → ${mergedNotes.drop}). Tap to view trip summary & rate your driver.`,
            type: 'ride_completed',
            action_route: 'activity',
            recipient_role: 'commuter',
            data: { ride_id: requestId, fare: String(mergedNotes.fare) }
          });
        }
      } catch (_) {}

      // Automatically insert dual-user permanent activity records in Supabase profiles
      const driverActivityRecord = {
        id: requestId,
        dbId: existingRow?.id || requestId,
        userRole: 'driver',
        roleLabel: 'Completed Ride as Driver',
        status: 'completed',
        pickup: mergedNotes.pickup,
        drop: mergedNotes.drop,
        fare: mergedNotes.fare,
        distance: mergedNotes.distance,
        vehicleType: mergedNotes.vehicleType,
        paymentMethod: mergedNotes.paymentMethod,
        driverId: mergedNotes.driverId,
        driverName: mergedNotes.driverName,
        riderId: mergedNotes.riderId,
        riderName: mergedNotes.riderName,
        createdAt: completedAt
      };

      const commuterActivityRecord = {
        ...driverActivityRecord,
        userRole: 'commuter',
        roleLabel: 'Completed Trip as Commuter'
      };

      if (isUUID(mergedNotes.driverId)) {
        appendProfileRecentRide(mergedNotes.driverId, driverActivityRecord).catch(() => {});
      }
      if (isUUID(mergedNotes.riderId)) {
        appendProfileRecentRide(mergedNotes.riderId, commuterActivityRecord).catch(() => {});
      }

      return resp;
    },

    /**
     * Permanent Activity History Deletion from Supabase database
     */
    async deleteUserActivities(user) {
      if (!user) return { success: false };
      const userId = user.id ? String(user.id).trim() : '';
      const userEmail = user.email ? String(user.email).trim().toLowerCase() : '';
      const userPhoneDigits = String(user.phone || '').replace(/\D/g, '').slice(-10);
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      console.log('🗑️ [SUPABASE RIDES] Permanently clearing activity records for user:', userId, userEmail);

      // 1. Delete rows from rides table where user was driver
      if (userId && isUUID(userId)) {
        try {
          await supabaseRest(`rides?driver_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
        } catch (e) {}
      }

      // 2. Delete rows from rides table where user was rider (or in notes)
      if (userId) {
        try {
          await supabaseRest(`rides?notes=ilike.*${encodeURIComponent(userId)}*`, { method: 'DELETE' });
        } catch (e) {}
      }
      if (userEmail) {
        try {
          await supabaseRest(`rides?notes=ilike.*${encodeURIComponent(userEmail)}*`, { method: 'DELETE' });
        } catch (e) {}
      }
      if (userPhoneDigits && userPhoneDigits.length >= 10) {
        try {
          await supabaseRest(`rides?notes=ilike.*${encodeURIComponent(userPhoneDigits)}*`, { method: 'DELETE' });
        } catch (e) {}
      }

      // 3. Delete scheduled ride bookings for this user if present
      if (userId) {
        try {
          await supabaseRest(`scheduled_ride_bookings?commuter_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
        } catch (e) {}
      }

      // 4. Clear recent_rides & persist permanent activity_cleared_at in user's Supabase profiles
      const clearedAtMs = Date.now();
      try {
        if (userId && isUUID(userId)) {
          const profResp = await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
          if (profResp.ok && Array.isArray(profResp.data) && profResp.data[0]) {
            const p = profResp.data[0];
            let extra = {};
            try { extra = JSON.parse(p.role || '{}'); } catch (e) {}
            extra.recent_rides = [];
            extra.activity_cleared_at = clearedAtMs;
            await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
              method: 'PATCH',
              body: { role: JSON.stringify(extra), activity_cleared_at: clearedAtMs }
            });
          }
        }
      } catch (e) {
        try {
          if (userId && isUUID(userId)) {
            const profResp2 = await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
            if (profResp2.ok && Array.isArray(profResp2.data) && profResp2.data[0]) {
              let extra2 = {};
              try { extra2 = JSON.parse(profResp2.data[0].role || '{}'); } catch (_) {}
              extra2.recent_rides = [];
              extra2.activity_cleared_at = clearedAtMs;
              await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
                method: 'PATCH',
                body: { role: JSON.stringify(extra2) }
              });
            }
          }
        } catch (_) {}
      }

      return { success: true, clearedAt: clearedAtMs };
    }
  };

  // -------------------------------------------------------------------------
  // BROADCAST NOTIFICATION SERVICE (SUPER ADMIN DISPATCH & REALTIME DELIVERY)
  // -------------------------------------------------------------------------
  const broadcast = {
    async getBroadcasts() {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';
      try {
        const resp = await fetch(`${apiBase}/api/broadcast`);
        const data = await resp.json().catch(() => ({}));
        return data?.broadcasts || [];
      } catch (e) {
        return [];
      }
    },

    async sendBroadcast(payload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      let data = {};
      try {
        const resp = await fetch(`${apiBase}/api/broadcast`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        data = await resp.json().catch(() => ({}));
      } catch (bcApiErr) {
        console.warn('[Broadcast API notice]:', bcApiErr.message);
      }

      // Broadcast over Supabase Realtime channel for live active users
      if (data?.success && data?.broadcast) {
        try {
          const client = getSupabase();
          if (client) {
            const ch = client.channel('routemate-broadcasts');
            await ch.send({
              type: 'broadcast',
              event: 'new_broadcast',
              payload: data.broadcast
            });
          }
        } catch (rtErr) {
          console.warn('[Broadcast Realtime Notice]:', rtErr.message);
        }
      }

      // Also dispatch via Supabase Edge Function `send-push-notification` for FCM Push + notification_campaigns log
      try {
        const pushRes = await notifications.invokePushNotification({
          audience: payload.audience || 'all',
          admin_email: payload.adminEmail || payload.admin_email || 'shanthankolupula123@gmail.com',
          title: payload.title,
          body: payload.message || payload.body,
          type: payload.category || 'promo',
          action_route: payload.actionTab || payload.action_route || null,
          data: {
            broadcastId: data?.broadcast?.id || ('camp_' + Date.now()),
            actionTab: payload.actionTab || null,
            actionLabel: payload.actionLabel || 'View Details',
            audience: payload.audience || 'all',
            icon: data?.broadcast?.icon || 'megaphone',
            iconBg: data?.broadcast?.iconBg || 'bg-purple-100 text-purple-800'
          }
        });
        if (pushRes?.success && (!data || !data.success)) {
          return {
            success: true,
            deliveredCount: pushRes.pushedCount || pushRes.insertedCount || pushRes.targetUsers || 1,
            pushResult: pushRes,
            broadcast: data?.broadcast || {
              id: 'camp_' + Date.now(),
              title: payload.title,
              message: payload.message,
              audience: payload.audience || 'all',
              category: payload.category || 'promo',
              actionTab: payload.actionTab || null,
              sentAt: new Date().toISOString(),
              deliveredCount: pushRes.pushedCount || pushRes.insertedCount || pushRes.targetUsers || 1
            }
          };
        }
        if (data && pushRes?.success) {
          data.pushResult = pushRes;
          if ((pushRes.insertedCount || 0) > (data.deliveredCount || 0)) {
            data.deliveredCount = pushRes.insertedCount;
          }
        }
      } catch (_) {}

      return data;
    },

    /**
     * Broadcast live driver GPS coordinates smoothly over Supabase Realtime
     * Throttled to 3.5s or >= 15m displacement so tracking stays responsive without flooding sockets.
     */
    _lastGpsBroadcastAt: 0,
    _lastGpsBroadcastCoords: null,
    _shouldBroadcastDriverGPS(coords) {
      const now = Date.now();
      const elapsed = now - (this._lastGpsBroadcastAt || 0);
      if (!this._lastGpsBroadcastCoords || elapsed >= 3500) return true;

      const prev = this._lastGpsBroadcastCoords;
      const dLat = (Number(coords.lat) - prev.lat) * Math.PI / 180;
      const dLng = (Number(coords.lng) - prev.lng) * Math.PI / 180;
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(prev.lat * Math.PI / 180) * Math.cos(Number(coords.lat) * Math.PI / 180) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
      const movedKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      if (movedKm >= 0.015) return true; // >= 15 meters movement

      const headingDelta = Math.abs(Number(coords.heading || 0) - Number(prev.heading || 0));
      return elapsed >= 1500 && headingDelta >= 25;
    },
    broadcastDriverGPS(driverId, coords, tripIds = [], forceImmediate = false) {
      const client = getSupabase();
      if (!client || !coords || !coords.lat || !coords.lng) return false;
      if (!forceImmediate && !this._shouldBroadcastDriverGPS(coords)) return false;

      const payload = {
        lat: Number(coords.lat),
        lng: Number(coords.lng),
        heading: Number(coords.heading || 0),
        speed: Number(coords.speed || 0),
        driverId: driverId,
        timestamp: Date.now()
      };

      this._lastGpsBroadcastAt = payload.timestamp;
      this._lastGpsBroadcastCoords = {
        lat: payload.lat,
        lng: payload.lng,
        heading: payload.heading
      };

      try {
        const drCh = client.channel(`routemate-driver-gps-${driverId}`);
        drCh.send({ type: 'broadcast', event: 'driver_gps_update', payload });

        if (Array.isArray(tripIds)) {
          tripIds.forEach(tId => {
            if (!tId) return;
            const rCh = client.channel(`rider-ride-${tId}`);
            rCh.send({ type: 'broadcast', event: 'driver_gps_update', payload: { ...payload, tripId: tId } });
          });
        }
        return true;
      } catch (err) {
        console.warn('Realtime GPS broadcast notice:', err.message);
        return false;
      }
    }
  };

  // -------------------------------------------------------------------------
  // NOTIFICATIONS SERVICE (DATABASE-BACKED NOTIFICATIONS, FCM TOKENS & EDGE PUSH)
  // -------------------------------------------------------------------------
  const notifications = {
    async invokePushNotification(payload) {
      if (!payload || !payload.title || !(payload.body || payload.message)) {
        return { success: false, skipped: true };
      }
      try {
        const client = getSupabase();
        let bearerToken = SUPABASE_CONFIG.publishableKey;
        try {
          if (client?.auth?.getSession) {
            const { data } = await client.auth.getSession();
            if (data?.session?.access_token) bearerToken = data.session.access_token;
          }
        } catch (_) {}

        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 5500) : null;
        try {
          const resp = await fetch(`${SUPABASE_CONFIG.url}/functions/v1/send-push-notification`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'apikey': SUPABASE_CONFIG.publishableKey,
              'Authorization': `Bearer ${bearerToken}`
            },
            body: JSON.stringify(payload),
            signal: controller ? controller.signal : undefined
          });
          const data = await resp.json().catch(() => ({}));
          return data;
        } finally {
          if (timer) clearTimeout(timer);
        }
      } catch (err) {
        console.warn('[Push Edge Notice]:', err?.message || err);
        return { success: false, error: err?.message || 'Push request skipped' };
      }
    },

    async upsertPushToken({ userId, fcmToken, platform = 'android' } = {}) {
      const cleanToken = String(fcmToken || '').trim();
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));
      if (!cleanToken) return { success: false, skipped: true };

      try {
        const client = getSupabase();
        let targetUserId = isUUID(userId) ? String(userId).trim() : '';
        if (!targetUserId && client?.auth?.getSession) {
          const { data } = await client.auth.getSession();
          if (data?.session?.user?.id && isUUID(data.session.user.id)) {
            targetUserId = data.session.user.id;
          }
        }
        if (!targetUserId) {
          return { success: false, skipped: true, reason: 'No authenticated UUID user' };
        }
        if (typeof window !== 'undefined') window._latestFcmToken = cleanToken;

        if (client) {
          const { error } = await client
            .from('user_push_tokens')
            .upsert(
              {
                user_id: targetUserId,
                fcm_token: cleanToken,
                platform: String(platform || 'android'),
                updated_at: new Date().toISOString()
              },
              { onConflict: 'user_id,fcm_token' }
            );
          if (!error) return { success: true };
          console.warn('[FCM Token Upsert Notice]:', error.message);
          return { success: false, error: error.message };
        }
      } catch (err) {
        console.warn('[FCM Token Upsert Warning]:', err?.message || err);
      }
      return { success: false };
    },

    async getNotifications(options = {}) {
      const userId = options.userId || '';
      const userRole = (options.userRole || 'commuter').toLowerCase(); // 'driver' or 'commuter'

      let items = [];
      try {
        const client = getSupabase();
        if (client) {
          const { data, error } = await client
            .from('notifications')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(60);

          if (!error && Array.isArray(data)) {
            items = data;
          }
        }
      } catch (e) {
        try {
          const res = await supabaseRest('notifications?select=*&order=created_at.desc&limit=60');
          if (res?.ok && Array.isArray(res.data)) items = res.data;
          else if (Array.isArray(res)) items = res;
        } catch (restErr) {}
      }

      // Filter by recipient role and userId, normalizing both `body` and legacy `message`
      return items
        .map(n => ({
          ...n,
          body: n.body || n.message || '',
          message: n.message || n.body || '',
          action_route: n.action_route || n.data?.action_route || n.data?.actionTab || null
        }))
        .filter(n => {
          if (n.user_id && userId && String(n.user_id) === String(userId)) return true;
          if (!n.user_id || n.user_id === 'all') {
            const role = String(n.recipient_role || 'all').toLowerCase();
            if (role === 'all') return true;
            if (role === 'drivers' && (userRole === 'driver' || userRole === 'drivers')) return true;
            if ((role === 'commuters' || role === 'riders') && (userRole === 'commuter' || userRole === 'commuters' || userRole === 'rider' || userRole === 'riders')) return true;
          }
          return false;
        });
    },

    async markAsRead(notifId, userId = null) {
      if (!notifId) return { success: false };
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));
      if (!isUUID(notifId)) return { success: true };

      try {
        const client = getSupabase();
        if (client) {
          let q = client.from('notifications').update({ is_read: true }).eq('id', notifId);
          if (userId && isUUID(userId)) q = q.eq('user_id', userId);
          await q;
        }
        return { success: true };
      } catch (e) {
        return { success: false };
      }
    },

    async markAllAsRead(userId) {
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));
      if (!userId || !isUUID(userId)) return { success: true };
      try {
        const client = getSupabase();
        if (client) {
          await client.from('notifications').update({ is_read: true }).eq('user_id', userId).eq('is_read', false);
        }
        return { success: true };
      } catch (e) {
        return { success: false };
      }
    },

    async clearNotifications(userId) {
      if (!userId) return { success: true };
      const clearedAtMs = Date.now();
      const isUUID = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

      // 1. Delete user-specific notification rows from Supabase `notifications` table
      try {
        const client = getSupabase();
        if (client) {
          await client.from('notifications').delete().eq('user_id', userId);
        } else {
          await supabaseRest(`notifications?user_id=eq.${encodeURIComponent(userId)}`, { method: 'DELETE' });
        }
      } catch (dbErr) {
        console.warn('Notice: delete from public.notifications:', dbErr.message);
      }

      // 2. Persist permanent notifications_cleared_at in profiles so cleared notifications/broadcasts stay gone across reloads & app updates
      if (isUUID(userId)) {
        try {
          const profResp = await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
          if (profResp.ok && Array.isArray(profResp.data) && profResp.data[0]) {
            let meta = {};
            try { meta = JSON.parse(profResp.data[0].role || '{}'); } catch (_) {}
            meta.warnings = [];
            meta.warning_count = 0;
            meta.warning_alert = null;
            meta.broadcast_notifications = [];
            meta.driver_notifications = [];
            meta.notifications_cleared_at = clearedAtMs;
            await supabaseRest(`profiles?id=eq.${encodeURIComponent(userId)}`, {
              method: 'PATCH',
              body: { role: JSON.stringify(meta) }
            });
          }
        } catch (_) {}
      }

      // 3. Call backend endpoint to purge user's warnings & broadcasts from profile role JSON
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      try {
        const resp = await fetch(`${apiBase}/api/driver-kyc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'clear_notifications',
            userId: userId
          })
        });
        const data = await resp.json().catch(() => ({}));
        return { success: true, clearedAt: clearedAtMs, ...data };
      } catch (apiErr) {
        console.warn('Notice: clear_notifications API call:', apiErr.message);
        return { success: true, clearedAt: clearedAtMs };
      }
    }
  };

  // ============================================================================
  // SCHEDULED RIDES & ADVANCE PRE-BOOKING MODULE
  // ============================================================================
  const scheduledRides = {
    async publishRide(ridePayload) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      let publishedRide = null;

      // 1. Try local API first
      try {
        const resp = await fetch(`${apiBase}/api/scheduled-rides`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'publish', ...ridePayload })
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.status === 403 || resp.status === 400 || data.kycBlocked) {
          throw new Error(data.error || 'Only approved drivers with an approved vehicle can publish rides.');
        }
        if (data.success && data.ride) {
          publishedRide = data.ride;
        }
      } catch (apiErr) {
        if (/approved|KYC|vehicle|rejected|pending|suspended|blocked/i.test(apiErr.message || '')) {
          throw apiErr;
        }
        console.warn('api/scheduled-rides publish notice:', apiErr.message);
      }

      // 2. Try Supabase direct if not already saved
      if (!publishedRide) {
        try {
          const client = getSupabase();
          const record = {
            driver_id: String(ridePayload.driverId || ''),
            driver_name: String(ridePayload.driverName || 'Verified Driver'),
            driver_phone: String(ridePayload.driverPhone || ''),
            driver_avatar: String(ridePayload.driverAvatar || ''),
            driver_rating: parseFloat(ridePayload.driverRating || 5.0),
            driver_upi: String(ridePayload.driverUpi || ''),
            vehicle_type: String(ridePayload.vehicleType || 'bike'),
            vehicle_name: String(ridePayload.vehicleName || 'Verified Vehicle'),
            vehicle_number: String(ridePayload.vehicleNumber || ''),
            pickup: String(ridePayload.pickup || ''),
            drop_location: String(ridePayload.drop || ''),
            pickup_lat: ridePayload.pickupLat || 17.4018,
            pickup_lng: ridePayload.pickupLng || 78.5602,
            drop_lat: ridePayload.dropLat || 17.7265,
            drop_lng: ridePayload.dropLng || 79.1554,
            distance_km: ridePayload.distanceKm || 84,
            scheduled_datetime: ridePayload.scheduledDatetime || new Date(`${ridePayload.departureDate}T${ridePayload.departureTime}:00`).toISOString(),
            departure_date: String(ridePayload.departureDate || ''),
            departure_time: String(ridePayload.departureTime || ''),
            total_seats: parseInt(ridePayload.totalSeats || 1, 10),
            available_seats: parseInt(ridePayload.totalSeats || 1, 10),
            per_seat_fare: Number(ridePayload.perSeatFare || 0),
            status: 'published',
            notes: String(ridePayload.notes || '')
          };

          if (client) {
            const { data, error } = await client
              .from('scheduled_rides')
              .insert([record])
              .select()
              .single();
            if (!error && data) {
              publishedRide = data;
            }
          }
        } catch (dbErr) {
          console.warn('Supabase scheduled_rides insert notice:', dbErr.message);
        }
      }

      // 3. Fallback to local generation
      if (!publishedRide) {
        const id = 'sched_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
        publishedRide = {
          id,
          driver_id: String(ridePayload.driverId || ''),
          driver_name: String(ridePayload.driverName || 'Verified Driver'),
          driver_phone: String(ridePayload.driverPhone || ''),
          driver_avatar: String(ridePayload.driverAvatar || ''),
          driver_rating: parseFloat(ridePayload.driverRating || 5.0),
          driver_upi: String(ridePayload.driverUpi || ''),
          vehicle_type: String(ridePayload.vehicleType || 'bike'),
          vehicle_name: String(ridePayload.vehicleName || 'Verified Vehicle'),
          vehicle_number: String(ridePayload.vehicleNumber || ''),
          pickup: String(ridePayload.pickup || ''),
          drop_location: String(ridePayload.drop || ''),
          pickup_lat: ridePayload.pickupLat || 17.4018,
          pickup_lng: ridePayload.pickupLng || 78.5602,
          drop_lat: ridePayload.dropLat || 17.7265,
          drop_lng: ridePayload.dropLng || 79.1554,
          distance_km: ridePayload.distanceKm || 84,
          scheduled_datetime: ridePayload.scheduledDatetime || new Date(`${ridePayload.departureDate}T${ridePayload.departureTime}:00`).toISOString(),
          departure_date: String(ridePayload.departureDate || ''),
          departure_time: String(ridePayload.departureTime || ''),
          total_seats: parseInt(ridePayload.totalSeats || 1, 10),
          available_seats: parseInt(ridePayload.totalSeats || 1, 10),
          per_seat_fare: Number(ridePayload.perSeatFare || 0),
          status: 'published',
          notes: String(ridePayload.notes || ''),
          created_at: new Date().toISOString(),
          bookings: []
        };
      }

      // Sync to localStorage
      try {
        const localList = JSON.parse(localStorage.getItem('routemate_scheduled_rides') || '[]');
        localList.unshift(publishedRide);
        localStorage.setItem('routemate_scheduled_rides', JSON.stringify(localList));
      } catch (e) {}

      // Broadcast via Realtime channel
      try {
        const client = getSupabase();
        if (client) {
          const ch = client.channel('routemate-scheduled-rides');
          ch.send({
            type: 'broadcast',
            event: 'new_scheduled_ride',
            payload: publishedRide
          });
        }
      } catch (e) {}

      // Non-blocking check: notify any waiting searching commuter whose route matches this newly published ride (deduplicated)
      try {
        supabaseRest('rides?status=eq.active&vehicle_number=ilike.REQ-%25&order=created_at.desc&limit=25').then((reqRes) => {
          if (!reqRes?.ok || !Array.isArray(reqRes.data)) return;
          const nowMs = Date.now();
          const drvP = String(publishedRide.pickup || '').toLowerCase();
          const drvD = String(publishedRide.drop_location || '').toLowerCase();
          const drvPTok = drvP.split(/[\s,]+/)[0];
          const drvDTok = drvD.split(/[\s,]+/)[0];
          const drvVeh = String(publishedRide.vehicle_type || '').toLowerCase();
          const notifiedRiders = new Set();

          reqRes.data.forEach((row) => {
            let notes = {};
            try { notes = typeof row.notes === 'string' ? JSON.parse(row.notes || '{}') : (row.notes || {}); } catch (_) {}
            if (!notes.isRequest || notes.status !== 'searching') return;
            const ageMs = nowMs - new Date(row.created_at || notes.createdAt || 0).getTime();
            if (ageMs > 3 * 60 * 60 * 1000) return;

            const rId = String(notes.riderId || '').trim();
            const rEmail = String(notes.riderEmail || '').trim().toLowerCase();
            if ((!rId && !rEmail) || (rId && rId === String(publishedRide.driver_id))) return;
            const riderVeh = String(notes.vehicleType || row.vehicle_type || '').toLowerCase();
            if (drvVeh && riderVeh && drvVeh !== riderVeh) return;

            const reqP = String(notes.pickup || row.pickup || '').toLowerCase();
            const reqD = String(notes.drop || row.drop_location || '').toLowerCase();
            const routeMatch = (drvPTok && reqP.includes(drvPTok) && drvDTok && reqD.includes(drvDTok)) ||
              (reqP.split(/[\s,]+/)[0] && drvP.includes(reqP.split(/[\s,]+/)[0]) && reqD.split(/[\s,]+/)[0] && drvD.includes(reqD.split(/[\s,]+/)[0]));
            if (!routeMatch) return;

            const userKey = rId || rEmail;
            if (notifiedRiders.has(userKey)) return;
            notifiedRiders.add(userKey);

            notifications.invokePushNotification({
              user_id: rId,
              user_email: rEmail,
              title: 'Matching Driver Found for Your Route!',
              body: `${publishedRide.driver_name} posted a ${drvVeh || 'ride'} from ${publishedRide.pickup} to ${publishedRide.drop_location} (₹${publishedRide.per_seat_fare}/seat).`,
              type: 'ride_match',
              action_route: 'book',
              recipient_role: 'commuter',
              dedup_key: `sched_match_${publishedRide.id}_req_${notes.id || row.vehicle_number}`,
              data: { scheduled_ride_id: publishedRide.id, ride_id: notes.id || row.vehicle_number }
            });
          });
        }).catch(() => {});
      } catch (_) {}

      return { success: true, ride: publishedRide };
    },

    async getScheduledRides(filters = {}) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      let items = [];

      // 1. Try API
      try {
        let q = '';
        if (filters.driverId) q += `?driver_id=${encodeURIComponent(filters.driverId)}`;
        else if (filters.commuterId) q += `?commuter_id=${encodeURIComponent(filters.commuterId)}`;
        else if (filters.all) q += `?all=true`;

        const resp = await fetch(`${apiBase}/api/scheduled-rides${q}`);
        const data = await resp.json().catch(() => ({}));
        if (data.success && Array.isArray(data.rides)) {
          items = data.rides;
        }
      } catch (e) {}

      // 2. Try Supabase if empty
      if (items.length === 0) {
        try {
          const client = getSupabase();
          if (client) {
            let query = client.from('scheduled_rides').select('*').order('scheduled_datetime', { ascending: true });
            if (filters.driverId) query = query.eq('driver_id', filters.driverId);
            else if (!filters.all) query = query.eq('status', 'published').gt('available_seats', 0);
            const { data } = await query;
            if (Array.isArray(data)) items = data;
          }
        } catch (e) {}
      }

      // 3. Merge with localStorage
      try {
        const localList = JSON.parse(localStorage.getItem('routemate_scheduled_rides') || '[]');
        const localBookings = JSON.parse(localStorage.getItem('routemate_scheduled_bookings') || '[]');
        const seen = new Set(items.map(r => String(r.id)));
        localList.forEach(lr => {
          if (!seen.has(String(lr.id))) {
            items.push(lr);
          }
        });

        // Attach bookings
        items.forEach(r => {
          if (!r.bookings) {
            r.bookings = localBookings.filter(b => String(b.scheduled_ride_id) === String(r.id) && b.status !== 'cancelled');
          }
        });
      } catch (e) {}

      // Apply client-side filters if needed
      if (filters.driverId) {
        items = items.filter(r => String(r.driver_id) === String(filters.driverId));
      } else if (filters.commuterId) {
        items = items.filter(r => {
          if (Array.isArray(r.bookings)) {
            return r.bookings.some(b => String(b.commuter_id) === String(filters.commuterId));
          }
          return false;
        });
      } else if (!filters.all) {
        items = items.filter(r => r.status === 'published' && (r.available_seats || 0) > 0);
      }

      return items;
    },

    async bookScheduledRide({ rideId, commuter, seatsBooked, totalFare }) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      let result = null;

      // 1. Try API first
      try {
        const resp = await fetch(`${apiBase}/api/scheduled-rides`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'book',
            rideId,
            commuterId: commuter.id || commuter.phone,
            commuterName: commuter.name || 'Commuter Passenger',
            commuterPhone: commuter.phone || '',
            commuterAvatar: commuter.avatar || '',
            seatsBooked: seatsBooked || 1,
            totalFare: totalFare || 0
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (data.success) {
          result = data;
        }
      } catch (e) {}

      // 2. Try Supabase atomic RPC if available
      if (!result) {
        try {
          const client = getSupabase();
          if (client) {
            const { data, error } = await client.rpc('book_scheduled_ride_seats', {
              p_ride_id: rideId,
              p_commuter_id: String(commuter.id || commuter.phone || ''),
              p_commuter_name: String(commuter.name || 'Commuter Passenger'),
              p_commuter_phone: String(commuter.phone || ''),
              p_commuter_avatar: String(commuter.avatar || ''),
              p_seats_booked: parseInt(seatsBooked || 1, 10),
              p_total_fare: Number(totalFare || 0)
            });
            if (!error && data && data.success) {
              result = data;
            }
          }
        } catch (e) {}
      }

      // 3. Fallback to localStorage booking update
      const bookingRecord = {
        id: 'book_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8),
        scheduled_ride_id: String(rideId),
        commuter_id: String(commuter.id || commuter.phone || ''),
        commuter_name: String(commuter.name || 'Commuter Passenger'),
        commuter_phone: String(commuter.phone || ''),
        commuter_avatar: String(commuter.avatar || ''),
        seats_booked: parseInt(seatsBooked || 1, 10),
        total_fare: Number(totalFare || 0),
        status: 'confirmed',
        created_at: new Date().toISOString()
      };

      try {
        const localBookings = JSON.parse(localStorage.getItem('routemate_scheduled_bookings') || '[]');
        localBookings.unshift(bookingRecord);
        localStorage.setItem('routemate_scheduled_bookings', JSON.stringify(localBookings));

        const localRides = JSON.parse(localStorage.getItem('routemate_scheduled_rides') || '[]');
        const r = localRides.find(x => String(x.id) === String(rideId));
        if (r) {
          r.available_seats = Math.max(0, (r.available_seats || r.total_seats) - bookingRecord.seats_booked);
          if (!r.bookings) r.bookings = [];
          r.bookings.push(bookingRecord);
          localStorage.setItem('routemate_scheduled_rides', JSON.stringify(localRides));
        }
      } catch (e) {}

      // Broadcast update + non-blocking FCM Push Notification to Scheduled Driver
      try {
        const client = getSupabase();
        if (client) {
          const ch = client.channel('routemate-scheduled-rides');
          ch.send({
            type: 'broadcast',
            event: 'scheduled_ride_booked',
            payload: { rideId, seatsBooked, booking: bookingRecord }
          });

          client
            .from('scheduled_rides')
            .select('id, driver_id, pickup, drop_location')
            .eq('id', rideId)
            .maybeSingle()
            .then(({ data: sr }) => {
              if (sr?.driver_id && String(sr.driver_id) !== String(bookingRecord.commuter_id)) {
                notifications.invokePushNotification({
                  user_id: String(sr.driver_id),
                  title: `New Seat Booking • ₹${bookingRecord.total_fare}`,
                  body: `${bookingRecord.commuter_name} booked ${bookingRecord.seats_booked} seat(s) for ${sr.pickup} → ${sr.drop_location}.`,
                  type: 'ride_accepted',
                  action_route: 'activity',
                  recipient_role: 'driver',
                  dedup_key: `sched_book_${rideId}_${bookingRecord.commuter_id}`,
                  data: { scheduled_ride_id: String(rideId), seats: String(bookingRecord.seats_booked) }
                });
              }
            })
            .catch(() => {});
        }
      } catch (e) {}

      return { success: true, booking: bookingRecord, ...(result || {}) };
    },

    async startScheduledRide(rideId, driver) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      // 1. Mark scheduled ride active via API
      try {
        await fetch(`${apiBase}/api/scheduled-rides`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'start', rideId })
        });
      } catch (e) {}

      // 2. Mark local storage scheduled ride active
      try {
        const localRides = JSON.parse(localStorage.getItem('routemate_scheduled_rides') || '[]');
        const target = localRides.find(r => String(r.id) === String(rideId));
        if (target) {
          target.status = 'active';
          localStorage.setItem('routemate_scheduled_rides', JSON.stringify(localRides));
        }
      } catch (e) {}

      return { success: true };
    },

    async cancelScheduledRide(rideId, reason = '') {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      const cancelReason = String(reason || '').trim();

      // 1. Trigger backend API
      try {
        await fetch(`${apiBase}/api/scheduled-rides`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', rideId, reason: cancelReason })
        });
      } catch (e) {}

      // 2. Direct Supabase update for scheduled_rides and bookings
      try {
        const client = getSupabase();
        if (client) {
          await client
            .from('scheduled_rides')
            .update({
              status: 'cancelled',
              notes: cancelReason ? `Cancelled by driver: ${cancelReason}` : 'Cancelled by driver'
            })
            .eq('id', rideId);

          await client
            .from('scheduled_ride_bookings')
            .update({
              status: 'cancelled',
              notes: cancelReason ? `Trip cancelled by driver: ${cancelReason}` : 'Trip cancelled by driver'
            })
            .eq('scheduled_ride_id', rideId);
        }
      } catch (dbErr) {
        console.warn('Supabase scheduled ride cancel warning:', dbErr);
      }

      // 3. Local storage update
      let targetRide = null;
      let affectedBookings = [];
      try {
        const localRides = JSON.parse(localStorage.getItem('routemate_scheduled_rides') || '[]');
        targetRide = localRides.find(r => String(r.id) === String(rideId));
        if (targetRide) {
          targetRide.status = 'cancelled';
          if (cancelReason) targetRide.cancellation_reason = cancelReason;
          localStorage.setItem('routemate_scheduled_rides', JSON.stringify(localRides));
        }

        const localBookings = JSON.parse(localStorage.getItem('routemate_scheduled_bookings') || '[]');
        localBookings.forEach(b => {
          if (String(b.scheduled_ride_id) === String(rideId)) {
            b.status = 'cancelled';
            if (cancelReason) b.cancellation_reason = cancelReason;
            affectedBookings.push(b);
          }
        });
        localStorage.setItem('routemate_scheduled_bookings', JSON.stringify(localBookings));
      } catch (e) {}

      // 4. Send cancellation notifications to booked commuters
      try {
        const client = getSupabase();
        const bookingsToNotify = affectedBookings.length > 0 ? affectedBookings : (targetRide?.bookings || []);
        for (const b of bookingsToNotify) {
          if (b.commuter_id) {
            const notifPayload = {
              user_id: String(b.commuter_id),
              title: 'Scheduled Ride Cancelled',
              message: `Driver cancelled your scheduled trip on ${targetRide?.departure_date || 'scheduled date'} at ${targetRide?.departure_time || 'time'}.${cancelReason ? ` Reason: ${cancelReason}` : ''}`,
              type: 'ride_cancelled',
              read: false,
              created_at: new Date().toISOString()
            };
            if (client) {
              await client.from('notifications').insert([notifPayload]).catch(() => {});
            }
            try {
              notifications.invokePushNotification({
                user_id: String(b.commuter_id),
                title: notifPayload.title,
                body: notifPayload.message,
                type: 'ride_cancelled',
                action_route: 'activity',
                recipient_role: 'commuter',
                data: { ride_id: rideId },
                skip_db_insert: true
              });
            } catch (_) {}
            // Also save to local notifications
            const localNotifs = JSON.parse(localStorage.getItem('routemate_notifications') || '[]');
            localNotifs.unshift({ id: 'notif_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6), ...notifPayload });
            localStorage.setItem('routemate_notifications', JSON.stringify(localNotifs.slice(0, 50)));
          }
        }
      } catch (e) {}

      // 5. Broadcast realtime cancellation event
      try {
        const client = getSupabase();
        if (client) {
          const ch = client.channel('routemate-scheduled-rides');
          ch.send({
            type: 'broadcast',
            event: 'scheduled_ride_cancelled',
            payload: { rideId, reason: cancelReason }
          });
        }
      } catch (e) {}

      return { success: true };
    },

    async cancelScheduledBooking(bookingId, rideId, seatsBooked = 1) {
      const apiBase = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? window.location.origin
        : 'https://www.routemate.pro';

      try {
        await fetch(`${apiBase}/api/scheduled-rides`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', bookingId, rideId })
        });
      } catch (e) {}

      try {
        const localBookings = JSON.parse(localStorage.getItem('routemate_scheduled_bookings') || '[]');
        const b = localBookings.find(x => String(x.id) === String(bookingId));
        if (b) {
          b.status = 'cancelled';
          localStorage.setItem('routemate_scheduled_bookings', JSON.stringify(localBookings));
        }

        const localRides = JSON.parse(localStorage.getItem('routemate_scheduled_rides') || '[]');
        const r = localRides.find(x => String(x.id) === String(rideId));
        if (r) {
          r.available_seats = Math.min(r.total_seats, (r.available_seats || 0) + (seatsBooked || 1));
          localStorage.setItem('routemate_scheduled_rides', JSON.stringify(localRides));
        }
      } catch (e) {}

      return { success: true };
    }
  };

  // Export clean global database object
  window.db = {
    getSupabase,
    auth,
    kyc,
    kycManager: kyc,
    feedbacks,
    calculateDriverRatingAndSafetyScore: feedbacks.calculateDriverRatingAndSafetyScore,
    broadcast,
    notifications,
    scheduledRides,
    supabaseRest,
    matching,
    isSelfBookedRide,
    normalizeRideData
  };

})(window);
