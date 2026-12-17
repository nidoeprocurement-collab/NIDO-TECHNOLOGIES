import { supabase } from '@/lib/supabase';
import { notifyBusinessEvent } from '@/lib/businessNotifications';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import { getCatalogProducts } from '@/lib/catalogStore';
import { CACHE_STALE_TIMES, getCachedOrFetch, invalidateEgressCache } from '@/lib/egressCache';
import {
  getAllPOs,
  replacePOsFromSupabase,
  upsertAuthoritativePO,
  type PODocument,
  type POLineItem,
  type PONote,
  type POStatus,
  type StoredPO,
} from '@/lib/purchaseOrderStore';

export interface DbPurchaseOrderItemRow {
  id: string;
  purchase_order_id: string;
  order_item_id: string | null;
  sub_order_id: string;
  master_catalogue_item_id: string | null;
  vendor_product_id: string | null;
  item_name: string;
  sku: string | null;
  product_code: string | null;
  category: string | null;
  hsn_code: string | null;
  specs: string[] | null;
  reference_number: string | null;
  serial_number: string | null;
  qty: number;
  unit_price: number | string;
  line_subtotal: number | string;
  gst_pct: number | string;
  product_type: string | null;
  commercial_terms: POLineItem['commercialTerms'] | null;
  configuration: Record<string, string> | null;
  configuration_price_adjustment: number | string;
  item_status: string;
  cancel_reason: string | null;
  cancel_source: 'vendor-po' | 'order-details' | null;
  provisioning_details: POLineItem['provisioningDetails'] | null;
  tracking: POLineItem['tracking'] | null;
}

export interface DbPurchaseOrderHistoryRow {
  id: string;
  purchase_order_id: string;
  event_id: string | null;
  kind: 'activity' | 'status-change' | 'note';
  note_text: string;
  visibility: string;
  actor_name: string;
  initials: string | null;
  color: string | null;
  display_date: string | null;
  created_at: string;
}

export interface DbPurchaseOrderDocRow {
  id: string;
  purchase_order_id: string;
  doc_key: string;
  name: string;
  ext: string;
  doc_type: string;
  uploaded_by: string;
  uploaded_on: string;
  storage_bucket?: string | null;
  storage_path?: string | null;
  file_size?: string | null;
  data_url: string | null;
}

export interface DbPurchaseOrderRow {
  id: string;
  po_number: string;
  order_id: string | null;
  order_number: string;
  client_id: string | null;
  vendor_id: string;
  vendor_name: string;
  vendor_contact: string | null;
  vendor_email: string | null;
  vendor_phone: string | null;
  vendor_gstin: string | null;
  vendor_address: string | null;
  vendor_address_line1: string | null;
  vendor_address_line2: string | null;
  vendor_city: string | null;
  vendor_state: string | null;
  vendor_pincode: string | null;
  sub_order_id: string;
  sub_order_ids: string[] | null;
  primary_item: string | null;
  primary_sku: string | null;
  category: string | null;
  hsn_code: string | null;
  specs: string[] | null;
  reference_number: string | null;
  serial_number: string | null;
  qty: number;
  unit_price: number | string;
  subtotal: number | string;
  sgst_pct: number | string;
  cgst_pct: number | string;
  sgst_amt: number | string;
  cgst_amt: number | string;
  grand_total: number | string;
  payment_terms: string;
  status: POStatus;
  stock_consumed: boolean;
  created_on: string;
  created_on_display: string;
  requested_delivery: string | null;
  cancel_reason: string | null;
  metadata?: Record<string, unknown> | null;
  purchase_order_items?: DbPurchaseOrderItemRow[] | null;
  purchase_order_status_history?: DbPurchaseOrderHistoryRow[] | null;
  purchase_order_documents?: DbPurchaseOrderDocRow[] | null;
}

export type HydratedStoredPO = StoredPO & {
  dbPoId?: string;
  stockConsumed?: boolean;
};

