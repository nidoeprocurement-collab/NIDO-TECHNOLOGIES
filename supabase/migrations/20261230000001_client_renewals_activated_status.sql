-- Allow 'Activated' status in client_renewals for active renewals before their reminder window.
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
  CHECK (status IN ('Draft', 'Activated', 'Upcoming', 'Due Soon', 'Overdue', 'Renewed', 'Cancelled'));
