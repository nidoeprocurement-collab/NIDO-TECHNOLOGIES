-- NIDO Stage 4F - Atomic RBAC User Mutations and Audit Persistence
-- Target: nido-dev (eicjhhmkpqcnmwrfztit)
-- Performs `public.nido_users` mutations and mandatory `public.nido_provisioning_audit`
-- success-audit insertion in a single atomic PostgreSQL transaction.
-- If the audit insert fails, the user mutation is rolled back automatically.

BEGIN;

CREATE OR REPLACE FUNCTION public.manage_nido_user_atomic(
  p_operation text,
  p_user_id uuid,
  p_actor_auth_user_id uuid,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
DECLARE
  v_payload jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_target record;
  v_updated jsonb;
  v_audit_id uuid;
  v_event_type text;
  v_details jsonb;
  v_name text;
  v_department text;
  v_designation text;
  v_job_title text;
  v_phone text;
  v_role_id uuid;
  v_next_role record;
  v_next_status text;
BEGIN
  IF NOT app.is_trusted_backend() THEN
    RAISE EXCEPTION 'Trusted backend required' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_operation IS NULL OR p_operation NOT IN ('update_user', 'set_status', 'unlock_user', 'deactivate_user') THEN
    RAISE EXCEPTION 'Unsupported operation' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_user_id IS NULL OR p_actor_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Actor and target user IDs are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF jsonb_typeof(v_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT
    u.id,
    u.auth_user_id,
    u.email,
    u.role_id,
    u.status,
    r.is_system_owner AS current_role_is_system_owner
  INTO v_target
  FROM public.nido_users u
  JOIN public.nido_roles r
    ON r.id = u.role_id
  WHERE u.id = p_user_id
  FOR UPDATE OF u;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Internal user not found' USING ERRCODE = 'no_data_found';
  END IF;

  -- Defense-in-depth System Owner protection inside the database transaction
  IF v_target.current_role_is_system_owner THEN
    RAISE EXCEPTION 'The System Owner account is protected and cannot be modified'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_operation = 'update_user' THEN
    v_name := NULLIF(btrim(v_payload ->> 'name'), '');
    IF v_name IS NULL OR char_length(v_name) > 120 THEN
      RAISE EXCEPTION 'name is required and must be 120 characters or fewer'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_department := COALESCE(left(btrim(COALESCE(v_payload ->> 'department', '')), 120), '');
    v_designation := NULLIF(left(btrim(COALESCE(v_payload ->> 'designation', '')), 120), '');
    v_job_title := NULLIF(left(btrim(COALESCE(v_payload ->> 'job_title', '')), 120), '');
    v_phone := NULLIF(left(btrim(COALESCE(v_payload ->> 'phone', '')), 40), '');
    v_role_id := COALESCE(NULLIF(btrim(COALESCE(v_payload ->> 'role_id', '')), '')::uuid, v_target.role_id);

    IF v_role_id <> v_target.role_id THEN
      IF v_target.auth_user_id = p_actor_auth_user_id THEN
        RAISE EXCEPTION 'Users cannot change their own role'
          USING ERRCODE = 'insufficient_privilege';
      END IF;

      SELECT id, status, is_system_owner
      INTO v_next_role
      FROM public.nido_roles
      WHERE id = v_role_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected role was not found' USING ERRCODE = 'no_data_found';
      END IF;

      IF v_next_role.is_system_owner THEN
        RAISE EXCEPTION 'Cannot assign System Owner role' USING ERRCODE = 'insufficient_privilege';
      END IF;

      IF v_next_role.status <> 'Active' THEN
        RAISE EXCEPTION 'Selected role is inactive' USING ERRCODE = 'check_violation';
      END IF;
    END IF;

    UPDATE public.nido_users
    SET
      name = v_name,
      department = v_department,
      designation = v_designation,
      job_title = v_job_title,
      phone = v_phone,
      role_id = v_role_id,
      updated_by = p_actor_auth_user_id,
      updated_at = now()
    WHERE id = p_user_id;

    v_event_type := 'nido_users.update';
    v_details := jsonb_build_object(
      'target_table', 'nido_users',
      'target_id', p_user_id,
      'previous_role_id', v_target.role_id,
      'next_role_id', v_role_id
    );

  ELSIF p_operation = 'set_status' THEN
    v_next_status := btrim(COALESCE(v_payload ->> 'status', ''));
    IF v_next_status NOT IN ('Active', 'Inactive', 'Suspended') THEN
      RAISE EXCEPTION 'status must be Active, Inactive, or Suspended'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF v_target.auth_user_id = p_actor_auth_user_id AND v_next_status <> 'Active' THEN
      RAISE EXCEPTION 'You cannot deactivate or suspend your own active account'
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.nido_users
    SET
      status = v_next_status,
      deactivated_at = CASE WHEN v_next_status = 'Inactive' THEN now() ELSE NULL END,
      updated_by = p_actor_auth_user_id,
      updated_at = now()
    WHERE id = p_user_id;

    v_event_type := 'nido_users.set_status';
    v_details := jsonb_build_object(
      'target_table', 'nido_users',
      'target_id', p_user_id,
      'previous_status', v_target.status,
      'next_status', v_next_status
    );

  ELSIF p_operation = 'unlock_user' THEN
    UPDATE public.nido_users
    SET
      status = 'Active',
      updated_by = p_actor_auth_user_id,
      updated_at = now()
    WHERE id = p_user_id;

    v_event_type := 'nido_users.unlock';
    v_details := jsonb_build_object(
      'target_table', 'nido_users',
      'target_id', p_user_id,
      'previous_status', v_target.status
    );

  ELSIF p_operation = 'deactivate_user' THEN
    IF v_target.auth_user_id = p_actor_auth_user_id THEN
      RAISE EXCEPTION 'You cannot deactivate your own active account'
        USING ERRCODE = 'check_violation';
    END IF;

    UPDATE public.nido_users
    SET
      status = 'Inactive',
      deactivated_at = now(),
      updated_by = p_actor_auth_user_id,
      updated_at = now()
    WHERE id = p_user_id;

    v_event_type := 'nido_users.deactivate';
    v_details := jsonb_build_object(
      'target_table', 'nido_users',
      'target_id', p_user_id,
      'previous_status', v_target.status
    );
  END IF;

  SELECT jsonb_build_object(
    'id', u.id,
    'auth_user_id', u.auth_user_id,
    'employee_id', u.employee_id,
    'name', u.name,
    'email', u.email,
    'phone', u.phone,
    'role_id', u.role_id,
    'department', u.department,
    'designation', u.designation,
    'job_title', u.job_title,
    'status', u.status,
    'last_login_at', u.last_login_at,
    'deactivated_at', u.deactivated_at,
    'updated_at', u.updated_at
  )
  INTO v_updated
  FROM public.nido_users u
  WHERE u.id = p_user_id;

  INSERT INTO public.nido_provisioning_audit (
    actor_auth_user_id,
    target_auth_user_id,
    target_email,
    target_scope,
    event_type,
    outcome,
    details,
    request_id
  )
  VALUES (
    p_actor_auth_user_id,
    v_target.auth_user_id,
    v_target.email,
    'nido_internal',
    v_event_type,
    'success',
    v_details,
    p_request_id
  )
  RETURNING id INTO v_audit_id;

  RETURN jsonb_build_object(
    'user', v_updated,
    'audit_id', v_audit_id,
    'event_type', v_event_type
  );
END;
$$;

REVOKE ALL ON FUNCTION public.manage_nido_user_atomic(text, uuid, uuid, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manage_nido_user_atomic(text, uuid, uuid, jsonb, text)
  TO service_role;

COMMIT;
