import { supabase } from '@/lib/supabase';
import { notifyBusinessEvent } from '@/lib/businessNotifications';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import { CACHE_STALE_TIMES, getCachedOrFetch, invalidateEgressCache } from '@/lib/egressCache';
import type { InvoiceLineItem, StoredInvoice } from '@/lib/invoiceStore';

export interface DbVendorBillRow {
  id: string;
  bill_number: string;
  internal_reference: string | null;
  vendor_id: string | null;
  vendor_name: string;
  vendor_invoice_number: string | null;
  bill_date: string;
  due_date: string | null;
  purchase_order_id: string | null;
  po_number: string | null;
  goods_receipt_id: string | null;
  grn_number: string | null;
  subtotal: number | string;
  total_discount: number | string;
  taxable_amount: number | string;
  cgst_amount: number | string;
  sgst_amount: number | string;
  igst_amount: number | string;
  total_tax: number | string;
  additional_charges: number | string;
  tds_amount: number | string;
  grand_total: number | string;
  amount_paid: number | string;
  outstanding_balance: number | string;
  payment_terms: string | null;
  notes: string | null;
  attachments: unknown[];
  status: string;
  metadata: Record<string, unknown> | null;
  vendor_bill_items?: Array<Record<string, unknown>> | null;
}

export interface DbClientInvoiceRow {
  id: string;
  invoice_number: string;
  source_proforma_id: string | null;
  client_id: string | null;
  client_name: string;
  contact_person: string | null;
  client_gstin: string | null;
  client_contact: string | null;
  client_contacts: string[] | null;
  billing_address: string | null;
  shipping_address: string | null;
  place_of_supply: string | null;
  invoice_date: string;
  due_date: string | null;
  originating_order_number: string | null;
  po_reference: string | null;
  gross_subtotal: number | string;
  total_discount: number | string;
  subtotal: number | string;
  cgst_amount: number | string;
  sgst_amount: number | string;
  igst_amount: number | string;
  total_tax: number | string;
  shipping_charges: number | string;
  platform_fee: number | string;
  adjustment: number | string;
  grand_total: number | string;
  amount_received: number | string;
  outstanding_amount: number | string;
  payment_terms: string | null;
  terms_conditions: string | null;
  bank_snapshot: Record<string, string> | null;
  signature_snapshot: Record<string, string> | null;
  notes: string | null;
  status: StoredInvoice['status'];
  archived: boolean;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
  client_invoice_items?: Array<Record<string, unknown>> | null;
}

export interface DbNoteItemRow {
  id: string;
  description: string;
  hsn_sac: string | null;
  quantity: number | string;
  unit_price: number | string;
  discount?: number | string;
  taxable_value: number | string;
  gst_rate: number | string;
  gst_amount: number | string;
  line_total: number | string;
}

export interface DbNoteRow {
  id: string;
  debit_note_number?: string;
  credit_note_number?: string;
  party_type: 'client' | 'vendor';
  client_id: string | null;
  vendor_id: string | null;
  party_name: string;
  invoice_id: string | null;
  bill_id: string | null;
  source_document_number: string | null;
  note_date: string;
  reason: string;
  taxable_value: number | string;
  gst_amount: number | string;
  total_amount: number | string;
  discount_amount?: number | string;
  shipping_charges?: number | string;
  adjustment?: number | string;
  tax_mode?: 'tds' | 'tcs' | null;
  tds_tcs_amount?: number | string;
  transaction_classification?: string;
  withholding_type?: 'none' | 'tds' | 'tcs';
  withholding_section?: string | null;
  withholding_rate?: number | string;
  withholding_base_amount?: number | string;
  withholding_amount?: number | string;
  gross_total?: number | string;
  net_settlement_amount?: number | string;
  withholding_snapshot?: Record<string, unknown> | null;
  status: string;
  remarks: string | null;
  credit_note_items?: DbNoteItemRow[] | null;
  debit_note_items?: DbNoteItemRow[] | null;
}

export interface DbFinancialTransactionRow {
  id: string;
  transaction_reference: string;
  ledger_type: 'receivable' | 'payable';
  payment_type: string;
  payment_method: string;
  bank_account: string | null;
  utr_reference: string | null;
  payment_date: string;
  amount: number | string;
  currency: string;
  client_id: string | null;
  vendor_id: string | null;
  party_name: string;
  status: 'draft' | 'completed' | 'paid' | 'cancelled';
  notes: string | null;
  recorded_by: string;
}

