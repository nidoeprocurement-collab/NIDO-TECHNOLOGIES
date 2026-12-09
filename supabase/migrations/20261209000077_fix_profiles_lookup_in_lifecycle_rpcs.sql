-- Migration 20261209000077:
-- Replace invalid public.profiles lookups across lifecycle/PO/return RPCs and triggers
-- with public._resolve_actor_name() backed by public.nido_users, public.client_users, and auth.users.

CREATE OR REPLACE FUNCTION public._resolve_actor_name(
  p_uid uuid,
  p_default text DEFAULT 'NIDO Staff'
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name text;
BEGIN
  IF p_uid IS NULL THEN
    RETURN COALESCE(p_default, 'System');
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.name), ''), NULLIF(btrim(u.email), ''))
  INTO v_name
  FROM public.nido_users u
  WHERE u.auth_user_id = p_uid
  LIMIT 1;

  IF v_name IS NOT NULL THEN
    RETURN v_name;
  END IF;

  SELECT COALESCE(NULLIF(btrim(cu.name), ''), NULLIF(btrim(cu.email), ''))
  INTO v_name
  FROM public.client_users cu
  WHERE cu.auth_user_id = p_uid
  LIMIT 1;

  IF v_name IS NOT NULL THEN
    RETURN v_name;
  END IF;

  SELECT NULLIF(btrim(au.email), '')
  INTO v_name
  FROM auth.users au
  WHERE au.id = p_uid
  LIMIT 1;

  RETURN COALESCE(v_name, p_default, 'System');
END;
$$;

REVOKE ALL ON FUNCTION public._resolve_actor_name(uuid, text) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_proc RECORD;
  v_def text;
  v_new_def text;
BEGIN
  FOR v_proc IN
    SELECT p.oid, p.proname
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosrc ILIKE '%public.profiles%'
  LOOP
    v_def := pg_get_functiondef(v_proc.oid);
    v_new_def := regexp_replace(
      v_def,
      'SELECT\s+COALESCE\s*\(\s*NULLIF\s*\(\s*btrim\s*\(\s*full_name\s*\)\s*,\s*''''\s*\)\s*,\s*NULLIF\s*\(\s*btrim\s*\(\s*email\s*\)\s*,\s*''''\s*\)\s*,\s*(''[^'']*'')\s*\)\s+INTO\s+(\w+)\s+FROM\s+public\.profiles\s+WHERE\s+id\s*=\s*(\w+)\s*;',
      '\2 := public._resolve_actor_name(\3, \1);',
      'gi'
    );

    IF v_new_def = v_def THEN
      RAISE EXCEPTION 'Could not rewrite public.profiles reference in function %', v_proc.proname;
    END IF;

    EXECUTE v_new_def;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosrc ILIKE '%public.profiles%'
  ) THEN
    RAISE EXCEPTION 'Unreplaced public.profiles reference remains in public schema functions';
  END IF;
END
$$;
