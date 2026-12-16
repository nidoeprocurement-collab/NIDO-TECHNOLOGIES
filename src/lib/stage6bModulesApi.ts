import { supabase } from './supabase';
import { notifyBusinessEvent } from '@/lib/businessNotifications';
import { toast } from '@/hooks/use-toast';
import { CACHE_STALE_TIMES, getCachedOrFetch } from '@/lib/egressCache';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export interface AuthoritativeTenantContext {
  userScope: 'nido_internal' | 'client_portal';
  clientId: string | null;
}

export async function hasActiveSupabaseSession(): Promise<boolean> {
  try {
    const auth = (supabase as { auth?: { getSession?: () => Promise<{ data?: { session?: { user?: { id?: string } } | null } }> } })?.auth;
    if (!auth || typeof auth.getSession !== 'function') return false;
    const { data } = await auth.getSession();
    return Boolean(data?.session?.user?.id);
  } catch {
    return false;
  }
}

/**
 * Resolves the authoritative tenant context from the backend `get_my_auth_context` RPC.
 * Client portal users are strictly bound to their own organization UUID and cannot
 * spoof or supply another client's UUID.
 */
export async function resolveAuthoritativeTenantContext(
  requestedClientId?: string | null,
): Promise<AuthoritativeTenantContext> {
  const ctx = await getCachedOrFetch(
    'auth:authoritative_tenant_context',
    CACHE_STALE_TIMES.AUTH_CONTEXT_MS,
    async () => {
      const { data, error } = await supabase.rpc('get_my_auth_context');
      if (error || !data || typeof data !== 'object') {
        throw new Error(error?.message || 'Unable to verify authenticated tenant context');
      }
      return data as {
        authenticated?: boolean;
        user_scope?: 'nido_internal' | 'client_portal';
        profile?: { client_id?: string | null };
      };
    },
  );

  if (ctx.authenticated !== true) {
    throw new Error('Authentication required before saving records');
  }

  if (ctx.user_scope === 'client_portal') {
    const boundClientId = ctx.profile?.client_id ?? null;
    if (!isValidUuid(boundClientId)) {
      throw new Error('Missing client organization context for portal user');
    }
    if (requestedClientId && requestedClientId.trim() && requestedClientId !== boundClientId) {
      throw new Error('Cross-tenant client_id is not permitted');
    }
    return { userScope: 'client_portal', clientId: boundClientId };
  }

  if (requestedClientId && requestedClientId.trim() && !isValidUuid(requestedClientId)) {
    throw new Error('Invalid client organization UUID');
  }

  return {
    userScope: 'nido_internal',
    clientId: requestedClientId && isValidUuid(requestedClientId) ? requestedClientId : null,
  };
}

export interface SupabaseContractRow {
  id: string;
  contract_number: string;
  client_id: string | null;
  client_name: string;
  contract_name: string;
  contract_type: string;
  start_date: string | null;
  end_date: string | null;
  contract_value: number;
  status: 'Draft' | 'Active' | 'Expired' | 'Archived' | 'Terminated';
  terms_conditions: string;
  sections: Record<string, unknown>;
  attachments: unknown[];
  history: unknown[];
  created_at?: string;
  updated_at?: string;
}

export interface SupabaseServiceRequestRow {
  id: string;
  request_number: string;
  client_id: string | null;
  request_type: string;
  item_asset: string;
  asset_tag: string;
  location: string;
  request_date: string;
  request_date_ts: number;
  status: string;
  priority: string;
  next_appointment: string;
  requested_by: string;
  requested_by_id?: string | null;
  requested_by_email?: string | null;
  department?: string | null;
  assigned_to?: string | null;
  assigned_role?: string | null;
  auto_assigned: boolean;
  resolution_notes: string;
  payload: Record<string, unknown>;
  history: unknown[];
}

export interface SupabaseSupportTicketRow {
  id: string;
  ticket_number: string;
  client_id: string | null;
  client_name: string;
  subject: string;
  description: string;
  category: string;
  priority: string;
  status: string;
  created_date: string;
  created_by_name?: string | null;
  created_by_id?: string | null;
  created_by_email?: string | null;
  department?: string | null;
  assigned_to?: string | null;
  assigned_role?: string | null;
  resolution_notes: string;
  comments: unknown[];
  attachments: unknown[];
  history: unknown[];
}

