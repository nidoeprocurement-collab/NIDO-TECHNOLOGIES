-- Migration 20261208000065: Stage 2 financial, inventory ownership, concurrency, and immutability hardening.

-- 1. Link credit_note_id at return_request_items level too
ALTER TABLE public.return_request_items
  ADD COLUMN IF NOT EXISTS credit_note_id uuid NULL REFERENCES public.credit_notes(id) ON DELETE SET NULL;

-- 2. Returned inventory movement ledger (source -> destination ownership tracking + deduplication)
CREATE TABLE IF NOT EXISTS public.returned_inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_receipt_id uuid NOT NULL REFERENCES public.return_receipts(id) ON DELETE RESTRICT,
  return_request_id uuid NOT NULL REFERENCES public.return_requests(id) ON DELETE RESTRICT,
  return_request_item_id uuid NOT NULL REFERENCES public.return_request_items(id) ON DELETE RESTRICT,
  client_id uuid NOT NULL REFERENCES public.client_organizations(id) ON DELETE RESTRICT,
  vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  master_catalogue_item_id uuid NULL REFERENCES public.master_catalogue_items(id) ON DELETE RESTRICT,
  movement_type text NOT NULL CHECK (
    movement_type IN ('nido_resellable_receipt', 'nido_damaged_quarantine', 'rejected_at_inspection', 'vendor_rtv')
  ),
  source_owner text NOT NULL CHECK (source_owner IN ('client', 'nido')),
  source_location text NOT NULL,
  destination_owner text NOT NULL CHECK (destination_owner IN ('nido', 'vendor', 'client')),
  destination_location text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  reference_number text NOT NULL,
  reason text NULL,
  created_by uuid NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (return_request_item_id, movement_type)
);

CREATE INDEX IF NOT EXISTS idx_returned_inventory_movements_req
  ON public.returned_inventory_movements(return_request_id, created_at DESC);

ALTER TABLE public.returned_inventory_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS returned_inventory_movements_select ON public.returned_inventory_movements;
CREATE POLICY returned_inventory_movements_select
  ON public.returned_inventory_movements FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND app.has_nido_permission('orders', 'view'))
    OR client_id = app.current_client_id()
  );

-- 3. Audit history immutability (item_status_history and return_status_history)
REVOKE UPDATE, DELETE ON public.item_status_history FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE ON public.return_status_history FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prevent_audit_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'Audit history table % is immutable and cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_item_status_history_immutable ON public.item_status_history;
CREATE TRIGGER trg_item_status_history_immutable
  BEFORE UPDATE OR DELETE ON public.item_status_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_history_mutation();

DROP TRIGGER IF EXISTS trg_return_status_history_immutable ON public.return_status_history;
CREATE TRIGGER trg_return_status_history_immutable
  BEFORE UPDATE OR DELETE ON public.return_status_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_history_mutation();

-- 4. Credit Note Approval Protection Trigger
CREATE OR REPLACE FUNCTION public.enforce_credit_note_approval_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  -- Issuing or Applying a credit note requires prior Approved status
  IF NEW.status IN ('Issued', 'Applied') AND OLD.status IN ('Draft', 'Pending Approval') THEN
    RAISE EXCEPTION 'Credit note % cannot move directly from % to % without Approval',
      NEW.credit_note_number, OLD.status, NEW.status
      USING ERRCODE = 'P0001';
  END IF;

  -- Approving, Issuing, or Applying requires internal NIDO finance/sales permission
  IF NEW.status IN ('Approved', 'Issued', 'Applied') THEN
    IF auth.uid() IS NULL OR NOT app.is_nido_internal() OR NOT (
      app.has_nido_permission('finance', 'approve')
      OR app.has_nido_permission('finance', 'edit')
      OR app.has_nido_permission('sales', 'approve')
      OR app.has_nido_permission('sales', 'edit')
    ) THEN
      RAISE EXCEPTION 'Forbidden: finance/sales approval permission required to set credit note status to %', NEW.status
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_credit_notes_approval_gate ON public.credit_notes;
CREATE TRIGGER trg_credit_notes_approval_gate
  BEFORE UPDATE OF status ON public.credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_credit_note_approval_gate();

