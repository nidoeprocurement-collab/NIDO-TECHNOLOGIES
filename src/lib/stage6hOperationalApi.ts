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
  status: 'Draft' | 'Activated' | 'Upcoming' | 'Due Soon' | 'Overdue' | 'Renewed' | 'Cancelled';
  assigned_to_name?: string | null;
  assigned_to_email?: string | null;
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
  const hasUuidId = Boolean(row.id && isValidUuid(row.id));
  const { data, error } = await supabase
    .from('client_renewals')
    .upsert(
      {
        ...row,
        id: hasUuidId ? row.id : crypto.randomUUID(),
      },
      { onConflict: hasUuidId ? 'id' : 'client_id,order_id,sub_order_id' },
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

export function extractTenureFromConfiguration(
  configuration?: Record<string, unknown> | null,
  fallbackTerm?: unknown,
): string {
  if (configuration && typeof configuration === 'object') {
    for (const [key, rawVal] of Object.entries(configuration)) {
      if (/^t(e|er)nure$/i.test(key.trim())) {
        const val = String(rawVal ?? '').trim();
        if (val) return val;
      }
    }
    for (const [key, rawVal] of Object.entries(configuration)) {
      if (/tenure|ternure|term|billing\s*cycle|duration/i.test(key.trim())) {
        const val = String(rawVal ?? '').trim();
        if (val) return val;
      }
    }
  }
  return String(fallbackTerm ?? '').trim();
}

export function parseTenureDuration(tenure: string): { years: number; months: number; days: number } {
  const clean = String(tenure || '').trim().toLowerCase();
  if (!clean) return { years: 1, months: 0, days: 0 };
  if (clean === 'monthly') return { years: 0, months: 1, days: 0 };
  if (clean === 'quarterly') return { years: 0, months: 3, days: 0 };
  if (clean.includes('half') || clean.includes('semi')) return { years: 0, months: 6, days: 0 };
  if (clean === 'annual' || clean === 'annually' || clean === 'yearly') return { years: 1, months: 0, days: 0 };

  const monthMatch = clean.match(/(\d+)\s*month/);
  if (monthMatch) return { years: 0, months: Math.max(1, Number.parseInt(monthMatch[1], 10)), days: 0 };

  const dayMatch = clean.match(/(\d+)\s*day/);
  if (dayMatch) return { years: 0, months: 0, days: Math.max(1, Number.parseInt(dayMatch[1], 10)) };

  const yearMatch = clean.match(/(\d+)\s*year/);
  if (yearMatch) return { years: Math.max(1, Number.parseInt(yearMatch[1], 10)), months: 0, days: 0 };

  const numMatch = clean.match(/^(\d+)$/);
  if (numMatch) return { years: Math.max(1, Number.parseInt(numMatch[1], 10)), months: 0, days: 0 };

  return { years: 1, months: 0, days: 0 };
}

export function addTenureToIsoDate(startIso: string, tenure: string): string {
  const [year, month, day] = String(startIso || '').split('-').map(Number);
  if (!year || !month || !day) return '';
  const { years, months, days } = parseTenureDuration(tenure);
  const expiry = new Date(year + years, month - 1 + months, day + days);
  expiry.setDate(expiry.getDate() - 1);
  return `${expiry.getFullYear()}-${String(expiry.getMonth() + 1).padStart(2, '0')}-${String(expiry.getDate()).padStart(2, '0')}`;
}

export function addDaysToIsoDate(startIso: string, daysToAdd: number): string {
  const [year, month, day] = String(startIso || '').split('-').map(Number);
  if (!year || !month || !day) return '';
  const d = new Date(year, month - 1, day + daysToAdd);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normalizeDateToIso(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return '';
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

export function tenureDurationYears(tenure: string): number {
  const clean = String(tenure || '').trim();
  if (!clean) return 0;
  const { years, months, days } = parseTenureDuration(clean);
  if (years > 0) return years;
  if (months > 0) return months / 12;
  if (days > 0) return days / 365;
  return 1;
}

export async function createDraftRenewalForActivatedItem(input: {
  clientId?: string | null;
  clientName: string;
  orderId: string;
  subOrderId: string;
  productName: string;
  brand?: string;
  licenseType?: string;
  quantity?: number | string;
  unitPrice?: number;
  orderDate?: string;
  renewalTerm?: string;
  configuration?: Record<string, unknown> | null;
  assignedToName?: string;
  assignedToEmail?: string;
}): Promise<void> {
  const RENEWALS_KEY = 'nidoRenewals';
  const ARCHIVED_KEY = 'nidoArchivedRenewals';
  const readList = (key: string): Array<Record<string, unknown>> => {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const activeList = readList(RENEWALS_KEY);
  const archivedList = readList(ARCHIVED_KEY);
  let remoteRenewals: DbClientRenewalRow[] = [];
  try {
    remoteRenewals = await fetchClientRenewalsFromSupabase();
  } catch {
    remoteRenewals = [];
  }

  const alreadyExists =
    [...activeList, ...archivedList].some(
      (r) => String(r.subOrderId || '').trim() === input.subOrderId && String(r.orderId || '').trim() === input.orderId,
    ) ||
    remoteRenewals.some(
      (r) => String(r.sub_order_id || '').trim() === input.subOrderId && String(r.order_id || '').trim() === input.orderId,
    );
  if (alreadyExists) return;

  const localHighestId = [...activeList, ...archivedList].reduce((max, r) => {
    const m = String(r.id || '').match(/^REN-(\d+)$/i);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  const remoteHighestId = remoteRenewals.reduce((max, r) => {
    const m = String(r.license_ref || '').match(/^REN-(\d+)$/i);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  const highestId = Math.max(localHighestId, remoteHighestId);
  const renewalCode = `REN-${String(highestId + 1).padStart(5, '0')}`;

  const today = new Date();
  const toIso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const resolvedTenure = extractTenureFromConfiguration(input.configuration, input.renewalTerm) || '1 Year';
  const activatedBaseIso = toIso(today);
  const currentExpiryIso = addTenureToIsoDate(activatedBaseIso, resolvedTenure) || activatedBaseIso;
  const renewalStartIso = addDaysToIsoDate(currentExpiryIso, 1) || activatedBaseIso;
  const nextExpiryIso = addTenureToIsoDate(renewalStartIso, resolvedTenure) || currentExpiryIso;
  const qtyNum = Number(input.quantity) || 1;
  const unitPriceNum = Number(input.unitPrice) || 0;
  const totalAmount = qtyNum * unitPriceNum;

  const formatDisplayDate = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const brandRaw = String(input.brand || input.productName || '').toLowerCase();
  const brand = brandRaw.includes('microsoft')
    ? 'microsoft'
    : brandRaw.includes('adobe')
      ? 'adobe'
      : brandRaw.includes('vmware')
        ? 'vmware'
        : brandRaw.includes('fortinet')
          ? 'fortinet'
          : 'other';

  const draftRecord = {
    id: renewalCode,
    product: input.productName,
    brand,
    client: input.clientName,
    clientId: input.clientId || undefined,
    licenseType: input.licenseType || 'Digital License',
    seats: String(qtyNum),
    dueDate: formatDisplayDate(nextExpiryIso),
    dueIn: 'Draft — awaiting confirmation',
    amount: `₹${totalAmount.toLocaleString('en-IN')}`,
    renewalStatus: 'Draft',
    autoRenew: 'Disabled',
    orderId: input.orderId,
    subOrderId: input.subOrderId,
    orderDate: input.orderDate || toIso(today),
    deliveryDate: toIso(today),
    currentExpiryDate: currentExpiryIso,
    renewalStartDate: renewalStartIso,
    renewalTerm: resolvedTenure,
    quantity: String(qtyNum),
    unitPrice: String(unitPriceNum),
    reminders: [],
    notifyTo: [],
    createdAt: today.toISOString(),
    createdBy: input.assignedToName || 'NIDO Staff',
    assignedToName: input.assignedToName || undefined,
    assignedToEmail: input.assignedToEmail || undefined,
  };

  window.localStorage.setItem(RENEWALS_KEY, JSON.stringify([draftRecord, ...activeList]));

  if (input.clientId && isValidUuid(input.clientId)) {
    await upsertClientRenewalInSupabase({
      license_ref: renewalCode,
      client_id: input.clientId,
      client_name: input.clientName,
      order_id: input.orderId,
      sub_order_id: input.subOrderId,
      product_name: input.productName,
      brand,
      license_type: input.licenseType || 'Digital License',
      seats: String(qtyNum),
      renewal_date: nextExpiryIso,
      current_expiry_date: currentExpiryIso,
      renewal_start_date: renewalStartIso,
      renewal_term: resolvedTenure,
      amount: totalAmount,
      auto_renew: 'Disabled',
      status: 'Draft',
      reminder_days: 0,
      reminder_days_list: [],
      notify_to: [],
      notification_message: '',
      assigned_to_name: input.assignedToName || null,
      assigned_to_email: input.assignedToEmail || null,
    }).catch(() => {});
  }
  window.dispatchEvent(new Event('nidoRenewalsUpdated'));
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