export interface SupabaseSlaAlertRow {
  id?: string;
  alert_key: string;
  client_id?: string | null;
  entity_type: string;
  entity_id: string;
  rule_name: string;
  threshold_minutes: number;
  started_at?: string | null;
  due_at?: string | null;
  responded_at?: string | null;
  resolved_at?: string | null;
  breached: boolean;
  escalated: boolean;
  dismissed_by_auth_user_id?: string | null;
  dismissed_at?: string | null;
  history: unknown[];
}

export interface SupabaseQuoteRow {
  id: string;
  quote_number: string;
  client_id: string | null;
  client_name: string;
  quote_date: string;
  valid_till: string | null;
  contact_person: string;
  billing_address: string;
  shipping_address: string;
  emails: string[];
  line_items: unknown[];
  gst_slabs: unknown[];
  subtotal: number;
  total_tax: number;
  adjustment: number;
  shipping_charges: number;
  shipping_gst_included?: boolean | null;
  grand_total: number;
  terms_conditions: string;
  customer_notes: string;
  supporting_docs: unknown[];
  status: 'Draft' | 'Sent to Client' | 'Accepted' | 'Rejected';
  client_gstin?: string | null;
  place_of_supply?: string | null;
  archived: boolean;
  archived_at?: string | null;
  history: unknown[];
}

export interface SupabaseSalesOrderRow {
  id: string;
  order_number: string;
  quote_id?: string | null;
  quote_number?: string | null;
  client_id: string | null;
  client_name: string;
  order_date: string;
  delivery_date: string | null;
  contact_person: string;
  billing_address: string;
  shipping_address: string;
  emails: string[];
  line_items: unknown[];
  gst_slabs: unknown[];
  subtotal: number;
  total_tax: number;
  adjustment: number;
  shipping_charges: number;
  grand_total: number;
  terms_conditions: string;
  customer_notes: string;
  status: 'Draft' | 'Confirmed' | 'Processing' | 'Completed' | 'Cancelled';
  client_gstin?: string | null;
  place_of_supply?: string | null;
  assigned_to?: string | null;
  assigned_role?: string | null;
  assigned_department?: string | null;
  fulfillment_refs: unknown[];
  history: unknown[];
  archived: boolean;
  archived_at?: string | null;
}

export interface SupabaseRecurringInvoiceRow {
  id: string;
  profile_name: string;
  client_id: string | null;
  client_name: string;
  client_gstin?: string | null;
  billing_address?: string | null;
  subtotal: number;
  tax_amount: number;
  grand_total: number;
  frequency: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  status: 'active' | 'paused' | 'completed' | 'expired';
  start_date: string;
  end_date?: string | null;
  next_invoice_date: string;
  last_invoice_date?: string | null;
  payment_terms: string;
  notes?: string | null;
  invoice_template: Record<string, unknown>;
  invoices_sent: number;
  generated_invoices: unknown[];
  execution_history: unknown[];
}

export interface SupabasePaymentReceiptRow {
  id: string;
  payment_number: string;
  client_id: string | null;
  invoice_id?: string | null;
  customer_name: string;
  invoice_number: string;
  payment_date: string;
  payment_mode: string;
  amount_received: number;
  tax_deducted: 'no' | 'tds';
  status: 'draft' | 'paid';
  archived: boolean;
  reference?: string | null;
  note?: string | null;
  deposit_to?: string | null;
  bank_charges?: string | null;
  place_of_supply?: string | null;
  description_of_supply?: string | null;
  tax_code?: string | null;
  product_details: unknown[];
  attachments: unknown[];
  allocation_history: unknown[];
}

export interface SupabaseExpenseRow {
  id: string;
  expense_number: string;
  client_id: string | null;
  vendor_id?: string | null;
  expense_date: string;
  expense_account: string;
  reference_number: string;
  vendor_name: string;
  paid_through: string;
  customer_name: string;
  status: 'BILLABLE' | 'NON-BILLABLE';
  approval_status: 'Pending' | 'Approved' | 'Rejected';
  amount: number;
  expense_type: 'Goods' | 'Services';
  sac: string;
  gst_treatment: string;
  source_of_supply: string;
  destination_of_supply: string;
  reverse_charge: boolean;
  tax_label: string;
  tax_percent: number;
  tax_amount: number;
  amount_is: 'Tax Inclusive' | 'Tax Exclusive';
  invoice_number: string;
  notes: string;
  reporting_tags: string[];
  receipts: unknown[];
  audit_history: unknown[];
}

