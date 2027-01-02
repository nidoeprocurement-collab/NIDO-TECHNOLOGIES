import { getPrefix } from './configService';
import type { ProductCommercialTerms } from './productCommercialTerms';
import { isPhysicalOrHybridProduct } from './productTypeRules';
import {
  hasAuthenticatedSupabaseSession,
  loadClientInvoiceByIdFromSupabase,
  loadClientInvoicesFromSupabase,
  resolveAuthoritativeDocumentNumber,
  saveClientInvoiceAtomicInSupabase,
} from './financeApi';

export type InvoiceStatus = 'Draft' | 'Proforma Invoice' | 'Sent' | 'Paid' | 'Pending' | 'Overdue' | 'Cancelled';

export interface InvoiceLineItem {
  id: string;
  description: string;      // item name (bold in PDF)
  itemDetails?: string;     // sub-description (lighter text below name)
  subOrderId?: string;      // originating order sub-order identifier
  hsnSac?: string;
  quantity: number;
  rate: number;
  discount?: number;        // item-level discount amount
  discountPct?: number;     // percentage discount from checkout/cart
  originalRate?: number;    // pre-discount unit price before GST
  taxPercent: number;
  taxType?: string;         // e.g. 'IGST' or 'CGST+SGST'
  productType?: string;
  physicalType?: string;
  fulfillmentType?: string;
  category?: string;
  commercialTerms?: ProductCommercialTerms;
}

export interface InvoicePayment {
  id: string;
  date: string;
  amount: number;
  method: string;
  reference: string;
}

export interface InvoiceActivity {
  id: string;
  date: string;
  title: string;
  description: string;
}

export interface StoredInvoice {
  id: string;
  invoiceNumber: string;
  /** Set only on a regular invoice created from a proforma invoice. */
  sourceProformaId?: string;
  archived?: boolean;
  archiveReason?: string;
  archivedAt?: string;
  // client
  clientId?: string;
  clientName: string;
  contactPerson: string;
  clientGstin?: string;
  clientContact?: string;
  /** All recipients for invoice delivery; clientContact remains the primary/backward-compatible value. */
  clientContacts?: string[];
  // addresses
  billingAddress: string;
  shippingAddress: string;
  shippingStateCode?: string;
  shippingAttn?: string;
  // dates & refs
  invoiceDate: string;
  dueDate: string;
  poReference?: string;
  /** Main client-portal order used to create this invoice, when applicable. */
  originatingOrderId?: string;
  placeOfSupply?: string;
  // status
  status: InvoiceStatus;
  /** Set when a document has been sent; proformas retain their document status. */
  sentAt?: string;
  lastReminderAt?: string;
  // line items
  lineItems: InvoiceLineItem[];
  // totals
  grossSubtotal: number;    // sum of (qty * rate)
  totalDiscount: number;    // sum of item discounts
  subtotal: number;         // taxable value = grossSubtotal - totalDiscount
  totalTax: number;
  shippingCharges: number;
  platformFee?: number;
  adjustment: number;       // round-off
  grandTotal: number;
  // text sections
  notes: string;
  termsConditions?: string;
  // bank remittance
  bankName?: string;
  bankAccountName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  bankBranch?: string;
  // meta
  payments: InvoicePayment[];
  activity: InvoiceActivity[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Proforma invoices are valid only when every populated line item is a
 * physical or hybrid product. Empty invoice rows are ignored while editing,
 * but at least one populated line item is required.
 */
export interface OrderReturnCheckInput {
  id: string;
  cartItems?: Array<{
    subOrderId?: string;
    name?: string;
    itemStatus?: string;
  }>;
}

const ACTIVE_RETURN_ITEM_STATUSES = new Set([
  'return request raised',
  'return request accepted',
  'return approved',
  'pickup scheduled',
  'pickup done',
  'return completed',
]);

export function getProformaReturnBlockedReason(
  proforma: Pick<StoredInvoice, 'status' | 'originatingOrderId' | 'lineItems'>,
  orders: OrderReturnCheckInput[],
): string | null {
  if (proforma.status !== 'Proforma Invoice' || !proforma.originatingOrderId) return null;
  const order = orders.find((o) => o.id === proforma.originatingOrderId);
  if (!order || !Array.isArray(order.cartItems) || order.cartItems.length === 0) return null;

  const returnItems = order.cartItems
    .map((ci, idx) => ({
      ci,
      derivedSubId: ci.subOrderId || `SO-${order.id}-${String(idx + 1).padStart(3, '0')}`,
    }))
    .filter(({ ci }) => ACTIVE_RETURN_ITEM_STATUSES.has(String(ci.itemStatus || '').trim().toLowerCase()));

  if (returnItems.length === 0) return null;

  const lines = Array.isArray(proforma.lineItems) ? proforma.lineItems : [];
  const matchesReturnItem = lines.some((li) => {
    const lineSubId = String(li.subOrderId || '').trim();
    const lineDesc = String(li.description || '').trim().toLowerCase();
    return returnItems.some(({ ci, derivedSubId }) => {
      if (lineSubId && (lineSubId === ci.subOrderId || lineSubId === derivedSubId)) {
        return true;
      }
      if (!lineSubId && lineDesc && ci.name) {
        return lineDesc === String(ci.name).trim().toLowerCase();
      }
      return false;
    });
  });

  if (matchesReturnItem) {
    return 'Cannot convert to invoice because a return request has been raised for this product.';
  }
  return null;
}

export function isProformaInvoiceEligible(invoice: Pick<StoredInvoice, 'lineItems'>): boolean {
  const populatedItems = invoice.lineItems.filter((item) => item.description.trim());
  return populatedItems.length > 0
    && populatedItems.every((item) => isPhysicalOrHybridProduct({
      productType: item.productType,
      physicalType: item.physicalType,
      fulfillmentType: item.fulfillmentType,
      category: item.category,
      commercialTerms: item.commercialTerms,
    }));
}

const LEGACY_INVOICE_STORAGE_KEY = 'nido_sales_invoices';

// Authoritative in-memory invoice cache populated from Supabase (`client_invoices`).
let inMemoryInvoices: StoredInvoice[] = [];
let invoicesHydratedFromSupabase = false;
let hydrateInvoicesPromise: Promise<StoredInvoice[]> | null = null;

function dispatchInvoicesUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('nidoInvoicesUpdated'));
  }
}