function assertSupabaseFrom() {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

export function mapDbInvoiceToStoredInvoice(row: DbClientInvoiceRow): StoredInvoice {
  const bank = row.bank_snapshot || {};
  const lineItems: InvoiceLineItem[] = (row.client_invoice_items || []).map((li, idx) => {
    const meta = (li.metadata && typeof li.metadata === 'object' ? li.metadata : {}) as Record<string, unknown>;
    return {
      id: String(li.id || `item_${idx}`),
      description: String(li.description || ''),
      itemDetails: li.item_details ? String(li.item_details) : undefined,
      subOrderId: li.sub_order_id ? String(li.sub_order_id) : undefined,
      hsnSac: li.hsn_sac ? String(li.hsn_sac) : undefined,
      quantity: Number(li.quantity) || 1,
      rate: Number(li.rate) || 0,
      discount: Number(li.discount) || 0,
      discountPct: Number(li.discount_pct) || 0,
      taxPercent: Number(li.tax_percent) || 0,
      taxType: li.tax_type ? String(li.tax_type) : undefined,
      productType: meta.productType ? String(meta.productType) : undefined,
      physicalType: meta.physicalType ? String(meta.physicalType) : undefined,
      fulfillmentType: meta.fulfillmentType ? String(meta.fulfillmentType) : undefined,
      category: meta.category ? String(meta.category) : undefined,
      commercialTerms:
        meta.commercialTerms && typeof meta.commercialTerms === 'object'
          ? (meta.commercialTerms as InvoiceLineItem['commercialTerms'])
          : undefined,
    };
  });

  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    sourceProformaId: row.source_proforma_id ?? undefined,
    archived: Boolean(row.archived),
    clientId: row.client_id ?? undefined,
    clientName: row.client_name,
    contactPerson: row.contact_person || '',
    clientGstin: row.client_gstin ?? undefined,
    clientContact: row.client_contact ?? undefined,
    clientContacts: Array.isArray(row.client_contacts) ? row.client_contacts : undefined,
    billingAddress: row.billing_address || '',
    shippingAddress: row.shipping_address || '',
    placeOfSupply: row.place_of_supply ?? undefined,
    invoiceDate: row.invoice_date,
    dueDate: row.due_date || row.invoice_date,
    poReference: row.po_reference ?? undefined,
    originatingOrderId: row.originating_order_number ?? undefined,
    status: row.status,
    sentAt: row.sent_at ?? undefined,
    lineItems,
    grossSubtotal: Number(row.gross_subtotal) || 0,
    totalDiscount: Number(row.total_discount) || 0,
    subtotal: Number(row.subtotal) || 0,
    totalTax: Number(row.total_tax) || 0,
    shippingCharges: Number(row.shipping_charges) || 0,
    platformFee: Number(row.platform_fee) || 0,
    adjustment: Number(row.adjustment) || 0,
    grandTotal: Number(row.grand_total) || 0,
    notes: row.notes || '',
    termsConditions: row.terms_conditions ?? undefined,
    bankName: bank.bankName,
    bankAccountName: bank.bankAccountName,
    bankAccountNo: bank.bankAccountNo,
    bankIfsc: bank.bankIfsc,
    bankBranch: bank.bankBranch,
    payments: [],
    activity: [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function loadVendorBillsFromSupabase(): Promise<DbVendorBillRow[]> {
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('vendor_bills')
    .select('*,vendor_bill_items(*)')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load vendor bills.');
  return Array.isArray(data) ? (data as DbVendorBillRow[]) : [];
}

export async function saveVendorBillInSupabase(
  bill: Partial<DbVendorBillRow> & { bill_number: string; vendor_name: string },
  items: Array<Record<string, unknown>> = [],
): Promise<DbVendorBillRow> {
  assertSupabaseFrom();
  let resolvedPoId =
    bill.purchase_order_id && isSupabaseUuid(bill.purchase_order_id)
      ? bill.purchase_order_id
      : null;
  if (!resolvedPoId && bill.po_number) {
    const { data: poRow } = await supabase
      .from('purchase_orders')
      .select('id')
      .eq('po_number', bill.po_number)
      .maybeSingle();
    const candidateId = (poRow as { id?: string } | null)?.id;
    if (candidateId && isSupabaseUuid(candidateId)) {
      resolvedPoId = candidateId;
    }
  }
  const { data, error } = await supabase
    .from('vendor_bills')
    .upsert(
      {
        bill_number: bill.bill_number,
        internal_reference: bill.internal_reference ?? null,
        vendor_id: bill.vendor_id && isSupabaseUuid(bill.vendor_id) ? bill.vendor_id : null,
        vendor_name: bill.vendor_name,
        vendor_invoice_number: bill.vendor_invoice_number ?? null,
        bill_date: bill.bill_date || new Date().toISOString().slice(0, 10),
        due_date: bill.due_date ?? null,
        purchase_order_id: resolvedPoId,
        po_number: bill.po_number ?? null,
        grn_number: bill.grn_number ?? null,
        subtotal: Number(bill.subtotal) || 0,
        total_discount: Number(bill.total_discount) || 0,
        taxable_amount: Number(bill.taxable_amount) || 0,
        cgst_amount: Number(bill.cgst_amount) || 0,
        sgst_amount: Number(bill.sgst_amount) || 0,
        igst_amount: Number(bill.igst_amount) || 0,
        total_tax: Number(bill.total_tax) || 0,
        additional_charges: Number(bill.additional_charges) || 0,
        tds_amount: Number(bill.tds_amount) || 0,
        grand_total: Number(bill.grand_total) || 0,
        ...(bill.amount_paid !== undefined ? { amount_paid: Math.max(0, Number(bill.amount_paid) || 0) } : {}),
        payment_terms: bill.payment_terms ?? null,
        notes: bill.notes ?? null,
        status: bill.status || 'Draft',
        metadata: bill.metadata ?? {},
      },
      { onConflict: 'bill_number' },
    )
    .select('*')
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error('Duplicate vendor invoice number for this vendor.');
    }
    throw new Error(error.message || 'Unable to save vendor bill.');
  }

  const saved = data as DbVendorBillRow;
  if (items.length > 0) {
    const { error: delErr } = await supabase.from('vendor_bill_items').delete().eq('bill_id', saved.id);
    if (delErr) {
      throw new Error(delErr.message || 'Unable to clear existing vendor bill items.');
    }
    const { error: insErr } = await supabase.from('vendor_bill_items').insert(
      items.map((it) => ({ ...it, bill_id: saved.id })),
    );
    if (insErr) {
      throw new Error(insErr.message || 'Unable to save vendor bill items.');
    }
  }
  if (saved.purchase_order_id && typeof (supabase as { rpc?: unknown })?.rpc === 'function') {
    await verifyVendorBillThreeWayMatchInSupabase(saved.id).catch(() => null);
  }
  void notifyBusinessEvent({
    category: 'bill_notification',
    module: 'Bills',
    title: `Vendor Bill ${saved.status}`,
    summary: `Vendor Bill ${saved.bill_number} (${saved.vendor_name}) saved with status ${saved.status}.`,
    documentNumber: saved.bill_number,
    amountText: `₹${Number(saved.grand_total || 0).toFixed(2)}`,
    includeFinancialDetails: true,
    actionLink: '/bills',
    dedupeKey: `bill-${saved.bill_number}-${saved.status}`,
  });
  return saved;
}

export async function deleteVendorBillInSupabase(idOrNumber: string): Promise<void> {
  assertSupabaseFrom();
  const key = String(idOrNumber || '').trim();
  if (!key) return;
  const col = isSupabaseUuid(key) ? 'id' : 'bill_number';
  const { error } = await supabase.from('vendor_bills').delete().eq(col, key);
  if (error) {
    throw new Error(error.message || 'Unable to delete vendor bill.');
  }
}

const CLIENT_INVOICE_SUMMARY_COLUMNS =
  'id,invoice_number,source_proforma_id,client_id,client_name,contact_person,invoice_date,due_date,originating_order_number,po_reference,gross_subtotal,total_discount,subtotal,cgst_amount,sgst_amount,igst_amount,total_tax,shipping_charges,platform_fee,adjustment,grand_total,amount_received,outstanding_amount,payment_terms,status,archived,sent_at,created_at,updated_at,client_invoice_items(id,sub_order_id,description,hsn_sac,quantity,rate,discount,discount_pct,tax_percent,tax_type,metadata)';

export async function loadClientInvoicesFromSupabase(force = false): Promise<StoredInvoice[]> {
  assertSupabaseFrom();
  return getCachedOrFetch(
    'client_invoices:summaries',
    CACHE_STALE_TIMES.INVOICE_SUMMARIES_MS,
    async () => {
      const { data, error } = await supabase
        .from('client_invoices')
        .select(CLIENT_INVOICE_SUMMARY_COLUMNS)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message || 'Unable to load client invoices.');
      return (Array.isArray(data) ? (data as DbClientInvoiceRow[]) : []).map(mapDbInvoiceToStoredInvoice);
    },
    { force },
  );
}