function assertSupabaseFrom() {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

export function mapDbPurchaseOrderRow(row: DbPurchaseOrderRow): HydratedStoredPO {
  const items: POLineItem[] = (row.purchase_order_items || []).map((li) => ({
    subOrderId: li.sub_order_id,
    item: li.item_name,
    sku: li.sku || '',
    productCode: li.product_code || '',
    category: li.category || '',
    hsnCode: li.hsn_code || '',
    specs: Array.isArray(li.specs) ? li.specs : [],
    referenceNumber: li.reference_number || '',
    serialNumber:
      li.serial_number ||
      (Array.isArray((li as { serial_numbers?: string[] | null }).serial_numbers) &&
      (li as { serial_numbers?: string[] | null }).serial_numbers!.length > 0
        ? (li as { serial_numbers?: string[] | null }).serial_numbers!.join(', ')
        : undefined),
    qty: li.qty,
    unitPrice: Number(li.unit_price) || 0,
    lineSubtotal: Number(li.line_subtotal) || 0,
    gstPct: Number(li.gst_pct) || 18,
    productType: li.product_type || undefined,
    commercialTerms: li.commercial_terms || undefined,
    configuration: li.configuration || undefined,
    configurationPriceAdjustment: Number(li.configuration_price_adjustment) || 0,
    status: li.item_status || 'Pending',
    cancelReason: li.cancel_reason || undefined,
    cancelSource: li.cancel_source || undefined,
    provisioningDetails: li.provisioning_details || undefined,
    tracking: li.tracking || null,
  }));

  const notes: PONote[] = [...(row.purchase_order_status_history || [])]
    .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
    .map((n) => ({
      id: n.event_id || n.id,
      author: n.actor_name,
      initials: n.initials || n.actor_name.slice(0, 2).toUpperCase() || 'SY',
      color: n.color || (n.kind === 'status-change' ? '#d97706' : '#6b7280'),
      date: n.display_date || n.created_at,
      text: n.note_text,
      visibility: n.visibility || 'Internal Note',
      ...(n.kind === 'status-change' || n.kind === 'activity' ? { kind: n.kind } : {}),
    }));

  const documents: PODocument[] = (row.purchase_order_documents || []).map((d) => ({
    id: d.doc_key || d.id,
    name: d.name,
    ext: d.ext,
    type: d.doc_type,
    uploadedBy: d.uploaded_by,
    uploadedOn: d.uploaded_on,
    size: d.file_size || undefined,
    storageBucket: d.storage_bucket || undefined,
    storagePath: d.storage_path || undefined,
    dataUrl: d.data_url || undefined,
  }));

  return {
    dbPoId: row.id,
    stockConsumed: Boolean(row.stock_consumed),
    poNumber: row.po_number,
    orderId: row.order_number,
    subOrderId: row.sub_order_id || items[0]?.subOrderId || '',
    subOrderIds: Array.isArray(row.sub_order_ids) ? row.sub_order_ids : items.map((i) => i.subOrderId),
    items,
    vendorId: row.vendor_id,
    vendorName: row.vendor_name,
    vendorContact: row.vendor_contact || '',
    vendorEmail: row.vendor_email || '',
    vendorPhone: row.vendor_phone || '',
    vendorGstin: row.vendor_gstin || '',
    vendorAddress: row.vendor_address || '',
    vendorAddressLine1: row.vendor_address_line1 || '',
    vendorAddressLine2: row.vendor_address_line2 || '',
    vendorCity: row.vendor_city || '',
    vendorState: row.vendor_state || '',
    vendorPincode: row.vendor_pincode || '',
    item: row.primary_item || items[0]?.item || '',
    sku: row.primary_sku || items[0]?.sku || '',
    category: row.category || items[0]?.category || '',
    hsnCode: row.hsn_code || items[0]?.hsnCode || '',
    specs: Array.isArray(row.specs) ? row.specs : [],
    referenceNumber: row.reference_number || '',
    serialNumber: row.serial_number || undefined,
    qty: row.qty,
    unitPrice: Number(row.unit_price) || 0,
    subtotal: Number(row.subtotal) || 0,
    sgstPct: Number(row.sgst_pct) || 0,
    cgstPct: Number(row.cgst_pct) || 0,
    sgstAmt: Number(row.sgst_amt) || 0,
    cgstAmt: Number(row.cgst_amt) || 0,
    grandTotal: Number(row.grand_total) || 0,
    paymentTerms: row.payment_terms || 'Net 30',
    status: row.status,
    createdOn: row.created_on,
    createdOnDisplay: row.created_on_display,
    requestedDelivery: row.requested_delivery || '',
    documents,
    notes,
    cancelReason: row.cancel_reason || undefined,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
  };
}

const PO_SUMMARY_SELECT =
  'id,po_number,order_id,order_number,sub_order_id,sub_order_ids,vendor_id,vendor_name,vendor_contact,vendor_email,vendor_phone,primary_item,primary_sku,category,qty,unit_price,subtotal,sgst_pct,cgst_pct,sgst_amt,cgst_amt,grand_total,payment_terms,status,stock_consumed,created_on,created_on_display,requested_delivery,cancel_reason,metadata,created_at,updated_at,purchase_order_items(id,sub_order_id,item_name,sku,product_code,category,qty,unit_price,line_subtotal,gst_pct,product_type,item_status,cancel_reason,cancel_source)';

export async function loadPurchaseOrdersFromSupabase(force = false): Promise<HydratedStoredPO[]> {
  assertSupabaseFrom();
  return getCachedOrFetch(
    'purchase_orders:summaries',
    CACHE_STALE_TIMES.PURCHASE_ORDER_SUMMARIES_MS,
    async () => {
      const { data, error } = await supabase
        .from('purchase_orders')
        .select(PO_SUMMARY_SELECT)
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(error.message || 'Unable to load purchase orders from Supabase.');
      }

      const mapped = (Array.isArray(data) ? (data as DbPurchaseOrderRow[]) : []).map(
        mapDbPurchaseOrderRow,
      );
      replacePOsFromSupabase(mapped);
      return mapped;
    },
    { force },
  );
}