-- 5. Hardened receive_and_inspect_return:
--    - Does NOT auto-issue credit notes (creates Pending Approval with credit_note_items)
--    - Does NOT increment vendor_products.physical_stock on client return
--    - Tracks ownership from client_inventory_items -> NIDO return inventory ledger
CREATE OR REPLACE FUNCTION public.receive_and_inspect_return(
  p_return_request_id uuid,
  p_received_by_name text,
  p_items jsonb,
  p_inspection_summary text DEFAULT NULL,
  p_create_credit_note boolean DEFAULT true
)
RETURNS public.return_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_rr public.return_requests%ROWTYPE;
  v_receipt_num text;
  v_receipt public.return_receipts%ROWTYPE;
  v_elem jsonb;
  v_rri public.return_request_items%ROWTYPE;
  v_oi public.procurement_order_items%ROWTYPE;
  v_poi public.purchase_order_items%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_ci public.client_inventory_items%ROWTYPE;
  v_received integer;
  v_resellable integer;
  v_damaged integer;
  v_rejected integer;
  v_restocked_total integer := 0;
  v_damaged_total integer := 0;
  v_rejected_total integer := 0;
  v_credit_taxable numeric(12, 2) := 0;
  v_credit_gst numeric(12, 2) := 0;
  v_credit_total numeric(12, 2) := 0;
  v_line_qty integer;
  v_line_taxable numeric(12, 2);
  v_line_gst_rate numeric(5, 2);
  v_line_gst numeric(12, 2);
  v_cn_num text;
  v_cn_id uuid;
  v_client_name text;
  v_order_num text;
  v_prev_ci_qty integer;
  v_new_ci_qty integer;
  v_vendor_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT app.has_nido_permission('orders', 'edit') THEN
    RAISE EXCEPTION 'Forbidden: internal NIDO orders edit permission required' USING ERRCODE = '42501';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Inspection items are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_rr
  FROM public.return_requests
  WHERE id = p_return_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return request % not found', p_return_request_id USING ERRCODE = '23503';
  END IF;

  IF v_rr.status NOT IN ('Pickup Completed', 'Inspecting', 'Approved') THEN
    RAISE EXCEPTION 'Cannot receive return items when return status is %', v_rr.status USING ERRCODE = 'P0001';
  END IF;

  v_actor_name := COALESCE(NULLIF(btrim(p_received_by_name), ''), 'Warehouse Team');
  v_receipt_num := public.allocate_document_number('RRC', NULL);

  -- Create receipt header first so returned_inventory_movements can reference v_receipt.id
  INSERT INTO public.return_receipts (
    return_receipt_number, return_request_id, received_by, received_by_name,
    inspection_summary, restocked_total_qty, damaged_total_qty, rejected_total_qty
  ) VALUES (
    v_receipt_num, v_rr.id, v_uid, v_actor_name,
    p_inspection_summary, 0, 0, 0
  )
  RETURNING * INTO v_receipt;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_rri
    FROM public.return_request_items
    WHERE return_request_id = v_rr.id
      AND (
        (NULLIF(v_elem ->> 'return_request_item_id', '') IS NOT NULL AND id = (v_elem ->> 'return_request_item_id')::uuid)
        OR sub_order_id = NULLIF(btrim(v_elem ->> 'sub_order_id'), '')
      )
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Return item not found on return request %', v_rr.return_number USING ERRCODE = '23503';
    END IF;

    v_received := COALESCE((v_elem ->> 'received_qty')::integer, 0);
    v_resellable := COALESCE((v_elem ->> 'accepted_resellable_qty')::integer, 0);
    v_damaged := COALESCE((v_elem ->> 'damaged_qty')::integer, 0);
    v_rejected := COALESCE((v_elem ->> 'rejected_qty')::integer, 0);

    IF v_received <= 0 OR (v_resellable + v_damaged + v_rejected) <> v_received THEN
      RAISE EXCEPTION 'Inspection quantities for % must sum to received_qty (%)', v_rri.sub_order_id, v_received
        USING ERRCODE = '22023';
    END IF;

    IF v_rri.approved_qty > 0 AND v_received > v_rri.approved_qty THEN
      RAISE EXCEPTION 'Received quantity (%) exceeds approved quantity (%) for %',
        v_received, v_rri.approved_qty, v_rri.sub_order_id USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_oi
    FROM public.procurement_order_items
    WHERE id = v_rri.procurement_order_item_id
    FOR UPDATE;

    v_vendor_id := v_oi.vendor_id;
    IF v_vendor_id IS NULL AND v_rri.purchase_order_item_id IS NOT NULL THEN
      SELECT * INTO v_poi FROM public.purchase_order_items WHERE id = v_rri.purchase_order_item_id;
      IF FOUND THEN
        SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_poi.purchase_order_id;
        v_vendor_id := v_po.vendor_id;
      END IF;
    END IF;

    v_restocked_total := v_restocked_total + v_resellable;
    v_damaged_total := v_damaged_total + v_damaged;
    v_rejected_total := v_rejected_total + v_rejected;

    v_line_qty := v_resellable + v_damaged;
    v_line_taxable := ROUND(v_line_qty * COALESCE(v_rri.unit_price, 0), 2);
    v_line_gst_rate := COALESCE(v_oi.gst_rate, 0);
    v_line_gst := ROUND(v_line_taxable * (v_line_gst_rate / 100.0), 2);

    v_credit_taxable := v_credit_taxable + v_line_taxable;
    v_credit_gst := v_credit_gst + v_line_gst;
    v_credit_total := v_credit_total + v_line_taxable + v_line_gst;

    UPDATE public.return_request_items
    SET
      received_qty = v_received,
      accepted_resellable_qty = v_resellable,
      damaged_qty = v_damaged,
      rejected_qty = v_rejected,
      line_credit_amount = v_line_taxable + v_line_gst,
      condition_notes = COALESCE(NULLIF(btrim(v_elem ->> 'condition_notes'), ''), condition_notes),
      item_status = 'Inspected',
      updated_at = now()
    WHERE id = v_rri.id;

    -- Client-owned inventory deduction for accepted/damaged returned goods
    IF v_line_qty > 0 THEN
      SELECT * INTO v_ci
      FROM public.client_inventory_items
      WHERE client_id = v_rr.client_id
        AND master_catalogue_item_id = v_rri.master_catalogue_item_id
      ORDER BY updated_at DESC
      LIMIT 1
      FOR UPDATE;

      IF FOUND THEN
        v_prev_ci_qty := COALESCE(v_ci.quantity, 0);
        v_new_ci_qty := GREATEST(0, v_prev_ci_qty - v_line_qty);
        UPDATE public.client_inventory_items
        SET quantity = v_new_ci_qty, updated_at = now()
        WHERE id = v_ci.id;

        INSERT INTO public.inventory_transactions (
          transaction_reference, idempotency_key, transaction_type,
          master_catalogue_item_id, master_product_code, product_name,
          vendor_id, client_id, field, quantity, previous_quantity, new_quantity,
          performed_by, reason
        ) VALUES (
          'TXN-CLRET-' || replace(v_rri.id::text, '-', ''),
          'return_client_deduct_' || v_rri.id::text,
          'Stock Out',
          v_rri.master_catalogue_item_id,
          COALESCE(v_oi.product_code, v_oi.sku, ''),
          v_rri.product_name,
          v_vendor_id,
          v_rr.client_id,
          'clientInventory',
          v_line_qty,
          v_prev_ci_qty,
          v_new_ci_qty,
          v_actor_name,
          format('Client return %s received at NIDO (%s)', v_rr.return_number, v_receipt_num)
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
    END IF;

    -- Controlled NIDO warehouse return movements (never increments vendor_products.physical_stock)
    IF v_resellable > 0 THEN
      INSERT INTO public.returned_inventory_movements (
        return_receipt_id, return_request_id, return_request_item_id,
        client_id, vendor_id, master_catalogue_item_id,
        movement_type, source_owner, source_location, destination_owner, destination_location,
        quantity, reference_number, reason, created_by
      ) VALUES (
        v_receipt.id, v_rr.id, v_rri.id,
        v_rr.client_id, v_vendor_id, v_rri.master_catalogue_item_id,
        'nido_resellable_receipt', 'client', 'client_site', 'nido', 'nido_resellable_warehouse',
        v_resellable, v_receipt_num, 'Resellable client return received into NIDO inventory', v_uid
      )
      ON CONFLICT (return_request_item_id, movement_type) DO NOTHING;
    END IF;

    IF v_damaged > 0 THEN
      INSERT INTO public.returned_inventory_movements (
        return_receipt_id, return_request_id, return_request_item_id,
        client_id, vendor_id, master_catalogue_item_id,
        movement_type, source_owner, source_location, destination_owner, destination_location,
        quantity, reference_number, reason, created_by
      ) VALUES (
        v_receipt.id, v_rr.id, v_rri.id,
        v_rr.client_id, v_vendor_id, v_rri.master_catalogue_item_id,
        'nido_damaged_quarantine', 'client', 'client_site', 'nido', 'nido_damaged_quarantine',
        v_damaged, v_receipt_num, 'Damaged return quarantined (not resellable)', v_uid
      )
      ON CONFLICT (return_request_item_id, movement_type) DO NOTHING;
    END IF;

    IF v_rejected > 0 THEN
      INSERT INTO public.returned_inventory_movements (
        return_receipt_id, return_request_id, return_request_item_id,
        client_id, vendor_id, master_catalogue_item_id,
        movement_type, source_owner, source_location, destination_owner, destination_location,
        quantity, reference_number, reason, created_by
      ) VALUES (
        v_receipt.id, v_rr.id, v_rri.id,
        v_rr.client_id, v_vendor_id, v_rri.master_catalogue_item_id,
        'rejected_at_inspection', 'client', 'client_site', 'client', 'returned_to_client_rejected',
        v_rejected, v_receipt_num, 'Rejected during return inspection', v_uid
      )
      ON CONFLICT (return_request_item_id, movement_type) DO NOTHING;
    END IF;

    IF v_oi.id IS NOT NULL THEN
      UPDATE public.procurement_order_items
      SET
        returned_qty = LEAST(quantity, COALESCE(returned_qty, 0) + v_line_qty),
        item_status = CASE
          WHEN (COALESCE(returned_qty, 0) + v_line_qty) >= quantity THEN 'Return Completed'
          ELSE 'Partially Returned'
        END
      WHERE id = v_oi.id;
    END IF;

    INSERT INTO public.item_status_history (
      order_id, procurement_order_item_id, purchase_order_item_id, sub_order_id,
      entity_type, previous_status, new_status, qty, note, actor_id, actor_name, actor_role, metadata
    ) VALUES (
      v_rr.order_id, v_rri.procurement_order_item_id, v_rri.purchase_order_item_id, v_rri.sub_order_id,
      'return_item', 'Pickup Done', 'Return Completed', v_received,
      COALESCE(p_inspection_summary, format('Inspected: %s resellable (NIDO), %s damaged (quarantine), %s rejected', v_resellable, v_damaged, v_rejected)),
      v_uid, v_actor_name, 'nido_internal',
      jsonb_build_object(
        'return_receipt_number', v_receipt_num,
        'resellable_qty', v_resellable,
        'damaged_qty', v_damaged,
        'rejected_qty', v_rejected
      )
    );
  END LOOP;

  -- Create Pending Approval credit note (never auto-issued without finance approval)
  IF p_create_credit_note AND v_credit_total > 0 AND v_rr.credit_note_id IS NULL THEN
    IF NOT (
      app.has_nido_permission('finance', 'create')
      OR app.has_nido_permission('finance', 'edit')
      OR app.has_nido_permission('sales', 'create')
      OR app.has_nido_permission('orders', 'edit')
    ) THEN
      RAISE EXCEPTION 'Forbidden: permission required to draft return credit note' USING ERRCODE = '42501';
    END IF;

    SELECT company_name INTO v_client_name FROM public.client_organizations WHERE id = v_rr.client_id;
    SELECT order_number INTO v_order_num FROM public.procurement_orders WHERE id = v_rr.order_id;
    v_cn_num := public.allocate_document_number('CN', NULL);

    INSERT INTO public.credit_notes (
      credit_note_number, party_type, client_id, party_name, source_document_number,
      reason, taxable_value, gst_amount, total_amount, status, remarks, created_by
    ) VALUES (
      v_cn_num, 'client', v_rr.client_id, COALESCE(v_client_name, 'Client'),
      COALESCE(v_order_num, v_rr.return_number),
      'Sales Return', v_credit_taxable, v_credit_gst, v_credit_total, 'Pending Approval',
      format('Pending Finance approval from Return %s (%s)', v_rr.return_number, v_receipt_num),
      v_uid
    )
    RETURNING id INTO v_cn_id;

    INSERT INTO public.credit_note_items (
      credit_note_id, description, hsn_sac, quantity, unit_price,
      taxable_value, gst_rate, gst_amount, line_total
    )
    SELECT
      v_cn_id,
      rri.product_name,
      oi.hsn_snapshot,
      (rri.accepted_resellable_qty + rri.damaged_qty)::numeric(12, 3),
      rri.unit_price,
      ROUND((rri.accepted_resellable_qty + rri.damaged_qty) * rri.unit_price, 2),
      COALESCE(oi.gst_rate, 0),
      ROUND(ROUND((rri.accepted_resellable_qty + rri.damaged_qty) * rri.unit_price, 2) * (COALESCE(oi.gst_rate, 0) / 100.0), 2),
      rri.line_credit_amount
    FROM public.return_request_items rri
    JOIN public.procurement_order_items oi ON oi.id = rri.procurement_order_item_id
    WHERE rri.return_request_id = v_rr.id
      AND (rri.accepted_resellable_qty + rri.damaged_qty) > 0;

    UPDATE public.return_request_items
    SET credit_note_id = v_cn_id, updated_at = now()
    WHERE return_request_id = v_rr.id
      AND line_credit_amount > 0;
  END IF;

  UPDATE public.return_receipts
  SET
    restocked_total_qty = v_restocked_total,
    damaged_total_qty = v_damaged_total,
    rejected_total_qty = v_rejected_total
  WHERE id = v_receipt.id
  RETURNING * INTO v_receipt;

  UPDATE public.return_requests
  SET
    status = 'Completed',
    completed_at = now(),
    credit_note_id = COALESCE(v_cn_id, credit_note_id),
    updated_at = now()
  WHERE id = v_rr.id;

  INSERT INTO public.return_status_history (
    return_request_id, previous_status, new_status, note, actor_id, actor_name
  ) VALUES (
    v_rr.id, v_rr.status, 'Completed',
    COALESCE(p_inspection_summary, format('Receipt %s completed (Credit Note %s Pending Approval)', v_receipt_num, COALESCE(v_cn_num, 'none'))),
    v_uid, v_actor_name
  );

  RETURN v_receipt;
END;
$$;

-- 6. Dedicated Finance Approval & Issuance RPC for Return Credit Notes
CREATE OR REPLACE FUNCTION public.approve_return_credit_note(
  p_return_request_id uuid,
  p_issue boolean DEFAULT false,
  p_note text DEFAULT NULL
)
RETURNS public.credit_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rr public.return_requests%ROWTYPE;
  v_cn public.credit_notes%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('finance', 'approve')
    OR app.has_nido_permission('sales', 'approve')
  ) THEN
    RAISE EXCEPTION 'Forbidden: finance or sales approve permission required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rr
  FROM public.return_requests
  WHERE id = p_return_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_rr.credit_note_id IS NULL THEN
    RAISE EXCEPTION 'No linked credit note found for return request %', p_return_request_id USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_cn
  FROM public.credit_notes
  WHERE id = v_rr.credit_note_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit note % not found', v_rr.credit_note_id USING ERRCODE = '23503';
  END IF;

  IF v_cn.status IN ('Draft', 'Pending Approval') THEN
    UPDATE public.credit_notes
    SET status = 'Approved',
        remarks = COALESCE(NULLIF(btrim(p_note), ''), remarks),
        updated_at = now()
    WHERE id = v_cn.id
    RETURNING * INTO v_cn;
  END IF;

  IF p_issue AND v_cn.status = 'Approved' THEN
    UPDATE public.credit_notes
    SET status = 'Issued',
        updated_at = now()
    WHERE id = v_cn.id
    RETURNING * INTO v_cn;

    UPDATE public.return_request_items
    SET item_status = 'Credited', updated_at = now()
    WHERE return_request_id = v_rr.id
      AND credit_note_id = v_cn.id
      AND line_credit_amount > 0;
  END IF;

  RETURN v_cn;
