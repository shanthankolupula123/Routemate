-- ==============================================================================
-- Routemate - Additive FCM Push & In-App Notifications Migration
-- Safe & Idempotent: Preserves all existing tables, profiles, rides, KYC & auth.
-- Run in Supabase Dashboard -> SQL Editor:
--   https://supabase.com/dashboard/project/hjieeilzfbvubkhmlmdg/sql
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. USER PUSH TOKENS TABLE (FCM registration tokens per signed-in device)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_push_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  fcm_token TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_push_tokens_user_token_unique UNIQUE (user_id, fcm_token)
);

CREATE INDEX IF NOT EXISTS idx_user_push_tokens_user_id
  ON public.user_push_tokens (user_id);

CREATE INDEX IF NOT EXISTS idx_user_push_tokens_fcm_token
  ON public.user_push_tokens (fcm_token);

ALTER TABLE public.user_push_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can select own push tokens" ON public.user_push_tokens;
CREATE POLICY "Users can select own push tokens"
  ON public.user_push_tokens FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own push tokens" ON public.user_push_tokens;
CREATE POLICY "Users can insert own push tokens"
  ON public.user_push_tokens FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own push tokens" ON public.user_push_tokens;
CREATE POLICY "Users can update own push tokens"
  ON public.user_push_tokens FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own push tokens" ON public.user_push_tokens;
CREATE POLICY "Users can delete own push tokens"
  ON public.user_push_tokens FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ------------------------------------------------------------------------------
-- 2. NOTIFICATIONS TABLE (Additive upgrade if table already exists)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'info',
  action_route TEXT,
  data JSONB DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Additive columns when migrating from older Routemate schema (which used `message` & `recipient_role`)
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS body TEXT;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS action_route TEXT;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS data JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT false;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS recipient_role TEXT DEFAULT 'all';
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS message TEXT;

-- Relax NOT NULL on legacy `message` column if present so Edge Functions inserting `body` never fail
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'message'
  ) THEN
    ALTER TABLE public.notifications ALTER COLUMN message DROP NOT NULL;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- Backfill `body` from legacy `message` rows (non-destructive)
UPDATE public.notifications
SET body = message
WHERE body IS NULL AND message IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_type_created
  ON public.notifications (user_id, type, created_at DESC);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- Replace permissive legacy policies with strict own-row RLS for authenticated users
-- (Edge Functions use SUPABASE_SERVICE_ROLE_KEY which bypasses RLS for server dispatch)
DROP POLICY IF EXISTS "Allow public select on notifications" ON public.notifications;
DROP POLICY IF EXISTS "Allow public insert on notifications" ON public.notifications;
DROP POLICY IF EXISTS "Allow public update on notifications" ON public.notifications;
DROP POLICY IF EXISTS "Allow public delete on notifications" ON public.notifications;

DROP POLICY IF EXISTS "Users can select own notifications" ON public.notifications;
CREATE POLICY "Users can select own notifications"
  ON public.notifications FOR SELECT
  TO authenticated
  USING (
    user_id::text = auth.uid()::text
    OR (user_id IS NULL AND COALESCE(recipient_role, '') <> '')
  );

DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
CREATE POLICY "Users can update own notifications"
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (user_id::text = auth.uid()::text)
  WITH CHECK (user_id::text = auth.uid()::text);

DROP POLICY IF EXISTS "Users can delete own notifications" ON public.notifications;
CREATE POLICY "Users can delete own notifications"
  ON public.notifications FOR DELETE
  TO authenticated
  USING (user_id::text = auth.uid()::text);

-- Enable Realtime replication for live Bell Inbox updates
DO $$
BEGIN
  ALTER TABLE public.notifications REPLICA IDENTITY FULL;
  ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- ------------------------------------------------------------------------------
-- 3. NOTIFICATION CAMPAIGNS TABLE (Admin Promos / Offers / Announcements Log)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  target_audience TEXT NOT NULL DEFAULT 'all',
  action_route TEXT,
  sent_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_campaigns_created
  ON public.notification_campaigns (created_at DESC);

ALTER TABLE public.notification_campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Super admin can read campaigns" ON public.notification_campaigns;
CREATE POLICY "Super admin can read campaigns"
  ON public.notification_campaigns FOR SELECT
  TO authenticated
  USING (lower(COALESCE(auth.jwt() ->> 'email', '')) = 'shanthankolupula123@gmail.com');

-- ------------------------------------------------------------------------------
-- 4. ADDITIVE COLUMN ON PROFILES (KYC Reminder 72h Cooldown + Clear Timestamps)
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_kyc_reminder_at TIMESTAMPTZ;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notifications_cleared_at BIGINT;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS activity_cleared_at BIGINT;
    CREATE INDEX IF NOT EXISTS idx_profiles_last_kyc_reminder
      ON public.profiles (last_kyc_reminder_at);
  END IF;
END $$;
