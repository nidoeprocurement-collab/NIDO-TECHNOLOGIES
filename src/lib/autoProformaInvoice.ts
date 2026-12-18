import type { MyOrder, OrderCartItem } from '@/contexts/MyOrdersContext';
import { getClients, hydrateClientsFromSupabase, isClientsHydrated } from '@/lib/clientStore';
import { generateInvoicePdfBase64 } from '@/lib/invoicePdf';
import {
  allocateInvoiceNumber,
  getInvoices,
  hydrateInvoicesFromSupabase,
  isInvoicesHydrated,
  saveInvoiceToSupabase,
  type InvoiceLineItem,
  type StoredInvoice,
} from '@/lib/invoiceStore';
import { appendOrderActivityOnce } from '@/lib/orderActivityStore';
import { getOrderProductTypeMetadata } from '@/lib/orderProductType';
import { isDigitalOnlyProduct, isPhysicalOrHybridProduct } from '@/lib/productTypeRules';
import { getEffectiveTaxPctForCategory, getHsnCodes, getProductCategoryTaxMap, getSacCodes } from '@/lib/taxEngine';

const STATE_CODES: Record<string, string> = {
  andhra: '37', 'andhra pradesh': '37', arunachal: '12', 'arunachal pradesh': '12',
  assam: '18', bihar: '10', chhattisgarh: '22', goa: '30', gujarat: '24',
  haryana: '06', himachal: '02', 'himachal pradesh': '02', jharkhand: '20',
  karnataka: '29', kerala: '32', madhya: '23', 'madhya pradesh': '23',
  maharashtra: '27', manipur: '14', meghalaya: '17', mizoram: '15',
  nagaland: '13', odisha: '21', punjab: '03', rajasthan: '08',
  sikkim: '11', tamilnadu: '33', 'tamil nadu': '33', telangana: '36',
  tripura: '16', uttarpradesh: '09', 'uttar pradesh': '09', uttarakhand: '05',
  westbengal: '19', 'west bengal': '19', delhi: '07',
};

const normalizeText = (value: unknown): string => String(value || '').trim().toLowerCase();
const round2 = (value: number): number => Math.round(value * 100) / 100;

function getCategoryCode(category: string, productType?: string): string {
  const normalizedCategory = normalizeText(category);
  const isService = normalizeText(productType).includes('service');
  const serviceCode = getSacCodes().find(
    (entry) => entry.status === 'Active' && normalizeText(entry.serviceCategory) === normalizedCategory,
  )?.code;
  if (isService && serviceCode) return serviceCode;

  const hsnCode = getHsnCodes().find(
    (entry) => entry.status === 'Active' && normalizeText(entry.productCategory) === normalizedCategory,
  )?.code;
  return (
    hsnCode ||
    getProductCategoryTaxMap().find(
      (entry) => normalizeText(entry.productCategory) === normalizedCategory,
    )?.defaultHsnCode ||
    ''
  );
}

function getStateCode(state: string, gstin: string): string {
  const gstStateCode = gstin.trim().slice(0, 2);
  return /^\d{2}$/.test(gstStateCode)
    ? gstStateCode
    : STATE_CODES[normalizeText(state).replace(/\s+/g, ' ')] || '';
}

function addDaysIso(isoDate: string, days: number): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  parsed.setDate(parsed.getDate() + days);
  return parsed.toISOString().split('T')[0];
}

function attachProformaDocumentToOrder(orderId: string, invoice: StoredInvoice, dataUrl: string): void {
  const docsKey = `nido_docs_${orderId}`;
  const itemSummary = invoice.lineItems
    .map((li) => li.description?.trim())
    .filter(Boolean)
    .join(', ');
  let existingDocs: Array<Record<string, unknown>> = [];
  try {
    const stored = JSON.parse(localStorage.getItem(docsKey) || '[]');
    existingDocs = Array.isArray(stored) ? stored : [];
  } catch {
    existingDocs = [];
  }
  const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : '';
  const invoiceDocument = {
    id: `doc-${invoice.id}-proforma`,
    invoiceId: invoice.id,
    name: `${invoice.invoiceNumber}.pdf`,
    ext: 'pdf',
    size: `${Math.max(1, Math.round((base64.length * 0.75) / 1024))} KB`,
    type: 'Proforma Invoice',
    uploadedBy: 'System',
    uploadedOn: new Date().toLocaleDateString('en-IN'),
    description: `Generated from order ${orderId}${itemSummary ? ` (${itemSummary})` : ''}.`,
    dataUrl,
  };
  const nextDocsWithData = [
    ...existingDocs.filter((doc) => doc.id !== invoiceDocument.id && doc.invoiceId !== invoice.id),
    invoiceDocument,
  ];
  try {
    localStorage.setItem(docsKey, JSON.stringify(nextDocsWithData));
  } catch {
    const compactExisting = existingDocs
      .filter((doc) => doc.id !== invoiceDocument.id && doc.invoiceId !== invoice.id)
      .map((doc) => (doc.invoiceId && doc.dataUrl ? { ...doc, dataUrl: undefined } : doc));
    const { dataUrl: _omitted, ...compactDoc } = invoiceDocument;
    localStorage.setItem(docsKey, JSON.stringify([...compactExisting, compactDoc]));
  }
  window.dispatchEvent(new CustomEvent('orderDocsUpdated', { detail: { orderId } }));
}

