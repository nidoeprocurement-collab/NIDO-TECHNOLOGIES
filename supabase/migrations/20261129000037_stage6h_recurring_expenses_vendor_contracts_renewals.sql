-- ============================================================================
-- NIDO Stage 6H: Recurring Expenses, Vendor Contracts (+ Private Storage),
-- and Client Renewals
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Recurring Expenses + Idempotent Scheduled Generation
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recurring_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE SET NULL,
  profile_name text NOT NULL,
  expense_account text NOT NULL,
  vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  vendor_name text NOT NULL DEFAULT '',
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE RESTRICT,
  customer_name text NOT NULL DEFAULT '',
  frequency text NOT NULL DEFAULT 'Monthly' CHECK (frequency IN ('Weekly', 'Monthly', 'Quarterly')),
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  end_date date NULL,
  never_expires boolean NOT NULL DEFAULT true,
  next_expense_date date NOT NULL DEFAULT CURRENT_DATE,
  last_expense_date date NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'STOPPED')),
  amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  paid_through text NOT NULL DEFAULT 'Petty Cash',
  tax_label text NOT NULL DEFAULT '',
  tax_percent numeric(5, 2) NOT NULL DEFAULT 0,
  amount_is text NOT NULL DEFAULT 'Tax Exclusive' CHECK (amount_is IN ('Tax Inclusive', 'Tax Exclusive')),
  gst_treatment text NOT NULL DEFAULT '',
  billable boolean NOT NULL DEFAULT false,
  projects text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  reporting_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_expense_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.recurring_expense_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recurring_expense_id uuid NOT NULL REFERENCES public.recurring_expenses(id) ON DELETE CASCADE,
  expense_id uuid NOT NULL REFERENCES public.expenses(id) ON DELETE RESTRICT,
  run_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recurring_expense_id, run_date)
);

ALTER TABLE public.recurring_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_expense_generations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recurring_expenses, public.recurring_expense_generations FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recurring_expenses TO authenticated;
GRANT SELECT ON TABLE public.recurring_expense_generations TO authenticated;
GRANT ALL ON TABLE public.recurring_expenses, public.recurring_expense_generations TO service_role;

DROP POLICY IF EXISTS recurring_expenses_select ON public.recurring_expenses;
CREATE POLICY recurring_expenses_select ON public.recurring_expenses FOR SELECT TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('expenses', 'view')));

DROP POLICY IF EXISTS recurring_expenses_write ON public.recurring_expenses;
CREATE POLICY recurring_expenses_write ON public.recurring_expenses FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'edit') OR app.has_nido_permission('expenses', 'edit') OR app.has_nido_permission('finance', 'create')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('finance', 'edit') OR app.has_nido_permission('expenses', 'create') OR app.has_nido_permission('finance', 'create')));

DROP POLICY IF EXISTS recurring_expense_generations_select ON public.recurring_expense_generations;
CREATE POLICY recurring_expense_generations_select ON public.recurring_expense_generations FOR SELECT TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('finance', 'view') OR app.has_nido_permission('expenses', 'view')));

CREATE OR REPLACE FUNCTION public.generate_due_recurring_expenses(p_run_date date DEFAULT CURRENT_DATE)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rec public.recurring_expenses%ROWTYPE;
  v_exp_num text;
  v_exp_id uuid;
  v_next_date date;
  v_count integer := 0;