export async function loadPurchaseOrderStatusCountsFromSupabase(
  vendorId?: string,
  force = false,
): Promise<{ total: number; byStatus: Record<string, number> }> {
  assertSupabaseFrom();
  const key = `purchase_orders:counts:${vendorId || 'all'}`;
  return getCachedOrFetch(
    key,
    CACHE_STALE_TIMES.PURCHASE_ORDER_SUMMARIES_MS,
    async () => {
      let query = supabase.from('purchase_orders').select('status');
      if (vendorId && isSupabaseUuid(vendorId)) {
        query = query.eq('vendor_id', vendorId);
      }
      const { data, error } = await query;
      if (error) throw new Error(error.message || 'Unable to load PO status counts.');
      const rows = Array.isArray(data) ? data : [];
      const byStatus: Record<string, number> = {};
      for (const row of rows as Array<{ status?: string }>) {
        const st = String(row.status || '');
        if (st) byStatus[st] = (byStatus[st] || 0) + 1;
      }
      return { total: rows.length, byStatus };
    },
    { force },
  );
}

export async function loadPurchaseOrdersPageFromSupabase(options: {
  page: number;
  pageSize?: number;
  search?: string;
  status?: string;
  vendorId?: string;
  vendorName?: string;
  sortBy?: 'created_at' | 'po_number' | 'grand_total' | 'status';
  sortDir?: 'asc' | 'desc';
  force?: boolean;
}): Promise<{ rows: HydratedStoredPO[]; totalCount: number }> {
  assertSupabaseFrom();
  const pageSize = Math.max(1, Math.min(100, options.pageSize ?? 20));
  const page = Math.max(1, options.page);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const search = (options.search || '').trim();
  const status = options.status || 'all';
  const sortBy = options.sortBy || 'created_at';
  const sortDir = options.sortDir || 'desc';

  const cacheKey = `purchase_orders:page:${page}:${pageSize}:${status}:${options.vendorId || 'all'}:${options.vendorName || 'all'}:${sortBy}:${sortDir}:${search}`;

  return getCachedOrFetch(
    cacheKey,
    CACHE_STALE_TIMES.PURCHASE_ORDER_SUMMARIES_MS,
    async () => {
      let query = supabase
        .from('purchase_orders')
        .select(PO_SUMMARY_SELECT, { count: 'exact' })
        .order(sortBy, { ascending: sortDir === 'asc' })
        .range(from, to);

      if (status !== 'all') {
        query = query.eq('status', status);
      }
      if (options.vendorId && isSupabaseUuid(options.vendorId)) {
        query = query.eq('vendor_id', options.vendorId);
      }
      if (options.vendorName && options.vendorName !== 'All Vendors') {
        query = query.eq('vendor_name', options.vendorName);
      }
      if (search) {
        const safe = search.replace(/[%_,]/g, ' ').trim();
        if (safe) {
          query = query.or(`po_number.ilike.%${safe}%,order_number.ilike.%${safe}%,vendor_name.ilike.%${safe}%,primary_item.ilike.%${safe}%`);
        }
      }

      const { data, error, count } = await query;
      if (error) {
        throw new Error(error.message || 'Unable to load purchase orders from Supabase.');
      }
      return {
        rows: (Array.isArray(data) ? (data as DbPurchaseOrderRow[]) : []).map(mapDbPurchaseOrderRow),
        totalCount: count ?? 0,
      };
    },
    { force: options.force },
  );
}

