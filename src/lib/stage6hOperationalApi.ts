import { supabase } from '@/lib/supabase';
import { notifyBusinessEvent } from '@/lib/businessNotifications';
import { isValidUuid } from '@/lib/stage6bModulesApi';

export interface DbRecurringExpenseRow {
  id: string;
  profile_name: string;
  expense_account: string;
  vendor_id: string | null;
  vendor_name: string;
  client_id: string | null;
  customer_name: string;
  frequency: 'Weekly' | 'Monthly' | 'Quarterly';
  start_date: string;
  end_date: string | null;
  never_expires: boolean;
  next_expense_date: string;
  last_expense_date: string | null;
  status: 'ACTIVE' | 'STOPPED';
  amount: number;
  paid_through: string;
  tax_label: string;
  tax_percent: number;
  amount_is: 'Tax Inclusive' | 'Tax Exclusive';
  gst_treatment: string;
  billable: boolean;
  projects: string;
  notes: string;
  reporting_tags: string[];
  created_expense_ids: string[];
  history: unknown[];
}

export interface DbVendorContractRow {
  id: string;
  contract_ref: string;
  vendor_id: string | null;
  vendor_name: string;
  title: string;
  contract_type: string;
  start_date: string | null;
  end_date: string | null;
  contract_value: number;
  currency: string;
  payment_terms: string;
  status: string;
  auto_renewal: boolean;
  renewal_reminder: string;
  owner_name: string;
  contacts: Record<string, unknown>;
  terms: Record<string, unknown>;
  details: Record<string, unknown>;
  attachments: unknown[];
  history: unknown[];
  archived: boolean;
}

export interface DbClientRenewalRow {
  id: string;
  client_id: string;
  client_name: string;
  order_id: string | null;
  sub_order_id: string | null;
  license_ref: string | null;
  product_name: string;
  brand: string;
  license_type: string;
  seats: string;
  renewal_date: string | null;
  current_expiry_date: string | null;
  renewal_start_date: string | null;
  renewal_term: string;
  amount: number;
  auto_renew: 'Enabled' | 'Disabled';
  status: 'Upcoming' | 'Due Soon' | 'Overdue' | 'Renewed' | 'Cancelled';
  reminder_days: number;
  reminder_days_list?: number[];
  notify_to?: string[];
  notification_message?: string;
  sent_reminder_keys?: string[];
  archived?: boolean;
  archived_at?: string | null;
  last_reminded_at: string | null;
  notes: string;
  history: unknown[];
}

function assertFrom() {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

export async function fetchRecurringExpensesFromSupabase(): Promise<DbRecurringExpenseRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('recurring_expenses')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load recurring expenses.');
  return Array.isArray(data) ? (data as DbRecurringExpenseRow[]) : [];
}

