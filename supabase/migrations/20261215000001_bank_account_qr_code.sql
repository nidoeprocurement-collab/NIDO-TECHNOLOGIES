-- Persist bank account UPI / payment QR code in Supabase
ALTER TABLE public.organization_bank_accounts
  ADD COLUMN IF NOT EXISTS qr_code_data_url text NULL;
