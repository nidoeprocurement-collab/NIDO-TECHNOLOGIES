-- ============================================================================
-- Atomic Purchase Order & Final Line-Item Cancellation RPC
-- Prepared for review ONLY; do NOT apply without explicit approval.
--
-- Guarantees single-transaction atomicity for:
--   1. Internal NIDO authorization (`purchase_orders:edit` or `orders:edit`).
--   2. Strict validation of `p_items` against `public.purchase_order_items`
--      belonging to the locked PO (explicitly rejects duplicate `sub_order_id`s
--      and missing/mismatched `sub_order_id`s before any state changes).
--   3. Guard ensuring a fully cancelled PO has zero remaining active items.
--   4. Scoped, single-time stock reservation release:
--        purchase_order_items.order_item_id
--        -> procurement_order_items.id
--        -> procurement_order_items.stock_reservation_id
--        -> stock_reservations.id
--      with unambiguous-only legacy fallback (failing safely if a sibling
--      non-cancelled PO shares the order/vendor/catalogue item), decrementing
--      `vendor_products.reserved_stock` strictly by transitioned quantities.
--   5. NULL-safe `COALESCE(stock_consumed, false)` check and preserved GST/tax
--      calculation using stored `gst_pct` / PO SGST+CGST rates.
-- ============================================================================

DROP FUNCTION IF EXISTS public.cancel_purchase_order_and_release(text, text);

CREATE OR REPLACE FUNCTION public.cancel_purchase_order_and_release(
  p_po_number text,
  p_cancel_reason text DEFAULT NULL,
  p_items jsonb DEFAULT NULL
)
RETURNS public.purchase_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po public.purchase_orders%ROWTYPE;
  v_updated public.purchase_orders%ROWTYPE;
  v_input_count integer := 0;
  v_matched_count integer := 0;
  v_active_count integer := 0;
  v_qty integer := 0;
  v_subtotal numeric(12, 2) := 0;
  v_sgst numeric(12, 2) := 0;
  v_cgst numeric(12, 2) := 0;
  v_fallback_gst numeric(7, 3) := 0;