export async function loadPurchaseOrderHistoryFromSupabase(purchaseOrderId: string): Promise<PONote[]> {
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('purchase_order_status_history')
    .select('id,event_id,actor_name,initials,color,display_date,note_text,visibility,kind,created_at')
    .eq('purchase_order_id', purchaseOrderId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load PO history.');
  return (Array.isArray(data) ? data : []).map((n: any) => ({
    id: n.event_id || n.id,
    author: n.actor_name,
    initials: n.initials || String(n.actor_name || 'SY').slice(0, 2).toUpperCase(),
    color: n.color || (n.kind === 'status-change' ? '#d97706' : '#6b7280'),
    date: n.display_date || n.created_at,
    text: n.note_text,
    visibility: n.visibility || 'Internal Note',
    ...(n.kind === 'status-change' || n.kind === 'activity' ? { kind: n.kind } : {}),
  }));
}

export async function loadPurchaseOrderDocumentsFromSupabase(purchaseOrderId: string): Promise<PODocument[]> {
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('purchase_order_documents')
    .select('id,doc_key,name,ext,doc_type,uploaded_by,uploaded_on,file_size,storage_bucket,storage_path,data_url')
    .eq('purchase_order_id', purchaseOrderId);
  if (error) throw new Error(error.message || 'Unable to load PO documents.');
  return (Array.isArray(data) ? data : []).map((d: any) => ({
    id: d.doc_key || d.id,
    name: d.name,
    ext: d.ext,
    type: d.doc_type,
    uploadedBy: d.uploaded_by,
    uploadedOn: d.uploaded_on,
    size: d.file_size || undefined,
    storageBucket: d.storage_bucket || undefined,
    storagePath: d.storage_path || undefined,
    dataUrl: d.data_url || undefined,
  }));
}

export async function loadPurchaseOrderByNumberFromSupabase(
  poNumber: string,
): Promise<HydratedStoredPO | null> {
  assertSupabaseFrom();
  const normalized = String(poNumber || '').trim();
  if (!normalized) return null;

  const { data, error } = await supabase
    .from('purchase_orders')
    .select('*,purchase_order_items(*),purchase_order_status_history(*),purchase_order_documents(*)')
    .eq('po_number', normalized)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || `Unable to load Purchase Order ${normalized} from Supabase.`);
  }
  if (!data) {
    return null;
  }

  const mapped = mapDbPurchaseOrderRow(data as DbPurchaseOrderRow);
  upsertAuthoritativePO(mapped);
  return mapped;
}

function base64DataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function assertAuthenticatedSession(actionLabel: string): Promise<void> {
  const auth = (
    supabase as {
      auth?: {
        getSession?: () => Promise<{ data?: { session?: { user?: unknown } | null } }>;
      };
    }
  ).auth;
  if (!auth || typeof auth.getSession !== 'function') {
    throw new Error(`Authentication required: sign in to ${actionLabel}.`);
  }
  const { data } = await auth.getSession();
  if (!data?.session?.user) {
    throw new Error(`Authentication required: sign in to ${actionLabel}.`);
  }
}

