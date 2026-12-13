-- Migration 20261213000093:
-- Enforce one-time download on digital_key_deliveries: once download_count >= 1,
-- the link can no longer be used to request an OTP or download the file.

CREATE OR REPLACE FUNCTION public.get_digital_key_delivery_info(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.digital_key_deliveries%ROWTYPE;
  v_masked_email text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.digital_key_deliveries
  WHERE token = p_token
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secure delivery link not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app.is_nido_internal() AND v_row.client_id IS NOT NULL AND v_row.client_id <> app.current_client_id() THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to this delivery link' USING ERRCODE = '42501';
  END IF;

  IF v_row.download_count >= 1 THEN
    RAISE EXCEPTION 'This secure download link has already been used. Each link is valid for a single one-time download only.' USING ERRCODE = 'P0001';
  END IF;

  v_masked_email := CASE
    WHEN v_row.client_admin_email LIKE '%@%' THEN
      left(split_part(v_row.client_admin_email, '@', 1), 2) || '***@' || split_part(v_row.client_admin_email, '@', 2)
    ELSE v_row.client_admin_email
  END;

  RETURN jsonb_build_object(
    'orderNumber', v_row.order_number,
    'subOrderId', v_row.sub_order_id,
    'itemName', v_row.item_name,
    'fileName', v_row.file_name,
    'notes', v_row.notes,
    'maskedAdminEmail', v_masked_email,
    'clientAdminEmail', v_row.client_admin_email,
    'downloadCount', v_row.download_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.request_digital_key_otp(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_row public.digital_key_deliveries%ROWTYPE;
  v_otp text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.digital_key_deliveries
  WHERE token = p_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secure delivery link not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app.is_nido_internal() AND v_row.client_id IS NOT NULL AND v_row.client_id <> app.current_client_id() THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to this delivery link' USING ERRCODE = '42501';
  END IF;

  IF v_row.download_count >= 1 THEN
    RAISE EXCEPTION 'This secure download link has already been used. Each link is valid for a single one-time download only.' USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(btrim(v_row.client_admin_email), '') IS NULL THEN
    RAISE EXCEPTION 'No Client Admin email configured for this organization' USING ERRCODE = 'P0001';
  END IF;

  v_otp := lpad((floor(random() * 900000) + 100000)::int::text, 6, '0');

  UPDATE public.digital_key_deliveries
  SET otp_hash = encode(digest(v_otp, 'sha256'), 'hex'),
      otp_expires_at = now() + interval '10 minutes',
      otp_attempts = 0
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'otp', v_otp,
    'clientAdminEmail', v_row.client_admin_email,
    'orderNumber', v_row.order_number,
    'itemName', v_row.item_name,
    'fileName', v_row.file_name
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_digital_key_otp(p_token text, p_otp text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_row public.digital_key_deliveries%ROWTYPE;
  v_input_hash text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.digital_key_deliveries
  WHERE token = p_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secure delivery link not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app.is_nido_internal() AND v_row.client_id IS NOT NULL AND v_row.client_id <> app.current_client_id() THEN
    RAISE EXCEPTION 'Forbidden: you do not have access to this delivery link' USING ERRCODE = '42501';
  END IF;

  IF v_row.download_count >= 1 THEN
    RAISE EXCEPTION 'This secure download link has already been used. Each link is valid for a single one-time download only.' USING ERRCODE = 'P0001';
  END IF;

  IF v_row.otp_hash IS NULL OR v_row.otp_expires_at IS NULL THEN
    RAISE EXCEPTION 'Please request a 6-digit OTP first.' USING ERRCODE = 'P0001';
  END IF;

  IF now() > v_row.otp_expires_at THEN
    RAISE EXCEPTION 'This OTP has expired. Please request a new OTP.' USING ERRCODE = 'P0001';
  END IF;

  IF v_row.otp_attempts >= 5 THEN
    RAISE EXCEPTION 'Maximum OTP attempts exceeded. Please request a new OTP.' USING ERRCODE = 'P0001';
  END IF;

  v_input_hash := encode(digest(btrim(COALESCE(p_otp, '')), 'sha256'), 'hex');
  IF v_input_hash <> v_row.otp_hash THEN
    UPDATE public.digital_key_deliveries
    SET otp_attempts = otp_attempts + 1
    WHERE id = v_row.id;
    RAISE EXCEPTION 'Invalid 6-digit OTP. Please try again.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.digital_key_deliveries
  SET download_count = download_count + 1,
      last_downloaded_at = now(),
      otp_hash = NULL,
      otp_expires_at = NULL
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'fileName', v_row.file_name,
    'fileMimeType', COALESCE(v_row.file_mime_type, 'application/octet-stream'),
    'fileDataUrl', v_row.file_data_url
  );
END;
$$;