export interface InvoicePaymentSummary {
  totalOutstanding: number;
  dueToday: number;
  dueWithin30Days: number;
  overdueInvoice: number;
}

export async function loadInvoicePaymentSummaryFromSupabase(options: {
  clientId?: string | null;
  documentTab?: 'invoice' | 'proforma';
  force?: boolean;
}): Promise<InvoicePaymentSummary> {
  assertSupabaseFrom();
  const documentTab = options.documentTab || 'invoice';
  const cacheKey = `client_invoices:payment_summary:${documentTab}:${options.clientId || 'all'}`;
  return getCachedOrFetch(
    cacheKey,
    CACHE_STALE_TIMES.INVOICE_SUMMARIES_MS,
    async () => {
      let query = supabase
        .from('client_invoices')
        .select('status,due_date,grand_total,amount_received,outstanding_amount')
        .eq('archived', false)
        .not('status', 'in', '("Paid","Cancelled")');

      if (documentTab === 'proforma') {
        query = query.eq('status', 'Proforma Invoice');
      } else {
        query = query.neq('status', 'Proforma Invoice');
      }
      if (options.clientId && isSupabaseUuid(options.clientId)) {
        query = query.eq('client_id', options.clientId);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message || 'Unable to load invoice summary.');
      const rows = Array.isArray(data) ? data : [];

      const now = new Date();
      const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const dayMs = 24 * 60 * 60 * 1000;

      let totalOutstanding = 0;
      let dueToday = 0;
      let dueWithin30Days = 0;
      let overdueInvoice = 0;

      for (const inv of rows as Array<Record<string, unknown>>) {
        const grandTotal = Number(inv.grand_total) || 0;
        const received = Number(inv.amount_received) || 0;
        const balance = inv.outstanding_amount != null
          ? Math.max(0, Number(inv.outstanding_amount) || 0)
          : Math.max(0, Number((grandTotal - received).toFixed(2)));
        if (balance <= 0) continue;

        totalOutstanding += balance;
        const dueStr = String(inv.due_date || '');
        const parsedDue = dueStr ? new Date(`${dueStr}T00:00:00`) : null;
        const dueMs = parsedDue && !Number.isNaN(parsedDue.getTime()) ? parsedDue.getTime() : NaN;
        const dayDiff = Number.isNaN(dueMs) ? null : Math.round((dueMs - todayMs) / dayMs);

        if (dayDiff !== null) {
          if (dayDiff === 0) dueToday += balance;
          if (dayDiff >= 0 && dayDiff <= 30) dueWithin30Days += balance;
          if (dayDiff < 0 || inv.status === 'Overdue') overdueInvoice += balance;
        } else if (inv.status === 'Overdue') {
          overdueInvoice += balance;
        }
      }

      return { totalOutstanding, dueToday, dueWithin30Days, overdueInvoice };
    },
    { force: options.force },
  );
}

