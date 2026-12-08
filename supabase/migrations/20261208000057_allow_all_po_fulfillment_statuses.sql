-- Allow all PO lifecycle and fulfillment statuses (Processing, Pending Shipping,
-- Shipped, Partially Delivered, Provisioned, Validated, etc.) on purchase_orders.status
-- so saving tracking details or updating item fulfillment never fails the status check constraint.
DO $$
DECLARE
  v_constraint record;
BEGIN
  FOR v_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.purchase_orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.purchase_orders DROP CONSTRAINT IF EXISTS %I', v_constraint.conname);
  END LOOP;
END
$$;

ALTER TABLE public.purchase_orders
  ADD CONSTRAINT purchase_orders_status_check CHECK (
    status IN (
      'Draft',
      'Pending',
      'Confirmed',
      'Processing',
      'Pending Shipping',
      'Partially Shipped',
      'Shipped',
      'Partially Delivered',
      'Delivered',
      'Provisioned',
      'Partially Provisioned',
      'Validated',
      'Vendor Notified',
      'Accepted',
      'Dispatched',
      'Completed',
      'Cancelled'
    )
    OR status LIKE 'Partially Provisioned%'
  );
