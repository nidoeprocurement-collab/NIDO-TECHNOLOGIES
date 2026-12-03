-- NIDO Stage 6C — Enable pg_cron (if permitted) and schedule expired stock reservation sweep
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'cron' AND p.proname = 'schedule') THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'nido_release_expired_stock_reservations';

    PERFORM cron.schedule(
      'nido_release_expired_stock_reservations',
      '*/5 * * * *',
      'SELECT public.release_expired_stock_reservations();'
    );
  END IF;
END $$;

COMMIT;