export async function loadClientInvoicesPageFromSupabase(options: {
  page: number;
  pageSize?: number;
  search?: string;
  status?: string;
  documentTab?: 'invoice' | 'proforma';
  archived?: boolean;
  clientId?: string | null;
  sortBy?: 'created_at' | 'invoice_date' | 'due_date' | 'grand_total';
  sortDir?: 'asc' | 'desc';
  force?: boolean;
}): Promise<{ rows: StoredInvoice[]; totalCount: number }> {
  assertSupabaseFrom();
  const pageSize = Math.max(1, Math.min(100, options.pageSize ?? 20));
  const page = Math.max(1, options.page);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const search = (options.search || '').trim();
  const status = options.status || 'all';
  const documentTab = options.documentTab || 'invoice';
  const archived = Boolean(options.archived);
  const sortBy = options.sortBy || 'created_at';
  const sortDir = options.sortDir || 'desc';

  const cacheKey = `client_invoices:page:${page}:${pageSize}:${documentTab}:${status}:${archived}:${options.clientId || 'all'}:${sortBy}:${sortDir}:${search}`;

  return getCachedOrFetch(
    cacheKey,
    CACHE_STALE_TIMES.INVOICE_SUMMARIES_MS,
    async () => {
      let query = supabase
        .from('client_invoices')
        .select(CLIENT_INVOICE_SUMMARY_COLUMNS, { count: 'exact' })
        .eq('archived', archived)
        .order(sortBy, { ascending: sortDir === 'asc' })
        .range(from, to);

      if (documentTab === 'proforma') {
        query = query.eq('status', 'Proforma Invoice');
      } else {
        query = query.neq('status', 'Proforma Invoice');
      }
      if (options.clientId && isSupabaseUuid(options.clientId)) {
        query = query.eq('client_id', options.clientId);
      }
      if (status !== 'all') {
        query = query.eq('status', status);
      }
      if (search) {
        const safe = search.replace(/[%_,]/g, ' ').trim();
        if (safe) {
          query = query.or(`invoice_number.ilike.%${safe}%,client_name.ilike.%${safe}%,originating_order_number.ilike.%${safe}%`);
        }
      }

      const { data, error, count } = await query;
      if (error) throw new Error(error.message || 'Unable to load client invoices.');
      return {
        rows: (Array.isArray(data) ? (data as DbClientInvoiceRow[]) : []).map(mapDbInvoiceToStoredInvoice),
        totalCount: count ?? 0,
      };
    },
    { force: options.force },
  );
}

export async function loadClientInvoiceByIdFromSupabase(idOrNumber: string): Promise<StoredInvoice | null> {
  assertSupabaseFrom();
  const key = String(idOrNumber || '').trim();
  if (!key) return null;
  const column = isSupabaseUuid(key) ? 'id' : 'invoice_number';
  const { data, error } = await supabase
    .from('client_invoices')
    .select('*,client_invoice_items(*)')
    .eq(column, key)
    .maybeSingle();
  if (error) throw new Error(error.message || 'Unable to load client invoice details.');
  if (!data) return null;
  return mapDbInvoiceToStoredInvoice(data as DbClientInvoiceRow);
}

