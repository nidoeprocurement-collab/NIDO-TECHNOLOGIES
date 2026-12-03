import { supabase } from '@/lib/supabase';
import { isValidUuid } from '@/lib/stage6bModulesApi';

export type RecurringBillFrequency =
  | 'Weekly'
  | 'Monthly'
  | 'Quarterly'
  | 'Half-Yearly'
  | 'Yearly';

export type RecurringBillStatus =
  | 'Draft'
  | 'Active'
  | 'Paused'
  | 'Cancelled'
  | 'Completed';

export interface RecurringBillLineItem {
  description: string;
  sku?: string;
  hsnSac?: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  gstRate: number;
}

export interface DbRecurringBillTemplate {
  id: string;
  template_name: string;
  vendor_id: string | null;
  vendor_name: string;
  frequency: RecurringBillFrequency;
  start_date: string;
  end_date: string | null;
  next_generation_date: string;
  last_generation_date: string | null;
  due_days: number;
  payment_terms: string | null;
  gst_treatment: string;
  place_of_supply: string | null;
  is_interstate: boolean;
  items: RecurringBillLineItem[];
  discount_total: number;
  adjustment: number;
  subtotal: number;
  tax_total: number;
  grand_total: number;
  attachments: Array<{ name: string; size?: number; type?: string }>;
  notes: string | null;
  status: RecurringBillStatus;
  requires_approval: boolean;
  created_at: string;
  updated_at: string;
}

export interface DbRecurringBillRun {
  id: string;
  template_id: string;
  scheduled_for: string;
  bill_id: string | null;
  bill_number: string | null;
  status: 'Generated' | 'Skipped' | 'Failed';
  error_message: string | null;
  generated_at: string;
}

export interface DbNidoOrganizationRow {
  id: string;
  org_code: string;
  name: string;
  legal_name: string | null;
  tax_id: string | null;
  is_default: boolean;
  status: 'Active' | 'Inactive';
  created_at?: string;
  updated_at?: string;
}

export interface DbOrganizationLocationRow {
  id: string;
  scope_type: 'nido_org' | 'client_org';
  nido_org_id: string | null;
  client_id: string | null;
  location_code: string;
  name: string;
  address_line1: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  is_primary: boolean;
  status: 'Active' | 'Inactive';
  assigned_user_ids: string[];
  created_at?: string;
  updated_at?: string;
}

