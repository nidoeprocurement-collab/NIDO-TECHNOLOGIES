// ── Sales Quote Store ─────────────────────────────────────────────────────────
// Persists quotes to localStorage. Fires a DOM event on every change.

const STORE_KEY = 'nido_sales_quotes';
const COUNTER_KEY = 'nido_quote_counter';
import { getPrefix } from './configService';
import {
  resolveAuthoritativeDocumentNumber,
  saveSalesQuoteAtomicInSupabase,
} from './financeApi';
import type { ProductCommercialTerms } from './productCommercialTerms';
import {
  fetchQuotesFromSupabase,
  isValidUuid,
  runBackgroundSupabaseSync,
} from './stage6bModulesApi';

let cachedQuotes: StoredQuote[] | null = null;

export async function hydrateQuotesFromSupabase(): Promise<StoredQuote[]> {
  try {
    const rows = await fetchQuotesFromSupabase();
    const mapped: StoredQuote[] = rows.map((r) => ({
      id: r.id,
      quoteNumber: r.quote_number,
      quoteDate: r.quote_date,
      validTill: r.valid_till ?? '',
      clientName: r.client_name,
      contactPerson: r.contact_person,
      billingAddress: r.billing_address,
      shippingAddress: r.shipping_address,
      emails: r.emails,
      lineItems: r.line_items as QuoteLineItem[],
      subtotal: Number(r.subtotal),
      gstSlabs: r.gst_slabs as QuoteGstSlab[],
      totalTax: Number(r.total_tax),
      adjustment: Number(r.adjustment),
      shippingCharges: Number(r.shipping_charges),
      shippingGstIncluded: r.shipping_gst_included ?? undefined,
      grandTotal: Number(r.grand_total),
      termsConditions: r.terms_conditions,
      customerNotes: r.customer_notes,
      supportingDocs: r.supporting_docs as SupportingDoc[],
      status: r.status,
      clientGstin: r.client_gstin ?? undefined,
      placeOfSupply: r.place_of_supply ?? undefined,
      createdAt: '',
      updatedAt: '',
      archived: r.archived,
      archivedAt: r.archived_at ?? undefined,
    }));
    cachedQuotes = mapped;
    window.dispatchEvent(new Event('nidoQuotesUpdated'));
    return mapped;
  } catch {
    return getQuotes();
  }
}

function syncQuoteToSupabase(quote: StoredQuote): void {
  runBackgroundSupabaseSync('quote', () =>
    saveSalesQuoteAtomicInSupabase({
      id: isValidUuid(quote.id) ? quote.id : crypto.randomUUID(),
      quote_number: quote.quoteNumber,
      client_id: isValidUuid(quote.clientId) ? quote.clientId : null,
      client_name: quote.clientName,
      quote_date: quote.quoteDate || new Date().toISOString().slice(0, 10),
      valid_till: quote.validTill || null,
      contact_person: quote.contactPerson || '',
      billing_address: quote.billingAddress || '',
      shipping_address: quote.shippingAddress || '',
      emails: quote.emails || [],
      line_items: quote.lineItems || [],
      gst_slabs: quote.gstSlabs || [],
      subtotal: quote.subtotal || 0,
      total_tax: quote.totalTax || 0,
      adjustment: quote.adjustment || 0,
      shipping_charges: quote.shippingCharges || 0,
      shipping_gst_included: quote.shippingGstIncluded ?? null,
      grand_total: quote.grandTotal || 0,
      terms_conditions: quote.termsConditions || '',
      customer_notes: quote.customerNotes || '',
      supporting_docs: quote.supportingDocs || [],
      status: quote.status || 'Draft',
      client_gstin: quote.clientGstin ?? null,
      place_of_supply: quote.placeOfSupply ?? null,
      archived: Boolean(quote.archived),
      archived_at: quote.archivedAt ?? null,
      history: [],
    }),
  );
}

export interface QuoteLineItem {
  id: string;
  productId: string;
  name: string;
  description: string;
  hsnSac: string;
  qty: number;
  rate: number;
  discount: number;
  taxPercent: number;
  productType?: string;
  physicalType?: string;
  fulfillmentType?: string;
  commercialTerms?: ProductCommercialTerms;
}

export interface QuoteGstSlab {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
}

