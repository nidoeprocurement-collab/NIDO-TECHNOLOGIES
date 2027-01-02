-- Fix payment_receipts RLS policies so non-System-Owner NIDO roles
-- (such as Platform Admin) with platform_payment_receipts / payment_receipts
-- permissions can view and manage payment receipts identically to System Owner.

DROP POLICY IF EXISTS payment_receipts_select ON public.payment_receipts;
CREATE POLICY payment_receipts_select ON public.payment_receipts
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('platform_payment_receipts', 'view')
        OR app.has_nido_permission('payment_receipts', 'view')
        OR app.has_nido_permission('payments', 'view')
        OR app.has_nido_permission('invoices', 'view')
        OR app.has_nido_permission('transactions', 'view')
      )
    )
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS payment_receipts_write ON public.payment_receipts;
CREATE POLICY payment_receipts_write ON public.payment_receipts
  FOR ALL TO authenticated
  USING (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('platform_payment_receipts', 'create')
      OR app.has_nido_permission('platform_payment_receipts', 'edit')
      OR app.has_nido_permission('platform_payment_receipts', 'delete')
      OR app.has_nido_permission('payment_receipts', 'create')
      OR app.has_nido_permission('payment_receipts', 'edit')
      OR app.has_nido_permission('payment_receipts', 'delete')
      OR app.has_nido_permission('payments', 'create')
      OR app.has_nido_permission('payments', 'edit')
      OR app.has_nido_permission('invoices', 'create')
      OR app.has_nido_permission('invoices', 'edit')
    )
  )
  WITH CHECK (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('platform_payment_receipts', 'create')
      OR app.has_nido_permission('platform_payment_receipts', 'edit')
      OR app.has_nido_permission('platform_payment_receipts', 'delete')
      OR app.has_nido_permission('payment_receipts', 'create')
      OR app.has_nido_permission('payment_receipts', 'edit')
      OR app.has_nido_permission('payment_receipts', 'delete')
      OR app.has_nido_permission('payments', 'create')
      OR app.has_nido_permission('payments', 'edit')
      OR app.has_nido_permission('invoices', 'create')
      OR app.has_nido_permission('invoices', 'edit')
    )
  );