export async function saveClientInvoiceInSupabase(invoice: StoredInvoice): Promise<DbClientInvoiceRow> {
  assertSupabaseFrom();
  invalidateEgressCache('client_invoices');
  const { data, error } = await supabase
    .from('client_invoices')
    .upsert(
      {
        invoice_number: invoice.invoiceNumber,
        source_proforma_id: invoice.sourceProformaId && isSupabaseUuid(invoice.sourceProformaId) ? invoice.sourceProformaId : null,
        client_id: invoice.clientId && isSupabaseUuid(invoice.clientId) ? invoice.clientId : null,
        client_name: invoice.clientName,
        contact_person: invoice.contactPerson || null,
        client_gstin: invoice.clientGstin || null,
        client_contact: invoice.clientContact || null,
        client_contacts: invoice.clientContacts || [],
        billing_address: invoice.billingAddress || null,
        shipping_address: invoice.shippingAddress || null,
        place_of_supply: invoice.placeOfSupply || null,
        invoice_date: invoice.invoiceDate || new Date().toISOString().slice(0, 10),
        due_date: invoice.dueDate || null,
        originating_order_number: invoice.originatingOrderId || null,
        po_reference: invoice.poReference || null,
        gross_subtotal: invoice.grossSubtotal || 0,
        total_discount: invoice.totalDiscount || 0,
        subtotal: invoice.subtotal || 0,
        total_tax: invoice.totalTax || 0,
        shipping_charges: invoice.shippingCharges || 0,
        platform_fee: invoice.platformFee || 0,
        adjustment: invoice.adjustment || 0,
        grand_total: invoice.grandTotal || 0,
        terms_conditions: invoice.termsConditions || null,
        bank_snapshot: {
          bankName: invoice.bankName || '',
          bankAccountName: invoice.bankAccountName || '',
          bankAccountNo: invoice.bankAccountNo || '',
          bankIfsc: invoice.bankIfsc || '',
          bankBranch: invoice.bankBranch || '',
        },
        notes: invoice.notes || null,
        status: invoice.status,
        archived: Boolean(invoice.archived),
        sent_at: invoice.sentAt || null,
      },
      { onConflict: 'invoice_number' },
    )
    .select('*')
    .single();

  if (error) throw new Error(error.message || 'Unable to save client invoice.');
  const saved = data as DbClientInvoiceRow;

  if (invoice.lineItems?.length) {
    await supabase.from('client_invoice_items').delete().eq('invoice_id', saved.id);
    await supabase.from('client_invoice_items').insert(
      invoice.lineItems.map((li) => ({
        invoice_id: saved.id,
        sub_order_id: li.subOrderId || null,
        description: li.description,
        item_details: li.itemDetails || null,
        hsn_sac: li.hsnSac || null,
        quantity: li.quantity,
        rate: li.rate,
        discount: li.discount || 0,
        discount_pct: li.discountPct || 0,
        tax_percent: li.taxPercent || 0,
        tax_type: li.taxType || null,
        line_total: (li.quantity * li.rate - (li.discount || 0)) * (1 + (li.taxPercent || 0) / 100),
        metadata: {
          ...(li.productType ? { productType: li.productType } : {}),
          ...(li.physicalType ? { physicalType: li.physicalType } : {}),
          ...(li.fulfillmentType ? { fulfillmentType: li.fulfillmentType } : {}),
          ...(li.category ? { category: li.category } : {}),
          ...(li.commercialTerms ? { commercialTerms: li.commercialTerms } : {}),
        },
      })),
    );
  }
  return saved;
}

export async function loadDebitNotesFromSupabase(): Promise<DbNoteRow[]> {
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('debit_notes')
    .select('*,debit_note_items(*)')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load debit notes.');
  return Array.isArray(data) ? (data as DbNoteRow[]) : [];
}

export async function loadCreditNotesFromSupabase(): Promise<DbNoteRow[]> {
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('credit_notes')
    .select('*,credit_note_items(*)')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load credit notes.');
  return Array.isArray(data) ? (data as DbNoteRow[]) : [];
}

export async function hasAuthenticatedSupabaseSession(): Promise<boolean> {
  try {
    if (typeof (supabase as { auth?: { getSession?: unknown } })?.auth?.getSession !== 'function') {
      return false;
    }
    const { data } = await supabase.auth.getSession();
    return Boolean(data?.session?.user?.id);
  } catch {
    return false;
  }
}

export async function allocateDocumentNumberInSupabase(
  seqKey: string,
  customPrefix?: string | null,
): Promise<string> {
  const { data, error } = await supabase.rpc('allocate_user_document_number', {
    p_seq_key: seqKey,
    p_custom_prefix: customPrefix ?? null,
  });
  if (error || !data) {
    throw new Error(error?.message || `Unable to allocate ${seqKey} document number.`);
  }
  return String(data);
}

/**
 * Allocates a server-side document number when an authenticated Supabase
 * session exists. Falls back to the isolated offline generator only when no
 * authenticated session is active; never silently fabricates a number if the
 * server RPC fails during an authenticated session.
 */
export async function resolveAuthoritativeDocumentNumber(
  seqKey: string,
  offlineFallback: () => string,
  customPrefix?: string | null,
): Promise<string> {
  const authenticated = await hasAuthenticatedSupabaseSession();
  if (!authenticated) {
    return offlineFallback();
  }
  return allocateDocumentNumberInSupabase(seqKey, customPrefix);
}

export async function loadFinancialTransactionsFromSupabase(
  ledgerType?: 'receivable' | 'payable',
): Promise<DbFinancialTransactionRow[]> {
  assertSupabaseFrom();
  let query = supabase
    .from('financial_transactions')
    .select('*')
    .order('payment_date', { ascending: false });
  if (ledgerType) {
    query = query.eq('ledger_type', ledgerType);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message || 'Unable to load financial transactions.');
  return Array.isArray(data) ? (data as DbFinancialTransactionRow[]) : [];
}

