-- Migration 20261209000068:
-- 1. Supabase-authoritative PO PDF storage metadata & idempotent upsert RPC
-- 2. Server-side idempotent order auto-assignment during procurement_orders creation

-- ============================================================================
-- 1. PO Documents storage columns, uniqueness & private bucket permissions
-- ============================================================================
ALTER TABLE public.purchase_order_documents
  ADD COLUMN IF NOT EXISTS storage_bucket text NULL,
  ADD COLUMN IF NOT EXISTS storage_path text NULL,
  ADD COLUMN IF NOT EXISTS file_size text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.purchase_order_documents'::regclass
      AND conname = 'purchase_order_documents_po_id_doc_key_uniq'
  ) THEN
    ALTER TABLE public.purchase_order_documents
      ADD CONSTRAINT purchase_order_documents_po_id_doc_key_uniq
      UNIQUE (purchase_order_id, doc_key);
  END IF;
END
$$;

-- Allow internal NIDO users with purchase_orders or orders permissions to read/upload PO PDFs
-- in the existing private 'vendor-documents' bucket (never public, never client portal).
DROP POLICY IF EXISTS vendor_documents_storage_select ON storage.objects;
CREATE POLICY vendor_documents_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (
      app.is_system_owner()
      OR app.has_nido_permission('vendors', 'view')
      OR app.has_nido_permission('purchase_orders', 'view')
      OR app.has_nido_permission('orders', 'view')
    )
  );

DROP POLICY IF EXISTS vendor_documents_storage_insert ON storage.objects;
CREATE POLICY vendor_documents_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (
      app.is_system_owner()
      OR app.has_nido_permission('vendors', 'edit')
      OR app.has_nido_permission('vendors', 'create')
      OR app.has_nido_permission('purchase_orders', 'edit')
      OR app.has_nido_permission('purchase_orders', 'create')
      OR app.has_nido_permission('orders', 'edit')
    )
  );

DROP POLICY IF EXISTS vendor_documents_storage_update ON storage.objects;
CREATE POLICY vendor_documents_storage_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (
      app.is_system_owner()
      OR app.has_nido_permission('purchase_orders', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  )
  WITH CHECK (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (
      app.is_system_owner()
      OR app.has_nido_permission('purchase_orders', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  );

CREATE OR REPLACE FUNCTION public.upsert_purchase_order_document(
  p_po_number text,
  p_doc_key text,
  p_name text,
  p_ext text,
  p_doc_type text,
  p_uploaded_by text,
  p_uploaded_on text,
  p_storage_bucket text DEFAULT NULL,
  p_storage_path text DEFAULT NULL,
  p_file_size text DEFAULT NULL,
  p_data_url text DEFAULT NULL
)
RETURNS public.purchase_order_documents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po public.purchase_orders%ROWTYPE;
  v_doc public.purchase_order_documents%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.is_system_owner()
    OR app.has_nido_permission('purchase_orders', 'edit')
    OR app.has_nido_permission('purchase_orders', 'create')
    OR app.has_nido_permission('orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO permission required to attach PO documents' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_po FROM public.purchase_orders WHERE po_number = p_po_number FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order % not found', p_po_number USING ERRCODE = '23503';
  END IF;

  INSERT INTO public.purchase_order_documents (
    purchase_order_id, doc_key, name, ext, doc_type, uploaded_by, uploaded_on,
    storage_bucket, storage_path, file_size, data_url
  ) VALUES (
    v_po.id, p_doc_key, p_name, p_ext, p_doc_type, p_uploaded_by, p_uploaded_on,
    p_storage_bucket, p_storage_path, p_file_size, p_data_url
  )
  ON CONFLICT (purchase_order_id, doc_key) DO UPDATE
  SET name = EXCLUDED.name,
      ext = EXCLUDED.ext,
      doc_type = EXCLUDED.doc_type,
      uploaded_by = EXCLUDED.uploaded_by,
      uploaded_on = EXCLUDED.uploaded_on,
      storage_bucket = COALESCE(EXCLUDED.storage_bucket, public.purchase_order_documents.storage_bucket),
      storage_path = COALESCE(EXCLUDED.storage_path, public.purchase_order_documents.storage_path),
      file_size = COALESCE(EXCLUDED.file_size, public.purchase_order_documents.file_size),
      data_url = COALESCE(EXCLUDED.data_url, public.purchase_order_documents.data_url)
  RETURNING * INTO v_doc;

  RETURN v_doc;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_purchase_order_document(text, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_purchase_order_document(text, text, text, text, text, text, text, text, text, text, text) TO authenticated;

-- ============================================================================
-- 2. Server-side idempotent auto-assignment helper & checkout trigger hook
-- ============================================================================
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

    -- Fallback employee if round-robin found no active eligible user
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

CREATE OR REPLACE FUNCTION public.handle_new_procurement_order_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.status = 'Processing' AND NOT COALESCE(NEW.defer_purchase_orders, false) THEN
    UPDATE public.procurement_orders
    SET status = 'Pending'
    WHERE id = NEW.id;
  END IF;

  PERFORM public._internal_auto_assign_procurement_order(NEW.id);
  RETURN NEW;
END;
$$;