export async function savePODocumentToSupabase(params: {
  poNumber: string;
  docKey: string;
  name: string;
  ext: string;
  docType: string;
  uploadedBy: string;
  uploadedOn: string;
  fileSize?: string;
  pdfDataUrl: string;
}): Promise<HydratedStoredPO> {
  await assertAuthenticatedSession('attach PO PDFs');

  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }

  const storageBucket = 'vendor-documents';
  const storagePath = `po-pdfs/${params.poNumber}/${params.docKey}.${params.ext || 'pdf'}`;
  const fileBytes = base64DataUrlToBytes(params.pdfDataUrl);

  const storageClient = (supabase as { storage?: { from?: (b: string) => any } }).storage;
  if (!storageClient || typeof storageClient.from !== 'function') {
    throw new Error('Supabase storage client is not available.');
  }

  const { error: uploadError } = await storageClient
    .from(storageBucket)
    .upload(storagePath, fileBytes, {
      contentType: 'application/pdf',
      upsert: true,
    });

  if (uploadError) {
    throw new Error(uploadError.message || `Failed to upload PO PDF for ${params.poNumber}.`);
  }

  const { error: rpcError } = await supabase.rpc('upsert_purchase_order_document', {
    p_po_number: params.poNumber,
    p_doc_key: params.docKey,
    p_name: params.name,
    p_ext: params.ext,
    p_doc_type: params.docType,
    p_uploaded_by: params.uploadedBy,
    p_uploaded_on: params.uploadedOn,
    p_storage_bucket: storageBucket,
    p_storage_path: storagePath,
    p_file_size: params.fileSize ?? null,
    p_data_url: null,
  });

  if (rpcError) {
    // Best-effort cleanup of orphan storage object when metadata persistence fails
    try {
      await storageClient.from(storageBucket).remove?.([storagePath]);
    } catch {
      // Ignore cleanup errors so the original metadata error surfaces for retry
    }
    throw new Error(rpcError.message || `Failed to save PO document metadata for ${params.poNumber}.`);
  }

  const reloaded = await loadPurchaseOrderByNumberFromSupabase(params.poNumber);
  if (!reloaded) {
    throw new Error(`Purchase Order ${params.poNumber} could not be reloaded after attaching PDF.`);
  }
  return reloaded;
}

export async function getPODocumentSignedUrl(
  storageBucket: string,
  storagePath: string,
): Promise<string> {
  await assertAuthenticatedSession('download PO documents');

  if (storageBucket !== 'vendor-documents' || !storagePath || storagePath.includes('..')) {
    throw new Error('Invalid private PO document storage location.');
  }

  const storageClient = (supabase as { storage?: { from?: (b: string) => any } }).storage;
  if (!storageClient || typeof storageClient.from !== 'function') {
    throw new Error('Supabase storage client is not available.');
  }
  const { data, error } = await storageClient
    .from(storageBucket)
    .createSignedUrl(storagePath, 60);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Unable to generate signed download URL for PO document.');
  }
  return String(data.signedUrl);
}

export async function createDraftPOsForOrderInSupabase(
  orderNumber: string,
  paymentTerms = 'Net 30',
): Promise<HydratedStoredPO[]> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('create_draft_purchase_orders_for_order', {
    p_order_number: orderNumber,
    p_payment_terms: paymentTerms,
  });
  if (error) {
    throw new Error(error.message || 'Unable to create draft purchase orders.');
  }
  invalidateEgressCache('purchase_orders');
  const all = await loadPurchaseOrdersFromSupabase(true);
  const createdNumbers = new Set(
    (Array.isArray(data) ? (data as DbPurchaseOrderRow[]) : []).map((r) => r.po_number),
  );
  return all.filter((po) => createdNumbers.has(po.poNumber));
}

export async function raisePOAndConsumeStockInSupabase(
  poNumber: string,
): Promise<HydratedStoredPO> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { error } = await supabase.rpc('raise_purchase_order_and_consume_stock', {
    p_po_number: poNumber,
  });
  if (error) {
    throw new Error(error.message || 'Unable to raise Purchase Order and transition stock.');
  }
  invalidateEgressCache('purchase_orders');
  const all = await loadPurchaseOrdersFromSupabase(true);
  const match = all.find((po) => po.poNumber === poNumber);
  if (!match) {
    throw new Error(`Purchase Order ${poNumber} could not be reloaded after raising.`);
  }
  void notifyBusinessEvent({
    category: 'purchase_order_notification',
    module: 'Purchase Orders',
    title: 'Purchase Order Raised',
    summary: `Purchase Order ${poNumber} for ${match.vendorName} has been raised.`,
    documentNumber: poNumber,
    actionLink: `/purchase-orders/${poNumber}`,
    dedupeKey: `po-raised-${poNumber}`,
  });
  return match;
}

export async function cancelPOInSupabase(
  poNumber: string,
  cancelReason?: string,
  items?: POLineItem[],
): Promise<void> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const pItems = items?.length
    ? items.map((li) => ({
        sub_order_id: li.subOrderId,
        item_status: li.status || 'Pending',
        cancel_reason: li.cancelReason || null,
        cancel_source: li.cancelSource || null,
      }))
    : null;
  const { error } = await supabase.rpc('cancel_purchase_order_and_release', {
    p_po_number: poNumber,
    p_cancel_reason: cancelReason ?? null,
    p_items: pItems,
  });
  if (error) {
    throw new Error(error.message || 'Unable to cancel Purchase Order.');
  }
  invalidateEgressCache('purchase_orders');
  await loadPurchaseOrdersFromSupabase(true);
}