export async function recordFinancialPaymentInSupabase(params: {
  ledgerType: 'receivable' | 'payable';
  paymentMethod: string;
  amount: number;
  partyName: string;
  status?: 'draft' | 'completed' | 'paid' | 'cancelled';
  idempotencyKey?: string;
  clientId?: string;
  vendorId?: string;
  billId?: string;
  invoiceId?: string;
  bankAccount?: string;
  utrReference?: string;
  paymentDate?: string;
  notes?: string;
  recordedBy?: string;
}): Promise<DbFinancialTransactionRow> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('record_financial_payment_atomic', {
    p_ledger_type: params.ledgerType,
    p_payment_method: params.paymentMethod,
    p_amount: params.amount,
    p_party_name: params.partyName,
    p_status: params.status ?? 'paid',
    p_idempotency_key: params.idempotencyKey ?? null,
    p_client_id: params.clientId && isSupabaseUuid(params.clientId) ? params.clientId : null,
    p_vendor_id: params.vendorId && isSupabaseUuid(params.vendorId) ? params.vendorId : null,
    p_bill_id: params.billId && isSupabaseUuid(params.billId) ? params.billId : null,
    p_invoice_id: params.invoiceId && isSupabaseUuid(params.invoiceId) ? params.invoiceId : null,
    p_bank_account: params.bankAccount ?? null,
    p_utr_reference: params.utrReference ?? null,
    p_payment_date: params.paymentDate ?? null,
    p_notes: params.notes ?? null,
    p_recorded_by: params.recordedBy ?? 'Finance Team',
  });
  if (error) {
    throw new Error(error.message || 'Unable to record financial payment.');
  }
  const saved = data as DbFinancialTransactionRow;
  void notifyBusinessEvent({
    category: 'payment_notification',
    module: 'Payments',
    title: 'Payment Recorded',
    summary: `${params.ledgerType === 'receivable' ? 'Payment receipt' : 'Vendor payment'} ${saved.transaction_ref} recorded for ${params.partyName}.`,
    documentNumber: saved.transaction_ref,
    amountText: `₹${Number(params.amount || 0).toFixed(2)}`,
    includeFinancialDetails: true,
    clientId: params.clientId ?? null,
    dedupeKey: `pmt-${params.idempotencyKey || saved.transaction_ref}`,
  });
  return saved;
}

export type CanonicalFinancialNoteStatus =
  | 'Draft'
  | 'Pending Approval'
  | 'Approved'
  | 'Issued'
  | 'Applied'
  | 'Cancelled';

export function normalizeFinancialNoteStatus(status: string): CanonicalFinancialNoteStatus {
  const s = status.trim().toLowerCase();
  if (s === 'draft') return 'Draft';
  if (s === 'pending approval' || s === 'pending') return 'Pending Approval';
  if (s === 'approved') return 'Approved';
  if (s === 'open' || s === 'issued') return 'Issued';
  if (s === 'applied') return 'Applied';
  if (s === 'cancelled' || s === 'void') return 'Cancelled';
  return 'Draft';
}

export function toUiCreditNoteStatus(status: string): 'draft' | 'open' {
  return normalizeFinancialNoteStatus(status) === 'Draft' ? 'draft' : 'open';
}

export function toUiVendorCreditStatus(status: string): 'DRAFT' | 'OPEN' | 'APPLIED' {
  const canonical = normalizeFinancialNoteStatus(status);
  if (canonical === 'Applied') return 'APPLIED';
  if (canonical === 'Draft') return 'DRAFT';
  return 'OPEN';
}

export async function saveClientInvoiceAtomicInSupabase(
  invoice: StoredInvoice,
  actorName?: string,
): Promise<DbClientInvoiceRow> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('save_client_invoice_atomic', {
    p_payload: {
      invoice_number: invoice.invoiceNumber,
      source_proforma_id: invoice.sourceProformaId && isSupabaseUuid(invoice.sourceProformaId) ? invoice.sourceProformaId : null,
      client_id: invoice.clientId && isSupabaseUuid(invoice.clientId) ? invoice.clientId : null,
      client_name: invoice.clientName,
      contact_person: invoice.contactPerson || null,
      client_gstin: invoice.clientGstin || null,
      client_contact: invoice.clientContact || null,
      client_contacts: invoice.clientContacts || [],
      billing_address: invoice.billingAddress || null,
      shipping_address: invoice.shippingAddress || null,
      place_of_supply: invoice.placeOfSupply || null,
      invoice_date: invoice.invoiceDate || new Date().toISOString().slice(0, 10),
      due_date: invoice.dueDate || null,
      originating_order_number: invoice.originatingOrderId || null,
      po_reference: invoice.poReference || null,
      shipping_charges: invoice.shippingCharges || 0,
      platform_fee: invoice.platformFee || 0,
      adjustment: invoice.adjustment || 0,
      terms_conditions: invoice.termsConditions || null,
      bank_snapshot: {
        bankName: invoice.bankName || '',
        bankAccountName: invoice.bankAccountName || '',
        bankAccountNo: invoice.bankAccountNo || '',
        bankIfsc: invoice.bankIfsc || '',
        bankBranch: invoice.bankBranch || '',
      },
      notes: invoice.notes || null,
      status: invoice.status,
      archived: Boolean(invoice.archived),
      sent_at: invoice.sentAt || null,
      actor_name: actorName || 'NIDO Staff',
      line_items: (invoice.lineItems || []).map((li) => ({
        sub_order_id: li.subOrderId || null,
        description: li.description,
        item_details: li.itemDetails || null,
        hsn_sac: li.hsnSac || null,
        quantity: li.quantity,
        rate: li.rate,
        discount: li.discount || 0,
        discount_pct: li.discountPct || 0,
        tax_percent: li.taxPercent || 0,
        tax_type: li.taxType || null,
        metadata: {
          ...(li.productType ? { productType: li.productType } : {}),
          ...(li.physicalType ? { physicalType: li.physicalType } : {}),
          ...(li.fulfillmentType ? { fulfillmentType: li.fulfillmentType } : {}),
          ...(li.category ? { category: li.category } : {}),
          ...(li.commercialTerms ? { commercialTerms: li.commercialTerms } : {}),
        },
      })),
    },
  });
  if (error) throw new Error(error.message || 'Unable to save client invoice.');
  const saved = data as DbClientInvoiceRow;
  void notifyBusinessEvent({
    category: 'invoice_notification',
    module: 'Invoices',
    title: `Client Invoice ${saved.status}`,
    summary: `Invoice ${saved.invoice_number} for ${saved.client_name} saved with status ${saved.status}.`,
    documentNumber: saved.invoice_number,
    amountText: `₹${Number(saved.grand_total || 0).toFixed(2)}`,
    includeFinancialDetails: true,
    clientId: saved.client_id ?? null,
    actionLink: `/invoices/${saved.invoice_number}`,
    dedupeKey: `inv-${saved.invoice_number}-${saved.status}`,
  });
  return saved;
}