function cleanupLegacyInvoiceStorageKeys(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(LEGACY_INVOICE_STORAGE_KEY);
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}

function normalizeInvoiceRecord(inv: StoredInvoice): StoredInvoice {
  return {
    grossSubtotal: inv.grossSubtotal ?? inv.subtotal,
    totalDiscount: inv.totalDiscount ?? 0,
    shippingCharges: inv.shippingCharges ?? 0,
    adjustment: inv.adjustment ?? 0,
    ...inv,
  };
}

export function isInvoicesHydrated(): boolean {
  return invoicesHydratedFromSupabase;
}

export function resetAuthoritativeInvoicesCache(): void {
  inMemoryInvoices = [];
  invoicesHydratedFromSupabase = false;
  hydrateInvoicesPromise = null;
}

export function setInvoicesCache(invoices: StoredInvoice[]): StoredInvoice[] {
  inMemoryInvoices = invoices.map(normalizeInvoiceRecord);
  invoicesHydratedFromSupabase = true;
  cleanupLegacyInvoiceStorageKeys();
  dispatchInvoicesUpdated();
  return inMemoryInvoices.map((inv) => ({ ...inv }));
}

function allInMemoryInvoices(): StoredInvoice[] {
  return inMemoryInvoices.map(normalizeInvoiceRecord);
}

export function getInvoices(): StoredInvoice[] {
  return allInMemoryInvoices().filter((inv) => !inv.archived);
}

export function getArchivedInvoices(): StoredInvoice[] {
  return allInMemoryInvoices().filter((inv) => inv.archived);
}

export function getInvoiceById(id: string): StoredInvoice | undefined {
  return allInMemoryInvoices().find(
    (invoice) => invoice.id === id || invoice.invoiceNumber === id,
  );
}

export function saveInvoice(invoice: StoredInvoice): boolean {
  if (invoice.status === 'Proforma Invoice' && !isProformaInvoiceEligible(invoice)) {
    return false;
  }

  const invoices = [...inMemoryInvoices];
  const index = invoices.findIndex((item) => item.id === invoice.id);
  if (index >= 0) invoices[index] = normalizeInvoiceRecord(invoice);
  else invoices.unshift(normalizeInvoiceRecord(invoice));
  inMemoryInvoices = invoices;
  dispatchInvoicesUpdated();
  return true;
}

