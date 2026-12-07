-- Allow authenticated client portal users to read master_catalogue_items rows
-- that are actively assigned and published in their organization's client_catalogue_items.
-- Without this, PostgREST joins from client_catalogue_items -> master_catalogue_items
-- return null for portal users, stripping product_type, physical_type, category, and images.

DROP POLICY IF EXISTS master_catalogue_items_select ON public.master_catalogue_items;

CREATE POLICY master_catalogue_items_select ON public.master_catalogue_items
  FOR SELECT TO authenticated
  USING (
    (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('master_catalogue', 'view')
        OR app.has_nido_permission('platform_configuration_master_catalogue', 'view')
        OR app.has_nido_permission('vendors', 'view')
        OR app.has_nido_permission('platform_vendors', 'view')
        OR app.has_nido_permission('clients', 'view')
        OR app.has_nido_permission('platform_clients', 'view')
      )
    )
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