END;
$$;

-- 7. Explicit Return-to-Vendor (RTV) RPC when NIDO sends inspected stock back to Vendor
CREATE OR REPLACE FUNCTION public.return_stock_to_vendor(
  p_return_request_item_id uuid,
  p_qty integer,
  p_reason text DEFAULT NULL
)
RETURNS public.returned_inventory_movements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_rri public.return_request_items%ROWTYPE;
  v_rr public.return_requests%ROWTYPE;
  v_receipt public.return_receipts%ROWTYPE;
  v_poi public.purchase_order_items%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_prev_stock integer;
  v_new_stock integer;
  v_mov public.returned_inventory_movements%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT app.is_nido_internal() OR NOT (
    app.has_nido_permission('purchase_orders', 'edit')
    OR app.has_nido_permission('orders', 'edit')
  ) THEN
    RAISE EXCEPTION 'Forbidden: internal procurement permission required for RTV' USING ERRCODE = '42501';
  END IF;

  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'RTV quantity must be positive' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_rri FROM public.return_request_items WHERE id = p_return_request_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return item % not found', p_return_request_item_id USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_rr FROM public.return_requests WHERE id = v_rri.return_request_id;
  SELECT * INTO v_receipt FROM public.return_receipts WHERE return_request_id = v_rr.id ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return item must be received and inspected before RTV' USING ERRCODE = 'P0001';
  END IF;

  IF p_qty > (v_rri.accepted_resellable_qty + v_rri.damaged_qty) THEN
    RAISE EXCEPTION 'RTV quantity (%) exceeds received return quantity', p_qty USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_poi FROM public.purchase_order_items WHERE id = v_rri.purchase_order_item_id;
  SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_poi.purchase_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked Purchase Order not found for RTV' USING ERRCODE = '23503';
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'NIDO Procurement')
  INTO v_actor_name FROM public.profiles WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'NIDO Procurement');

  INSERT INTO public.returned_inventory_movements (
    return_receipt_id, return_request_id, return_request_item_id,
    client_id, vendor_id, master_catalogue_item_id,
    movement_type, source_owner, source_location, destination_owner, destination_location,
    quantity, reference_number, reason, created_by
  ) VALUES (
    v_receipt.id, v_rr.id, v_rri.id,
    v_rr.client_id, v_po.vendor_id, v_rri.master_catalogue_item_id,
    'vendor_rtv', 'nido', 'nido_return_staging', 'vendor', 'vendor_warehouse',
    p_qty, v_receipt.return_receipt_number, COALESCE(p_reason, 'Return to Vendor (RTV)'), v_uid
  )
  RETURNING * INTO v_mov;

  SELECT * INTO v_vp
  FROM public.vendor_products
  WHERE vendor_id = v_po.vendor_id
    AND master_catalogue_item_id = v_rri.master_catalogue_item_id
  FOR UPDATE;

  IF FOUND THEN
    v_prev_stock := COALESCE(v_vp.physical_stock, 0);
    v_new_stock := v_prev_stock + p_qty;
    UPDATE public.vendor_products
    SET physical_stock = v_new_stock, updated_at = now()
    WHERE id = v_vp.id;

    INSERT INTO public.inventory_transactions (
      transaction_reference, idempotency_key, transaction_type,
      master_catalogue_item_id, master_product_code, product_name,
      vendor_id, client_id, purchase_order_id, purchase_order_item_id,
      field, quantity, previous_quantity, new_quantity, performed_by, reason
    ) VALUES (
      'TXN-RTV-' || replace(v_rri.id::text, '-', ''),
      'vendor_rtv_' || v_rri.id::text,
      'Return Restocked',
      v_rri.master_catalogue_item_id,
      COALESCE(v_poi.product_code, v_poi.sku, ''),
      v_rri.product_name,
      v_po.vendor_id,
      v_rr.client_id,
      v_po.id,
      v_poi.id,
      'physicalStock',
      p_qty,
      v_prev_stock,
      v_new_stock,
      v_actor_name,
      COALESCE(p_reason, format('RTV from %s', v_receipt.return_receipt_number))
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_mov;
END;
$$;

-- 8. Harden handle_purchase_order_item_lifecycle with PO FOR UPDATE lock
CREATE OR REPLACE FUNCTION public.handle_purchase_order_item_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_po public.purchase_orders%ROWTYPE;
  v_vp public.vendor_products%ROWTYPE;
  v_is_digital boolean := false;
  v_prev_qty integer := 0;
  v_new_qty integer := 0;
  v_actor_name text;
  v_uid uuid := auth.uid();
  v_derived_order_status text;
BEGIN
  IF NEW.item_status IS NOT DISTINCT FROM OLD.item_status THEN
    RETURN NEW;
  END IF;

  -- Lock parent PO row to serialize concurrent item cancellations
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = NEW.purchase_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(email), ''), 'System')
  INTO v_actor_name
  FROM public.profiles
  WHERE id = v_uid;
  v_actor_name := COALESCE(v_actor_name, 'System');

  IF lower(COALESCE(NEW.item_status, '')) = 'cancelled'
     AND lower(COALESCE(OLD.item_status, '')) <> 'cancelled' THEN

    IF lower(COALESCE(OLD.item_status, '')) IN ('shipped', 'partially delivered', 'delivered') THEN
      RAISE EXCEPTION 'Cannot cancel PO item % because it is already %', NEW.sub_order_id, OLD.item_status
        USING ERRCODE = 'P0001';
    END IF;

    NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());

    IF NEW.master_catalogue_item_id IS NOT NULL THEN
      SELECT (lower(COALESCE(product_type, 'physical')) = 'digital')
      INTO v_is_digital
      FROM public.master_catalogue_items
      WHERE id = NEW.master_catalogue_item_id;
    END IF;

    IF COALESCE(v_po.stock_consumed, false) = true
       AND NOT COALESCE(OLD.stock_restored, false)
       AND NOT COALESCE(v_is_digital, false)
       AND COALESCE(NEW.quantity, 0) > 0 THEN

      SELECT * INTO v_vp
      FROM public.vendor_products
      WHERE vendor_id = v_po.vendor_id
        AND master_catalogue_item_id = NEW.master_catalogue_item_id
      FOR UPDATE;

      IF FOUND THEN
        v_prev_qty := COALESCE(v_vp.physical_stock, 0);
        v_new_qty := v_prev_qty + NEW.quantity;

        UPDATE public.vendor_products
        SET physical_stock = v_new_qty,
            updated_at = now()
        WHERE id = v_vp.id;

        INSERT INTO public.inventory_transactions (
          transaction_reference, idempotency_key, transaction_type,
          master_catalogue_item_id, master_product_code, product_name,
          vendor_id, client_id, purchase_order_id, purchase_order_item_id,
          field, quantity, previous_quantity, new_quantity, performed_by, reason
        ) VALUES (
          'TXN-POC-' || replace(NEW.id::text, '-', ''),
          'po_cancel_restore_' || NEW.id::text,
          'PO Cancelled',
          NEW.master_catalogue_item_id,
          COALESCE(NEW.product_code, NEW.sku, ''),
          COALESCE(NEW.product_name, 'Product'),
          v_po.vendor_id,
          v_po.client_id,
          v_po.id,
          NEW.id,
          'physicalStock',
          NEW.quantity,
          v_prev_qty,
          v_new_qty,
          v_actor_name,
          COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), 'Confirmed PO item cancelled')
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        NEW.stock_restored := true;
        NEW.stock_restored_at := now();
      END IF;
    END IF;

    IF NEW.order_item_id IS NOT NULL THEN
      UPDATE public.procurement_order_items
      SET item_status = 'Cancelled',
          cancelled_at = COALESCE(cancelled_at, now()),
          cancel_reason = COALESCE(NULLIF(btrim(NEW.cancel_reason), ''), cancel_reason)
      WHERE id = NEW.order_item_id
        AND lower(COALESCE(item_status, '')) <> 'cancelled';
    END IF;
  END IF;

  INSERT INTO public.item_status_history (
    order_id, procurement_order_item_id, purchase_order_id, purchase_order_item_id,
    sub_order_id, entity_type, previous_status, new_status, qty, reason,
    note, actor_id, actor_name, actor_role
  ) VALUES (
    v_po.order_id, NEW.order_item_id, v_po.id, NEW.id,
    NEW.sub_order_id, 'purchase_order_item', OLD.item_status, NEW.item_status, NEW.quantity,
    NEW.cancel_reason,
    format('PO %s item %s status changed from %s to %s', v_po.po_number, COALESCE(NEW.sub_order_id, NEW.id::text), COALESCE(OLD.item_status, 'Pending'), NEW.item_status),
    v_uid, v_actor_name, 'nido_internal'
  );

  IF v_po.order_id IS NOT NULL THEN
    v_derived_order_status := public.derive_procurement_order_status(v_po.order_id);
    IF v_derived_order_status IS NOT NULL THEN
      UPDATE public.procurement_orders
      SET status = v_derived_order_status, updated_at = now()
      WHERE id = v_po.order_id
        AND status IS DISTINCT FROM v_derived_order_status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_return_credit_note(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_return_credit_note(uuid, boolean, text) TO authenticated;

REVOKE ALL ON FUNCTION public.return_stock_to_vendor(uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.return_stock_to_vendor(uuid, integer, text) TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'returned_inventory_movements'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.returned_inventory_movements;
  END IF;
END
$$;
