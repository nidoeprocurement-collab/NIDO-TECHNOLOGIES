-- ============================================================================
-- NIDO Stage 6L: Recurring Bills, Organization Locations, Departments & Audit
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Recurring Bill Templates & Idempotent Generation Runs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recurring_bill_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_name text NOT NULL,
  vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  vendor_name text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('Weekly', 'Monthly', 'Quarterly', 'Half-Yearly', 'Yearly')),
  start_date date NOT NULL,
  end_date date NULL,
  next_generation_date date NOT NULL,
  last_generation_date date NULL,
  due_days integer NOT NULL DEFAULT 30 CHECK (due_days >= 0 AND due_days <= 365),
  payment_terms text NULL,
  gst_treatment text NOT NULL DEFAULT 'Registered Business',
  place_of_supply text NULL,
  is_interstate boolean NOT NULL DEFAULT false,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  discount_total numeric(12, 2) NOT NULL DEFAULT 0,
  adjustment numeric(12, 2) NOT NULL DEFAULT 0,
  subtotal numeric(12, 2) NOT NULL DEFAULT 0,
  tax_total numeric(12, 2) NOT NULL DEFAULT 0,
  grand_total numeric(12, 2) NOT NULL DEFAULT 0,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text NULL,
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Active', 'Paused', 'Cancelled', 'Completed')),
  requires_approval boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_recurring_bill_dates CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS public.recurring_bill_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.recurring_bill_templates(id) ON DELETE CASCADE,
  scheduled_for date NOT NULL,
  bill_id uuid NULL REFERENCES public.vendor_bills(id) ON DELETE SET NULL,
  bill_number text NULL,
  status text NOT NULL DEFAULT 'Generated' CHECK (status IN ('Generated', 'Skipped', 'Failed')),
  error_message text NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, scheduled_for)
);

CREATE INDEX IF NOT EXISTS idx_recurring_bill_templates_due
  ON public.recurring_bill_templates (status, next_generation_date);

CREATE INDEX IF NOT EXISTS idx_recurring_bill_runs_template
  ON public.recurring_bill_runs (template_id, generated_at DESC);

DROP TRIGGER IF EXISTS trg_recurring_bill_templates_updated_at ON public.recurring_bill_templates;
CREATE TRIGGER trg_recurring_bill_templates_updated_at
  BEFORE UPDATE ON public.recurring_bill_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.recurring_bill_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_bill_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recurring_bill_templates, public.recurring_bill_runs FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recurring_bill_templates TO authenticated;
GRANT SELECT ON TABLE public.recurring_bill_runs TO authenticated;
GRANT ALL ON TABLE public.recurring_bill_templates, public.recurring_bill_runs TO service_role;

DROP POLICY IF EXISTS recurring_bill_templates_select ON public.recurring_bill_templates;
CREATE POLICY recurring_bill_templates_select ON public.recurring_bill_templates
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('bills', 'view') OR app.has_nido_permission('finance', 'view'))
  );

DROP POLICY IF EXISTS recurring_bill_templates_insert ON public.recurring_bill_templates;
CREATE POLICY recurring_bill_templates_insert ON public.recurring_bill_templates
  FOR INSERT TO authenticated
  WITH CHECK (
    app.is_nido_internal()
    AND (app.has_nido_permission('bills', 'create') OR app.has_nido_permission('finance', 'create'))
  );

DROP POLICY IF EXISTS recurring_bill_templates_update ON public.recurring_bill_templates;
CREATE POLICY recurring_bill_templates_update ON public.recurring_bill_templates
  FOR UPDATE TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('bills', 'edit') OR app.has_nido_permission('finance', 'edit'))
  )
  WITH CHECK (
    app.is_nido_internal()
    AND (app.has_nido_permission('bills', 'edit') OR app.has_nido_permission('finance', 'edit'))
  );

DROP POLICY IF EXISTS recurring_bill_templates_delete ON public.recurring_bill_templates;
CREATE POLICY recurring_bill_templates_delete ON public.recurring_bill_templates
  FOR DELETE TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('bills', 'delete') OR app.has_nido_permission('finance', 'edit'))
  );

DROP POLICY IF EXISTS recurring_bill_runs_select ON public.recurring_bill_runs;
CREATE POLICY recurring_bill_runs_select ON public.recurring_bill_runs
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND (app.has_nido_permission('bills', 'view') OR app.has_nido_permission('finance', 'view'))
  );

