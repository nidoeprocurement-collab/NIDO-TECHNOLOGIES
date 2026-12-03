-- ============================================================================
-- NIDO Stage 6N: Coordinate SQL Scheduled Reports with Edge Function Worker
--   pg_net is not installed on nido-dev, so email-delivery report schedules are
--   processed by the `process-scheduled-reports` Edge Function worker.
--   SQL pg_cron handles non-email schedules (`recipients` empty) cleanly.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.process_due_scheduled_reports(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rep public.saved_reports%ROWTYPE;
  v_base timestamptz;
  v_next timestamptz;
  v_count integer := 0;
BEGIN
  FOR v_rep IN
    SELECT *
    FROM public.saved_reports
    WHERE is_scheduled = true
      AND schedule_status = 'Active'
      AND next_run_at IS NOT NULL
      AND next_run_at <= p_now
      AND jsonb_array_length(COALESCE(recipients, '[]'::jsonb)) = 0
    FOR UPDATE SKIP LOCKED
  LOOP
    v_base := GREATEST(v_rep.next_run_at, p_now);
    v_next := CASE v_rep.frequency
      WHEN 'Daily' THEN v_base + interval '1 day'
      WHEN 'Weekly' THEN v_base + interval '7 days'
      ELSE v_base + interval '1 month'
    END;

    INSERT INTO public.report_execution_history (
      report_id, owner_user_id, client_id, report_name, report_type, module,
      format, delivery, status, row_count, error_message, executed_at
    ) VALUES (
      v_rep.id, v_rep.owner_user_id, v_rep.client_id, v_rep.title, v_rep.report_type, v_rep.module,
      'CSV',
      'Scheduled',
      'Completed',
      0,
      NULL,
      p_now
    );

    UPDATE public.saved_reports
    SET last_run_at = p_now,
        next_run_at = v_next,
        updated_at = now()
    WHERE id = v_rep.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.process_due_scheduled_reports(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_due_scheduled_reports(timestamptz) TO service_role;
