import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info, x-admin-email",
};

export const SUPER_ADMIN_EMAIL = "shanthankolupula123@gmail.com";
export const BLOCKED_KYC_REMINDER_STATUSES = new Set([
  "pending",
  "submitted",
  "under_review",
  "approved",
  "verified",
]);
export const ELIGIBLE_KYC_REMINDER_STATUSES = new Set([
  "",
  "not_started",
  "not_submitted",
  "unverified",
  "incomplete",
  "rejected",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(val: unknown): val is string {
  return typeof val === "string" && UUID_RE.test(val.trim());
}

export function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

export function getAdminSupabase(): SupabaseClient {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in Edge Function environment.");
  }
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function parseProfileMeta(roleField: unknown): Record<string, unknown> {
  if (roleField && typeof roleField === "object") {
    return { ...(roleField as Record<string, unknown>) };
  }
  if (typeof roleField === "string") {
    const trimmed = roleField.trim();
    if (trimmed.startsWith("{") || trimmed.includes("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
      } catch (_) {
        // Fallback non-JSON role string
      }
    }
  }
  return {};
}

export function extractProfileEmail(profile: Record<string, unknown>, meta?: Record<string, unknown>): string {
  const m = meta || parseProfileMeta(profile.role);
  const candidates = [profile.email, m.email, m.driver_email, profile.phone];
  for (const c of candidates) {
    if (typeof c === "string" && c.includes("@")) {
      return c.trim().toLowerCase();
    }
  }
  return "";
}

export function getDriverVehicleTypesFromRecords(
  profile: Record<string, unknown> | undefined,
  kycRows: Array<Record<string, unknown>>
): Set<string> {
  const types = new Set<string>();
  const meta = profile ? parseProfileMeta(profile.role) : {};
  const addType = (v: unknown) => {
    if (typeof v === "string" && v.trim()) types.add(v.trim().toLowerCase());
  };

  if (Array.isArray(meta.vehicles)) {
    for (const v of meta.vehicles) {
      if (v && typeof v === "object") {
        const veh = v as Record<string, unknown>;
        const st = String(veh.status || "approved").toLowerCase();
        if (st === "approved") addType(veh.vehicle_type || veh.vehicleType);
      }
    }
  }
  addType(meta.vehicle_type);
  addType(meta.vehicleType);

  for (const row of kycRows) {
    if (String(row.status || "").toLowerCase() === "approved") {
      addType(row.vehicle_type);
    }
  }
  return types;
}

export interface KycEvaluation {
  eligibleForReminder: boolean;
  hasBlockingStatus: boolean;
  effectiveStatus: string;
}

export function evaluateUserKycForReminder(
  profile: Record<string, unknown> | undefined,
  kycRows: Array<Record<string, unknown>>
): KycEvaluation {
  const meta = profile ? parseProfileMeta(profile.role) : {};
  if (profile?.is_kyc_verified === true || meta.is_kyc_verified === true) {
    return { eligibleForReminder: false, hasBlockingStatus: true, effectiveStatus: "verified" };
  }

  const allStatuses: string[] = [];
  const pStatus = String(profile?.kyc_status ?? "").trim().toLowerCase();
  const mStatus = String(meta?.kyc_status ?? "").trim().toLowerCase();
  if (pStatus) allStatuses.push(pStatus);
  if (mStatus) allStatuses.push(mStatus);

  for (const row of kycRows) {
    const st = String(row.status ?? "").trim().toLowerCase();
    if (st) allStatuses.push(st);
  }

  // Strictly block if ANY status indicates submitted, pending, under_review, approved, or verified
  for (const st of allStatuses) {
    if (BLOCKED_KYC_REMINDER_STATUSES.has(st)) {
      return { eligibleForReminder: false, hasBlockingStatus: true, effectiveStatus: st };
    }
  }

  // If rejected, verify there is no newer submission in driver_kyc
  const sortedKyc = [...kycRows].sort((a, b) => {
    const ta = new Date(String(a.submitted_at || a.reviewed_at || 0)).getTime();
    const tb = new Date(String(b.submitted_at || b.reviewed_at || 0)).getTime();
    return tb - ta;
  });
  const latestKycStatus = sortedKyc[0] ? String(sortedKyc[0].status || "").trim().toLowerCase() : "";
  if (latestKycStatus && BLOCKED_KYC_REMINDER_STATUSES.has(latestKycStatus)) {
    return { eligibleForReminder: false, hasBlockingStatus: true, effectiveStatus: latestKycStatus };
  }

  const primaryStatus = latestKycStatus || pStatus || mStatus || "not_started";
  const isEligible = ELIGIBLE_KYC_REMINDER_STATUSES.has(primaryStatus);
  return {
    eligibleForReminder: isEligible,
    hasBlockingStatus: !isEligible,
    effectiveStatus: primaryStatus || "not_started",
  };
}

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function getFirebaseAccessToken(): Promise<string | null> {
  const projectId = Deno.env.get("FIREBASE_PROJECT_ID") || "";
  const clientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL") || "";
  const privateKey = Deno.env.get("FIREBASE_PRIVATE_KEY") || "";

  if (!projectId || !clientEmail || !privateKey) {
    return null;
  }

  const nowMs = Date.now();
  if (cachedAccessToken && nowMs < cachedAccessToken.expiresAtMs - 60_000) {
    return cachedAccessToken.token;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const signingInput = `${header}.${claimSet}`;
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signatureBuffer = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${base64UrlEncode(new Uint8Array(signatureBuffer))}`;

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });

  if (!tokenResp.ok) {
    const errText = await tokenResp.text().catch(() => "");
    throw new Error(`Firebase OAuth2 token error (${tokenResp.status}): ${errText}`);
  }

  const tokenData = await tokenResp.json();
  if (!tokenData?.access_token) {
    throw new Error("Firebase OAuth2 response missing access_token.");
  }

  cachedAccessToken = {
    token: tokenData.access_token,
    expiresAtMs: nowMs + Number(tokenData.expires_in || 3600) * 1000,
  };
  return cachedAccessToken.token;
}

export function stringifyFcmData(
  data: Record<string, unknown>,
  extras: { type: string; actionRoute?: string; notificationId?: string }
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v : JSON.stringify(v);
  }
  out.type = String(extras.type || out.type || "info");
  if (extras.actionRoute) out.action_route = String(extras.actionRoute);
  if (extras.notificationId) out.notification_id = String(extras.notificationId);
  out.click_action = "FLUTTER_NOTIFICATION_CLICK";
  return out;
}

function isUnregisteredFcmError(status: number, bodyText: string): boolean {
  if (status === 404 || status === 410) return true;
  if (!bodyText) return false;
  return (
    bodyText.includes("UNREGISTERED") ||
    bodyText.includes("Requested entity was not found") ||
    bodyText.includes("NotRegistered") ||
    bodyText.includes("registration token is not a valid FCM registration token")
  );
}

export interface SendPushInput {
  userIds: string[];
  title: string;
  body: string;
  type?: string;
  actionRoute?: string | null;
  data?: Record<string, unknown>;
  recipientRole?: string;
  insertInDb?: boolean;
  dedupKey?: string | null;
}

export interface SendPushResult {
  insertedCount: number;
  pushedCount: number;
  totalTokens: number;
  removedInvalidTokens: number;
  skippedDuplicates: number;
  fcmConfigured: boolean;
  errors: string[];
}

export async function dispatchNotificationsAndPush(
  supabase: SupabaseClient,
  input: SendPushInput
): Promise<SendPushResult> {
  let uniqueUserIds = Array.from(new Set((input.userIds || []).filter((id) => isUuid(id))));
  const notifType = String(input.type || "info");
  const actionRoute = input.actionRoute ? String(input.actionRoute) : null;
  const dedupKey = input.dedupKey ? String(input.dedupKey).trim() : "";
  const payloadData: Record<string, unknown> = {
    ...(input.data || {}),
    ...(actionRoute ? { action_route: actionRoute, actionTab: actionRoute } : {}),
    ...(dedupKey ? { dedup_key: dedupKey } : {}),
  };

  let skippedDuplicates = 0;
  if (dedupKey && uniqueUserIds.length > 0) {
    try {
      const { data: existingDups } = await supabase
        .from("notifications")
        .select("user_id")
        .in("user_id", uniqueUserIds.slice(0, 200))
        .contains("data", { dedup_key: dedupKey });

      if (Array.isArray(existingDups) && existingDups.length > 0) {
        const dupUsers = new Set(existingDups.map((d) => String(d.user_id || "")));
        const filtered = uniqueUserIds.filter((uid) => !dupUsers.has(uid));
        skippedDuplicates = uniqueUserIds.length - filtered.length;
        uniqueUserIds = filtered;
      }
    } catch (dupErr) {
      console.warn("[dispatchNotificationsAndPush] Dedup check notice:", dupErr);
    }
  }

  let insertedCount = 0;
  const firstNotifIdByUser = new Map<string, string>();

  if (input.insertInDb !== false && uniqueUserIds.length > 0) {
    const rows = uniqueUserIds.map((uid) => ({
      user_id: uid,
      recipient_role: input.recipientRole || "all",
      title: input.title,
      body: input.body,
      message: input.body,
      type: notifType,
      action_route: actionRoute,
      data: payloadData,
      is_read: false,
    }));

    // Insert in batches of 200 to stay safe with PostgREST limits
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200);
      const { data: insertedRows, error: insertErr } = await supabase
        .from("notifications")
        .insert(batch)
        .select("id, user_id");

      if (insertErr) {
        console.warn("[dispatchNotificationsAndPush] DB insert warning:", insertErr.message);
      } else if (Array.isArray(insertedRows)) {
        insertedCount += insertedRows.length;
        for (const r of insertedRows) {
          if (r.user_id && r.id) firstNotifIdByUser.set(String(r.user_id), String(r.id));
        }
      }
    }
  }

  if (uniqueUserIds.length === 0) {
    return {
      insertedCount,
      pushedCount: 0,
      totalTokens: 0,
      removedInvalidTokens: 0,
      skippedDuplicates,
      fcmConfigured: Boolean(Deno.env.get("FIREBASE_PROJECT_ID")),
      errors: [],
    };
  }

  // Fetch all device push tokens for target users
  const tokenRows: Array<{ id?: string; user_id: string; fcm_token: string }> = [];
  for (let i = 0; i < uniqueUserIds.length; i += 200) {
    const uidBatch = uniqueUserIds.slice(i, i + 200);
    const { data: tokens, error: tokErr } = await supabase
      .from("user_push_tokens")
      .select("id, user_id, fcm_token")
      .in("user_id", uidBatch);

    if (tokErr) {
      console.warn("[dispatchNotificationsAndPush] token query warning:", tokErr.message);
    } else if (Array.isArray(tokens)) {
      tokenRows.push(...tokens);
    }
  }

  const projectId = Deno.env.get("FIREBASE_PROJECT_ID") || "";
  const accessToken = await getFirebaseAccessToken().catch((e) => {
    console.warn("[dispatchNotificationsAndPush] Firebase token warning:", e.message);
    return null;
  });

  if (!projectId || !accessToken || tokenRows.length === 0) {
    return {
      insertedCount,
      pushedCount: 0,
      totalTokens: tokenRows.length,
      removedInvalidTokens: 0,
      skippedDuplicates,
      fcmConfigured: Boolean(projectId && accessToken),
      errors: [],
    };
  }

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  const invalidTokens: string[] = [];
  const errors: string[] = [];
  let pushedCount = 0;

  // Send in small concurrent chunks
  const chunkSize = 15;
  for (let i = 0; i < tokenRows.length; i += chunkSize) {
    const chunk = tokenRows.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (row) => {
        const token = String(row.fcm_token || "").trim();
        if (!token) return;
        const notifId = firstNotifIdByUser.get(String(row.user_id));

        const fcmPayload = {
          message: {
            token,
            notification: {
              title: input.title,
              body: input.body,
            },
            data: stringifyFcmData(payloadData, {
              type: notifType,
              actionRoute: actionRoute || undefined,
              notificationId: notifId,
            }),
            android: {
              priority: "HIGH",
              ttl: "3600s",
              direct_boot_ok: true,
              notification: {
                channel_id: (notifType === "ride_request" || notifType === "ride_match") ? "routemate_ride_alerts" : "routemate_high_priority",
                sound: "default",
                tag: dedupKey || `${notifType}_${notifId || row.user_id}`,
                click_action: "FLUTTER_NOTIFICATION_CLICK",
              },
            },
          },
        };

        try {
          const resp = await fetch(fcmUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(fcmPayload),
          });

          if (resp.ok) {
            pushedCount++;
            return;
          }

          const errText = await resp.text().catch(() => "");
          if (isUnregisteredFcmError(resp.status, errText)) {
            invalidTokens.push(token);
          } else {
            errors.push(`HTTP ${resp.status}: ${errText.slice(0, 180)}`);
          }
        } catch (sendErr) {
          errors.push(sendErr instanceof Error ? sendErr.message : String(sendErr));
        }
      })
    );
  }

  let removedInvalidTokens = 0;
  if (invalidTokens.length > 0) {
    const uniqueInvalid = Array.from(new Set(invalidTokens));
    for (let i = 0; i < uniqueInvalid.length; i += 100) {
      const slice = uniqueInvalid.slice(i, i + 100);
      const { error: delErr } = await supabase
        .from("user_push_tokens")
        .delete()
        .in("fcm_token", slice);
      if (!delErr) removedInvalidTokens += slice.length;
    }
  }

  return {
    insertedCount,
    pushedCount,
    totalTokens: tokenRows.length,
    removedInvalidTokens,
    skippedDuplicates,
    fcmConfigured: true,
    errors: errors.slice(0, 10),
  };
}