export async function savePOToSupabase(po: StoredPO): Promise<void> {
  assertSupabaseFrom();
  invalidateEgressCache('purchase_orders');
  if (!isSupabaseUuid(po.vendorId)) {
    throw new Error(
      `Cannot save Purchase Order ${po.poNumber}: a valid Supabase vendor record is required.`,
    );
  }

  let orderUuid: string | null = null;
  let clientUuid: string | null = null;
  if (po.orderId) {
    const { data: ord, error: ordErr } = await supabase
      .from('procurement_orders')
      .select('id,client_id')
      .eq('order_number', po.orderId)
      .maybeSingle();
    if (ordErr) {
      throw new Error(ordErr.message || `Unable to resolve linked order ${po.orderId} in Supabase.`);
    }
    if (ord) {
      orderUuid = (ord as { id: string }).id;
      clientUuid = (ord as { client_id: string }).client_id;
    }
  }

  const poPayload = {
    po_number: po.poNumber,
    order_id: orderUuid,
    order_number: po.orderId || '',
    client_id: clientUuid,
    vendor_id: po.vendorId,
    vendor_name: po.vendorName,
    vendor_contact: po.vendorContact || null,
    vendor_email: po.vendorEmail || null,
    vendor_phone: po.vendorPhone || null,
    vendor_gstin: po.vendorGstin || null,
    vendor_address: po.vendorAddress || null,
    vendor_address_line1: po.vendorAddressLine1 || null,
    vendor_address_line2: po.vendorAddressLine2 || null,
    vendor_city: po.vendorCity || null,
    vendor_state: po.vendorState || null,
    vendor_pincode: po.vendorPincode || null,
    sub_order_id: po.subOrderId || '',
    sub_order_ids: po.subOrderIds || [],
    primary_item: po.item || null,
    primary_sku: po.sku || null,
    category: po.category || null,
    hsn_code: po.hsnCode || null,
    specs: po.specs || [],
    reference_number: po.referenceNumber || null,
    serial_number: po.serialNumber || null,
    qty: po.qty || 0,
    unit_price: po.unitPrice || 0,
    subtotal: po.subtotal || 0,
    sgst_pct: po.sgstPct || 0,
    cgst_pct: po.cgstPct || 0,
    sgst_amt: po.sgstAmt || 0,
    cgst_amt: po.cgstAmt || 0,
    grand_total: po.grandTotal || 0,
    payment_terms: po.paymentTerms || 'Net 30',
    status: po.status || 'Draft',
    created_on: po.createdOn,
    created_on_display: po.createdOnDisplay,
    requested_delivery: po.requestedDelivery || null,
    cancel_reason: po.cancelReason || null,
    metadata: po.metadata && typeof po.metadata === 'object' ? po.metadata : {},
  };

  const catalog = getCatalogProducts();
  const byCode = new Map(
    catalog
      .filter((c) => isSupabaseUuid(c.id) && c.masterProductCode)
      .map((c) => [c.masterProductCode.trim().toLowerCase(), c.id]),
  );

  const itemPayloads = (po.items || []).map((li) => ({
    sub_order_id: li.subOrderId,
    master_catalogue_item_id: li.productCode
      ? byCode.get(li.productCode.trim().toLowerCase()) ?? null
      : null,
    item_name: li.item,
    sku: li.sku || null,
    product_code: li.productCode || null,
    category: li.category || null,
    hsn_code: li.hsnCode || null,
    specs: li.specs || [],
    reference_number: li.referenceNumber || null,
    serial_number: li.serialNumber || null,
    qty: li.qty,
    unit_price: li.unitPrice,
    line_subtotal: li.lineSubtotal,
    gst_pct: li.gstPct ?? 18,
    product_type: li.productType || null,
    commercial_terms: li.commercialTerms || {},
    configuration: li.configuration || {},
    configuration_price_adjustment: li.configurationPriceAdjustment || 0,
    item_status: li.status || 'Pending',
    cancel_reason: li.cancelReason || null,
    cancel_source: li.cancelSource || null,
    provisioning_details: li.provisioningDetails || null,
    tracking: li.tracking || null,
  }));

  // Prefer the atomic PostgreSQL RPC when deployed so header, stale line pruning,
  // and line-item upserts commit in a single transaction.
  if (typeof (supabase as { rpc?: unknown })?.rpc === 'function') {
    const { error: rpcErr } = await supabase.rpc('upsert_purchase_order_atomic', {
      p_po: poPayload,
      p_items: itemPayloads,
    });
    if (!rpcErr) {
      return;
    }
    const errCode = (rpcErr as { code?: string }).code || '';
    const errMsg = rpcErr.message || '';
    const rpcMissing =
      errCode === 'PGRST202' ||
      /upsert_purchase_order_atomic|Could not find the function|does not exist/i.test(errMsg);
    if (!rpcMissing) {
      throw new Error(errMsg || 'Unable to save Purchase Order.');
    }
  }

  const { data: savedPo, error: poErr } = await supabase
    .from('purchase_orders')
    .upsert(poPayload, { onConflict: 'po_number' })
    .select('id')
    .single();

  if (poErr || !savedPo) {
    throw new Error(poErr?.message || 'Unable to save Purchase Order.');
  }

  const poId = (savedPo as { id: string }).id;

  // Prune any line items that were removed during an edit before upserting current items.
  const keepSubOrderIds = new Set(itemPayloads.map((item) => item.sub_order_id));
  const { data: existingItems, error: existingItemsErr } = await supabase
    .from('purchase_order_items')
    .select('id,sub_order_id')
    .eq('purchase_order_id', poId);

  if (existingItemsErr) {
    throw new Error(existingItemsErr.message || 'Unable to verify existing Purchase Order line items.');
  }

  const staleIds = (Array.isArray(existingItems) ? existingItems : [])
    .filter((row: { id: string; sub_order_id: string }) => !keepSubOrderIds.has(row.sub_order_id))
    .map((row: { id: string }) => row.id);

  if (staleIds.length > 0) {
    const { error: pruneErr } = await supabase
      .from('purchase_order_items')
      .delete()
      .in('id', staleIds);
    if (pruneErr) {
      throw new Error(pruneErr.message || 'Unable to remove deleted Purchase Order line items.');
    }
  }

  if (itemPayloads.length > 0) {
    const { error: itemsErr } = await supabase.from('purchase_order_items').upsert(
      itemPayloads.map((item) => ({
        ...item,
        purchase_order_id: poId,
      })),
      { onConflict: 'purchase_order_id,sub_order_id' },
    );
    if (itemsErr) {
      throw new Error(itemsErr.message || 'Unable to save Purchase Order line items.');
    }
  }
}