export async function saveInvoiceToSupabase(
  invoice: StoredInvoice,
  actorName?: string,
): Promise<StoredInvoice> {
  if (invoice.status === 'Proforma Invoice' && !isProformaInvoiceEligible(invoice)) {
    throw new Error('Proforma invoices can be created only for physical and hybrid products.');
  }

  const savedRow = await saveClientInvoiceAtomicInSupabase(invoice, actorName);
  const refreshed = await hydrateInvoicesFromSupabase(true);
  const matched = refreshed.find(
    (item) =>
      item.id === savedRow.id ||
      item.invoiceNumber.toLowerCase() === String(savedRow.invoice_number || invoice.invoiceNumber).toLowerCase(),
  );
  const reconciled: StoredInvoice = matched
    ? {
      ...matched,
      lineItems: matched.lineItems.length > 0 ? matched.lineItems : invoice.lineItems,
    }
    : {
      ...invoice,
      id: savedRow.id || invoice.id,
      invoiceNumber: savedRow.invoice_number || invoice.invoiceNumber,
      grossSubtotal: Number(savedRow.gross_subtotal ?? invoice.grossSubtotal),
      totalDiscount: Number(savedRow.total_discount ?? invoice.totalDiscount),
      subtotal: Number(savedRow.subtotal ?? invoice.subtotal),
      totalTax: Number(savedRow.total_tax ?? invoice.totalTax),
      shippingCharges: Number(savedRow.shipping_charges ?? invoice.shippingCharges),
      platformFee: Number(savedRow.platform_fee ?? invoice.platformFee ?? 0),
      adjustment: Number(savedRow.adjustment ?? invoice.adjustment),
      grandTotal: Number(savedRow.grand_total ?? invoice.grandTotal),
      status: savedRow.status ?? invoice.status,
      archived: Boolean(savedRow.archived ?? invoice.archived),
      sentAt: savedRow.sent_at ?? invoice.sentAt,
      updatedAt: savedRow.updated_at || new Date().toISOString(),
    };

  saveInvoice(reconciled);
  return reconciled;
}

export function archiveInvoice(id: string, reason: string): void {
  const all = allInMemoryInvoices();
  const idx = all.findIndex((inv) => inv.id === id);
  if (idx >= 0) {
    all[idx] = {
      ...all[idx],
      archived: true,
      archiveReason: reason.trim(),
      archivedAt: new Date().toISOString(),
    };
  }
  inMemoryInvoices = all;
  dispatchInvoicesUpdated();
}

export async function archiveInvoiceInSupabase(id: string, reason: string): Promise<StoredInvoice> {
  const remote = await loadClientInvoiceByIdFromSupabase(id).catch(() => null);
  const target = remote ?? allInMemoryInvoices().find((inv) => inv.id === id);
  if (!target) {
    throw new Error('Invoice not found.');
  }
  const updated: StoredInvoice = {
    ...target,
    archived: true,
    archiveReason: reason.trim(),
    archivedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return saveInvoiceToSupabase(updated);
}

export function deleteInvoice(id: string): void {
  inMemoryInvoices = allInMemoryInvoices().filter((invoice) => invoice.id !== id);
  dispatchInvoicesUpdated();
}

export async function allocateInvoiceNumber(isProforma = false): Promise<string> {
  return resolveAuthoritativeDocumentNumber(
    isProforma ? 'PRO_INV' : 'INV',
    isProforma ? generateProformaInvoiceNumber : generateInvoiceNumber,
  );
}

export function generateInvoiceNumber(): string {
  const year = new Date().getFullYear();
  const prefix = getPrefix('invoice') || 'INV-';
  const prefixEscaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${prefixEscaped}${year}(\\d+)$`);
  const serials = allInMemoryInvoices()
    .map((inv) => { const m = inv.invoiceNumber.match(re); return m ? parseInt(m[1], 10) : 0; })
    .filter((n) => n > 0);
  const next = serials.length > 0 ? Math.max(...serials) + 1 : 1;
  return `${prefix}${year}${String(next).padStart(5, '0')}`;
}

/**
 * Proforma numbers use their own visible prefix so they can never be
 * confused with regular invoice numbers. The sequence is intentionally
 * separate from the configurable invoice prefix.
 */
export function generateProformaInvoiceNumber(): string {
  const year = new Date().getFullYear();
  const prefix = 'PRO INV - ';
  const regex = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${year}(\\d+)$`);
  const serials = allInMemoryInvoices()
    .map((invoice) => {
      const match = invoice.invoiceNumber.match(regex);
      return match ? parseInt(match[1], 10) : 0;
    })
    .filter((serial) => serial > 0);
  const next = serials.length > 0 ? Math.max(...serials) + 1 : 1;
  return `${prefix}${year}${String(next).padStart(6, '0')}`;
}

/**
 * Create a regular invoice from a proforma without changing the original
 * proforma record. Repeated conversion attempts return the existing invoice.
 */