export async function saveSalesQuoteAtomicInSupabase(payload: Record<string, unknown>) {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('save_sales_quote_atomic', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message || 'Unable to save sales quote.');
  return data;
}

export interface AtomicNoteItemInput {
  description: string;
  hsn_sac?: string | null;
  quantity: number;
  unit_price: number;
  discount?: number;
  gst_rate: number;
}

export interface AtomicNotePayload {
  noteNumber?: string | null;
  partyType: 'client' | 'vendor';
  clientId?: string | null;
  vendorId?: string | null;
  partyName: string;
  invoiceId?: string | null;
  billId?: string | null;
  sourceDocumentNumber?: string | null;
  noteDate?: string;
  reason: string;
  shippingCharges?: number;
  adjustment?: number;
  taxMode?: 'tds' | 'tcs' | null;
  tdsTcsAmount?: number;
  transactionClassification?: string;
  withholdingSection?: string | null;
  status: string;
  remarks?: string | null;
  items: AtomicNoteItemInput[];
  actorName?: string;
}

export async function saveCreditNoteAtomicInSupabase(input: AtomicNotePayload): Promise<DbNoteRow> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('save_credit_note_atomic', {
    p_payload: {
      credit_note_number: input.noteNumber || null,
      party_type: input.partyType,
      client_id: input.clientId && isSupabaseUuid(input.clientId) ? input.clientId : null,
      vendor_id: input.vendorId && isSupabaseUuid(input.vendorId) ? input.vendorId : null,
      party_name: input.partyName,
      invoice_id: input.invoiceId && isSupabaseUuid(input.invoiceId) ? input.invoiceId : null,
      bill_id: input.billId && isSupabaseUuid(input.billId) ? input.billId : null,
      source_document_number: input.sourceDocumentNumber || null,
      note_date: input.noteDate || new Date().toISOString().slice(0, 10),
      reason: input.reason,
      shipping_charges: input.shippingCharges || 0,
      adjustment: input.adjustment || 0,
      tax_mode: input.taxMode ?? null,
      tds_tcs_amount: input.tdsTcsAmount || 0,
      transaction_classification: input.transactionClassification || (input.partyType === 'vendor' ? 'vendor_credit_note' : 'client_credit_note'),
      withholding_section: input.withholdingSection ?? null,
      status: normalizeFinancialNoteStatus(input.status),
      remarks: input.remarks || null,
      actor_name: input.actorName || 'NIDO Staff',
      items: input.items,
    },
  });
  if (error) throw new Error(error.message || 'Unable to save credit note.');
  const saved = data as DbNoteRow;
  void notifyBusinessEvent({
    category: 'invoice_bill_notification',
    module: 'Credit Notes',
    title: `Credit Note ${saved.status}`,
    summary: `Credit Note ${saved.credit_note_number || saved.id} for ${input.partyName} saved with status ${saved.status}.`,
    documentNumber: saved.credit_note_number || undefined,
    amountText: `₹${Number(saved.grand_total || 0).toFixed(2)}`,
    includeFinancialDetails: true,
    clientId: input.clientId ?? null,
    dedupeKey: `cn-${saved.credit_note_number || saved.id}-${saved.status}`,
  });
  return saved;
}

export async function saveDebitNoteAtomicInSupabase(input: AtomicNotePayload): Promise<DbNoteRow> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('save_debit_note_atomic', {
    p_payload: {
      debit_note_number: input.noteNumber || null,
      party_type: input.partyType,
      client_id: input.clientId && isSupabaseUuid(input.clientId) ? input.clientId : null,
      vendor_id: input.vendorId && isSupabaseUuid(input.vendorId) ? input.vendorId : null,
      party_name: input.partyName,
      invoice_id: input.invoiceId && isSupabaseUuid(input.invoiceId) ? input.invoiceId : null,
      bill_id: input.billId && isSupabaseUuid(input.billId) ? input.billId : null,
      source_document_number: input.sourceDocumentNumber || null,
      note_date: input.noteDate || new Date().toISOString().slice(0, 10),
      reason: input.reason,
      shipping_charges: input.shippingCharges || 0,
      adjustment: input.adjustment || 0,
      tax_mode: input.taxMode ?? null,
      tds_tcs_amount: input.tdsTcsAmount || 0,
      transaction_classification: input.transactionClassification || (input.partyType === 'vendor' ? 'vendor_debit_note' : 'client_debit_note'),
      withholding_section: input.withholdingSection ?? null,
      status: normalizeFinancialNoteStatus(input.status),
      remarks: input.remarks || null,
      actor_name: input.actorName || 'NIDO Staff',
      items: input.items,
    },
  });
  if (error) throw new Error(error.message || 'Unable to save debit note.');
  const saved = data as DbNoteRow;
  void notifyBusinessEvent({
    category: 'invoice_bill_notification',
    module: 'Debit Notes',
    title: `Debit Note ${saved.status}`,
    summary: `Debit Note ${saved.debit_note_number || saved.id} for ${input.partyName} saved with status ${saved.status}.`,
    documentNumber: saved.debit_note_number || undefined,
    amountText: `₹${Number(saved.grand_total || 0).toFixed(2)}`,
    includeFinancialDetails: true,
    clientId: input.clientId ?? null,
    dedupeKey: `dn-${saved.debit_note_number || saved.id}-${saved.status}`,
  });
  return saved;
}

