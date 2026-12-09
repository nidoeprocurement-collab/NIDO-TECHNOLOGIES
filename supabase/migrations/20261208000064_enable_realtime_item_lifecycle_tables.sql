-- Migration 20261208000064: Enable Supabase Realtime for item-level lifecycle and return tables.

DO $$
DECLARE
  tbl text;
  tables_to_add text[] := ARRAY[
    'procurement_order_items',
    'purchase_order_items',
    'item_status_history',
    'return_requests',
    'return_request_items',
    'return_status_history',
    'return_receipts',
    'credit_notes'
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