BEGIN
  FOR v_rec IN
    SELECT *
    FROM public.recurring_expenses
    WHERE status = 'ACTIVE'
      AND next_expense_date <= p_run_date
      AND (never_expires = true OR end_date IS NULL OR next_expense_date <= end_date)
    FOR UPDATE SKIP LOCKED
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.recurring_expense_generations
      WHERE recurring_expense_id = v_rec.id AND run_date = v_rec.next_expense_date
    ) THEN
      CONTINUE;
    END IF;

    v_exp_num := public.allocate_document_number('EXP', NULL);

    INSERT INTO public.expenses (
      expense_number, client_id, vendor_id, expense_date, expense_account,
      reference_number, vendor_name, paid_through, customer_name,
      status, approval_status, amount, expense_type, sac, gst_treatment,
      source_of_supply, destination_of_supply, reverse_charge, tax_label,
      tax_percent, tax_amount, amount_is, invoice_number, notes,
      reporting_tags, receipts, audit_history, created_by_name, created_by
    ) VALUES (
      v_exp_num, v_rec.client_id, v_rec.vendor_id, v_rec.next_expense_date, v_rec.expense_account,
      v_exp_num, v_rec.vendor_name, v_rec.paid_through, v_rec.customer_name,
      CASE WHEN v_rec.billable THEN 'BILLABLE' ELSE 'NON-BILLABLE' END,
      'Pending', v_rec.amount, 'Services', '', v_rec.gst_treatment,
      '', '', false, v_rec.tax_label,
      v_rec.tax_percent,
      ROUND(v_rec.amount * (v_rec.tax_percent / 100.0), 2),
      v_rec.amount_is, '', v_rec.notes,
      v_rec.reporting_tags, '[]'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'timestamp', now(),
        'action', 'Recurring expense generated',
        'profileName', v_rec.profile_name
      )),
      'Recurring Schedule', v_rec.created_by
    )
    RETURNING id INTO v_exp_id;

    INSERT INTO public.recurring_expense_generations (recurring_expense_id, expense_id, run_date)
    VALUES (v_rec.id, v_exp_id, v_rec.next_expense_date);

    v_next_date := CASE v_rec.frequency
      WHEN 'Weekly' THEN (v_rec.next_expense_date + interval '7 days')::date
      WHEN 'Quarterly' THEN (v_rec.next_expense_date + interval '3 months')::date
      ELSE (v_rec.next_expense_date + interval '1 month')::date
    END;

    UPDATE public.recurring_expenses
    SET last_expense_date = v_rec.next_expense_date,
        next_expense_date = v_next_date,
        created_expense_ids = COALESCE(created_expense_ids, '[]'::jsonb) || to_jsonb(v_exp_id::text),
        history = jsonb_build_array(jsonb_build_object(
          'id', gen_random_uuid()::text,
          'timestamp', now()::text,
          'message', format('Generated expense %s for %s', v_exp_num, v_rec.next_expense_date),
          'by', 'Scheduler',
          'expenseId', v_exp_id::text
        )) || COALESCE(history, '[]'::jsonb),
        updated_at = now()
    WHERE id = v_rec.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_due_recurring_expenses(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_due_recurring_expenses(date) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'nido_generate_due_recurring_expenses') THEN
      PERFORM cron.schedule(
        'nido_generate_due_recurring_expenses',
        '15 0 * * *',
        'SELECT public.generate_due_recurring_expenses();'
      );
    END IF;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Vendor Contracts + Private Storage Bucket
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vendor_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_ref text NOT NULL UNIQUE,
  vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  vendor_name text NOT NULL DEFAULT '',
  title text NOT NULL,
  contract_type text NOT NULL DEFAULT 'Annual Supply',
  start_date date NULL,
  end_date date NULL,
  contract_value numeric(14, 2) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'INR',
  payment_terms text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Draft', 'Pending Approval', 'Expired', 'Terminated', 'Archived')),
  auto_renewal boolean NOT NULL DEFAULT false,
  renewal_reminder text NOT NULL DEFAULT '',
  owner_name text NOT NULL DEFAULT '',
  approved_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz NULL,
  contacts jsonb NOT NULL DEFAULT '{}'::jsonb,
  terms jsonb NOT NULL DEFAULT '{}'::jsonb,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  archived boolean NOT NULL DEFAULT false,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vendor_contracts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vendor_contracts FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.vendor_contracts TO authenticated;
GRANT ALL ON TABLE public.vendor_contracts TO service_role;

