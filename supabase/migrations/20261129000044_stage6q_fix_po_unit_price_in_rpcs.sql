-- ============================================================================
-- NIDO Stage 6Q: Fix purchase_order_items.unit_price reference in
-- verify_vendor_bill_three_way_match and get_financial_reconciliation_summary
-- (purchase_order_items has unit_price, not unit_cost)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.verify_vendor_bill_three_way_match(p_bill_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_bill public.vendor_bills%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_grn public.goods_receipts%ROWTYPE;
  v_item record;
  v_po_qty numeric := 0;
  v_po_unit_price numeric := 0;
  v_grn_accepted numeric := 0;
  v_prev_billed numeric := 0;
  v_discrepancies jsonb := '[]'::jsonb;
  v_status text := 'matched';
  v_result jsonb;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_bill FROM public.vendor_bills WHERE id = p_bill_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vendor bill not found' USING ERRCODE = '23503';
  END IF;

  IF v_bill.purchase_order_id IS NULL THEN
    v_result := jsonb_build_object(
      'matched', false,
      'status', 'unlinked',
      'discrepancies', jsonb_build_array(jsonb_build_object('type', 'no_po_link', 'message', 'Bill is not linked to a Purchase Order.')),
      'checked_at', now()
    );
    UPDATE public.vendor_bills
    SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('three_way_match', v_result),
        updated_at = now()
    WHERE id = v_bill.id;
    RETURN v_result;
  END IF;

  SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_bill.purchase_order_id;
  IF NOT FOUND THEN
    v_discrepancies := v_discrepancies || jsonb_build_array(jsonb_build_object('type', 'missing_po', 'message', 'Linked Purchase Order not found.'));
  ELSE
    IF v_bill.vendor_id IS NOT NULL AND v_po.vendor_id IS NOT NULL AND v_bill.vendor_id <> v_po.vendor_id THEN
      v_discrepancies := v_discrepancies || jsonb_build_array(jsonb_build_object('type', 'vendor_mismatch', 'message', 'Bill vendor does not match Purchase Order vendor.'));
    END IF;
  END IF;

  IF v_bill.goods_receipt_id IS NOT NULL THEN
    SELECT * INTO v_grn FROM public.goods_receipts WHERE id = v_bill.goods_receipt_id;
    IF NOT FOUND OR v_grn.status = 'Cancelled' THEN
      v_discrepancies := v_discrepancies || jsonb_build_array(jsonb_build_object('type', 'invalid_grn', 'message', 'Linked Goods Receipt is missing or cancelled.'));
    END IF;
  END IF;

  FOR v_item IN SELECT * FROM public.vendor_bill_items WHERE bill_id = v_bill.id
  LOOP
    SELECT COALESCE(SUM(qty), 0), COALESCE(MAX(unit_price), 0)
    INTO v_po_qty, v_po_unit_price
    FROM public.purchase_order_items
    WHERE purchase_order_id = v_bill.purchase_order_id
      AND (v_item.purchase_order_item_id IS NULL OR id = v_item.purchase_order_item_id)
      AND (v_item.sku IS NULL OR sku = v_item.sku OR item_name = v_item.description);

    SELECT COALESCE(SUM(gri.accepted_qty), 0)
    INTO v_grn_accepted
    FROM public.goods_receipt_items gri
    JOIN public.goods_receipts gr ON gr.id = gri.goods_receipt_id
    WHERE gr.purchase_order_id = v_bill.purchase_order_id
      AND gr.status <> 'Cancelled'
      AND (v_bill.goods_receipt_id IS NULL OR gr.id = v_bill.goods_receipt_id)
      AND (v_item.sku IS NULL OR gri.sku = v_item.sku OR gri.product_name = v_item.description);

    SELECT COALESCE(SUM(vbi.quantity), 0)
    INTO v_prev_billed
    FROM public.vendor_bill_items vbi
    JOIN public.vendor_bills vb ON vb.id = vbi.bill_id
    WHERE vb.purchase_order_id = v_bill.purchase_order_id
      AND vb.id <> v_bill.id
      AND vb.status <> 'Cancelled'
      AND (v_item.sku IS NULL OR vbi.sku = v_item.sku OR vbi.description = v_item.description);

    IF v_item.quantity + v_prev_billed > v_po_qty + 0.001 THEN
      v_discrepancies := v_discrepancies || jsonb_build_array(jsonb_build_object(
        'type', 'qty_exceeds_po',
        'item', v_item.description,
        'billed_total', v_item.quantity + v_prev_billed,
        'po_qty', v_po_qty
      ));
    END IF;

    IF v_item.quantity + v_prev_billed > v_grn_accepted + 0.001 THEN
      v_discrepancies := v_discrepancies || jsonb_build_array(jsonb_build_object(
        'type', 'qty_exceeds_accepted_grn',
        'item', v_item.description,
        'billed_total', v_item.quantity + v_prev_billed,
        'accepted_qty', v_grn_accepted
      ));
    END IF;

    IF v_po_unit_price > 0 AND ABS(v_item.unit_price - v_po_unit_price) > 0.01 THEN
      v_discrepancies := v_discrepancies || jsonb_build_array(jsonb_build_object(
        'type', 'unit_price_variance',
        'item', v_item.description,
        'bill_price', v_item.unit_price,
        'po_price', v_po_unit_price
      ));
    END IF;
  END LOOP;

  IF jsonb_array_length(v_discrepancies) > 0 THEN
    v_status := 'mismatch';
  END IF;

  v_result := jsonb_build_object(
    'matched', v_status = 'matched',
    'status', v_status,
    'discrepancies', v_discrepancies,
    'checked_at', now()
  );

  UPDATE public.vendor_bills
  SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('three_way_match', v_result),
      updated_at = now()
  WHERE id = v_bill.id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_vendor_bill_three_way_match(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_vendor_bill_three_way_match(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_financial_reconciliation_summary()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_po_value numeric := 0;
  v_grn_value numeric := 0;
  v_bill_gross numeric := 0;
  v_bill_tds numeric := 0;
  v_bill_paid numeric := 0;
  v_bill_outstanding numeric := 0;
  v_vendor_payments numeric := 0;
  v_inv_total numeric := 0;
  v_inv_received numeric := 0;
  v_inv_outstanding numeric := 0;
  v_client_receipts numeric := 0;
  v_partial_orders integer := 0;
  v_unbilled_grns integer := 0;
  v_bills_awaiting_approval integer := 0;
  v_allocation_discrepancies integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO authorization required' USING ERRCODE = '42501';
  END IF;
  IF NOT (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('reports', 'view')) THEN
    RAISE EXCEPTION 'Forbidden: finance or reports view permission required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(SUM(grand_total), 0) INTO v_po_value
  FROM public.purchase_orders WHERE status <> 'Cancelled';

  SELECT COALESCE(SUM(gri.accepted_qty * COALESCE(poi.unit_price, 0)), 0) INTO v_grn_value
  FROM public.goods_receipt_items gri
  JOIN public.goods_receipts gr ON gr.id = gri.goods_receipt_id
  LEFT JOIN public.purchase_order_items poi ON poi.id = gri.purchase_order_item_id
  WHERE gr.status <> 'Cancelled';

  SELECT
    COALESCE(SUM(grand_total), 0),
    COALESCE(SUM(tds_amount), 0),
    COALESCE(SUM(amount_paid), 0),
    COALESCE(SUM(outstanding_balance), 0)
  INTO v_bill_gross, v_bill_tds, v_bill_paid, v_bill_outstanding
  FROM public.vendor_bills WHERE status <> 'Cancelled';

  SELECT COALESCE(SUM(amount), 0) INTO v_vendor_payments
  FROM public.financial_transactions
  WHERE ledger_type = 'payable' AND status IN ('paid', 'completed');

  SELECT
    COALESCE(SUM(grand_total), 0),
    COALESCE(SUM(amount_received), 0),
    COALESCE(SUM(outstanding_amount), 0)
  INTO v_inv_total, v_inv_received, v_inv_outstanding
  FROM public.client_invoices WHERE status <> 'Cancelled';

  SELECT COALESCE(SUM(amount), 0) INTO v_client_receipts
  FROM public.financial_transactions
  WHERE ledger_type = 'receivable' AND status IN ('paid', 'completed');

  SELECT COUNT(*) INTO v_partial_orders
  FROM public.purchase_orders WHERE status = 'Partially Shipped';

  SELECT COUNT(*) INTO v_unbilled_grns
  FROM public.goods_receipts gr
  WHERE gr.status IN ('Received', 'Partially Received')
    AND NOT EXISTS (
      SELECT 1 FROM public.vendor_bills vb
      WHERE vb.goods_receipt_id = gr.id AND vb.status <> 'Cancelled'
    );

  SELECT COUNT(*) INTO v_bills_awaiting_approval
  FROM public.vendor_bills WHERE status = 'Pending Approval';

  SELECT COUNT(*) INTO v_allocation_discrepancies
  FROM (
    SELECT ft.id
    FROM public.financial_transactions ft
    LEFT JOIN public.payment_allocations pa ON pa.transaction_id = ft.id
    WHERE ft.status IN ('paid', 'completed')
    GROUP BY ft.id, ft.amount
    HAVING ABS(ft.amount - COALESCE(SUM(pa.allocated_amount), 0)) > 0.01
  ) t;

  RETURN jsonb_build_object(
    'total_po_value', v_po_value,
    'goods_received_value', v_grn_value,
    'vendor_bill_gross_value', v_bill_gross,
    'vendor_bill_tds_withholding', v_bill_tds,
    'vendor_bill_net_payable', GREATEST(0, v_bill_gross - v_bill_tds),
    'vendor_outstanding_balance', v_bill_outstanding,
    'vendor_payments_made', v_vendor_payments,
    'client_invoice_value', v_inv_total,
    'client_payments_received', v_client_receipts,
    'client_outstanding_balance', v_inv_outstanding,
    'partially_received_orders', v_partial_orders,
    'unbilled_accepted_grns', v_unbilled_grns,
    'bills_awaiting_approval', v_bills_awaiting_approval,
    'payment_allocation_discrepancies', v_allocation_discrepancies,
    'generated_at', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_financial_reconciliation_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_financial_reconciliation_summary() TO authenticated, service_role;