export function convertProformaToInvoice(proformaId: string): StoredInvoice | null {
  const proforma = getInvoiceById(proformaId);
  if (
    !proforma
    || proforma.status !== 'Proforma Invoice'
    || !isProformaInvoiceEligible(proforma)
  ) return null;

  const existingConversion = getInvoices().find(
    (invoice) => invoice.sourceProformaId === proformaId,
  );
  if (existingConversion) return existingConversion;

  const now = new Date().toISOString();
  const {
    archived: _archived,
    archiveReason: _archiveReason,
    archivedAt: _archivedAt,
    ...proformaDetails
  } = proforma;

  const invoice: StoredInvoice = {
    ...proformaDetails,
    id: `invoice-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    invoiceNumber: generateInvoiceNumber(),
    sourceProformaId: proformaId,
    status: 'Draft',
    payments: [],
    activity: [
      ...proforma.activity,
      {
        id: `${Date.now()}-conversion`,
        date: new Date().toISOString().split('T')[0],
        title: 'Invoice created from proforma invoice',
        description: `Regular invoice created from proforma invoice ${proforma.invoiceNumber}.`,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  saveInvoice(invoice);
  return invoice;
}

export async function convertProformaToInvoiceInSupabase(proformaId: string): Promise<StoredInvoice | null> {
  let proforma = getInvoiceById(proformaId);
  if (!proforma || !proforma.lineItems || proforma.lineItems.length === 0 || proforma.billingAddress === undefined) {
    const loaded = await loadClientInvoiceByIdFromSupabase(proformaId).catch(() => null);
    if (loaded) proforma = loaded;
  }
  if (!proforma) {
    throw new Error('Proforma invoice not found.');
  }
  if (proforma.status !== 'Proforma Invoice') {
    throw new Error('Only Proforma Invoices can be converted to an invoice.');
  }

  const existingConversion = getInvoices().find(
    (invoice) => !invoice.archived && invoice.sourceProformaId === proformaId,
  );
  if (existingConversion) return existingConversion;

  const now = new Date().toISOString();
  const {
    archived: _archived,
    archiveReason: _archiveReason,
    archivedAt: _archivedAt,
    ...proformaDetails
  } = proforma;
  const allocatedNumber = await allocateInvoiceNumber(false);

  const invoice: StoredInvoice = {
    ...proformaDetails,
    id: `invoice-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    invoiceNumber: allocatedNumber,
    sourceProformaId: proformaId,
    status: 'Draft',
    payments: [],
    activity: [
      ...proforma.activity,
      {
        id: `${Date.now()}-conversion`,
        date: new Date().toISOString().split('T')[0],
        title: 'Invoice created from proforma invoice',
        description: `Regular invoice created from proforma invoice ${proforma.invoiceNumber}.`,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  return saveInvoiceToSupabase(invoice);
}

export interface InvoiceReminderAvailability {
  canSend: boolean;
  availableAt: Date | null;
  remainingDays: number;
  reason: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * First reminder activates 3 days after the invoice was sent; subsequent
 * reminders activate 2 days after the previous reminder was sent.
 */
export function getInvoiceReminderAvailability(
  invoice: Pick<StoredInvoice, 'status' | 'sentAt' | 'lastReminderAt' | 'updatedAt' | 'invoiceDate'>,
  nowMs: number = Date.now(),
): InvoiceReminderAvailability {
  if (invoice.status !== 'Sent') {
    return {
      canSend: false,
      availableAt: null,
      remainingDays: 0,
      reason: 'Reminders can only be sent for sent invoices.',
    };
  }

  const hasPriorReminder = Boolean(invoice.lastReminderAt);
  const waitDays = hasPriorReminder ? 2 : 3;
  const baseIso = hasPriorReminder
    ? invoice.lastReminderAt
    : (invoice.sentAt || invoice.updatedAt || invoice.invoiceDate);
  const baseMs = baseIso ? Date.parse(baseIso) : NaN;

  if (Number.isNaN(baseMs)) {
    return { canSend: true, availableAt: null, remainingDays: 0, reason: '' };
  }

  const availableAtMs = baseMs + waitDays * DAY_MS;
  if (nowMs >= availableAtMs) {
    return { canSend: true, availableAt: new Date(availableAtMs), remainingDays: 0, reason: '' };
  }

  const remainingDays = Math.max(1, Math.ceil((availableAtMs - nowMs) / DAY_MS));
  const availableAt = new Date(availableAtMs);
  const windowLabel = hasPriorReminder
    ? '2 days after the previous reminder'
    : '3 days after the invoice was sent';

  return {
    canSend: false,
    availableAt,
    remainingDays,
    reason: `Reminder activates ${windowLabel} (available in ${remainingDays} day${remainingDays === 1 ? '' : 's'} on ${availableAt.toLocaleDateString('en-IN')}).`,
  };
}

export async function hydrateInvoicesFromSupabase(force = false): Promise<StoredInvoice[]> {
  if (!force && invoicesHydratedFromSupabase) {
    return allInMemoryInvoices();
  }
  if (!force && hydrateInvoicesPromise) {
    return hydrateInvoicesPromise;
  }

  hydrateInvoicesPromise = (async () => {
    try {
      if (!(await hasAuthenticatedSupabaseSession())) return [];
      const rows = await loadClientInvoicesFromSupabase(force);
      return setInvoicesCache(rows);
    } finally {
      hydrateInvoicesPromise = null;
    }
  })();

  return hydrateInvoicesPromise;
}
