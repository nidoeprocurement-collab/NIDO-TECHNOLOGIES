-- Migration 20261213000092:
-- Fix create_digital_key_delivery to query public.client_users (with user_type = 'client_admin')
-- instead of non-existent public.portal_users.

CREATE OR REPLACE FUNCTION public.create_digital_key_delivery(
  p_order_number text,
  p_sub_order_id text,
  p_po_number text DEFAULT NULL,
  p_item_name text DEFAULT 'Digital License',
  p_notes text DEFAULT NULL,
  p_file_name text DEFAULT 'license-key',
  p_file_mime_type text DEFAULT 'application/octet-stream',
  p_file_data_url text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_order public.procurement_orders%ROWTYPE;
  v_admin_email text;
  v_token text;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(p_file_data_url), '') IS NULL THEN
    RAISE EXCEPTION 'Key file is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.procurement_orders
  WHERE order_number = p_order_number
  LIMIT 1;

  IF v_order.client_id IS NOT NULL THEN
    SELECT cu.email INTO v_admin_email
    FROM public.client_users cu
    WHERE cu.client_id = v_order.client_id
      AND lower(COALESCE(cu.status, 'active')) = 'active'
      AND NULLIF(btrim(cu.email), '') IS NOT NULL
    ORDER BY
      CASE WHEN cu.user_type = 'client_admin' THEN 0 ELSE 1 END,
      cu.created_at ASC
    LIMIT 1;

    IF v_admin_email IS NULL THEN
      SELECT co.email INTO v_admin_email
      FROM public.client_organizations co
      WHERE co.id = v_order.client_id;
    END IF;
  END IF;

  v_admin_email := COALESCE(NULLIF(btrim(v_admin_email), ''), NULLIF(btrim(v_order.requester_email), ''), '');
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

  INSERT INTO public.digital_key_deliveries (
    token, order_id, order_number, sub_order_id, po_number,
    client_id, client_admin_email, item_name, notes,
    file_name, file_mime_type, file_data_url, created_by
  ) VALUES (
    v_token, v_order.id, COALESCE(p_order_number, ''), COALESCE(p_sub_order_id, ''), p_po_number,
    v_order.client_id, v_admin_email, COALESCE(NULLIF(btrim(p_item_name), ''), 'Digital License'), p_notes,
    COALESCE(NULLIF(btrim(p_file_name), ''), 'license-key'), p_file_mime_type, p_file_data_url, v_uid
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'id', v_id,
    'token', v_token,
    'clientAdminEmail', v_admin_email
  );
END;
$$;