export interface AutoProformaResult {
  created: boolean;
  invoice: StoredInvoice;
}

/**
 * Automatically generates and attaches a Proforma Invoice when a physical/hybrid
 * order item is marked as Shipped, so it immediately appears in the Documents tab
 * and the Proforma Invoice list and unlocks the next fulfillment status.
 */
export async function autoGenerateProformaInvoiceForOrderItem(params: {
  order: MyOrder;
  cartItem: OrderCartItem;
  subOrderId: string;
}): Promise<AutoProformaResult | null> {
  const { order, cartItem, subOrderId } = params;
  const productMetadata = getOrderProductTypeMetadata(cartItem);
  if (!isPhysicalOrHybridProduct(productMetadata)) {
    return null;
  }

  if (!isClientsHydrated()) {
    await hydrateClientsFromSupabase().catch(() => undefined);
  }
  if (!isInvoicesHydrated()) {
    await hydrateInvoicesFromSupabase().catch(() => undefined);
  }

  const existing = getInvoices().find(
    (inv) =>
      inv.status === 'Proforma Invoice' &&
      (!inv.originatingOrderId || inv.originatingOrderId === order.id) &&
      (inv.lineItems || []).some((li) => li.subOrderId === subOrderId),
  );
  if (existing) {
    try {
      const dataUrl = await generateInvoicePdfBase64(existing);
      attachProformaDocumentToOrder(order.id, existing, dataUrl);
    } catch {
      // Documents tab also synthesizes invoice entries from invoiceStore.
    }
    return { created: false, invoice: existing };
  }

  const client = getClients().find(
    (candidate) =>
      candidate.id === order.clientId || normalizeText(candidate.name) === normalizeText(order.client),
  );
  const gstin = String(client?.gstin || client?.gstNumber || (order as MyOrder & { clientGstin?: string }).clientGstin || '');
  const clientState = String(
    client?.billingState ||
      client?.billing_state ||
      order.deliveryDetails?.state ||
      (order as MyOrder & { placeOfSupply?: string }).placeOfSupply ||
      '',
  );
  const clientEmails = [
    order.requesterEmail,
    ...(Array.isArray((client as { emails?: string[] } | undefined)?.emails) ? ((client as { emails?: string[] }).emails || []) : []),
    client?.email,
    ...((order as MyOrder & { emails?: string[] }).emails || []),
    (order as MyOrder & { clientContactEmail?: string }).clientContactEmail,
  ]
    .filter((email): email is string => typeof email === 'string' && email.trim().length > 0)
    .map((email) => email.trim());
  const uniqueEmails = Array.from(new Set(clientEmails));
  const contact =
    client?.rep ||
    client?.contact_person ||
    client?.representative ||
    order.orderedFor ||
    order.requester ||
    '';
  const billingAttention = client?.billingAttention || client?.billing_attention || '';
  const shippingAttention =
    client?.shippingAttention ||
    client?.shipping_attention ||
    order.deliveryDetails?.attentionName ||
    billingAttention;
  const stateCode = getStateCode(clientState, gstin);
  const rawPlaceOfSupply = String(
    client?.source_of_supply ||
      client?.sourceOfSupply ||
      (order as MyOrder & { placeOfSupply?: string }).placeOfSupply ||
      clientState,
  );
  const placeOfSupply = rawPlaceOfSupply
    ? stateCode && !rawPlaceOfSupply.includes(stateCode)
      ? `${rawPlaceOfSupply} (${stateCode})`
      : rawPlaceOfSupply
    : '';
  const clientAddress = [
    client?.billingAddress || client?.billing_address,
    client?.billingCity || client?.billing_city,
    client?.billingState || client?.billing_state,
    client?.billingPincode || client?.billing_pincode,
  ]
    .filter(Boolean)
    .join(', ');
  const orderAddress = order.deliveryAddress || clientAddress;

  const gstRate =
    typeof cartItem.checkoutGstRate === 'number'
      ? cartItem.checkoutGstRate
      : typeof cartItem.gstSnapshot === 'number'
        ? cartItem.gstSnapshot
        : getEffectiveTaxPctForCategory(cartItem.category || '');
  const hasCheckoutSellingPrice =
    typeof cartItem.checkoutUnitPriceExclGst === 'number' && Number.isFinite(cartItem.checkoutUnitPriceExclGst);
  const hasClientSellingPrice =
    typeof cartItem.clientSellingPriceExclGst === 'number' && Number.isFinite(cartItem.clientSellingPriceExclGst);
  const preTaxRate = hasCheckoutSellingPrice
    ? Math.max(0, cartItem.checkoutUnitPriceExclGst as number)
    : hasClientSellingPrice
      ? Math.max(0, cartItem.clientSellingPriceExclGst as number)
      : typeof cartItem.checkoutUnitPriceInclusive === 'number' && gstRate > 0
        ? round2((cartItem.checkoutUnitPriceInclusive * 100) / (100 + gstRate))
        : gstRate > 0
          ? round2((cartItem.priceNum * 100) / (100 + gstRate))
          : cartItem.priceNum || 0;
  const discountPct =
    typeof cartItem.cartDiscountPct === 'number' && Number.isFinite(cartItem.cartDiscountPct)
      ? Math.max(0, Math.min(99.99, cartItem.cartDiscountPct))
      : 0;
  const originalRate =
    discountPct > 0 ? round2(preTaxRate / (1 - discountPct / 100)) : preTaxRate;

  const lineItem: InvoiceLineItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    description: cartItem.name || '',
    itemDetails: cartItem.specs?.join(', ') || '',
    subOrderId,
    hsnSac: cartItem.hsnSnapshot || getCategoryCode(cartItem.category, cartItem.productType || cartItem.physicalType),
    quantity: cartItem.quantity || 1,
    rate: preTaxRate,
    discount: 0,
    discountPct: discountPct > 0 ? discountPct : undefined,
    originalRate: discountPct > 0 && originalRate > preTaxRate ? originalRate : undefined,
    taxPercent: gstRate,
    taxType: 'IGST',
    productType: productMetadata.productType || productMetadata.physicalType,
    physicalType: productMetadata.physicalType,
    fulfillmentType: productMetadata.fulfillmentType,
    category: productMetadata.category,
    commercialTerms: cartItem.commercialTerms,
  };

  const subtotal = Math.max(0, lineItem.quantity * lineItem.rate - (lineItem.discount ?? 0));
  const totalTax = subtotal * (lineItem.taxPercent / 100);

  let shippingCharges = 0;
  let platformFee = 0;
  const allOrderItems = order.cartItems || [];
  if (order.checkoutPricingSnapshot) {
    const allPhysicalCount = allOrderItems.filter(
      (ci) => !isDigitalOnlyProduct(getOrderProductTypeMetadata(ci)),
    ).length;
    const orderShipping = Math.max(0, Number(order.checkoutPricingSnapshot.shippingDeliveryFee) || 0);
    shippingCharges =
      allPhysicalCount <= 1 ? orderShipping : round2(orderShipping / allPhysicalCount);
    const snapshotPlatformFee = order.checkoutPricingSnapshot.platformFee;
    const orderPlatformFee =
      typeof snapshotPlatformFee === 'number' && Number.isFinite(snapshotPlatformFee)
        ? Math.max(0, snapshotPlatformFee)
        : (subtotal * Math.max(0, Number(order.checkoutPricingSnapshot.platformFeePct) || 0)) / 100;
    platformFee =
      allOrderItems.length <= 1 ? orderPlatformFee : round2(orderPlatformFee / allOrderItems.length);
  }

  const grandTotal = subtotal + totalTax + shippingCharges + platformFee;
  const invoiceNumber = await allocateInvoiceNumber(true);
  const todayIso = new Date().toISOString().split('T')[0];
  const nowIso = new Date().toISOString();

  const draftInvoice: StoredInvoice = {
    id: `inv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    invoiceNumber,
    status: 'Proforma Invoice',
    clientId: client?.id || order.clientId,
    clientName: order.client || client?.name || '',
    contactPerson: contact || undefined,
    clientGstin: gstin || undefined,
    clientContact: uniqueEmails[0] || undefined,
    clientContacts: uniqueEmails,
    billingAddress: orderAddress || undefined,
    shippingAddress: orderAddress || undefined,
    shippingStateCode: stateCode || undefined,
    shippingAttn: shippingAttention || undefined,
    invoiceDate: todayIso,
    dueDate: addDaysIso(todayIso, 30),
    paymentTerms: order.paymentTerms || 'Net 30',
    placeOfSupply: placeOfSupply || undefined,
    poReference: order.id,
    salesOrderId: order.poNumber || undefined,
    originatingOrderId: order.id,
    originatingOrderDate: order.date,
    lineItems: [lineItem],
    totalDiscount: 0,
    subtotal,
    totalTax,
    shippingCharges,
    platformFee,
    adjustment: 0,
    grandTotal,
    notes: '',
    payments: [],
    activity: [
      {
        id: `${Date.now()}-activity`,
        date: todayIso,
        title: 'Proforma Invoice auto-generated',
        description: `Automatically generated when ${cartItem.name} (${subOrderId}) was marked Shipped.`,
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const saved = await saveInvoiceToSupabase(draftInvoice);

  try {
    const dataUrl = await generateInvoicePdfBase64(saved);
    attachProformaDocumentToOrder(order.id, saved, dataUrl);
  } catch {
    // Documents tab still displays the saved Proforma Invoice from invoiceStore.
  }

  appendOrderActivityOnce(
    order.id,
    `activity_proforma_${saved.id}`,
    `Proforma Invoice ${saved.invoiceNumber} automatically generated and attached for ${cartItem.name}.`,
    { eventType: 'activity', visibility: 'External Note' },
  );
  window.dispatchEvent(new CustomEvent('nidoInvoicesUpdated'));

  return { created: true, invoice: saved };
}
