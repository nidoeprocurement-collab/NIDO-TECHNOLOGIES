-- Migration 20261215000094:
-- Allow 'logged_out' in nido_login_history.result and add record_my_logout_event()
-- so View Login History displays both sign-in and sign-out events.

DO $$
DECLARE
  v_constraint record;
BEGIN
  FOR v_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.nido_login_history'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%result%'
  LOOP
    EXECUTE format('ALTER TABLE public.nido_login_history DROP CONSTRAINT IF EXISTS %I', v_constraint.conname);
  END LOOP;
END
$$;

ALTER TABLE public.nido_login_history
  ADD CONSTRAINT nido_login_history_result_check CHECK (
    result IN ('success', 'invalid_credentials', 'inactive', 'suspended', 'locked', 'unprovisioned', 'logged_out')
  );

CREATE OR REPLACE FUNCTION public.record_my_logout_event(
  p_client_reported_device text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_scope text := 'unknown';
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  IF EXISTS (SELECT 1 FROM public.nido_users WHERE auth_user_id = v_uid) THEN
    v_scope := 'nido_internal';
  ELSIF EXISTS (SELECT 1 FROM public.client_users WHERE auth_user_id = v_uid) THEN
    v_scope := 'client_portal';
  END IF;

  INSERT INTO public.nido_login_history (
    auth_user_id, email, user_scope, result, event_source, ip_address, client_reported_device
  ) VALUES (
    v_uid,
    COALESCE(v_email, 'unknown'),
    v_scope,
    'logged_out',
    'client_post_auth',
    NULL,
    left(NULLIF(pg_catalog.btrim(p_client_reported_device), ''), 255)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_my_logout_event(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_my_logout_event(text) TO authenticated, service_role;