export interface SupportingDoc {
  name: string;
  type: string;
  size: number;
  data: string; // base64 data URL
}

export type QuoteStatus = 'Draft' | 'Sent to Client' | 'Accepted' | 'Rejected';

export interface StoredQuote {
  id: string;
  quoteNumber: string;
  quoteDate: string;
  validTill: string;
  clientId?: string;
  clientName: string;
  contactPerson: string;
  billingAddress: string;
  shippingAddress: string;
  emails: string[];
  lineItems: QuoteLineItem[];
  subtotal: number;
  gstSlabs: QuoteGstSlab[];
  totalTax: number;
  adjustment: number;
  shippingCharges?: number;
  /** False for quotes created without GST on shipping; undefined is a legacy quote. */
  shippingGstIncluded?: boolean;
  grandTotal: number;
  termsConditions: string;
  customerNotes: string;
  supportingDocs: SupportingDoc[];
  status: QuoteStatus;
  clientGstin?: string;
  placeOfSupply?: string;
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
  archivedAt?: string;
}

export function getQuotes(): StoredQuote[] {
  if (cachedQuotes) return cachedQuotes;
  try {
    const quotes = JSON.parse(localStorage.getItem(STORE_KEY) || '[]') as StoredQuote[];
    let normalizedLegacyQuote = false;
    const normalizedQuotes = quotes.map((quote) => {
      if (quote.shippingGstIncluded !== undefined) return quote;

      normalizedLegacyQuote = true;
      const shippingCharges = quote.shippingCharges ?? 0;
      return {
        ...quote,
        shippingGstIncluded: false,
        grandTotal: quote.grandTotal - shippingCharges * 0.18,
      };
    });

    if (normalizedLegacyQuote) {
      localStorage.setItem(STORE_KEY, JSON.stringify(normalizedQuotes));
    }
    return normalizedQuotes;
  } catch {
    return [];
  }
}

export function getActiveQuotes(): StoredQuote[] {
  return getQuotes().filter(quote => !quote.archived);
}

export function getArchivedQuotes(): StoredQuote[] {
  return getQuotes().filter(quote => quote.archived === true);
}

export function getQuoteById(id: string): StoredQuote | undefined {
  return getQuotes().find(q => q.id === id);
}

export function saveQuote(quote: StoredQuote): void {
  const quotes = getQuotes();
  const idx = quotes.findIndex(q => q.id === quote.id);
  if (idx >= 0) {
    quotes[idx] = quote;
  } else {
    quotes.unshift(quote);
  }
  if (cachedQuotes !== null) cachedQuotes = quotes;
  localStorage.setItem(STORE_KEY, JSON.stringify(quotes));
  syncQuoteToSupabase(quote);
  window.dispatchEvent(new Event('nidoQuotesUpdated'));
}

export function archiveQuote(id: string): void {
  const quotes = getQuotes().map(quote =>
    quote.id === id
      ? { ...quote, archived: true, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      : quote,
  );
  if (cachedQuotes !== null) cachedQuotes = quotes;
  localStorage.setItem(STORE_KEY, JSON.stringify(quotes));
  const updated = quotes.find(q => q.id === id);
  if (updated) syncQuoteToSupabase(updated);
  window.dispatchEvent(new Event('nidoQuotesUpdated'));
}

export function restoreQuote(id: string): void {
  const quotes = getQuotes().map(quote =>
    quote.id === id
      ? { ...quote, archived: false, archivedAt: undefined, updatedAt: new Date().toISOString() }
      : quote,
  );
  if (cachedQuotes !== null) cachedQuotes = quotes;
  localStorage.setItem(STORE_KEY, JSON.stringify(quotes));
  const updated = quotes.find(q => q.id === id);
  if (updated) syncQuoteToSupabase(updated);
  window.dispatchEvent(new Event('nidoQuotesUpdated'));
}

export async function allocateQuoteNumber(): Promise<string> {
  return resolveAuthoritativeDocumentNumber('QT', generateQuoteNumber);
}

export function generateQuoteNumber(): string {
  const counter = parseInt(localStorage.getItem(COUNTER_KEY) || '0', 10) + 1;
  localStorage.setItem(COUNTER_KEY, String(counter));
  return `${getPrefix('salesQuote') || 'QT-'}${String(counter).padStart(6, '0')}`;
}
