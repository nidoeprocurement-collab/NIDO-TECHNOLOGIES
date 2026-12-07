-- Filter get_shop_vendor_options by client_catalogue_items.assigned_vendor_ids
-- when specific vendors are selected for visibility in the client's catalog.

CREATE OR REPLACE FUNCTION public.get_shop_vendor_options(
  p_client_id uuid,
  p_master_catalogue_item_id uuid
)
RETURNS TABLE (
  vendor_id uuid,
  vendor_name text,
  vendor_rating numeric,
  payment_terms text,
  vendor_product_id uuid,
  vendor_product_code text,
  base_price numeric,
  moq integer,
  lead_time text,
  physical_stock integer,
  reserved_stock integer,
  available_stock integer,
  incoming_stock integer,
  digital_availability text,
  variations jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT (app.is_nido_internal() OR app.current_client_id() = p_client_id) THEN
    RAISE EXCEPTION 'Forbidden client scope' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    v.id AS vendor_id,
    v.name AS vendor_name,
    COALESCE(v.rating, 0) AS vendor_rating,
    COALESCE(v.payment_terms, '') AS payment_terms,
    vp.id AS vendor_product_id,
    vp.vendor_product_code,
    COALESCE(vp.price, 0) AS base_price,
    COALESCE(vp.moq, 1) AS moq,
    COALESCE(vp.lead_time, '') AS lead_time,
    COALESCE(vp.physical_stock, 0) AS physical_stock,
    COALESCE(vp.reserved_stock, 0) AS reserved_stock,
    GREATEST(0, COALESCE(vp.physical_stock, 0) - COALESCE(vp.reserved_stock, 0)) AS available_stock,
    COALESCE(vp.incoming_stock, 0) AS incoming_stock,
    vp.digital_availability,
    COALESCE(vp.variations, '[]'::jsonb) AS variations
  FROM public.client_catalogue_items cci
  JOIN public.vendor_products vp
    ON vp.master_catalogue_item_id = cci.master_catalogue_item_id
  JOIN public.vendors v
    ON v.id = vp.vendor_id
  WHERE cci.client_id = p_client_id
    AND cci.master_catalogue_item_id = p_master_catalogue_item_id
    AND cci.status = 'Active'
    AND (app.is_nido_internal() OR (cci.publish_status = 'published' AND cci.visibility = 'visible'))
    AND vp.status = 'Active'
    AND v.archived = false
    AND v.status = 'Active'
    AND (
      COALESCE(array_length(cci.assigned_vendor_ids, 1), 0) = 0
      OR v.id = ANY(cci.assigned_vendor_ids)
    )
  ORDER BY COALESCE(vp.price, 0) ASC, COALESCE(v.rating, 0) DESC, v.name ASC;
END;
$$;
