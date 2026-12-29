-- Allow Draft status for auto-generated renewals and track the operating procurement user.
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT con.conname
  INTO v_constraint_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'client_renewals'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%Upcoming%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.client_renewals DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END;
$$;

ALTER TABLE public.client_renewals
  ADD CONSTRAINT client_renewals_status_check
  CHECK (status IN ('Draft', 'Upcoming', 'Due Soon', 'Overdue', 'Renewed', 'Cancelled'));

ALTER TABLE public.client_renewals
  ADD COLUMN IF NOT EXISTS assigned_to_name text NULL,
  ADD COLUMN IF NOT EXISTS assigned_to_email text NULL;
