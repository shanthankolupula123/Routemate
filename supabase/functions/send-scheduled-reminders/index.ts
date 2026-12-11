import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  CORS_HEADERS,
  dispatchNotificationsAndPush,
  evaluateUserKycForReminder,
  extractProfileEmail,
  getAdminSupabase,
  isUuid,
  jsonResponse,
  parseProfileMeta,
} from "../_shared/fcm.ts";

const HOURS_24_MS = 24 * 60 * 60 * 1000;
const HOURS_72_MS = 72 * 60 * 60 * 1000;
const HOURS_10_MS = 10 * 60 * 60 * 1000;

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST" && req.method !== "GET") {
    return jsonResponse({ success: false, error: "Method not allowed" }, 405);
  }

  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const mode = String(body.mode || "all").trim().toLowerCase(); // 'kyc_reminder' | 'commute_reminder' | 'all'
    const dryRun = Boolean(body.dry_run);
    const supabase = getAdminSupabase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const summary: Record<string, unknown> = {
      success: true,
      mode,
      dryRun,
      executedAt: nowIso,
    };

    // -----------------------------------------------------------------------
    // 1. STRICT KYC REMINDER (ONLY for users signed up >24h with NO pending/submitted/under_review/approved/verified KYC & >=72h cooldown)
    // -----------------------------------------------------------------------
    if (mode === "kyc_reminder" || mode === "all") {
      const cutoff72Iso = new Date(nowMs - HOURS_72_MS).toISOString();

      const [profilesRes, kycRes, recentKycNotifsRes, tokensRes] = await Promise.all([
        supabase
          .from("profiles")
          .select("id, name, phone, role, kyc_status, is_kyc_verified, created_at, last_kyc_reminder_at"),
        supabase
          .from("driver_kyc")
          .select("user_id, driver_email, status, submitted_at, reviewed_at"),
        supabase
          .from("notifications")
          .select("user_id, created_at")
          .eq("type", "kyc_reminder")
          .gte("created_at", cutoff72Iso),
        supabase.from("user_push_tokens").select("user_id"),
      ]);

      // Fetch auth.users signup timestamps via Admin API (fallback source if profiles.created_at is missing)
      const authCreatedAtById = new Map<string, number>();
      const authEmailById = new Map<string, string>();
      try {
        const { data: authList } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
        for (const u of authList?.users || []) {
          if (u.id) {
            if (u.created_at) authCreatedAtById.set(u.id, new Date(u.created_at).getTime());
            if (u.email) authEmailById.set(u.id, u.email.toLowerCase());
          }
        }
      } catch (authErr) {
        console.warn("[send-scheduled-reminders] auth.admin.listUsers notice:", authErr);
      }

      const kycByKey = new Map<string, Array<Record<string, unknown>>>();
      for (const k of kycRes.data || []) {
        const uid = String(k.user_id || "").trim();
        const eml = String(k.driver_email || "").trim().toLowerCase();
        if (uid) kycByKey.set(uid, [...(kycByKey.get(uid) || []), k]);
        if (eml) kycByKey.set(`email:${eml}`, [...(kycByKey.get(`email:${eml}`) || []), k]);
      }

      const recentNotifiedUsers = new Set(
        (recentKycNotifsRes.data || []).map((n) => String(n.user_id || "").trim()).filter(Boolean)
      );
      const tokenUserSet = new Set((tokensRes.data || []).map((t) => String(t.user_id)));

      const eligibleUserIds: string[] = [];
      let skippedSubmittedOrApproved = 0;
      let skippedTooNew = 0;
      let skippedCooldown = 0;

      for (const p of profilesRes.data || []) {
        const uid = String(p.id || "").trim();
        if (!isUuid(uid)) continue;

        // Enforce 24h signup minimum before reminding
        const signupMs =
          authCreatedAtById.get(uid) ||
          (p.created_at ? new Date(String(p.created_at)).getTime() : 0);
        if (!signupMs || nowMs - signupMs < HOURS_24_MS) {
          skippedTooNew++;
          continue;
        }

        // Gather ALL KYC records by UUID and email
        const meta = parseProfileMeta(p.role);
        const eml = extractProfileEmail(p, meta) || authEmailById.get(uid) || "";
        const userKycRows = [
          ...(kycByKey.get(uid) || []),
          ...(eml ? kycByKey.get(`email:${eml}`) || [] : []),
        ];

        const evalRes = evaluateUserKycForReminder(p, userKycRows);
        if (!evalRes.eligibleForReminder || evalRes.hasBlockingStatus) {
          skippedSubmittedOrApproved++;
          continue;
        }

        // Enforce 72h cooldown via BOTH profiles.last_kyc_reminder_at AND notifications table
        const lastReminderMs = p.last_kyc_reminder_at
          ? new Date(String(p.last_kyc_reminder_at)).getTime()
          : 0;
        if ((lastReminderMs > 0 && nowMs - lastReminderMs < HOURS_72_MS) || recentNotifiedUsers.has(uid)) {
          skippedCooldown++;
          continue;
        }

        // Only deliver reminders to users who either have an active app push token or valid auth user
        if (!tokenUserSet.has(uid) && !authCreatedAtById.has(uid)) {
          continue;
        }

        eligibleUserIds.push(uid);
      }

      let dispatchRes = {
        insertedCount: 0,
        pushedCount: 0,
        totalTokens: 0,
        removedInvalidTokens: 0,
        fcmConfigured: Boolean(Deno.env.get("FIREBASE_PROJECT_ID")),
        errors: [] as string[],
      };

      if (!dryRun && eligibleUserIds.length > 0) {
        // Record cooldown timestamp immediately before sending so concurrent cron ticks never double-send
        for (let i = 0; i < eligibleUserIds.length; i += 200) {
          const batch = eligibleUserIds.slice(i, i + 200);
          await supabase
            .from("profiles")
            .update({ last_kyc_reminder_at: nowIso })
            .in("id", batch);
        }

        dispatchRes = await dispatchNotificationsAndPush(supabase, {
          userIds: eligibleUserIds,
          title: "Complete Your Driver KYC on Routemate",
          body: "Verify your DL, Aadhaar & RC to share your daily commute fuel costs at 0% commission.",
          type: "kyc_reminder",
          actionRoute: "kyc",
          data: { reminderType: "kyc_incomplete" },
          recipientRole: "all",
          insertInDb: true,
        });
      }

      summary.kycReminder = {
        eligibleCount: eligibleUserIds.length,
        eligibleUserIds: dryRun ? eligibleUserIds : undefined,
        skippedSubmittedOrApproved,
        skippedTooNew,
        skippedCooldown,
        ...dispatchRes,
      };
    }

    // -----------------------------------------------------------------------
    // 2. START RIDE / COMMUTE HOUR NUDGE (Morning & Evening IST)
    // -----------------------------------------------------------------------
    if (mode === "commute_reminder" || mode === "all") {
      const istHour = new Date(nowMs + 5.5 * 60 * 60 * 1000).getUTCHours();
      const slot = String(body.slot || (istHour < 14 ? "morning" : "evening")).toLowerCase();
      const cutoff10Iso = new Date(nowMs - HOURS_10_MS).toISOString();

      const [tokensRes, profilesRes, recentCommuteRes] = await Promise.all([
        supabase.from("user_push_tokens").select("user_id"),
        supabase.from("profiles").select("id, kyc_status, role"),
        supabase
          .from("notifications")
          .select("user_id, created_at")
          .eq("type", "commute_reminder")
          .gte("created_at", cutoff10Iso),
      ]);

      const recentlyNudged = new Set(
        (recentCommuteRes.data || []).map((n) => String(n.user_id || "").trim())
      );
      const suspendedUsers = new Set<string>();
      for (const p of profilesRes.data || []) {
        const meta = parseProfileMeta(p.role);
        const st = String(meta.kyc_status || p.kyc_status || "").toLowerCase();
        if (st === "suspended" || Boolean(meta.is_suspended)) {
          suspendedUsers.add(String(p.id));
        }
      }

      const activeUserIds = Array.from(
        new Set(
          (tokensRes.data || [])
            .map((t) => String(t.user_id || "").trim())
            .filter((uid) => isUuid(uid) && !recentlyNudged.has(uid) && !suspendedUsers.has(uid))
        )
      );

      const title =
        slot === "morning"
          ? "Heading to Work or Campus Today?"
          : "Evening Commute? Split Fuel Costs with Routemate";
      const msgBody =
        slot === "morning"
          ? "Find verified riders or commuters heading along your route and save up to 50% on fuel."
          : "Going home now? Book a quick ride or go Online in Driver Mode to pick up co-commuters.";

      let commuteDispatch = {
        insertedCount: 0,
        pushedCount: 0,
        totalTokens: 0,
        removedInvalidTokens: 0,
        fcmConfigured: Boolean(Deno.env.get("FIREBASE_PROJECT_ID")),
        errors: [] as string[],
      };

      if (!dryRun && activeUserIds.length > 0) {
        commuteDispatch = await dispatchNotificationsAndPush(supabase, {
          userIds: activeUserIds,
          title,
          body: msgBody,
          type: "commute_reminder",
          actionRoute: "book",
          data: { slot },
          recipientRole: "all",
          insertInDb: true,
        });
      }

      summary.commuteReminder = {
        slot,
        eligibleCount: activeUserIds.length,
        ...commuteDispatch,
      };
    }

    return jsonResponse(summary);
  } catch (err) {
    console.error("[send-scheduled-reminders] Unhandled error:", err);
    return jsonResponse(
      { success: false, error: err instanceof Error ? err.message : "Internal error" },
      500
    );
  }
});
