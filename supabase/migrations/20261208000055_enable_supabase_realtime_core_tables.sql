-- Enable Supabase Realtime (postgres_changes) for core operational tables
-- so changes made in one session/tab propagate to other open sessions automatically.

DO $$
DECLARE
  tbl text;
  tables_to_add text[] := ARRAY[
    'client_organizations',
    'master_catalogue_items',
    'client_catalogue_items',
    'vendors',
    'vendor_products',
    'client_pricing_settings',
    'client_price_slabs',
    'client_invoices',
    'procurement_orders',
    'purchase_orders',
    'goods_receipts',
    'delivery_tracking',
    'support_tickets',
    'notifications',
    'cart_items'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables_to_add LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = tbl
    ) AND NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END
$$;