export async function upsertRecurringExpenseInSupabase(
  row: Partial<DbRecurringExpenseRow> & { id: string; profile_name: string; expense_account: string },
): Promise<DbRecurringExpenseRow> {
  assertFrom();
  const { data, error } = await supabase
    .from('recurring_expenses')
    .upsert(
      {
        ...row,
        id: isValidUuid(row.id) ? row.id : crypto.randomUUID(),
        vendor_id: row.vendor_id && isValidUuid(row.vendor_id) ? row.vendor_id : null,
        client_id: row.client_id && isValidUuid(row.client_id) ? row.client_id : null,
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save recurring expense.');
  return data as DbRecurringExpenseRow;
}

export async function fetchVendorContractsFromSupabase(vendorId?: string): Promise<DbVendorContractRow[]> {
  assertFrom();
  let query = supabase
    .from('vendor_contracts')
    .select('*')
    .order('created_at', { ascending: false });
  if (vendorId && isValidUuid(vendorId)) {
    query = query.eq('vendor_id', vendorId);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message || 'Unable to load vendor contracts.');
  return Array.isArray(data) ? (data as DbVendorContractRow[]) : [];
}

export async function upsertVendorContractInSupabase(
  row: Partial<DbVendorContractRow> & { contract_ref: string; title: string },
): Promise<DbVendorContractRow> {
  assertFrom();
  const { data, error } = await supabase
    .from('vendor_contracts')
    .upsert(
      {
        ...row,
        vendor_id: row.vendor_id && isValidUuid(row.vendor_id) ? row.vendor_id : null,
      },
      { onConflict: 'contract_ref' },
    )
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save vendor contract.');
  const saved = data as DbVendorContractRow;
  if (saved.status === 'Expiring Soon' || saved.status === 'Expired') {
    void notifyBusinessEvent({
      category: 'contract_renewal_reminder',
      module: 'Vendor Contracts',
      title: `Vendor Contract ${saved.status}`,
      summary: `Contract ${saved.contract_ref} (${saved.title}) is ${saved.status}${saved.end_date ? ` (End: ${saved.end_date})` : ''}.`,
      documentNumber: saved.contract_ref,
      dedupeKey: `vcontract-${saved.contract_ref}-${saved.status}`,
    });
  }
  return saved;
}

const ALLOWED_CONTRACT_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const MAX_CONTRACT_FILE_BYTES = 10 * 1024 * 1024;

export async function uploadVendorContractAttachment(
  contractRef: string,
  file: File,
): Promise<{ path: string; name: string; size: number; mimeType: string }> {
  if (!ALLOWED_CONTRACT_MIME_TYPES.has(file.type)) {
    throw new Error('Unsupported file type. Allowed: PDF, PNG, JPEG, DOCX.');
  }
  if (file.size > MAX_CONTRACT_FILE_BYTES) {
    throw new Error('Contract attachment exceeds the 10 MB size limit.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const storagePath = `${contractRef}/${Date.now()}_${safeName}`;
  const { error } = await supabase.storage
    .from('vendor-contracts')
    .upload(storagePath, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(error.message || 'Unable to upload contract attachment.');
  return { path: storagePath, name: file.name, size: file.size, mimeType: file.type };
}

export async function getVendorContractAttachmentSignedUrl(storagePath: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('vendor-contracts')
    .createSignedUrl(storagePath, 300);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Unable to create signed URL for contract attachment.');
  }
  return data.signedUrl;
}

export async function fetchClientRenewalsFromSupabase(clientId?: string): Promise<DbClientRenewalRow[]> {
  assertFrom();
  let query = supabase
    .from('client_renewals')
    .select('*')
    .order('renewal_date', { ascending: true });
  if (clientId && isValidUuid(clientId)) {
    query = query.eq('client_id', clientId);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message || 'Unable to load client renewals.');
  return Array.isArray(data) ? (data as DbClientRenewalRow[]) : [];
}

export async function upsertClientRenewalInSupabase(
  row: Partial<DbClientRenewalRow> & { client_id: string; client_name: string; product_name: string },
): Promise<DbClientRenewalRow> {
  assertFrom();
  const { data, error } = await supabase
    .from('client_renewals')
    .upsert(
      {
        ...row,
        id: row.id && isValidUuid(row.id) ? row.id : crypto.randomUUID(),
      },
      { onConflict: 'client_id,order_id,sub_order_id' },
    )
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save client renewal.');
  return data as DbClientRenewalRow;
}

export async function processRenewalRemindersInSupabase(): Promise<{ ok: boolean; sent: number }> {
  try {
    const { data, error } = await supabase.functions.invoke('process-renewal-reminders', {
      body: {},
    });
    if (error) return { ok: false, sent: 0 };
    const payload = (data ?? {}) as { ok?: boolean; sent?: number };
    return { ok: Boolean(payload.ok), sent: Number(payload.sent || 0) };
  } catch {
    return { ok: false, sent: 0 };
  }
}

export function evaluateContractAndRenewalReminders(
  contracts: DbVendorContractRow[],
  renewals: DbClientRenewalRow[],
  asOfIso = new Date().toISOString().slice(0, 10),
): { dueContracts: DbVendorContractRow[]; dueRenewals: DbClientRenewalRow[] } {
  const asOfMs = Date.parse(`${asOfIso}T00:00:00Z`);
  const dueContracts = contracts.filter((c) => {
    if (c.archived || !c.end_date) return false;
    const endMs = Date.parse(`${c.end_date.slice(0, 10)}T00:00:00Z`);
    const daysLeft = Math.ceil((endMs - asOfMs) / 86_400_000);
    return daysLeft <= 30;
  });
  const dueRenewals = renewals.filter((r) => {
    if (r.status === 'Renewed' || r.status === 'Cancelled' || !r.renewal_date) return false;
    const renMs = Date.parse(`${r.renewal_date.slice(0, 10)}T00:00:00Z`);
    const daysLeft = Math.ceil((renMs - asOfMs) / 86_400_000);
    return daysLeft <= Math.max(0, r.reminder_days || 30);
  });
  return { dueContracts, dueRenewals };
}
