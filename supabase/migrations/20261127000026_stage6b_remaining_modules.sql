-- Stage 6B Priority 2: Centralized Supabase persistence for remaining modules
-- (Contracts, Service Requests, Support Tickets, SLA Alerts, Quotes,
--  Sales Orders, Recurring Invoices, Payment Receipts, Expenses).
-- Target: nido-dev (eicjhhmkpqcnmwrfztit) ONLY during development.

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Client Contracts
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_number text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  client_name text NOT NULL DEFAULT '',
  contract_name text NOT NULL,
  contract_type text NOT NULL DEFAULT 'Master Service Agreement',
  start_date date,
  end_date date,
  contract_value numeric(14,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Draft','Active','Expired','Archived','Terminated')),
  terms_conditions text NOT NULL DEFAULT '',
  sections jsonb NOT NULL DEFAULT '{}'::jsonb,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_client_contracts_client ON public.client_contracts (client_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_client_contracts_updated_at ON public.client_contracts;
CREATE TRIGGER trg_client_contracts_updated_at
  BEFORE UPDATE ON public.client_contracts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Service Requests
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.service_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  request_type text NOT NULL,
  item_asset text NOT NULL DEFAULT '',
  asset_tag text NOT NULL DEFAULT '',
  location text NOT NULL DEFAULT '',
  request_date text NOT NULL DEFAULT '',
  request_date_ts bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'Open',
  priority text NOT NULL DEFAULT 'Medium',
  next_appointment text NOT NULL DEFAULT '',
  requested_by text NOT NULL DEFAULT '',
  requested_by_id text,
  requested_by_email text,
  department text,
  assigned_to text,
  assigned_role text,
  auto_assigned boolean NOT NULL DEFAULT false,
  resolution_notes text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_service_requests_client ON public.service_requests (client_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_service_requests_updated_at ON public.service_requests;
CREATE TRIGGER trg_service_requests_updated_at
  BEFORE UPDATE ON public.service_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Support Tickets
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  client_name text NOT NULL DEFAULT '',
  subject text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'General',
  priority text NOT NULL DEFAULT 'medium',
  status text NOT NULL DEFAULT 'open',
  created_date text NOT NULL DEFAULT '',
  created_by_name text,
  created_by_id text,
  created_by_email text,
  department text,
  assigned_to text,
  assigned_role text,
  resolution_notes text NOT NULL DEFAULT '',
  comments jsonb NOT NULL DEFAULT '[]'::jsonb,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_client ON public.support_tickets (client_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_support_tickets_updated_at ON public.support_tickets;
CREATE TRIGGER trg_support_tickets_updated_at
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. SLA Alerts (Unique alert_key prevents duplicate alerts)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sla_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_key text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  rule_name text NOT NULL DEFAULT '',
  threshold_minutes integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  due_at timestamptz,
  responded_at timestamptz,
  resolved_at timestamptz,
  breached boolean NOT NULL DEFAULT false,
  escalated boolean NOT NULL DEFAULT false,
  dismissed_by_auth_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  dismissed_at timestamptz,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sla_alerts_client ON public.sla_alerts (client_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_sla_alerts_updated_at ON public.sla_alerts;
CREATE TRIGGER trg_sla_alerts_updated_at
  BEFORE UPDATE ON public.sla_alerts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Sales Quotes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_number text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE SET NULL,
  client_name text NOT NULL,
  quote_date date NOT NULL DEFAULT CURRENT_DATE,
  valid_till date,
  contact_person text NOT NULL DEFAULT '',
  billing_address text NOT NULL DEFAULT '',
  shipping_address text NOT NULL DEFAULT '',
  emails jsonb NOT NULL DEFAULT '[]'::jsonb,
  line_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  gst_slabs jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  total_tax numeric(14,2) NOT NULL DEFAULT 0,
  adjustment numeric(14,2) NOT NULL DEFAULT 0,
  shipping_charges numeric(14,2) NOT NULL DEFAULT 0,
  shipping_gst_included boolean,
  grand_total numeric(14,2) NOT NULL DEFAULT 0,
  terms_conditions text NOT NULL DEFAULT '',
  customer_notes text NOT NULL DEFAULT '',
  supporting_docs jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Sent to Client','Accepted','Rejected')),
  client_gstin text,
  place_of_supply text,
  archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_quotes_client ON public.sales_quotes (client_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_sales_quotes_updated_at ON public.sales_quotes;
CREATE TRIGGER trg_sales_quotes_updated_at
  BEFORE UPDATE ON public.sales_quotes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Sales Orders (distinct from procurement_orders)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  quote_id uuid REFERENCES public.sales_quotes(id) ON DELETE SET NULL,
  quote_number text,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE SET NULL,
  client_name text NOT NULL,
  order_date date NOT NULL DEFAULT CURRENT_DATE,
  delivery_date date,
  contact_person text NOT NULL DEFAULT '',
  billing_address text NOT NULL DEFAULT '',
  shipping_address text NOT NULL DEFAULT '',
  emails jsonb NOT NULL DEFAULT '[]'::jsonb,
  line_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  gst_slabs jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  total_tax numeric(14,2) NOT NULL DEFAULT 0,
  adjustment numeric(14,2) NOT NULL DEFAULT 0,
  shipping_charges numeric(14,2) NOT NULL DEFAULT 0,
  grand_total numeric(14,2) NOT NULL DEFAULT 0,
  terms_conditions text NOT NULL DEFAULT '',
  customer_notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Confirmed','Processing','Completed','Cancelled')),
  client_gstin text,
  place_of_supply text,
  assigned_to text,
  assigned_role text,
  assigned_department text,
  fulfillment_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  archived boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_orders_client ON public.sales_orders (client_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_sales_orders_updated_at ON public.sales_orders;
CREATE TRIGGER trg_sales_orders_updated_at
  BEFORE UPDATE ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. Recurring Invoices
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recurring_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_name text NOT NULL,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE SET NULL,
  client_name text NOT NULL,
  client_gstin text,
  billing_address text,
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  tax_amount numeric(14,2) NOT NULL DEFAULT 0,
  grand_total numeric(14,2) NOT NULL DEFAULT 0,
  frequency text NOT NULL CHECK (frequency IN ('daily','weekly','monthly','quarterly','yearly')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','completed','expired')),
  start_date date NOT NULL,
  end_date date,
  next_invoice_date date NOT NULL,
  last_invoice_date date,
  payment_terms text NOT NULL DEFAULT 'Net 30',
  notes text,
  invoice_template jsonb NOT NULL DEFAULT '{}'::jsonb,
  invoices_sent integer NOT NULL DEFAULT 0,
  generated_invoices jsonb NOT NULL DEFAULT '[]'::jsonb,
  execution_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_recurring_invoices_client ON public.recurring_invoices (client_id, next_invoice_date);
DROP TRIGGER IF EXISTS trg_recurring_invoices_updated_at ON public.recurring_invoices;
CREATE TRIGGER trg_recurring_invoices_updated_at
  BEFORE UPDATE ON public.recurring_invoices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 8. Payment Receipts
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_number text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE SET NULL,
  invoice_id uuid REFERENCES public.client_invoices(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  invoice_number text NOT NULL DEFAULT '',
  payment_date date NOT NULL DEFAULT CURRENT_DATE,
  payment_mode text NOT NULL DEFAULT 'Bank Transfer',
  amount_received numeric(14,2) NOT NULL DEFAULT 0,
  tax_deducted text NOT NULL DEFAULT 'no' CHECK (tax_deducted IN ('no','tds')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','paid')),
  archived boolean NOT NULL DEFAULT false,
  reference text,
  note text,
  deposit_to text,
  bank_charges text,
  place_of_supply text,
  description_of_supply text,
  tax_code text,
  product_details jsonb NOT NULL DEFAULT '[]'::jsonb,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  allocation_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_receipts_client ON public.payment_receipts (client_id, payment_date DESC);
DROP TRIGGER IF EXISTS trg_payment_receipts_updated_at ON public.payment_receipts;
CREATE TRIGGER trg_payment_receipts_updated_at
  BEFORE UPDATE ON public.payment_receipts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 9. Expenses
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_number text NOT NULL UNIQUE,
  client_id uuid REFERENCES public.client_organizations(id) ON DELETE SET NULL,
  vendor_id uuid REFERENCES public.vendors(id) ON DELETE SET NULL,
  expense_date date NOT NULL DEFAULT CURRENT_DATE,
  expense_account text NOT NULL,
  reference_number text NOT NULL DEFAULT '',
  vendor_name text NOT NULL DEFAULT '',
  paid_through text NOT NULL DEFAULT '',
  customer_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'NON-BILLABLE' CHECK (status IN ('BILLABLE','NON-BILLABLE')),
  approval_status text NOT NULL DEFAULT 'Pending' CHECK (approval_status IN ('Pending','Approved','Rejected')),
  amount numeric(14,2) NOT NULL DEFAULT 0,
  expense_type text NOT NULL DEFAULT 'Services' CHECK (expense_type IN ('Goods','Services')),
  sac text NOT NULL DEFAULT '',
  gst_treatment text NOT NULL DEFAULT '',
  source_of_supply text NOT NULL DEFAULT '',
  destination_of_supply text NOT NULL DEFAULT '',
  reverse_charge boolean NOT NULL DEFAULT false,
  tax_label text NOT NULL DEFAULT '',
  tax_percent numeric(5,2) NOT NULL DEFAULT 0,
  tax_amount numeric(14,2) NOT NULL DEFAULT 0,
  amount_is text NOT NULL DEFAULT 'Tax Exclusive' CHECK (amount_is IN ('Tax Inclusive','Tax Exclusive')),
  invoice_number text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  reporting_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  receipts jsonb NOT NULL DEFAULT '[]'::jsonb,
  audit_history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by_name text,
  created_by_id text,
  created_by_email text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_expenses_client_vendor ON public.expenses (client_id, vendor_id, expense_date DESC);
DROP TRIGGER IF EXISTS trg_expenses_updated_at ON public.expenses;
CREATE TRIGGER trg_expenses_updated_at
  BEFORE UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 10. RLS, Grants & Tenant-Isolated RBAC Policies on All 9 Tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'client_contracts','service_requests','support_tickets','sla_alerts',
    'sales_quotes','sales_orders','recurring_invoices','payment_receipts','expenses'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END $$;

-- Contracts
DROP POLICY IF EXISTS client_contracts_select ON public.client_contracts;
CREATE POLICY client_contracts_select ON public.client_contracts FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('contracts','view') OR app.has_nido_permission('clients','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS client_contracts_write ON public.client_contracts;
CREATE POLICY client_contracts_write ON public.client_contracts FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('contracts','edit') OR app.has_nido_permission('contracts','create')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('contracts','create') OR app.has_nido_permission('contracts','edit')));

-- Service Requests
DROP POLICY IF EXISTS service_requests_select ON public.service_requests;
CREATE POLICY service_requests_select ON public.service_requests FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('service_requests','view') OR app.has_nido_permission('services','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS service_requests_insert ON public.service_requests;
CREATE POLICY service_requests_insert ON public.service_requests FOR INSERT TO authenticated
  WITH CHECK ((app.is_nido_internal() AND (app.has_nido_permission('service_requests','create') OR app.has_nido_permission('services','create'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS service_requests_update ON public.service_requests;
CREATE POLICY service_requests_update ON public.service_requests FOR UPDATE TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('service_requests','edit') OR app.has_nido_permission('services','edit'))) OR client_id = app.current_client_id())
  WITH CHECK ((app.is_nido_internal() AND (app.has_nido_permission('service_requests','edit') OR app.has_nido_permission('services','edit'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS service_requests_delete ON public.service_requests;
CREATE POLICY service_requests_delete ON public.service_requests FOR DELETE TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('service_requests','delete') OR app.has_nido_permission('services','delete')));

-- Support Tickets
DROP POLICY IF EXISTS support_tickets_select ON public.support_tickets;
CREATE POLICY support_tickets_select ON public.support_tickets FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('support','view') OR app.has_nido_permission('client_support_tickets','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS support_tickets_insert ON public.support_tickets;
CREATE POLICY support_tickets_insert ON public.support_tickets FOR INSERT TO authenticated
  WITH CHECK ((app.is_nido_internal() AND app.has_nido_permission('support','create')) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS support_tickets_update ON public.support_tickets;
CREATE POLICY support_tickets_update ON public.support_tickets FOR UPDATE TO authenticated
  USING ((app.is_nido_internal() AND app.has_nido_permission('support','edit')) OR client_id = app.current_client_id())
  WITH CHECK ((app.is_nido_internal() AND app.has_nido_permission('support','edit')) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS support_tickets_delete ON public.support_tickets;
CREATE POLICY support_tickets_delete ON public.support_tickets FOR DELETE TO authenticated
  USING (app.is_nido_internal() AND app.has_nido_permission('support','delete'));

-- SLA Alerts
DROP POLICY IF EXISTS sla_alerts_select ON public.sla_alerts;
CREATE POLICY sla_alerts_select ON public.sla_alerts FOR SELECT TO authenticated
  USING (app.is_nido_internal() OR client_id = app.current_client_id() OR dismissed_by_auth_user_id = auth.uid());
DROP POLICY IF EXISTS sla_alerts_write ON public.sla_alerts;
CREATE POLICY sla_alerts_write ON public.sla_alerts FOR ALL TO authenticated
  USING (app.is_nido_internal() OR client_id = app.current_client_id() OR dismissed_by_auth_user_id = auth.uid())
  WITH CHECK (app.is_nido_internal() OR client_id = app.current_client_id() OR dismissed_by_auth_user_id = auth.uid());

-- Sales Quotes
DROP POLICY IF EXISTS sales_quotes_select ON public.sales_quotes;
CREATE POLICY sales_quotes_select ON public.sales_quotes FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND app.has_nido_permission('sales','view')) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS sales_quotes_write ON public.sales_quotes;
CREATE POLICY sales_quotes_write ON public.sales_quotes FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('sales','create') OR app.has_nido_permission('sales','edit')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('sales','create') OR app.has_nido_permission('sales','edit')));

-- Sales Orders
DROP POLICY IF EXISTS sales_orders_select ON public.sales_orders;
CREATE POLICY sales_orders_select ON public.sales_orders FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('sales','view') OR app.has_nido_permission('orders','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS sales_orders_write ON public.sales_orders;
CREATE POLICY sales_orders_write ON public.sales_orders FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('sales','create') OR app.has_nido_permission('sales','edit')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('sales','create') OR app.has_nido_permission('sales','edit')));

-- Recurring Invoices
DROP POLICY IF EXISTS recurring_invoices_select ON public.recurring_invoices;
CREATE POLICY recurring_invoices_select ON public.recurring_invoices FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('invoices','view') OR app.has_nido_permission('sales','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS recurring_invoices_write ON public.recurring_invoices;
CREATE POLICY recurring_invoices_write ON public.recurring_invoices FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('invoices','create') OR app.has_nido_permission('invoices','edit')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('invoices','create') OR app.has_nido_permission('invoices','edit')));

-- Payment Receipts
DROP POLICY IF EXISTS payment_receipts_select ON public.payment_receipts;
CREATE POLICY payment_receipts_select ON public.payment_receipts FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('payments','view') OR app.has_nido_permission('invoices','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS payment_receipts_write ON public.payment_receipts;
CREATE POLICY payment_receipts_write ON public.payment_receipts FOR ALL TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('payments','create') OR app.has_nido_permission('payments','edit')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('payments','create') OR app.has_nido_permission('payments','edit')));

-- Expenses
DROP POLICY IF EXISTS expenses_select ON public.expenses;
CREATE POLICY expenses_select ON public.expenses FOR SELECT TO authenticated
  USING ((app.is_nido_internal() AND (app.has_nido_permission('expenses','view') OR app.has_nido_permission('purchases','view'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS expenses_insert ON public.expenses;
CREATE POLICY expenses_insert ON public.expenses FOR INSERT TO authenticated
  WITH CHECK ((app.is_nido_internal() AND (app.has_nido_permission('expenses','create') OR app.has_nido_permission('purchases','create'))) OR client_id = app.current_client_id());
DROP POLICY IF EXISTS expenses_update ON public.expenses;
CREATE POLICY expenses_update ON public.expenses FOR UPDATE TO authenticated
  USING (app.is_nido_internal() AND (app.has_nido_permission('expenses','edit') OR app.has_nido_permission('expenses','approve')))
  WITH CHECK (app.is_nido_internal() AND (app.has_nido_permission('expenses','edit') OR app.has_nido_permission('expenses','approve')));
DROP POLICY IF EXISTS expenses_delete ON public.expenses;
CREATE POLICY expenses_delete ON public.expenses FOR DELETE TO authenticated
  USING (app.is_nido_internal() AND app.has_nido_permission('expenses','delete'));

COMMIT;
