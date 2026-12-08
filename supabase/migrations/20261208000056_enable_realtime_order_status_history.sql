-- Enable Supabase Realtime on order_status_history so order notes and process
-- updates added in the Client Portal, Order Details, or PO Details sync live.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'order_status_history'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'order_status_history'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.order_status_history;
    END IF;
  END IF;
END
$$;
