-- Store selected reminder days, specified notify_to email recipients,
-- custom notification message, and sent-reminder dedupe keys on client_renewals.

ALTER TABLE public.client_renewals
  ADD COLUMN IF NOT EXISTS reminder_days_list integer[] NOT NULL DEFAULT '{30}'::integer[],
  ADD COLUMN IF NOT EXISTS notify_to text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS notification_message text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS sent_reminder_keys text[] NOT NULL DEFAULT '{}'::text[];