export async function applyVendorCreditAtomicInSupabase(params: {
  creditNoteId: string;
  billId: string;
  amount?: number;
  idempotencyKey?: string;
  actorName?: string;
}) {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('apply_vendor_credit_atomic', {
    p_credit_note_id: params.creditNoteId,
    p_bill_id: params.billId,
    p_amount: params.amount ?? null,
    p_idempotency_key: params.idempotencyKey ?? null,
    p_actor_name: params.actorName ?? 'Finance Team',
  });
  if (error) throw new Error(error.message || 'Unable to apply vendor credit to bill.');
  return data;
}

export interface ThreeWayMatchDiscrepancy {
  type: string;
  item?: string;
  message?: string;
  billed_total?: number;
  po_qty?: number;
  accepted_qty?: number;
  bill_price?: number;
  po_price?: number;
}

export interface ThreeWayMatchResult {
  matched: boolean;
  status: 'matched' | 'mismatch' | 'unlinked';
  discrepancies: ThreeWayMatchDiscrepancy[];
  checked_at: string;
}

export async function verifyVendorBillThreeWayMatchInSupabase(
  billId: string,
): Promise<ThreeWayMatchResult> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('verify_vendor_bill_three_way_match', {
    p_bill_id: billId,
  });
  if (error) throw new Error(error.message || 'Unable to verify 3-way match.');
  const result = data as ThreeWayMatchResult;
  if (result?.status === 'unlinked' && typeof (supabase as { from?: unknown })?.from === 'function') {
    const { data: billRow } = await supabase
      .from('vendor_bills')
      .select('id,po_number,purchase_order_id')
      .eq('id', billId)
      .maybeSingle();
    const row = billRow as { po_number?: string | null; purchase_order_id?: string | null } | null;
    if (row && !row.purchase_order_id && row.po_number) {
      const { data: poRow } = await supabase
        .from('purchase_orders')
        .select('id')
        .eq('po_number', row.po_number)
        .maybeSingle();
      const poUuid = (poRow as { id?: string } | null)?.id;
      if (poUuid && isSupabaseUuid(poUuid)) {
        await supabase
          .from('vendor_bills')
          .update({ purchase_order_id: poUuid })
          .eq('id', billId);
        const { data: retryData, error: retryErr } = await supabase.rpc(
          'verify_vendor_bill_three_way_match',
          { p_bill_id: billId },
        );
        if (!retryErr && retryData) return retryData as ThreeWayMatchResult;
      }
    }
  }
  return result;
}

export interface FinancialReconciliationSummary {
  total_po_value: number;
  goods_received_value: number;
  vendor_bill_gross_value: number;
  vendor_bill_tds_withholding: number;
  vendor_bill_net_payable: number;
  vendor_outstanding_balance: number;
  vendor_payments_made: number;
  client_invoice_value: number;
  client_payments_received: number;
  client_outstanding_balance: number;
  partially_received_orders: number;
  unbilled_accepted_grns: number;
  bills_awaiting_approval: number;
  payment_allocation_discrepancies: number;
  generated_at: string;
}

export async function loadFinancialReconciliationSummaryFromSupabase(): Promise<FinancialReconciliationSummary> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('get_financial_reconciliation_summary');
  if (error) throw new Error(error.message || 'Unable to load financial reconciliation summary.');
  const raw = Array.isArray(data) ? data[0] : data;
  if (!raw || typeof raw !== 'object') {
    throw new Error('Financial reconciliation summary returned an empty response.');
  }
  const record = raw as Record<string, unknown>;
  const num = (key: string): number => {
    const val = Number(record[key]);
    return Number.isFinite(val) ? val : 0;
  };
  return {
    total_po_value: num('total_po_value'),
    goods_received_value: num('goods_received_value'),
    vendor_bill_gross_value: num('vendor_bill_gross_value'),
    vendor_bill_tds_withholding: num('vendor_bill_tds_withholding'),
    vendor_bill_net_payable: num('vendor_bill_net_payable'),
    vendor_outstanding_balance: num('vendor_outstanding_balance'),
    vendor_payments_made: num('vendor_payments_made'),
    client_invoice_value: num('client_invoice_value'),
    client_payments_received: num('client_payments_received'),
    client_outstanding_balance: num('client_outstanding_balance'),
    partially_received_orders: num('partially_received_orders'),
    unbilled_accepted_grns: num('unbilled_accepted_grns'),
    bills_awaiting_approval: num('bills_awaiting_approval'),
    payment_allocation_discrepancies: num('payment_allocation_discrepancies'),
    generated_at: typeof record.generated_at === 'string' ? record.generated_at : new Date().toISOString(),
  };
}
