-- Support archiving renewals in client_renewals without deleting records.
ALTER TABLE public.client_renewals
  ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL;
