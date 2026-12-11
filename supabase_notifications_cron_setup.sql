-- ==============================================================================
-- Routemate - Scheduled Reminders pg_cron + pg_net Setup
-- Prerequisites:
--   1. Enable `pg_cron` and `pg_net` in Supabase Dashboard -> Database -> Extensions
--   2. Deploy `send-scheduled-reminders` Edge Function (--no-verify-jwt)
--   3. Configured with Routemate project apikey + Authorization header
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 1. Hourly Strict KYC Reminder Job (24h post-signup + 72h cooldown; skips pending/submitted/under_review/approved/verified)
SELECT cron.unschedule('routemate-kyc-reminders-hourly')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'routemate-kyc-reminders-hourly');

SELECT cron.schedule(
  'routemate-kyc-reminders-hourly',
  '15 * * * *',
  $$
  SELECT net.http_post(
    url := 'https://hjieeilzfbvubkhmlmdg.supabase.co/functions/v1/send-scheduled-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a',
      'Authorization', 'Bearer sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a'
    ),
    body := jsonb_build_object('mode', 'kyc_reminder')
  );
  $$
);

-- 2. Morning Commute Nudge (08:30 AM IST = 03:00 UTC daily)
SELECT cron.unschedule('routemate-morning-commute-nudge')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'routemate-morning-commute-nudge');

SELECT cron.schedule(
  'routemate-morning-commute-nudge',
  '0 3 * * *',
  $$
  SELECT net.http_post(
    url := 'https://hjieeilzfbvubkhmlmdg.supabase.co/functions/v1/send-scheduled-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a',
      'Authorization', 'Bearer sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a'
    ),
    body := jsonb_build_object('mode', 'commute_reminder', 'slot', 'morning')
  );
  $$
);

-- 3. Evening Commute Nudge (05:30 PM IST = 12:00 UTC daily)
SELECT cron.unschedule('routemate-evening-commute-nudge')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'routemate-evening-commute-nudge');

SELECT cron.schedule(
  'routemate-evening-commute-nudge',
  '0 12 * * *',
  $$
  SELECT net.http_post(
    url := 'https://hjieeilzfbvubkhmlmdg.supabase.co/functions/v1/send-scheduled-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a',
      'Authorization', 'Bearer sb_publishable_FD8-opedLq151SNuBbWp9g_bLI5hB_a'
    ),
    body := jsonb_build_object('mode', 'commute_reminder', 'slot', 'evening')
  );
  $$
);