DROP POLICY IF EXISTS vendor_contracts_select ON public.vendor_contracts;
CREATE POLICY vendor_contracts_select ON public.vendor_contracts FOR SELECT TO authenticated
  USING (app.is_nido_internal() AND app.has_nido_permission('vendors', 'view'));

DROP POLICY IF EXISTS vendor_contracts_write ON public.vendor_contracts;
CREATE POLICY vendor_contracts_write ON public.vendor_contracts FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('vendors', 'edit') OR app.has_nido_permission('vendors', 'create')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('vendors', 'edit') OR app.has_nido_permission('vendors', 'create')));

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'vendor-contracts',
  'vendor-contracts',
  false,
  10485760,
  ARRAY[
    'application/pdf',
    'image/png',
    'image/jpeg',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS vendor_contracts_storage_select ON storage.objects;
CREATE POLICY vendor_contracts_storage_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'vendor-contracts' AND app.is_nido_internal() AND app.has_nido_permission('vendors', 'view'));

DROP POLICY IF EXISTS vendor_contracts_storage_insert ON storage.objects;
CREATE POLICY vendor_contracts_storage_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'vendor-contracts' AND app.is_nido_internal() AND (app.has_nido_permission('vendors', 'edit') OR app.has_nido_permission('vendors', 'create')));

DROP POLICY IF EXISTS vendor_contracts_storage_delete ON storage.objects;
CREATE POLICY vendor_contracts_storage_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'vendor-contracts' AND app.is_nido_internal() AND app.has_nido_permission('vendors', 'delete'));

-- ----------------------------------------------------------------------------
-- 3. Client Renewals (Tenant-Isolated)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_renewals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.client_organizations(id) ON DELETE RESTRICT,
  client_name text NOT NULL,
  order_id text NULL,
  sub_order_id text NULL,
  license_ref text NULL,
  product_name text NOT NULL,
  brand text NOT NULL DEFAULT 'other',
  license_type text NOT NULL DEFAULT '',
  seats text NOT NULL DEFAULT '',
  renewal_date date NULL,
  current_expiry_date date NULL,
  renewal_start_date date NULL,
  renewal_term text NOT NULL DEFAULT '',
  amount numeric(12, 2) NOT NULL DEFAULT 0,
  auto_renew text NOT NULL DEFAULT 'Disabled' CHECK (auto_renew IN ('Enabled', 'Disabled')),
  status text NOT NULL DEFAULT 'Upcoming' CHECK (status IN ('Upcoming', 'Due Soon', 'Overdue', 'Renewed', 'Cancelled')),
  reminder_days integer NOT NULL DEFAULT 30,
  last_reminded_at timestamptz NULL,
  notes text NOT NULL DEFAULT '',
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, order_id, sub_order_id)
);

ALTER TABLE public.client_renewals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.client_renewals FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.client_renewals TO authenticated;
GRANT ALL ON TABLE public.client_renewals TO service_role;

DROP POLICY IF EXISTS client_renewals_select ON public.client_renewals;
CREATE POLICY client_renewals_select ON public.client_renewals FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND (app.has_nido_permission('clients', 'view') OR app.has_nido_permission('orders', 'view')))
    OR client_id = app.current_client_id()
  );

DROP POLICY IF EXISTS client_renewals_write ON public.client_renewals;
CREATE POLICY client_renewals_write ON public.client_renewals FOR ALL TO authenticated
  USING (
    (app.is_nido_internal() AND (app.has_nido_permission('clients', 'edit') OR app.has_nido_permission('orders', 'edit')))
    OR (app.is_client_admin() AND client_id = app.current_client_id())
  )
  WITH CHECK (
    (app.is_nido_internal() AND (app.has_nido_permission('clients', 'edit') OR app.has_nido_permission('orders', 'edit')))
    OR (app.is_client_admin() AND client_id = app.current_client_id())
  );
