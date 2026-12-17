-- Allow internal users with platform_vendors_orders (or vendors:edit) permissions
-- to select, insert, update, and delete Draft/active purchase_orders without
-- hitting RLS errors when operating Vendor Orders.

DROP POLICY IF EXISTS purchase_orders_select ON public.purchase_orders;
CREATE POLICY purchase_orders_select ON public.purchase_orders
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('purchase_orders', 'view')
      OR app.has_nido_permission('platform_vendors_orders', 'view')
      OR app.has_nido_permission('orders', 'view')
      OR app.has_nido_permission('vendors', 'view')
    )
  );

DROP POLICY IF EXISTS purchase_orders_insert ON public.purchase_orders;
CREATE POLICY purchase_orders_insert ON public.purchase_orders
  FOR INSERT TO authenticated
  WITH CHECK (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('purchase_orders', 'create')
      OR app.has_nido_permission('platform_vendors_orders', 'create')
      OR app.has_nido_permission('platform_vendors_orders', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  );

DROP POLICY IF EXISTS purchase_orders_update ON public.purchase_orders;
CREATE POLICY purchase_orders_update ON public.purchase_orders
  FOR UPDATE TO authenticated
  USING (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('purchase_orders', 'edit')
      OR app.has_nido_permission('platform_vendors_orders', 'edit')
      OR app.has_nido_permission('vendors', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  )
  WITH CHECK (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('purchase_orders', 'edit')
      OR app.has_nido_permission('platform_vendors_orders', 'edit')
      OR app.has_nido_permission('vendors', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  );

DROP POLICY IF EXISTS purchase_orders_delete ON public.purchase_orders;
CREATE POLICY purchase_orders_delete ON public.purchase_orders
  FOR DELETE TO authenticated
  USING (
    app.is_nido_internal()
    AND status = 'Draft'
    AND (
      app.has_nido_permission('purchase_orders', 'delete')
      OR app.has_nido_permission('platform_vendors_orders', 'delete')
      OR app.has_nido_permission('platform_vendors_orders', 'edit')
      OR app.has_nido_permission('orders', 'edit')
    )
  );
