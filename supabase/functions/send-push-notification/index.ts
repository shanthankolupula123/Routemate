import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  CORS_HEADERS,
  SUPER_ADMIN_EMAIL,
  dispatchNotificationsAndPush,
  evaluateUserKycForReminder,
  extractProfileEmail,
  getAdminSupabase,
  getDriverVehicleTypesFromRecords,
  isUuid,
  jsonResponse,
  parseProfileMeta,
} from "../_shared/fcm.ts";

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed" }, 405);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const supabase = getAdminSupabase();

    const title = String(body.title || "").trim();
    const msgBody = String(body.body || body.message || "").trim();
    const type = String(body.type || "info").trim();
    const actionRoute = body.action_route || body.actionTab || body.actionRoute || null;
    const extraData = (body.data && typeof body.data === "object") ? body.data : {};
    const skipDbInsert = Boolean(body.skip_db_insert);
    const dedupKey = body.dedup_key ? String(body.dedup_key).trim() : null;

    if (!title || !msgBody) {
      return jsonResponse({ success: false, error: "Both title and body are required." }, 400);
    }

    // -----------------------------------------------------------------------
    // MODE 1: ADMIN CAMPAIGN / PROMO BROADCAST (`audience` provided)
    // -----------------------------------------------------------------------
    if (body.audience) {
      const audience = String(body.audience || "all").trim().toLowerCase();
      const adminEmail = String(
        body.admin_email || body.adminEmail || req.headers.get("x-admin-email") || ""
      )
        .trim()
        .toLowerCase();
      const authHeader = req.headers.get("authorization") || "";
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
      const isServiceCaller = Boolean(serviceKey && authHeader === `Bearer ${serviceKey}`);

      if (!isServiceCaller && adminEmail !== SUPER_ADMIN_EMAIL) {
        return jsonResponse(
          { success: false, error: "Unauthorized: Super Admin required to send campaign broadcasts." },
          403
        );
      }

      const [profilesRes, kycRes, tokensRes] = await Promise.all([
        supabase.from("profiles").select("id, phone, role, kyc_status, is_kyc_verified"),
        supabase.from("driver_kyc").select("user_id, driver_email, status, vehicle_type, submitted_at, reviewed_at"),
        supabase.from("user_push_tokens").select("user_id"),
      ]);

      const profiles = profilesRes.data || [];
      const kycRows = kycRes.data || [];
      const tokenUsers = tokensRes.data || [];

      const kycByUser = new Map<string, Array<Record<string, unknown>>>();
      for (const k of kycRows) {
        const uid = String(k.user_id || "").trim();
        const eml = String(k.driver_email || "").trim().toLowerCase();
        if (uid) kycByUser.set(uid, [...(kycByUser.get(uid) || []), k]);
        if (eml) kycByUser.set(`email:${eml}`, [...(kycByUser.get(`email:${eml}`) || []), k]);
      }

      const targetIds = new Set<string>();
      const knownProfileIds = new Set<string>();

      for (const p of profiles) {
        const pid = String(p.id || "").trim();
        if (!isUuid(pid)) continue;
        knownProfileIds.add(pid);
        const meta = parseProfileMeta(p.role);
        const eml = extractProfileEmail(p, meta);
        const userKycRows = [
          ...(kycByUser.get(pid) || []),
          ...(eml ? kycByUser.get(`email:${eml}`) || [] : []),
        ];
        const kycStatus = String(meta.kyc_status || p.kyc_status || "").toLowerCase();
        const isApprovedDriver =
          kycStatus === "approved" ||
          userKycRows.some((r) => String(r.status || "").toLowerCase() === "approved");
        const isSuspended = kycStatus === "suspended" || Boolean(meta.is_suspended);

        if (isSuspended && audience !== "all") continue;

        if (audience === "all") {
          targetIds.add(pid);
        } else if (audience === "drivers") {
          if (isApprovedDriver || Boolean(meta.vehicle_number)) targetIds.add(pid);
        } else if (audience === "riders" || audience === "commuters") {
          if (!isApprovedDriver || Boolean(meta.commute_active)) targetIds.add(pid);
        } else if (audience === "incomplete_kyc") {
          const evalRes = evaluateUserKycForReminder(p, userKycRows);
          if (evalRes.eligibleForReminder) targetIds.add(pid);
        }
      }

      if (audience === "all") {
        for (const t of tokenUsers) {
          if (isUuid(t.user_id)) targetIds.add(t.user_id);
        }
      }

      const result = await dispatchNotificationsAndPush(supabase, {
        userIds: Array.from(targetIds),
        title,
        body: msgBody,
        type: type || "promo",
        actionRoute: actionRoute ? String(actionRoute) : null,
        data: { ...extraData, audience, campaign: true },
        recipientRole: audience === "riders" ? "commuters" : audience,
        insertInDb: !skipDbInsert,
      });

      try {
        await supabase.from("notification_campaigns").insert({
          title,
          body: msgBody,
          target_audience: audience,
          action_route: actionRoute ? String(actionRoute) : null,
          sent_count: Math.max(result.pushedCount, result.insertedCount),
        });
      } catch (campErr) {
        console.warn("[send-push-notification] Campaign log warning:", campErr);
      }

      return jsonResponse({
        success: true,
        mode: "campaign",
        audience,
        targetUsers: targetIds.size,
        ...result,
      });
    }

    // -----------------------------------------------------------------------
    // MODE 2: NEW RIDE BOOKING -> NOTIFY MATCHING APPROVED DRIVERS
    // -----------------------------------------------------------------------
    if (body.event_type === "new_ride_request") {
      const reqVehicleType = String(body.vehicle_type || extraData.vehicle_type || "").trim().toLowerCase();
      const riderId = String(body.rider_id || extraData.rider_id || "").trim();
      const riderEmail = String(body.rider_email || extraData.rider_email || "").trim().toLowerCase();

      const [profilesRes, kycRes, tokensRes] = await Promise.all([
        supabase.from("profiles").select("id, phone, role, kyc_status, is_kyc_verified"),
        supabase.from("driver_kyc").select("user_id, driver_email, status, vehicle_type"),
        supabase.from("user_push_tokens").select("user_id"),
      ]);

      const tokenOwnerSet = new Set((tokensRes.data || []).map((t) => String(t.user_id)));
      const kycByUser = new Map<string, Array<Record<string, unknown>>>();
      for (const k of kycRes.data || []) {
        const uid = String(k.user_id || "").trim();
        const eml = String(k.driver_email || "").trim().toLowerCase();
        if (uid) kycByUser.set(uid, [...(kycByUser.get(uid) || []), k]);
        if (eml) kycByUser.set(`email:${eml}`, [...(kycByUser.get(`email:${eml}`) || []), k]);
      }

      const driverIds = new Set<string>();
      for (const p of profilesRes.data || []) {
        const pid = String(p.id || "").trim();
        if (!isUuid(pid)) continue;
        if (riderId && pid === riderId) continue;

        const meta = parseProfileMeta(p.role);
        const eml = extractProfileEmail(p, meta);
        if (riderEmail && eml && eml === riderEmail) continue;

        const userKycRows = [
          ...(kycByUser.get(pid) || []),
          ...(eml ? kycByUser.get(`email:${eml}`) || [] : []),
        ];
        const kycStatus = String(meta.kyc_status || p.kyc_status || "").toLowerCase();
        const isSuspended = kycStatus === "suspended" || Boolean(meta.is_suspended);
        if (isSuspended) continue;

        const isApprovedDriver =
          kycStatus === "approved" ||
          userKycRows.some((r) => String(r.status || "").toLowerCase() === "approved");
        if (!isApprovedDriver) continue;

        // If driver explicitly toggled Offline in profile metadata, skip when possible; otherwise include approved drivers with tokens
        if (meta.is_online === false && !tokenOwnerSet.has(pid)) continue;

        if (reqVehicleType && reqVehicleType !== "any") {
          const vehTypes = getDriverVehicleTypesFromRecords(p, userKycRows);
          if (vehTypes.size > 0 && !vehTypes.has(reqVehicleType)) continue;
        }

        driverIds.add(pid);
      }

      const result = await dispatchNotificationsAndPush(supabase, {
        userIds: Array.from(driverIds),
        title,
        body: msgBody,
        type: type || "ride_request",
        actionRoute: actionRoute ? String(actionRoute) : "drive",
        data: { ...extraData, event_type: "new_ride_request" },
        recipientRole: "driver",
        insertInDb: !skipDbInsert,
        dedupKey: dedupKey || (extraData.ride_id ? `ride_req_${extraData.ride_id}` : null),
      });

      return jsonResponse({
        success: true,
        mode: "new_ride_request",
        matchedDrivers: driverIds.size,
        ...result,
      });
    }

    // -----------------------------------------------------------------------
    // MODE 3: DIRECT USER(S) NOTIFICATION (`user_id` / `user_ids` / `user_email`)
    // -----------------------------------------------------------------------
    const rawIds: string[] = [];
    if (Array.isArray(body.user_ids)) {
      for (const u of body.user_ids) {
        if (u) rawIds.push(String(u).trim());
      }
    }
    if (body.user_id) {
      rawIds.push(String(body.user_id).trim());
    }

    const resolvedIds = new Set<string>();
    const emailsToResolve: string[] = [];

    for (const candidate of rawIds) {
      if (isUuid(candidate)) {
        resolvedIds.add(candidate);
      } else if (candidate.includes("@")) {
        emailsToResolve.push(candidate.toLowerCase());
      }
    }
    if (body.user_email && String(body.user_email).includes("@")) {
      emailsToResolve.push(String(body.user_email).trim().toLowerCase());
    }

    // Best-effort email -> profile UUID lookup when caller only had user email
    if (resolvedIds.size === 0 && emailsToResolve.length > 0) {
      const { data: allProfs } = await supabase.from("profiles").select("id, phone, role");
      const emailSet = new Set(emailsToResolve);
      for (const p of allProfs || []) {
        if (!isUuid(p.id)) continue;
        const eml = extractProfileEmail(p);
        if (eml && emailSet.has(eml)) {
          resolvedIds.add(p.id);
        }
      }
    }

    if (resolvedIds.size === 0) {
      return jsonResponse({
        success: true,
        mode: "direct",
        insertedCount: 0,
        pushedCount: 0,
        totalTokens: 0,
        note: "No matching UUID user found for notification delivery.",
      });
    }

    const result = await dispatchNotificationsAndPush(supabase, {
      userIds: Array.from(resolvedIds),
      title,
      body: msgBody,
      type,
      actionRoute: actionRoute ? String(actionRoute) : null,
      data: extraData,
      recipientRole: String(body.recipient_role || "all"),
      insertInDb: !skipDbInsert,
      dedupKey,
    });

    return jsonResponse({
      success: true,
      mode: "direct",
      targetUsers: resolvedIds.size,
      ...result,
    });
  } catch (err) {
    console.error("[send-push-notification] Unhandled error:", err);
    return jsonResponse(
      { success: false, error: err instanceof Error ? err.message : "Internal error" },
      500
    );
  }
});
