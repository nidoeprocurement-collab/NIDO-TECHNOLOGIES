// ── Sales Order Store ─────────────────────────────────────────────────────────
// Persists sales orders to localStorage. Fires a DOM event on every change.

const STORE_KEY = 'nido_sales_orders';
const COUNTER_KEY = 'nido_sales_order_counter';
import { getPrefix } from './configService';
import { resolveAuthoritativeDocumentNumber } from './financeApi';
import type { ProductCommercialTerms } from './productCommercialTerms';
import {
  fetchSalesOrdersFromSupabase,
  isValidUuid,
  runBackgroundSupabaseSync,
  upsertSalesOrderInSupabase,
} from './stage6bModulesApi';

let cachedSalesOrders: StoredSalesOrder[] | null = null;

export async function hydrateSalesOrdersFromSupabase(): Promise<StoredSalesOrder[]> {
  try {
    const rows = await fetchSalesOrdersFromSupabase();
    const mapped: StoredSalesOrder[] = rows.map((r) => ({
      id: r.id,
      orderNumber: r.order_number,
      orderDate: r.order_date,
      deliveryDate: r.delivery_date ?? '',
      clientName: r.client_name,
      contactPerson: r.contact_person,
      billingAddress: r.billing_address,
      shippingAddress: r.shipping_address,
      emails: r.emails,
      lineItems: r.line_items as OrderLineItem[],
      subtotal: Number(r.subtotal),
      gstSlabs: r.gst_slabs as OrderGstSlab[],
      totalTax: Number(r.total_tax),
      adjustment: Number(r.adjustment),
      shippingCharges: Number(r.shipping_charges),
      grandTotal: Number(r.grand_total),
      termsConditions: r.terms_conditions,
      customerNotes: r.customer_notes,
      status: r.status,
      clientGstin: r.client_gstin ?? undefined,
      placeOfSupply: r.place_of_supply ?? undefined,
      createdAt: '',
      updatedAt: '',
      archived: r.archived,
      archivedAt: r.archived_at ?? undefined,
      assignedTo: r.assigned_to ?? undefined,
      assignedRole: r.assigned_role ?? undefined,
      assignedDepartment: r.assigned_department ?? undefined,
    }));
    cachedSalesOrders = mapped;
    window.dispatchEvent(new Event('nidoSalesOrdersUpdated'));
    return mapped;
  } catch {
    return getOrders();
  }
}

function syncSalesOrderToSupabase(order: StoredSalesOrder): void {
  runBackgroundSupabaseSync('sales order', () =>
    upsertSalesOrderInSupabase({
      id: isValidUuid(order.id) ? order.id : crypto.randomUUID(),
      order_number: order.orderNumber,
      client_id: isValidUuid(order.clientId) ? order.clientId : null,
      client_name: order.clientName,
      order_date: order.orderDate || new Date().toISOString().slice(0, 10),
      delivery_date: order.deliveryDate || null,
      contact_person: order.contactPerson || '',
      billing_address: order.billingAddress || '',
      shipping_address: order.shippingAddress || '',
      emails: order.emails || [],
      line_items: order.lineItems || [],
      gst_slabs: order.gstSlabs || [],
      subtotal: order.subtotal || 0,
      total_tax: order.totalTax || 0,
      adjustment: order.adjustment || 0,
      shipping_charges: order.shippingCharges || 0,
      grand_total: order.grandTotal || 0,
      terms_conditions: order.termsConditions || '',
      customer_notes: order.customerNotes || '',
      status: order.status || 'Draft',
      client_gstin: order.clientGstin ?? null,
      place_of_supply: order.placeOfSupply ?? null,
      assigned_to: order.assignedTo ?? null,
      assigned_role: order.assignedRole ?? null,
      assigned_department: order.assignedDepartment ?? null,
      fulfillment_refs: [],
      history: [],
      archived: Boolean(order.archived),
      archived_at: order.archivedAt ?? null,
    }),
  );
}

export interface OrderLineItem {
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
  commercialTerms?: ProductCommercialTerms;
}

export interface OrderGstSlab {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
}

export type OrderStatus = 'Draft' | 'Confirmed' | 'Processing' | 'Completed' | 'Cancelled';

export interface StoredSalesOrder {
  id: string;
  orderNumber: string;
  orderDate: string;
  deliveryDate: string;
  clientId?: string;
  clientName: string;
  contactPerson: string;
  billingAddress: string;
  shippingAddress: string;
  emails: string[];
  lineItems: OrderLineItem[];
  subtotal: number;
  gstSlabs: OrderGstSlab[];
  totalTax: number;
  adjustment: number;
  shippingCharges: number;
  grandTotal: number;
  termsConditions: string;
  customerNotes: string;
  status: OrderStatus;
  clientGstin?: string;
  placeOfSupply?: string;
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
  archivedAt?: string;
  assignedTo?: string;
  assignedRole?: string;
  assignedDepartment?: string;
}

export function getOrders(): StoredSalesOrder[] {
  if (cachedSalesOrders) return cachedSalesOrders;
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function getActiveOrders(): StoredSalesOrder[] {
  return getOrders().filter(o => !o.archived);
}

export function getArchivedOrders(): StoredSalesOrder[] {
  return getOrders().filter(o => o.archived === true);
}

export function getOrderById(id: string): StoredSalesOrder | undefined {
  return getOrders().find(o => o.id === id);
}

export function saveOrder(order: StoredSalesOrder): void {
  const orders = getOrders();
  const idx = orders.findIndex(o => o.id === order.id);
  if (idx >= 0) {
    orders[idx] = order;
  } else {
    orders.unshift(order);
  }
  if (cachedSalesOrders !== null) cachedSalesOrders = orders;
  localStorage.setItem(STORE_KEY, JSON.stringify(orders));
  syncSalesOrderToSupabase(order);
  window.dispatchEvent(new Event('nidoSalesOrdersUpdated'));
}

export function archiveOrder(id: string): void {
  const orders = getOrders().map(o =>
    o.id === id
      ? { ...o, archived: true, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      : o,
  );
  if (cachedSalesOrders !== null) cachedSalesOrders = orders;
  localStorage.setItem(STORE_KEY, JSON.stringify(orders));
  const updated = orders.find(o => o.id === id);
  if (updated) syncSalesOrderToSupabase(updated);
  window.dispatchEvent(new Event('nidoSalesOrdersUpdated'));
}

export function restoreOrder(id: string): void {
  const orders = getOrders().map(o =>
    o.id === id
      ? { ...o, archived: false, archivedAt: undefined, updatedAt: new Date().toISOString() }
      : o,
  );
  if (cachedSalesOrders !== null) cachedSalesOrders = orders;
  localStorage.setItem(STORE_KEY, JSON.stringify(orders));
  const updated = orders.find(o => o.id === id);
  if (updated) syncSalesOrderToSupabase(updated);
  window.dispatchEvent(new Event('nidoSalesOrdersUpdated'));
}

export async function allocateSalesOrderNumber(): Promise<string> {
  return resolveAuthoritativeDocumentNumber('SO', generateOrderNumber);
}

export function generateOrderNumber(): string {
  const counter = parseInt(localStorage.getItem(COUNTER_KEY) || '0', 10) + 1;
  localStorage.setItem(COUNTER_KEY, String(counter));
  return `${getPrefix('salesOrder') || 'SO-'}${String(counter).padStart(6, '0')}`;
}