export interface DbOrganizationDepartmentRow {
  id: string;
  scope_type: 'nido_org' | 'client_org';
  nido_org_id: string | null;
  client_id: string | null;
  location_id: string | null;
  department_code: string;
  name: string;
  head_user_id: string | null;
  head_name: string;
  assigned_user_ids: string[];
  status: 'Active' | 'Inactive';
  created_at?: string;
  updated_at?: string;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function calculateRecurringBillTotals(
  items: RecurringBillLineItem[],
  discountTotal = 0,
  adjustment = 0,
  isInterstate = false,
): {
  subtotal: number;
  totalDiscount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxTotal: number;
  grandTotal: number;
} {
  let subtotal = 0;
  let itemDiscount = 0;
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;

  for (const item of items) {
    const qty = Math.max(0.001, Number(item.quantity || 0));
    const unitPrice = Math.max(0, Number(item.unitPrice || 0));
    const disc = Math.max(0, Number(item.discount || 0));
    const gstRate = Math.max(0, Math.min(100, Number(item.gstRate || 0)));
    const gross = round2(qty * unitPrice);
    const lineTaxable = Math.max(0, round2(gross - disc));
    const lineTax = round2(lineTaxable * (gstRate / 100));

    subtotal = round2(subtotal + gross);
    itemDiscount = round2(itemDiscount + disc);
    if (isInterstate) {
      igstAmount = round2(igstAmount + lineTax);
    } else {
      const half = round2(lineTax / 2);
      cgstAmount = round2(cgstAmount + half);
      sgstAmount = round2(sgstAmount + round2(lineTax - half));
    }
  }

  const totalDiscount = round2(itemDiscount + Math.max(0, Number(discountTotal || 0)));
  const taxableAmount = Math.max(0, round2(subtotal - totalDiscount));
  const taxTotal = round2(cgstAmount + sgstAmount + igstAmount);
  const grandTotal = Math.max(0, round2(taxableAmount + taxTotal + Number(adjustment || 0)));

  return {
    subtotal,
    totalDiscount,
    taxableAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    taxTotal,
    grandTotal,
  };
}

export function computeNextRecurringBillDate(fromDateIso: string, frequency: RecurringBillFrequency): string {
  const base = new Date(`${fromDateIso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) return fromDateIso;
  switch (frequency) {
    case 'Weekly':
      base.setUTCDate(base.getUTCDate() + 7);
      break;
    case 'Monthly':
      base.setUTCMonth(base.getUTCMonth() + 1);
      break;
    case 'Quarterly':
      base.setUTCMonth(base.getUTCMonth() + 3);
      break;
    case 'Half-Yearly':
      base.setUTCMonth(base.getUTCMonth() + 6);
      break;
    case 'Yearly':
      base.setUTCFullYear(base.getUTCFullYear() + 1);
      break;
  }
  return base.toISOString().slice(0, 10);
}

export function computeBillDueDate(billDateIso: string, dueDays: number): string {
  const base = new Date(`${billDateIso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) return billDateIso;
  base.setUTCDate(base.getUTCDate() + Math.max(0, Math.min(365, Math.round(dueDays || 0))));
  return base.toISOString().slice(0, 10);
}

function assertFrom() {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

// ----------------------------------------------------------------------------
// Recurring Bills API
// ----------------------------------------------------------------------------
export async function fetchRecurringBillTemplates(): Promise<DbRecurringBillTemplate[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('recurring_bill_templates')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load recurring bill templates.');
  return Array.isArray(data) ? (data as DbRecurringBillTemplate[]) : [];
}

export async function upsertRecurringBillTemplate(
  row: Partial<DbRecurringBillTemplate> & {
    template_name: string;
    vendor_name: string;
    frequency: RecurringBillFrequency;
    start_date: string;
    next_generation_date: string;
    items: RecurringBillLineItem[];
  },
): Promise<DbRecurringBillTemplate> {
  assertFrom();
  const totals = calculateRecurringBillTotals(
    row.items,
    row.discount_total ?? 0,
    row.adjustment ?? 0,
    Boolean(row.is_interstate),
  );
  const id = row.id && isValidUuid(row.id) ? row.id : crypto.randomUUID();
  const payload = {
    ...row,
    id,
    subtotal: totals.subtotal,
    discount_total: totals.totalDiscount,
    tax_total: totals.taxTotal,
    grand_total: totals.grandTotal,
    requires_approval: true,
  };
  const { data, error } = await supabase
    .from('recurring_bill_templates')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save recurring bill template.');
  return data as DbRecurringBillTemplate;
}

export async function updateRecurringBillTemplateStatus(
  templateId: string,
  status: RecurringBillStatus,
): Promise<DbRecurringBillTemplate> {
  assertFrom();
  if (!isValidUuid(templateId)) throw new Error('Invalid recurring bill template ID.');
  const { data, error } = await supabase
    .from('recurring_bill_templates')
    .update({ status })
    .eq('id', templateId)
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to update recurring bill status.');
  return data as DbRecurringBillTemplate;
}

export async function fetchRecurringBillRuns(templateId?: string): Promise<DbRecurringBillRun[]> {
  assertFrom();
  let query = supabase
    .from('recurring_bill_runs')
    .select('*')
    .order('generated_at', { ascending: false })
    .limit(100);
  if (templateId && isValidUuid(templateId)) {
    query = query.eq('template_id', templateId);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message || 'Unable to load recurring bill generation history.');
  return Array.isArray(data) ? (data as DbRecurringBillRun[]) : [];
}

export async function processDueRecurringBillsNow(
  asOfDate?: string,
  templateId?: string,
): Promise<number> {
  const { data, error } = await supabase.rpc('process_due_recurring_bills', {
    p_as_of: asOfDate ?? new Date().toISOString().slice(0, 10),
    p_template_id: templateId ?? null,
  });
  if (error) throw new Error(error.message || 'Unable to process due recurring bills.');
  return Number(data ?? 0);
}

// ----------------------------------------------------------------------------
// Organizations, Locations & Departments API
// ----------------------------------------------------------------------------
export async function fetchNidoOrganizations(): Promise<DbNidoOrganizationRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('nido_organizations')
    .select('id,org_code,name,legal_name,tax_id,is_default,status,created_at,updated_at')
    .order('is_default', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load NIDO organizations.');
  return Array.isArray(data) ? (data as DbNidoOrganizationRow[]) : [];
}

export async function upsertNidoOrganization(
  row: Partial<DbNidoOrganizationRow> & { org_code: string; name: string },
): Promise<DbNidoOrganizationRow> {
  assertFrom();
  const payload = {
    ...row,
    id: row.id && isValidUuid(row.id) ? row.id : crypto.randomUUID(),
    org_code: row.org_code.trim().toUpperCase(),
    name: row.name.trim(),
  };
  const { data, error } = await supabase
    .from('nido_organizations')
    .upsert(payload, { onConflict: 'id' })
    .select('id,org_code,name,legal_name,tax_id,is_default,status,created_at,updated_at')
    .single();
  if (error) throw new Error(error.message || 'Unable to save organization.');
  return data as DbNidoOrganizationRow;
}

export async function fetchOrganizationLocations(): Promise<DbOrganizationLocationRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('organization_locations')
    .select('*')
    .order('name', { ascending: true });
  if (error) throw new Error(error.message || 'Unable to load locations.');
  return Array.isArray(data) ? (data as DbOrganizationLocationRow[]) : [];
}

export async function upsertOrganizationLocation(
  row: Partial<DbOrganizationLocationRow> & {
    scope_type: 'nido_org' | 'client_org';
    location_code: string;
    name: string;
  },
): Promise<DbOrganizationLocationRow> {
  assertFrom();
  if (row.scope_type === 'nido_org' && !row.nido_org_id) {
    throw new Error('Internal location requires a NIDO organization.');
  }
  if (row.scope_type === 'client_org' && !row.client_id) {
    throw new Error('Client location requires a client organization.');
  }
  const payload = {
    ...row,
    id: row.id && isValidUuid(row.id) ? row.id : crypto.randomUUID(),
    nido_org_id: row.scope_type === 'nido_org' ? row.nido_org_id ?? null : null,
    client_id: row.scope_type === 'client_org' ? row.client_id ?? null : null,
    location_code: row.location_code.trim().toUpperCase(),
    name: row.name.trim(),
  };
  const { data, error } = await supabase
    .from('organization_locations')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save location.');
  return data as DbOrganizationLocationRow;
}

export async function fetchOrganizationDepartments(): Promise<DbOrganizationDepartmentRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('organization_departments')
    .select('*')
    .order('name', { ascending: true });
  if (error) throw new Error(error.message || 'Unable to load departments.');
  return Array.isArray(data) ? (data as DbOrganizationDepartmentRow[]) : [];
}

export async function upsertOrganizationDepartment(
  row: Partial<DbOrganizationDepartmentRow> & {
    scope_type: 'nido_org' | 'client_org';
    department_code: string;
    name: string;
  },
): Promise<DbOrganizationDepartmentRow> {
  assertFrom();
  if (row.scope_type === 'nido_org' && !row.nido_org_id) {
    throw new Error('Internal department requires a NIDO organization.');
  }
  if (row.scope_type === 'client_org' && !row.client_id) {
    throw new Error('Client department requires a client organization.');
  }
  const payload = {
    ...row,
    id: row.id && isValidUuid(row.id) ? row.id : crypto.randomUUID(),
    nido_org_id: row.scope_type === 'nido_org' ? row.nido_org_id ?? null : null,
    client_id: row.scope_type === 'client_org' ? row.client_id ?? null : null,
    department_code: row.department_code.trim().toUpperCase(),
    name: row.name.trim(),
  };
  const { data, error } = await supabase
    .from('organization_departments')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save department.');
  return data as DbOrganizationDepartmentRow;
}