function verifyPersistedLineCancellations(
  poNumber: string,
  expectedItems: POLineItem[] | undefined,
  reloaded: HydratedStoredPO | null,
): void {
  if (!reloaded) {
    throw new Error(`Purchase Order ${poNumber} could not be reloaded from Supabase after saving.`);
  }
  if (!expectedItems?.length) return;
  for (const expected of expectedItems) {
    if (String(expected.status || '').toLowerCase() !== 'cancelled') continue;
    const match = (reloaded.items || []).find((li) =>
      expected.subOrderId ? li.subOrderId === expected.subOrderId : li.item === expected.item,
    );
    if (!match || String(match.status || '').toLowerCase() !== 'cancelled') {
      throw new Error(
        `Purchase Order ${poNumber} line item "${expected.item}" cancellation was not persisted in Supabase.`,
      );
    }
  }
}

export async function updatePOInSupabase(
  poNumber: string,
  changes: Partial<StoredPO>,
  basePO?: StoredPO,
): Promise<HydratedStoredPO | void> {
  const existing = basePO || getAllPOs().find((p) => p.poNumber === poNumber);
  const merged = existing ? { ...existing, ...changes } : undefined;

  if (changes.status === 'Confirmed') {
    await raisePOAndConsumeStockInSupabase(poNumber);
    if (merged && (changes.items || changes.notes || changes.metadata)) {
      await savePOToSupabase({ ...merged, status: 'Confirmed' });
    }
    const reloaded = await loadPurchaseOrderByNumberFromSupabase(poNumber);
    return reloaded ?? undefined;
  }

  if (changes.status === 'Cancelled') {
    await cancelPOInSupabase(poNumber, changes.cancelReason, merged?.items);
    const reloaded = await loadPurchaseOrderByNumberFromSupabase(poNumber);
    if (!reloaded || reloaded.status !== 'Cancelled') {
      throw new Error(`Purchase Order ${poNumber} cancellation was not confirmed in Supabase.`);
    }
    verifyPersistedLineCancellations(poNumber, changes.items, reloaded);
    return reloaded;
  }

  if (merged) {
    await savePOToSupabase(merged);
    const reloaded = await loadPurchaseOrderByNumberFromSupabase(poNumber);
    verifyPersistedLineCancellations(poNumber, changes.items, reloaded);
    return reloaded ?? undefined;
  }
}

