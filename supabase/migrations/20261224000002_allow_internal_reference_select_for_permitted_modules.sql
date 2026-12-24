-- Allow authenticated internal NIDO users to SELECT shared reference data
-- (client_organizations, client_users, vendors, vendor_products, master_catalogue_items,
-- client_catalogue_items) so any module a user is permitted to operate (e.g. My Renewals,
-- My Orders, Shop, Quotes, Sales Orders, Invoices, Purchase Orders, Bills, Payments, Support)
-- can load client, vendor, and catalogue selections without requiring standalone Clients/Vendors
-- module permissions. Write policies remain strictly gated by module permissions, and client
-- portal users remain strictly isolated to their own client_id.

-- 1. client_organizations
DROP POLICY IF EXISTS client_organizations_select ON public.client_organizations;
CREATE POLICY client_organizations_select ON public.client_organizations
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    OR id = app.current_client_id()
  );

-- 2. client_users
DROP POLICY IF EXISTS client_users_select ON public.client_users;
CREATE POLICY client_users_select ON public.client_users
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    OR (client_id = app.current_client_id() AND (app.is_client_admin() OR auth_user_id = auth.uid()))
  );

-- 3. vendors
DROP POLICY IF EXISTS vendors_select ON public.vendors;
CREATE POLICY vendors_select ON public.vendors
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
  );

-- 4. vendor_products
DROP POLICY IF EXISTS vendor_products_select ON public.vendor_products;
CREATE POLICY vendor_products_select ON public.vendor_products
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
  );

-- 5. master_catalogue_items
DROP POLICY IF EXISTS master_catalogue_items_select ON public.master_catalogue_items;
CREATE POLICY master_catalogue_items_select ON public.master_catalogue_items
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    OR EXISTS (
      SELECT 1
      FROM public.client_catalogue_items cci
      WHERE cci.master_catalogue_item_id = master_catalogue_items.id
        AND cci.client_id = app.current_client_id()
        AND cci.publish_status = 'published'
        AND cci.status = 'Active'
        AND cci.visibility = 'visible'
    )
  );

-- 6. client_catalogue_items
DROP POLICY IF EXISTS client_catalogue_select ON public.client_catalogue_items;
CREATE POLICY client_catalogue_select ON public.client_catalogue_items
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    OR (
      client_id = app.current_client_id()
      AND publish_status = 'published'
      AND status = 'Active'
      AND visibility = 'visible'
    )
  );

-- 7. client_renewals (also allow renewals / platform_my_requests_renewals permissions)
DROP POLICY IF EXISTS client_renewals_select ON public.client_renewals;
CREATE POLICY client_renewals_select ON public.client_renewals
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('clients', 'view')
        OR app.has_nido_permission('orders', 'view')
        OR app.has_nido_permission('renewals', 'view')
        OR app.has_nido_permission('platform_my_requests_renewals', 'view')
        OR app.has_nido_permission('platform_my_requests_orders', 'view')
      )
    )
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS client_renewals_write ON public.client_renewals;
CREATE POLICY client_renewals_write ON public.client_renewals
  FOR ALL TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('clients', 'edit')
        OR app.has_nido_permission('orders', 'edit')
        OR app.has_nido_permission('renewals', 'edit')
        OR app.has_nido_permission('renewals', 'create')
        OR app.has_nido_permission('platform_my_requests_renewals', 'edit')
        OR app.has_nido_permission('platform_my_requests_renewals', 'create')
      )
    )
    OR (app.is_client_admin() AND client_id = app.current_client_id())
  )
  WITH CHECK (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('clients', 'edit')
        OR app.has_nido_permission('orders', 'edit')
        OR app.has_nido_permission('renewals', 'edit')
        OR app.has_nido_permission('renewals', 'create')
        OR app.has_nido_permission('platform_my_requests_renewals', 'edit')
        OR app.has_nido_permission('platform_my_requests_renewals', 'create')
      )
    )
    OR (app.is_client_admin() AND client_id = app.current_client_id())
  );
