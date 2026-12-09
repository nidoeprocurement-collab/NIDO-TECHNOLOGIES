-- Migration 20261209000069:
-- 1. Harden _internal_auto_assign_procurement_order against direct invocation and lock trigger permissions
-- 2. Allow authorized PO/Order editors to clean up orphan PO PDF objects in private 'vendor-documents' bucket

CREATE OR REPLACE FUNCTION public._internal_auto_assign_procurement_order(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order public.procurement_orders%ROWTYPE;
  v_org public.nido_organizations%ROWTYPE;
  v_client_tier_raw text := 'Standard';
  v_tier_name text := 'Standard';
  v_auto_cfg jsonb;
  v_tiers jsonb;
  v_tier_cfg jsonb;
  v_employees jsonb;
  v_emp_count integer := 0;
  v_next_id text;
  v_start_idx integer := 0;
  v_i integer;
  v_cand_idx integer;
  v_cand_id text;
  v_user RECORD;
  v_selected_auth_uid uuid := NULL;
  v_selected_name text := NULL;
  v_selected_role text := NULL;
  v_selected_emp_id text := NULL;
  v_next_emp_id text := NULL;
  v_fallback_id text;
  v_status text := 'unassigned';
  v_completed boolean := false;
  v_note text;
  v_updated_tiers jsonb := '[]'::jsonb;
  v_t jsonb;
BEGIN
  -- Prevent direct RPC or SQL invocation outside of database triggers
  IF pg_trigger_depth() = 0 THEN
    RAISE EXCEPTION 'Forbidden: _internal_auto_assign_procurement_order may only be invoked from database triggers'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.procurement_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Idempotency guard: never overwrite an existing assignment or already-evaluated status
  IF v_order.assigned_user_id IS NOT NULL
     OR COALESCE(v_order.assignment_completed, false) = true
     OR v_order.auto_assignment_status IN ('assigned', 'disabled') THEN
    RETURN;
  END IF;

  IF v_order.client_id IS NOT NULL THEN
    SELECT COALESCE(NULLIF(btrim(tier), ''), 'Standard')
    INTO v_client_tier_raw
    FROM public.client_organizations
    WHERE id = v_order.client_id;
  END IF;

  v_tier_name := CASE
    WHEN lower(COALESCE(v_client_tier_raw, '')) = 'premium' THEN 'Premium'
    WHEN lower(COALESCE(v_client_tier_raw, '')) = 'medium' THEN 'Medium'
    ELSE 'Standard'
  END;

  -- Serialize round-robin sequence updates across concurrent checkouts
  SELECT * INTO v_org
  FROM public.nido_organizations
  ORDER BY created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR v_org.settings IS NULL OR jsonb_typeof(v_org.settings -> 'autoAssignment') <> 'object' THEN
    UPDATE public.procurement_orders
    SET auto_assignment_status = 'unassigned',
        assignment_completed = false,
        assigned_name = 'Unassigned'
    WHERE id = v_order.id;
    RETURN;
  END IF;

  v_auto_cfg := v_org.settings -> 'autoAssignment';

  IF COALESCE((v_auto_cfg ->> 'enabled')::boolean, false) = false THEN
    UPDATE public.procurement_orders
    SET auto_assignment_status = 'disabled',
        assignment_completed = false,
        assigned_name = 'Unassigned'
    WHERE id = v_order.id;

    INSERT INTO public.order_status_history (
      order_id, client_id, event_id, kind, note_text, actor_name, visibility
    ) VALUES (
      v_order.id, v_order.client_id, 'auto_assign_' || v_order.id::text, 'activity',
      format('Order %s left unassigned because automatic assignment is disabled.', v_order.order_number),
      'Auto Assignment', 'Internal Note'
    ) ON CONFLICT (event_id) DO NOTHING;
    RETURN;
  END IF;

  v_tiers := COALESCE(v_auto_cfg -> 'tiers', '[]'::jsonb);
  SELECT elem INTO v_tier_cfg
  FROM jsonb_array_elements(v_tiers) AS elem
  WHERE elem ->> 'tier' = v_tier_name
  LIMIT 1;

  IF v_tier_cfg IS NOT NULL AND COALESCE((v_tier_cfg ->> 'enabled')::boolean, true) THEN
    SELECT COALESCE(jsonb_agg(e ORDER BY COALESCE((e ->> 'sequence')::integer, 0) ASC), '[]'::jsonb)
    INTO v_employees
    FROM jsonb_array_elements(COALESCE(v_tier_cfg -> 'employees', '[]'::jsonb)) AS e
    WHERE COALESCE((e ->> 'active')::boolean, true) = true;

    v_emp_count := jsonb_array_length(v_employees);
    v_next_id := v_tier_cfg ->> 'nextEmployeeId';

    IF v_emp_count > 0 THEN
      FOR v_i IN 0..(v_emp_count - 1) LOOP
        IF (v_employees -> v_i ->> 'id') = v_next_id THEN
          v_start_idx := v_i;
          EXIT;
        END IF;
      END LOOP;

      FOR v_i IN 0..(v_emp_count - 1) LOOP
        v_cand_idx := (v_start_idx + v_i) % v_emp_count;
        v_cand_id := v_employees -> v_cand_idx ->> 'id';

        SELECT u.id, u.auth_user_id, COALESCE(NULLIF(btrim(u.full_name), ''), u.email) AS emp_name, r.name AS role_name
        INTO v_user
        FROM public.nido_users u
        JOIN public.nido_roles r ON r.id = u.role_id
        WHERE (u.id::text = v_cand_id OR u.auth_user_id::text = v_cand_id)
          AND u.status = 'Active'
          AND NOT COALESCE(u.locked, false)
          AND r.status = 'Active'
        LIMIT 1;

        IF FOUND THEN
          v_selected_auth_uid := v_user.auth_user_id;
          v_selected_name := v_user.emp_name;
          v_selected_role := v_user.role_name;
          v_selected_emp_id := v_cand_id;
          v_next_emp_id := v_employees -> ((v_cand_idx + 1) % v_emp_count) ->> 'id';
          v_status := 'assigned';
          v_completed := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;

    IF v_status <> 'assigned' AND (v_tier_cfg ->> 'fallbackBehavior') = 'fallback_employee' THEN
      v_fallback_id := v_tier_cfg ->> 'fallbackEmployeeId';
      IF v_fallback_id IS NOT NULL AND btrim(v_fallback_id) <> '' THEN
        SELECT u.id, u.auth_user_id, COALESCE(NULLIF(btrim(u.full_name), ''), u.email) AS emp_name, r.name AS role_name
        INTO v_user
        FROM public.nido_users u
        JOIN public.nido_roles r ON r.id = u.role_id
        WHERE (u.id::text = v_fallback_id OR u.auth_user_id::text = v_fallback_id)
          AND u.status = 'Active'
          AND NOT COALESCE(u.locked, false)
          AND r.status = 'Active'
        LIMIT 1;

        IF FOUND THEN
          v_selected_auth_uid := v_user.auth_user_id;
          v_selected_name := v_user.emp_name;
          v_selected_role := v_user.role_name;
          v_status := 'assigned';
          v_completed := true;
        END IF;
      END IF;
    END IF;
  END IF;

  UPDATE public.procurement_orders
  SET
    assigned_user_id = v_selected_auth_uid,
    assigned_name = COALESCE(v_selected_name, 'Unassigned'),
    assigned_role = v_selected_role,
    assigned_on = CASE WHEN v_completed THEN to_char(now(), 'DD/MM/YYYY') ELSE assigned_on END,
    auto_assignment_status = v_status,
    assignment_completed = v_completed
  WHERE id = v_order.id;

  IF v_completed AND v_next_emp_id IS NOT NULL THEN
    FOR v_t IN SELECT * FROM jsonb_array_elements(v_tiers) LOOP
      IF (v_t ->> 'tier') = v_tier_name THEN
        v_t := jsonb_set(v_t, '{nextEmployeeId}', to_jsonb(v_next_emp_id), true);
      END IF;
      v_updated_tiers := v_updated_tiers || jsonb_build_array(v_t);
    END LOOP;

    UPDATE public.nido_organizations
    SET settings = jsonb_set(
      settings,
      '{autoAssignment,tiers}',
      v_updated_tiers,
      true
    ),
    updated_at = now()
    WHERE id = v_org.id;
  END IF;

  v_note := CASE
    WHEN v_completed THEN format('Order %s automatically assigned to %s (%s tier).', v_order.order_number, v_selected_name, v_tier_name)
    ELSE format('Order %s left unassigned; no eligible active employee available for %s tier.', v_order.order_number, v_tier_name)
  END;

  INSERT INTO public.order_status_history (
    order_id, client_id, event_id, kind, note_text, actor_name, visibility
  ) VALUES (
    v_order.id, v_order.client_id, 'auto_assign_' || v_order.id::text, 'activity',
    v_note, 'Auto Assignment', 'Internal Note'
  ) ON CONFLICT (event_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public._internal_auto_assign_procurement_order(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_procurement_order_defaults() FROM PUBLIC, anon, authenticated;

-- Allow authorized internal PO/Order editors to clean up orphan PO PDF objects on metadata failure
DROP POLICY IF EXISTS vendor_documents_storage_delete ON storage.objects;
CREATE POLICY vendor_documents_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (
      app.is_system_owner()
      OR app.has_nido_permission('vendors', 'edit')
      OR app.has_nido_permission('purchase_orders', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  );