export async function deleteDraftPOInSupabase(poNumber: string): Promise<void> {
  assertSupabaseFrom();
  const { error } = await supabase
    .from('purchase_orders')
    .delete()
    .eq('po_number', poNumber)
    .eq('status', 'Draft');
  if (error) {
    throw new Error(error.message || 'Unable to delete Draft Purchase Order.');
  }
  invalidateEgressCache('purchase_orders');
  await loadPurchaseOrdersFromSupabase(true);
}

/**
 * Disabled intentionally: stale browser localStorage Purchase Orders must never
 * be automatically re-uploaded or restored into Supabase. Supabase is the single
 * source of truth for all Purchase Orders.
 */
export async function migrateLocalPOsToSupabaseIfNeeded(): Promise<void> {
  return;
}

async function resolvePurchaseOrderUuid(poNumber: string, dbPoId?: string): Promise<string | null> {
  if (dbPoId && isSupabaseUuid(dbPoId)) return dbPoId;
  const normalized = String(poNumber || '').trim();
  if (!normalized || typeof (supabase as { from?: unknown })?.from !== 'function') return null;
  const { data, error } = await supabase
    .from('purchase_orders')
    .select('id')
    .eq('po_number', normalized)
    .maybeSingle();
  if (error || !data) return null;
  return (data as { id: string }).id || null;
}

export async function appendPONoteInSupabase(params: {
  poNumber: string;
  dbPoId?: string;
  note: PONote;
  previousStatus?: string | null;
  newStatus?: string | null;
}): Promise<PONote | null> {
  const trimmed = params.note?.text?.trim();
  if (!trimmed || !params.poNumber) return null;
  if (typeof (supabase as { from?: unknown })?.from !== 'function') return null;

  const poUuid = await resolvePurchaseOrderUuid(params.poNumber, params.dbPoId);
  if (!poUuid) return null;

  const { data: userData } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
  const actorUserId = userData?.user?.id || null;
  const actorName = params.note.author?.trim() || 'System';
  const visibility = params.note.visibility === 'External Note' ? 'External Note' : 'Internal Note';
  const kind =
    params.note.kind === 'status-change' || params.note.kind === 'activity'
      ? params.note.kind
      : 'note';
  const eventId =
    params.note.id || `po_note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const { error } = await supabase
    .from('purchase_order_status_history')
    .upsert(
      {
        purchase_order_id: poUuid,
        event_id: eventId,
        kind,
        previous_status: params.previousStatus ?? null,
        new_status: params.newStatus ?? null,
        note_text: trimmed,
        visibility,
        actor_user_id: actorUserId,
        actor_name: actorName,
        initials:
          params.note.initials ||
          actorName
            .split(/\s+/)
            .map((p) => p[0])
            .join('')
            .slice(0, 2)
            .toUpperCase() ||
          'SY',
        color: params.note.color || (kind === 'status-change' ? '#d97706' : '#6b7280'),
        display_date: params.note.date || null,
      },
      { onConflict: 'event_id', ignoreDuplicates: true },
    );

  if (error) {
    throw new Error(error.message || 'Unable to save Purchase Order note in Supabase.');
  }

  return { ...params.note, id: eventId };
}

export async function deletePONoteInSupabase(
  poNumber: string,
  noteId: string,
  dbPoId?: string,
): Promise<void> {
  if (!poNumber || !noteId) return;
  if (typeof (supabase as { from?: unknown })?.from !== 'function') return;
  const poUuid = await resolvePurchaseOrderUuid(poNumber, dbPoId);
  if (!poUuid) return;

  const column = isSupabaseUuid(noteId) ? 'id' : 'event_id';
  const { error } = await supabase
    .from('purchase_order_status_history')
    .delete()
    .eq('purchase_order_id', poUuid)
    .eq(column, noteId);

  if (error) {
    throw new Error(error.message || 'Unable to delete Purchase Order note in Supabase.');
  }
}