CREATE OR REPLACE FUNCTION public.process_due_recurring_bills(
  p_as_of date DEFAULT CURRENT_DATE,
  p_template_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tpl public.recurring_bill_templates%ROWTYPE;
  v_bill_id uuid;
  v_bill_number text;
  v_item jsonb;
  v_qty numeric(12, 3);
  v_price numeric(12, 2);
  v_disc numeric(12, 2);
  v_gst numeric(5, 2);
  v_taxable numeric(12, 2);
  v_tax numeric(12, 2);
  v_cgst numeric(12, 2);
  v_sgst numeric(12, 2);
  v_igst numeric(12, 2);
  v_sum_sub numeric(12, 2);
  v_sum_disc numeric(12, 2);
  v_sum_cgst numeric(12, 2);
  v_sum_sgst numeric(12, 2);
  v_sum_igst numeric(12, 2);
  v_grand numeric(12, 2);
  v_next date;
  v_next_status text;
  v_count integer := 0;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF NOT (
      app.is_nido_internal()
      AND (
        app.has_nido_permission('bills', 'create')
        OR app.has_nido_permission('finance', 'create')
        OR app.has_nido_permission('finance', 'edit')
      )
    ) THEN
      RAISE EXCEPTION 'Missing permission to generate recurring bills'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  FOR v_tpl IN
    SELECT *
    FROM public.recurring_bill_templates
    WHERE status = 'Active'
      AND next_generation_date <= p_as_of
      AND (end_date IS NULL OR next_generation_date <= end_date)
      AND (p_template_id IS NULL OR id = p_template_id)
    FOR UPDATE SKIP LOCKED
  LOOP
    -- Duplicate generation guard for the scheduled_for date
    IF EXISTS (
      SELECT 1 FROM public.recurring_bill_runs
      WHERE template_id = v_tpl.id AND scheduled_for = v_tpl.next_generation_date
    ) THEN
      CONTINUE;
    END IF;

    v_sum_sub := 0;
    v_sum_disc := COALESCE(v_tpl.discount_total, 0);
    v_sum_cgst := 0;
    v_sum_sgst := 0;
    v_sum_igst := 0;

    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(v_tpl.items, '[]'::jsonb))
    LOOP
      v_qty := GREATEST(0.001, COALESCE((v_item->>'quantity')::numeric, 1));
      v_price := GREATEST(0, COALESCE((v_item->>'unitPrice')::numeric, (v_item->>'unit_price')::numeric, 0));
      v_disc := GREATEST(0, COALESCE((v_item->>'discount')::numeric, 0));
      v_gst := GREATEST(0, LEAST(100, COALESCE((v_item->>'gstRate')::numeric, (v_item->>'gst_rate')::numeric, 0)));
      v_taxable := GREATEST(0, ROUND((v_qty * v_price) - v_disc, 2));
      v_tax := ROUND(v_taxable * (v_gst / 100.0), 2);

      IF v_tpl.is_interstate THEN
        v_cgst := 0;
        v_sgst := 0;
        v_igst := v_tax;
      ELSE
        v_cgst := ROUND(v_tax / 2.0, 2);
        v_sgst := v_tax - v_cgst;
        v_igst := 0;
      END IF;

      v_sum_sub := v_sum_sub + ROUND(v_qty * v_price, 2);
      v_sum_disc := v_sum_disc + v_disc;
      v_sum_cgst := v_sum_cgst + v_cgst;
      v_sum_sgst := v_sum_sgst + v_sgst;
      v_sum_igst := v_sum_igst + v_igst;
    END LOOP;

    v_taxable := GREATEST(0, v_sum_sub - v_sum_disc);
    v_grand := GREATEST(0, v_taxable + v_sum_cgst + v_sum_sgst + v_sum_igst + COALESCE(v_tpl.adjustment, 0));
    v_bill_number := public.allocate_document_number('BILL', NULL);

    -- Always enter existing bill approval workflow (Pending Approval, never Approved/Paid)
    INSERT INTO public.vendor_bills (
      bill_number, internal_reference, vendor_id, vendor_name,
      bill_date, due_date, subtotal, total_discount, taxable_amount,
      cgst_amount, sgst_amount, igst_amount, total_tax,
      additional_charges, tds_amount, grand_total, amount_paid,
      payment_terms, notes, attachments, status, metadata, created_by
    ) VALUES (
      v_bill_number,
      'REC-' || v_tpl.id::text,
      v_tpl.vendor_id,
      v_tpl.vendor_name,
      v_tpl.next_generation_date,
      v_tpl.next_generation_date + v_tpl.due_days,
      v_sum_sub,
      v_sum_disc,
      v_taxable,
      v_sum_cgst,
      v_sum_sgst,
      v_sum_igst,
      v_sum_cgst + v_sum_sgst + v_sum_igst,
      COALESCE(v_tpl.adjustment, 0),
      0,
      v_grand,
      0,
      v_tpl.payment_terms,
      COALESCE(v_tpl.notes, 'Generated from recurring bill template: ' || v_tpl.template_name),
      COALESCE(v_tpl.attachments, '[]'::jsonb),
      'Pending Approval',
      jsonb_build_object(
        'recurring_template_id', v_tpl.id,
        'recurring_template_name', v_tpl.template_name,
        'scheduled_for', v_tpl.next_generation_date
      ),
      COALESCE(auth.uid(), v_tpl.created_by)
    )
    RETURNING id INTO v_bill_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(v_tpl.items, '[]'::jsonb))
    LOOP
      v_qty := GREATEST(0.001, COALESCE((v_item->>'quantity')::numeric, 1));
      v_price := GREATEST(0, COALESCE((v_item->>'unitPrice')::numeric, (v_item->>'unit_price')::numeric, 0));
      v_disc := GREATEST(0, COALESCE((v_item->>'discount')::numeric, 0));
      v_gst := GREATEST(0, LEAST(100, COALESCE((v_item->>'gstRate')::numeric, (v_item->>'gst_rate')::numeric, 0)));
      v_taxable := GREATEST(0, ROUND((v_qty * v_price) - v_disc, 2));
      v_tax := ROUND(v_taxable * (v_gst / 100.0), 2);
      IF v_tpl.is_interstate THEN
        v_cgst := 0; v_sgst := 0; v_igst := v_tax;
      ELSE
        v_cgst := ROUND(v_tax / 2.0, 2); v_sgst := v_tax - v_cgst; v_igst := 0;
      END IF;

      INSERT INTO public.vendor_bill_items (
        bill_id, description, sku, hsn_sac, quantity, unit_price, discount,
        gst_rate, cgst_amount, sgst_amount, igst_amount, line_total
      ) VALUES (
        v_bill_id,
        COALESCE(NULLIF(btrim(v_item->>'description'), ''), 'Recurring Line Item'),
        NULLIF(btrim(v_item->>'sku'), ''),
        NULLIF(btrim(COALESCE(v_item->>'hsnSac', v_item->>'hsn_sac')), ''),
        v_qty, v_price, v_disc, v_gst, v_cgst, v_sgst, v_igst, v_taxable + v_tax
      );
    END LOOP;

    INSERT INTO public.recurring_bill_runs (
      template_id, scheduled_for, bill_id, bill_number, status
    ) VALUES (
      v_tpl.id, v_tpl.next_generation_date, v_bill_id, v_bill_number, 'Generated'
    );

    v_next := CASE v_tpl.frequency
      WHEN 'Weekly' THEN (v_tpl.next_generation_date + interval '7 days')::date
      WHEN 'Monthly' THEN (v_tpl.next_generation_date + interval '1 month')::date
      WHEN 'Quarterly' THEN (v_tpl.next_generation_date + interval '3 months')::date
      WHEN 'Half-Yearly' THEN (v_tpl.next_generation_date + interval '6 months')::date
      ELSE (v_tpl.next_generation_date + interval '1 year')::date
    END;

    v_next_status := CASE
      WHEN v_tpl.end_date IS NOT NULL AND v_next > v_tpl.end_date THEN 'Completed'
      ELSE 'Active'
    END;

    UPDATE public.recurring_bill_templates
    SET last_generation_date = v_tpl.next_generation_date,
        next_generation_date = v_next,
        status = v_next_status,
        updated_at = now()
    WHERE id = v_tpl.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.process_due_recurring_bills(date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_due_recurring_bills(date, uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Organization Locations & Departments (Separated nido_org vs client_org)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organization_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL CHECK (scope_type IN ('nido_org', 'client_org')),
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE CASCADE,
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  location_code text NOT NULL,
  name text NOT NULL,
  address_line1 text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT '',
  pincode text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT 'India',
  contact_name text NOT NULL DEFAULT '',
  contact_email text NOT NULL DEFAULT '',
  contact_phone text NOT NULL DEFAULT '',
  is_primary boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  assigned_user_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_org_locations_scope CHECK (
    (scope_type = 'nido_org' AND nido_org_id IS NOT NULL AND client_id IS NULL)
    OR (scope_type = 'client_org' AND client_id IS NOT NULL AND nido_org_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_org_locations_nido_code
  ON public.organization_locations (nido_org_id, lower(btrim(location_code)))
  WHERE nido_org_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_locations_client_code
  ON public.organization_locations (client_id, lower(btrim(location_code)))
  WHERE client_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.organization_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL CHECK (scope_type IN ('nido_org', 'client_org')),
  nido_org_id uuid NULL REFERENCES public.nido_organizations(id) ON DELETE CASCADE,
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  location_id uuid NULL REFERENCES public.organization_locations(id) ON DELETE SET NULL,
  department_code text NOT NULL,
  name text NOT NULL,
  head_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  head_name text NOT NULL DEFAULT '',
  assigned_user_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_org_departments_scope CHECK (
    (scope_type = 'nido_org' AND nido_org_id IS NOT NULL AND client_id IS NULL)
    OR (scope_type = 'client_org' AND client_id IS NOT NULL AND nido_org_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_org_departments_nido_code
  ON public.organization_departments (nido_org_id, lower(btrim(department_code)))
  WHERE nido_org_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_departments_client_code
  ON public.organization_departments (client_id, lower(btrim(department_code)))
  WHERE client_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_org_locations_updated_at ON public.organization_locations;
CREATE TRIGGER trg_org_locations_updated_at
  BEFORE UPDATE ON public.organization_locations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_org_departments_updated_at ON public.organization_departments;
CREATE TRIGGER trg_org_departments_updated_at
  BEFORE UPDATE ON public.organization_departments
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.organization_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_departments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organization_locations, public.organization_departments FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organization_locations, public.organization_departments TO authenticated;
GRANT ALL ON TABLE public.organization_locations, public.organization_departments TO service_role;

DROP POLICY IF EXISTS org_locations_select ON public.organization_locations;
CREATE POLICY org_locations_select ON public.organization_locations
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    OR (scope_type = 'client_org' AND client_id = app.current_client_id())
  );

DROP POLICY IF EXISTS org_locations_write ON public.organization_locations;
CREATE POLICY org_locations_write ON public.organization_locations
  FOR ALL TO authenticated
  USING (
    (app.is_nido_internal() AND (app.is_system_owner() OR app.has_nido_permission('configuration', 'configure')))
    OR (scope_type = 'client_org' AND client_id = app.current_client_id() AND app.is_client_admin())
  )
  WITH CHECK (
    (app.is_nido_internal() AND (app.is_system_owner() OR app.has_nido_permission('configuration', 'configure')))
    OR (scope_type = 'client_org' AND client_id = app.current_client_id() AND app.is_client_admin())
  );

DROP POLICY IF EXISTS org_departments_select ON public.organization_departments;
CREATE POLICY org_departments_select ON public.organization_departments
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    OR (scope_type = 'client_org' AND client_id = app.current_client_id())
  );

DROP POLICY IF EXISTS org_departments_write ON public.organization_departments;
CREATE POLICY org_departments_write ON public.organization_departments
  FOR ALL TO authenticated
  USING (
    (app.is_nido_internal() AND (app.is_system_owner() OR app.has_nido_permission('configuration', 'configure') OR app.has_nido_permission('users', 'edit')))
    OR (scope_type = 'client_org' AND client_id = app.current_client_id() AND app.is_client_admin())
  )
  WITH CHECK (
    (app.is_nido_internal() AND (app.is_system_owner() OR app.has_nido_permission('configuration', 'configure') OR app.has_nido_permission('users', 'edit')))
    OR (scope_type = 'client_org' AND client_id = app.current_client_id() AND app.is_client_admin())
  );

-- ----------------------------------------------------------------------------
-- 3. Audit Triggers for Stage 6L Operational Modules
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_stage6l_operational_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.nido_provisioning_audit (
    event_type, outcome, actor_auth_user_id, target_scope, details
  ) VALUES (
    TG_TABLE_NAME || '_change',
    'success',
    auth.uid(),
    'nido_internal',
    jsonb_build_object(
      'table', TG_TABLE_NAME,
      'operation', TG_OP,
      'record_id', COALESCE(NEW.id, OLD.id)
    )
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_recurring_bill_templates ON public.recurring_bill_templates;
CREATE TRIGGER trg_audit_recurring_bill_templates
  AFTER INSERT OR UPDATE OR DELETE ON public.recurring_bill_templates
  FOR EACH ROW EXECUTE FUNCTION public.audit_stage6l_operational_change();

DROP TRIGGER IF EXISTS trg_audit_organization_locations ON public.organization_locations;
CREATE TRIGGER trg_audit_organization_locations
  AFTER INSERT OR UPDATE OR DELETE ON public.organization_locations
  FOR EACH ROW EXECUTE FUNCTION public.audit_stage6l_operational_change();

DROP TRIGGER IF EXISTS trg_audit_organization_departments ON public.organization_departments;
CREATE TRIGGER trg_audit_organization_departments
  AFTER INSERT OR UPDATE OR DELETE ON public.organization_departments
  FOR EACH ROW EXECUTE FUNCTION public.audit_stage6l_operational_change();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'nido_process_due_recurring_bills') THEN
      PERFORM cron.schedule(
        'nido_process_due_recurring_bills',
        '0 1 * * *',
        'SELECT public.process_due_recurring_bills();'
      );
    END IF;
  END IF;
END;
$$;