BEGIN
  IF v_uid IS NULL
     OR NOT app.is_nido_internal()
     OR NOT (
       app.has_nido_permission('purchase_orders', 'edit')
       OR app.has_nido_permission('orders', 'edit')
     ) THEN
    RAISE EXCEPTION 'Forbidden: purchase_orders:edit or orders:edit authorization required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE po_number = p_po_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase Order % not found', p_po_number USING ERRCODE = '23503';
  END IF;

  IF v_po.status = 'Delivered' THEN
    RETURN v_po;
  END IF;

  -- Validate p_items strictly before mutating any line items or reservations.
  IF p_items IS NOT NULL THEN
    IF jsonb_typeof(p_items) <> 'array' THEN
      RAISE EXCEPTION 'p_items must be a JSON array' USING ERRCODE = '22023';
    END IF;

    v_input_count := jsonb_array_length(p_items);
    IF v_input_count > 0 THEN
      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_items) AS elem
        WHERE NULLIF(btrim(COALESCE(elem->>'sub_order_id', '')), '') IS NULL
      ) THEN
        RAISE EXCEPTION 'Every item in p_items must include a non-empty sub_order_id'
          USING ERRCODE = '22023';
      END IF;

      -- Explicitly reject duplicate sub_order_id entries in p_items.
      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_items) AS elem
        GROUP BY elem->>'sub_order_id'
        HAVING COUNT(*) > 1
      ) THEN
        RAISE EXCEPTION 'Duplicate sub_order_id entries are not allowed in p_items'
          USING ERRCODE = '22023';
      END IF;

      -- Ensure every supplied item maps 1-to-1 to a row on this PO.
      SELECT COUNT(*)
      INTO v_matched_count
      FROM public.purchase_order_items poi
      JOIN jsonb_array_elements(p_items) AS elem
        ON poi.sub_order_id = elem->>'sub_order_id'
      WHERE poi.purchase_order_id = v_po.id;

      IF v_matched_count <> v_input_count THEN
        RAISE EXCEPTION 'One or more supplied items do not belong to Purchase Order %', p_po_number
          USING ERRCODE = '23503';
      END IF;

      UPDATE public.purchase_order_items poi
      SET item_status = COALESCE(NULLIF(elem->>'item_status', ''), poi.item_status),
          cancel_reason = COALESCE(NULLIF(elem->>'cancel_reason', ''), poi.cancel_reason),
          cancel_source = COALESCE(NULLIF(elem->>'cancel_source', ''), poi.cancel_source),
          updated_at = now()
      FROM jsonb_array_elements(p_items) AS elem
      WHERE poi.purchase_order_id = v_po.id
        AND poi.sub_order_id = elem->>'sub_order_id';
    END IF;
  ELSE
    UPDATE public.purchase_order_items
    SET item_status = 'Cancelled',
        cancel_reason = COALESCE(cancel_reason, p_cancel_reason),
        cancel_source = COALESCE(cancel_source, 'vendor-po'),
        updated_at = now()
    WHERE purchase_order_id = v_po.id
      AND lower(COALESCE(item_status, '')) <> 'cancelled';
  END IF;

  -- Do not permit cancelling the PO header while any active line item remains.
  SELECT COUNT(*)
  INTO v_active_count
  FROM public.purchase_order_items
  WHERE purchase_order_id = v_po.id
    AND lower(COALESCE(item_status, '')) <> 'cancelled';

  IF v_active_count > 0 THEN
    RAISE EXCEPTION 'Cannot cancel Purchase Order % while % active line item(s) remain', p_po_number, v_active_count
      USING ERRCODE = '22023';
  END IF;

  -- Release only reservations belonging to this PO's allocations.
  IF NOT COALESCE(v_po.stock_consumed, false) AND v_po.order_id IS NOT NULL THEN
    -- Validate every linked order item and stock reservation relationship before releasing.
    IF EXISTS (
      SELECT 1
      FROM public.purchase_order_items poi
      LEFT JOIN public.procurement_order_items ord_item
        ON ord_item.id = poi.order_item_id
      LEFT JOIN public.stock_reservations sr
        ON sr.id = ord_item.stock_reservation_id
      WHERE poi.purchase_order_id = v_po.id
        AND (
          (poi.order_item_id IS NOT NULL AND (ord_item.id IS NULL OR ord_item.order_id IS DISTINCT FROM v_po.order_id))
          OR (
            ord_item.stock_reservation_id IS NOT NULL
            AND (
              sr.id IS NULL
              OR sr.order_id IS DISTINCT FROM v_po.order_id
              OR sr.vendor_id IS DISTINCT FROM v_po.vendor_id
              OR (
                poi.master_catalogue_item_id IS NOT NULL
                AND sr.master_catalogue_item_id IS DISTINCT FROM poi.master_catalogue_item_id
              )
              OR EXISTS (
                SELECT 1
                FROM public.procurement_order_items other_ord
                WHERE other_ord.stock_reservation_id = ord_item.stock_reservation_id
                  AND other_ord.id <> ord_item.id
                  AND NOT EXISTS (
                    SELECT 1
                    FROM public.purchase_order_items this_poi
                    WHERE this_poi.purchase_order_id = v_po.id
                      AND this_poi.order_item_id = other_ord.id
                  )
              )
            )
          )
        )
    ) THEN
      RAISE EXCEPTION 'Mismatched order item or stock reservation relationship for Purchase Order %', p_po_number
        USING ERRCODE = '22023';
    END IF;

    -- Fail safely if any legacy line (stock_reservation_id IS NULL) shares
    -- (order_id, vendor_id, master_catalogue_item_id) with an active sibling PO.
    IF EXISTS (
      SELECT 1
      FROM public.purchase_order_items poi
      LEFT JOIN public.procurement_order_items ord_item
        ON ord_item.id = poi.order_item_id
      JOIN public.purchase_order_items sib_poi
        ON sib_poi.master_catalogue_item_id = poi.master_catalogue_item_id
       AND lower(COALESCE(sib_poi.item_status, '')) <> 'cancelled'
      JOIN public.purchase_orders sib_po
        ON sib_po.id = sib_poi.purchase_order_id
       AND sib_po.id <> v_po.id
       AND sib_po.order_id = v_po.order_id
       AND sib_po.vendor_id = v_po.vendor_id
       AND sib_po.status <> 'Cancelled'
      WHERE poi.purchase_order_id = v_po.id
        AND poi.master_catalogue_item_id IS NOT NULL
        AND ord_item.stock_reservation_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.stock_reservations sr
          WHERE sr.order_id = v_po.order_id
            AND sr.vendor_id = v_po.vendor_id
            AND sr.master_catalogue_item_id = poi.master_catalogue_item_id
            AND sr.status IN ('ordered', 'active')
        )
    ) THEN
      RAISE EXCEPTION 'Ambiguous legacy stock reservation ownership for Purchase Order %; stock_reservation_id required', p_po_number
        USING ERRCODE = '22023';
    END IF;

    -- Fail safely if any matching legacy candidate reservation is referenced by
    -- a procurement_order_items row outside this PO (regardless of order_id).
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT DISTINCT poi.master_catalogue_item_id
        FROM public.purchase_order_items poi
        LEFT JOIN public.procurement_order_items ord_item
          ON ord_item.id = poi.order_item_id
        WHERE poi.purchase_order_id = v_po.id
          AND poi.master_catalogue_item_id IS NOT NULL
          AND ord_item.stock_reservation_id IS NULL
      ) legacy_items
      JOIN public.stock_reservations sr
        ON sr.order_id = v_po.order_id
       AND sr.vendor_id = v_po.vendor_id
       AND sr.master_catalogue_item_id = legacy_items.master_catalogue_item_id
       AND sr.status IN ('ordered', 'active')
      JOIN public.procurement_order_items other_ord
        ON other_ord.stock_reservation_id = sr.id
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.purchase_order_items this_poi
        WHERE this_poi.purchase_order_id = v_po.id
          AND this_poi.order_item_id = other_ord.id
      )
    ) THEN
      RAISE EXCEPTION 'Legacy stock reservation candidate for Purchase Order % is referenced by another order or PO item', p_po_number
        USING ERRCODE = '22023';
    END IF;

    -- Fail safely if any legacy master_catalogue_item_id has multiple eligible active
    -- candidate reservations (must be 0 or 1 unambiguous candidate).
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT DISTINCT poi.master_catalogue_item_id
        FROM public.purchase_order_items poi
        LEFT JOIN public.procurement_order_items ord_item
          ON ord_item.id = poi.order_item_id
        WHERE poi.purchase_order_id = v_po.id
          AND poi.master_catalogue_item_id IS NOT NULL
          AND ord_item.stock_reservation_id IS NULL
      ) legacy_items
      JOIN public.stock_reservations sr
        ON sr.order_id = v_po.order_id
       AND sr.vendor_id = v_po.vendor_id
       AND sr.master_catalogue_item_id = legacy_items.master_catalogue_item_id
       AND sr.status IN ('ordered', 'active')
       AND NOT EXISTS (
         SELECT 1
         FROM public.procurement_order_items other_ord
         WHERE other_ord.stock_reservation_id = sr.id
           AND NOT EXISTS (
             SELECT 1
             FROM public.purchase_order_items this_poi
             WHERE this_poi.purchase_order_id = v_po.id
               AND this_poi.order_item_id = other_ord.id
           )
       )
      GROUP BY legacy_items.master_catalogue_item_id
      HAVING COUNT(*) > 1
    ) THEN
      RAISE EXCEPTION 'Multiple candidate stock reservations found for legacy allocation on Purchase Order %; stock_reservation_id required', p_po_number
        USING ERRCODE = '22023';
    END IF;

    WITH po_allocations AS (
      SELECT
        poi.master_catalogue_item_id,
        ord_item.stock_reservation_id
      FROM public.purchase_order_items poi
      LEFT JOIN public.procurement_order_items ord_item
        ON ord_item.id = poi.order_item_id
      WHERE poi.purchase_order_id = v_po.id
    ),
    linked_reservation_ids AS (
      SELECT DISTINCT stock_reservation_id AS id
      FROM po_allocations
      WHERE stock_reservation_id IS NOT NULL
    ),
    legacy_master_items AS (
      SELECT DISTINCT master_catalogue_item_id
      FROM po_allocations
      WHERE stock_reservation_id IS NULL
        AND master_catalogue_item_id IS NOT NULL
    ),
    legacy_reservation_ids AS (
      SELECT DISTINCT sr.id
      FROM public.stock_reservations sr
      JOIN legacy_master_items lmi
        ON sr.master_catalogue_item_id = lmi.master_catalogue_item_id
      WHERE sr.order_id = v_po.order_id
        AND sr.vendor_id = v_po.vendor_id
        AND sr.status IN ('ordered', 'active')
        AND NOT EXISTS (
          SELECT 1
          FROM public.procurement_order_items other_ord
          WHERE other_ord.stock_reservation_id = sr.id
            AND NOT EXISTS (
              SELECT 1
              FROM public.purchase_order_items this_poi
              WHERE this_poi.purchase_order_id = v_po.id
                AND this_poi.order_item_id = other_ord.id
            )
        )
    ),
    target_reservation_ids AS (
      SELECT id FROM linked_reservation_ids
      UNION
      SELECT id FROM legacy_reservation_ids
    ),
    released_reservations AS (
      UPDATE public.stock_reservations sr
      SET status = 'released',
          updated_at = now()
      FROM target_reservation_ids tr
      WHERE sr.id = tr.id
        AND sr.status IN ('ordered', 'active')
      RETURNING sr.vendor_product_id, sr.vendor_id, sr.master_catalogue_item_id, sr.quantity
    ),
    grouped_releases AS (
      SELECT
        vendor_product_id,
        vendor_id,
        master_catalogue_item_id,
        COALESCE(SUM(quantity), 0)::integer AS released_qty
      FROM released_reservations
      GROUP BY vendor_product_id, vendor_id, master_catalogue_item_id
    )
    UPDATE public.vendor_products vp
    SET reserved_stock = GREATEST(0, COALESCE(vp.reserved_stock, 0) - gr.released_qty),
        last_stock_update = now()
    FROM grouped_releases gr
    WHERE (gr.vendor_product_id IS NOT NULL AND vp.id = gr.vendor_product_id)
       OR (
         gr.vendor_product_id IS NULL
         AND vp.vendor_id = gr.vendor_id
         AND vp.master_catalogue_item_id = gr.master_catalogue_item_id
       );
  END IF;

  -- Recalculate PO totals from active lines using stored item gst_pct / PO rates.
  v_fallback_gst := COALESCE(v_po.sgst_pct, 0) + COALESCE(v_po.cgst_pct, 0);

  SELECT
    COALESCE(SUM(qty), 0)::integer,
    COALESCE(SUM(line_subtotal), 0)::numeric(12, 2),
    ROUND(
      COALESCE(
        SUM(line_subtotal * (COALESCE(gst_pct, v_fallback_gst) / 2.0) / 100.0),
        0
      ),
      2
    )::numeric(12, 2)
  INTO v_qty, v_subtotal, v_sgst
  FROM public.purchase_order_items
  WHERE purchase_order_id = v_po.id
    AND lower(COALESCE(item_status, '')) <> 'cancelled';

  v_cgst := v_sgst;

  UPDATE public.purchase_orders
  SET status = 'Cancelled',
      cancel_reason = COALESCE(p_cancel_reason, cancel_reason),
      qty = v_qty,
      subtotal = v_subtotal,
      sgst_amt = v_sgst,
      cgst_amt = v_cgst,
      grand_total = v_subtotal + v_sgst + v_cgst,
      updated_by = v_uid,
      updated_at = now()
  WHERE id = v_po.id
  RETURNING * INTO v_updated;

  IF v_po.status <> 'Cancelled' THEN
    INSERT INTO public.purchase_order_status_history (
      purchase_order_id, kind, previous_status, new_status, note_text, actor_user_id, actor_name, initials
    ) VALUES (
      v_po.id, 'status-change', v_po.status, 'Cancelled',
      'Purchase Order ' || v_po.po_number || ' cancelled.' || COALESCE(' Reason: ' || p_cancel_reason, ''),
      v_uid, 'System', 'SY'
    );
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_purchase_order_and_release(text, text, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_purchase_order_and_release(text, text, jsonb) TO authenticated;

-- ============================================================================
-- Reversibility / Rollback Note (manual rollback if ever required):
--   DROP FUNCTION IF EXISTS public.cancel_purchase_order_and_release(text, text, jsonb);
--   Re-apply the 2-argument definition from
--   20261126000016_phase3_purchase_orders.sql.
-- ============================================================================