async function fetchTable<T>(table: string, orderCol = 'created_at'): Promise<T[]> {
  const { data, error } = await supabase
    .from(table)
    .select('*')
    .order(orderCol, { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

async function upsertRow<T extends Record<string, unknown>>(
  table: string,
  row: T,
  onConflict?: string,
): Promise<T> {
  const requestedClientId = (row.client_id as string | null | undefined) ?? null;
  const tenant = await resolveAuthoritativeTenantContext(requestedClientId);
  const resolvedClientId = tenant.clientId ?? (requestedClientId && isSupabaseUuid(requestedClientId) ? requestedClientId : null);
  const payload = { ...row, client_id: resolvedClientId };
  const query = onConflict
    ? supabase.from(table).upsert(payload, { onConflict }).select('*').single()
    : supabase.from(table).upsert(payload).select('*').single();
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data as T;
}

async function deleteById(table: string, id: string): Promise<void> {
  await resolveAuthoritativeTenantContext();
  const { error } = await supabase.from(table).delete().eq('id', id);
  if (error) throw new Error(error.message);
}

/**
 * Executes an authenticated Supabase write and surfaces errors explicitly
 * instead of silently swallowing failures. Returns `true` if persisted or
 * running without an active Supabase session (e.g. offline/unit-test mode).
 */
export function runBackgroundSupabaseSync(
  label: string,
  op: () => Promise<unknown>,
  onSuccess?: () => void,
  onFailure?: (err: Error) => void,
): void {
  void (async () => {
    const active = await hasActiveSupabaseSession();
    if (!active) return;
    try {
      await op();
      onSuccess?.();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      onFailure?.(error);
      toast({
        variant: 'destructive',
        title: `Failed to save ${label}`,
        description: error.message,
      });
    }
  })();
}

// ── 1. Contracts ─────────────────────────────────────────────────────────────
export const fetchContractsFromSupabase = () =>
  fetchTable<SupabaseContractRow>('client_contracts');
export const upsertContractInSupabase = (row: SupabaseContractRow) =>
  upsertRow('client_contracts', row as unknown as Record<string, unknown>, 'contract_number');
export const deleteContractInSupabase = (id: string) => deleteById('client_contracts', id);

// ── 2. Service Requests ──────────────────────────────────────────────────────
export const fetchServiceRequestsFromSupabase = () =>
  fetchTable<SupabaseServiceRequestRow>('service_requests');
export const upsertServiceRequestInSupabase = (row: SupabaseServiceRequestRow) =>
  upsertRow('service_requests', row as unknown as Record<string, unknown>, 'request_number');
export const deleteServiceRequestInSupabase = (id: string) => deleteById('service_requests', id);

// ── 3. Support Tickets ───────────────────────────────────────────────────────
export const fetchSupportTicketsFromSupabase = () =>
  fetchTable<SupabaseSupportTicketRow>('support_tickets');
export const upsertSupportTicketInSupabase = async (row: SupabaseSupportTicketRow) => {
  const saved = await upsertRow('support_tickets', row as unknown as Record<string, unknown>, 'ticket_number');
  void notifyBusinessEvent({
    category: 'support_ticket_update',
    module: 'Support',
    title: `Support Ticket ${row.status}`,
    summary: `Ticket ${row.ticket_number}: ${row.subject} (Status: ${row.status}, Priority: ${row.priority}).`,
    documentNumber: row.ticket_number,
    clientId: row.client_id ?? null,
    recipientUserId: row.created_by_id ?? null,
    recipientEmail: row.created_by_email ?? null,
    actionLink: '/support',
    dedupeKey: `ticket-${row.ticket_number}-${row.status}-${row.priority}`,
  });
  return saved;
};
export const deleteSupportTicketInSupabase = (id: string) => deleteById('support_tickets', id);

// ── 4. SLA Alerts (idempotent via alert_key) ─────────────────────────────────
export const fetchSlaAlertsFromSupabase = () =>
  fetchTable<SupabaseSlaAlertRow>('sla_alerts');
export const upsertSlaAlertInSupabase = async (row: SupabaseSlaAlertRow) => {
  const saved = await upsertRow('sla_alerts', row as unknown as Record<string, unknown>, 'alert_key');
  const severity = String(row.severity || 'warning');
  void notifyBusinessEvent({
    category: 'support_ticket_update',
    module: 'SLA',
    title: `SLA ${severity.toUpperCase()}: ${row.title ?? row.alert_key}`,
    summary: row.message ?? '',
    documentNumber: row.alert_key,
    clientId: row.client_id ?? null,
    priority: severity === 'breach' ? 'urgent' : 'high',
    dedupeKey: `sla-${row.alert_key}-${severity}`,
  });
  return saved;
};

// ── 5. Sales Quotes ──────────────────────────────────────────────────────────
export const fetchQuotesFromSupabase = () => fetchTable<SupabaseQuoteRow>('sales_quotes');
export const upsertQuoteInSupabase = (row: SupabaseQuoteRow) =>
  upsertRow('sales_quotes', row as unknown as Record<string, unknown>, 'quote_number');
export const deleteQuoteInSupabase = (id: string) => deleteById('sales_quotes', id);

// ── 6. Sales Orders ──────────────────────────────────────────────────────────
export const fetchSalesOrdersFromSupabase = () =>
  fetchTable<SupabaseSalesOrderRow>('sales_orders');
export const upsertSalesOrderInSupabase = (row: SupabaseSalesOrderRow) =>
  upsertRow('sales_orders', row as unknown as Record<string, unknown>, 'order_number');
export const deleteSalesOrderInSupabase = (id: string) => deleteById('sales_orders', id);

// ── 7. Recurring Invoices ────────────────────────────────────────────────────
export const fetchRecurringInvoicesFromSupabase = () =>
  fetchTable<SupabaseRecurringInvoiceRow>('recurring_invoices');
export const upsertRecurringInvoiceInSupabase = (row: SupabaseRecurringInvoiceRow) =>
  upsertRow('recurring_invoices', row as unknown as Record<string, unknown>, 'id');
export const deleteRecurringInvoiceInSupabase = (id: string) =>
  deleteById('recurring_invoices', id);

// ── 8. Payment Receipts ──────────────────────────────────────────────────────
export const fetchPaymentReceiptsFromSupabase = () =>
  fetchTable<SupabasePaymentReceiptRow>('payment_receipts');
export const upsertPaymentReceiptInSupabase = (row: SupabasePaymentReceiptRow) =>
  upsertRow('payment_receipts', row as unknown as Record<string, unknown>, 'payment_number');
export const deletePaymentReceiptInSupabase = (id: string) => deleteById('payment_receipts', id);

// ── 9. Expenses ──────────────────────────────────────────────────────────────
export const fetchExpensesFromSupabase = () => fetchTable<SupabaseExpenseRow>('expenses');
export const upsertExpenseInSupabase = (row: SupabaseExpenseRow) =>
  upsertRow('expenses', row as unknown as Record<string, unknown>, 'expense_number');
export const deleteExpenseInSupabase = (id: string) => deleteById('expenses', id);

// ── Safe Legacy LocalStorage Validation Helper (never auto-deletes) ──────────
export function validateLegacyRecordForMigration(rec: {
  id?: unknown;
  amount?: unknown;
  date?: unknown;
}): { valid: boolean; reason?: string } {
  if (!rec || typeof rec.id !== 'string' || !rec.id.trim()) {
    return { valid: false, reason: 'missing_identifier' };
  }
  if (
    rec.amount !== undefined &&
    (typeof rec.amount !== 'number' || Number.isNaN(rec.amount) || rec.amount < 0)
  ) {
    return { valid: false, reason: 'invalid_amount' };
  }
  if (
    rec.date !== undefined &&
    typeof rec.date === 'string' &&
    rec.date.trim() &&
    Number.isNaN(Date.parse(rec.date))
  ) {
    return { valid: false, reason: 'invalid_date' };
  }
  return { valid: true };
}
