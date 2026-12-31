import { supabase } from '@/lib/supabase';
import { notifyBusinessEvent } from '@/lib/businessNotifications';
import { formatCurrency } from '@/lib/formatters';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import { calculateRemainingOrderPricing } from '@/lib/orderPricing';
import { CACHE_STALE_TIMES, getCachedOrFetch, invalidateEgressCache } from '@/lib/egressCache';
import type { MyOrder, MyOrderStatus, OrderCartItem } from '@/contexts/MyOrdersContext';

export interface DbProcurementOrderItemRow {
  id: string;
  order_id: string;
  sub_order_id: string;
  client_id: string;
  master_catalogue_item_id: string | null;
  vendor_id: string | null;
  vendor_product_id: string | null;
  product_code: string;
  sku_code: string | null;
  product_name: string;
  category: string | null;
  product_type: string | null;
  physical_type: string | null;
  fulfillment_type: 'physical' | 'digital' | 'hybrid' | null;
  image: string | null;
  specs: string[] | null;
  quantity: number;
  moq: number;
  unit_price: number | string;
  vendor_price: number | string;
  client_selling_price_excl_gst: number | string;
  landed_cost: number | string;
  checkout_unit_price_inclusive: number | string;
  checkout_unit_price_excl_gst: number | string;
  gst_rate: number | string | null;
  discount_pct: number | string;
  hsn_snapshot: string | null;
  selected_vendor_name: string | null;
  vendor_rating: number | string | null;
  lead_time: string | null;
  configuration: Record<string, string> | null;
  configuration_price_adjustment: number | string;
  commercial_terms: Record<string, unknown> | null;
  stock_reservation_id: string | null;
  vendor_allocations: OrderCartItem['vendorAllocations'] | null;
  item_status: string;
  shipped_at?: string | null;
  delivered_at?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  carrier?: string | null;
  tracking_number?: string | null;
  tracking_link?: string | null;
  dispatch_notes?: string | null;
  reference_number?: string | null;
  serial_numbers?: string[] | null;
  dispatched_qty?: number | null;
  delivered_qty?: number | null;
  returned_qty?: number | null;
  metadata: Record<string, unknown> | null;
}

export interface DbProcurementOrderRow {
  id: string;
  order_number: string;
  client_id: string;
  client_name: string;
  po_number: string | null;
  requester_user_id: string | null;
  requester_name: string;
  requester_email: string | null;
  requester_role: string | null;
  ordered_for: string | null;
  assigned_name: string;
  assigned_role: string | null;
  assigned_on: string | null;
  assignment_notes: string | null;
  assignment_completed: boolean;
  auto_assignment_status: 'pending' | 'assigned' | 'unassigned' | 'disabled' | null;
  order_date: string;
  order_time: string | null;
  status: MyOrderStatus;
  approval_status: string;
  defer_purchase_orders: boolean;
  total_amount: number | string;
  initial_total_amount: number | string;
  total_amount_display: string;
  payment_method: string | null;
  payment_detail: string | null;
  payment_terms: string | null;
  order_notes: string | null;
  delivery_address: string | null;
  delivery_details: MyOrder['deliveryDetails'] | null;
  checkout_pricing_snapshot: MyOrder['checkoutPricingSnapshot'] | null;
  cancel_reason: string | null;
  sla_time: string | null;
  sla_alert: boolean;
  created_by_name: string | null;
  updated_by_name: string | null;
  update_count: number;
  created_at: string;
  updated_at: string;
  procurement_order_items?: DbProcurementOrderItemRow[] | null;
}

export type HydratedMyOrder = MyOrder & {
  dbOrderId?: string;
  approvalStatus?: string;
};

function assertSupabaseFrom() {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

export function mapDbOrderRowToMyOrder(row: DbProcurementOrderRow): HydratedMyOrder {
  const items: OrderCartItem[] = (row.procurement_order_items || []).map((item, idx) => {
    const meta = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as Record<string, unknown>;
    const clientSellingExcl = Number(item.client_selling_price_excl_gst) || 0;
    const baseUnitIncl = Number(item.unit_price) || 0;
    const checkoutIncl =
      item.checkout_unit_price_inclusive != null && Number.isFinite(Number(item.checkout_unit_price_inclusive))
        ? Number(item.checkout_unit_price_inclusive)
        : undefined;
    const checkoutExcl =
      item.checkout_unit_price_excl_gst != null && Number.isFinite(Number(item.checkout_unit_price_excl_gst))
        ? Number(item.checkout_unit_price_excl_gst)
        : undefined;
    const rawDiscountPct = Number(item.discount_pct) || 0;
    const derivedDiscountPct =
      rawDiscountPct > 0
        ? rawDiscountPct
        : clientSellingExcl > 0 && checkoutExcl !== undefined && checkoutExcl > 0 && clientSellingExcl > checkoutExcl + 0.005
          ? Math.round(((clientSellingExcl - checkoutExcl) / clientSellingExcl) * 10000) / 100
          : baseUnitIncl > 0 && checkoutIncl !== undefined && checkoutIncl > 0 && baseUnitIncl > checkoutIncl + 0.005
            ? Math.round(((baseUnitIncl - checkoutIncl) / baseUnitIncl) * 10000) / 100
            : 0;
    const rawGstRate = item.gst_rate !== null && item.gst_rate !== undefined ? Number(item.gst_rate) : undefined;
    const resolvedGstRate =
      rawGstRate !== undefined && Number.isFinite(rawGstRate) && rawGstRate >= 0
        ? rawGstRate
        : undefined;

    return {
      id: typeof meta.legacyId === 'number' ? meta.legacyId : idx + 1,
      name: item.product_name,
      image: item.image || '',
      priceNum: baseUnitIncl,
      quantity: item.quantity,
      category: item.category || '',
      specs: Array.isArray(item.specs) ? item.specs : [],
      moq: item.moq || 1,
      clientId: item.client_id,
      productCode: item.product_code,
      productType: item.product_type ?? undefined,
      physicalType: item.physical_type ?? undefined,
      fulfillmentType: item.fulfillment_type ?? undefined,
      commercialTerms: (item.commercial_terms as unknown as OrderCartItem['commercialTerms']) ?? undefined,
      vendorAllocations: Array.isArray(item.vendor_allocations) ? item.vendor_allocations : [],
      selectedVendorId: item.vendor_id ?? undefined,
      selectedVendorName: item.selected_vendor_name ?? undefined,
      vendorPrice: Number(item.vendor_price) || 0,
      clientSellingPriceExclGst: clientSellingExcl,
      landedCost: Number(item.landed_cost) || 0,
      gstSnapshot: resolvedGstRate,
      checkoutUnitPriceInclusive: checkoutIncl,
      checkoutUnitPriceExclGst: checkoutExcl,
      checkoutGstRate: resolvedGstRate,
      cartDiscountPct: derivedDiscountPct,
      hsnSnapshot: item.hsn_snapshot ?? undefined,
      vendorRating: item.vendor_rating !== null ? Number(item.vendor_rating) : undefined,
      configuration: item.configuration ?? undefined,
      configurationPriceAdjustment: Number(item.configuration_price_adjustment) || 0,
      stockReservationId: item.stock_reservation_id ?? undefined,
      subOrderId: item.sub_order_id,
      itemStatus: item.item_status || undefined,
      shippedAt: item.shipped_at ?? undefined,
      deliveredAt: item.delivered_at ?? undefined,
      cancelledAt: item.cancelled_at ?? undefined,
      cancelReason: item.cancel_reason ?? undefined,
      carrier: item.carrier ?? undefined,
      trackingNumber: item.tracking_number ?? undefined,
      trackingLink: item.tracking_link ?? undefined,
      dispatchNotes: item.dispatch_notes ?? undefined,
      referenceNumber: item.reference_number ?? undefined,
      serialNumbers: Array.isArray(item.serial_numbers) ? item.serial_numbers : undefined,
      dispatchedQty: typeof item.dispatched_qty === 'number' ? item.dispatched_qty : undefined,
      deliveredQty: typeof item.delivered_qty === 'number' ? item.delivered_qty : undefined,
      returnedQty: typeof item.returned_qty === 'number' ? item.returned_qty : undefined,
    };
  });

  const clientName = row.client_name || 'Client';
  const reqName = row.requester_name || 'User';
  const assignedName = row.assigned_name || 'Unassigned';
  const createdAtDate = row.created_at ? new Date(row.created_at) : null;
  const hasValidCreatedAt = Boolean(createdAtDate && !Number.isNaN(createdAtDate.getTime()));
  const localOrderDate = hasValidCreatedAt
    ? createdAtDate!.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : row.order_date;
  const localOrderTime = hasValidCreatedAt
    ? createdAtDate!.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    : (row.order_time || '');

  const mappedOrder: HydratedMyOrder = {
    id: row.order_number,
    dbOrderId: row.id,
    supabaseId: row.id,
    approvalStatus: row.approval_status,
    clientId: row.client_id,
    client: clientName,
    clientColor: '#2563eb',
    clientInitial: clientName.charAt(0).toUpperCase() || 'C',
    poNumber: row.po_number || '',
    requesterId: row.requester_user_id ?? undefined,
    requesterEmail: row.requester_email ?? undefined,
    requester: reqName,
    orderedFor: row.ordered_for ?? undefined,
    deferPurchaseOrders: Boolean(row.defer_purchase_orders),
    requesterRole: row.requester_role || '',
    requesterInitial: reqName.charAt(0).toUpperCase() || 'U',
    requesterColor: '#6b46c1',
    assigned: assignedName,
    assignedRole: row.assigned_role || '',
    assignedInitial: assignedName.charAt(0).toUpperCase() || 'U',
    assignedColor: '#276749',
    assignedOn: row.assigned_on ?? undefined,
    assignmentNotes: row.assignment_notes ?? undefined,
    assignmentCompleted: Boolean(row.assignment_completed) || row.auto_assignment_status === 'assigned',
    autoAssignmentStatus: row.auto_assignment_status ?? undefined,
    orderDate: localOrderDate,
    orderTime: localOrderTime,
    status: row.status,
    slaTime: row.sla_time,
    slaAlert: Boolean(row.sla_alert),
    totalAmount: row.total_amount_display || `₹${(Number(row.total_amount) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    totalAmountNum: Number(row.total_amount) || 0,
    initialTotalAmountNum: Number(row.initial_total_amount) || Number(row.total_amount) || 0,
    checkoutPricingSnapshot: {
      ...(row.checkout_pricing_snapshot ?? {}),
      shippingDeliveryFee:
        Number(row.shipping_delivery_fee) > 0
          ? Number(row.shipping_delivery_fee)
          : Number((row.checkout_pricing_snapshot as Record<string, unknown> | null)?.shippingDeliveryFee) || 0,
      platformFee:
        Number(row.platform_fee) > 0
          ? Number(row.platform_fee)
          : Number((row.checkout_pricing_snapshot as Record<string, unknown> | null)?.platformFee) || 0,
      subtotal: Number(row.subtotal) || (row.checkout_pricing_snapshot as Record<string, unknown> | null)?.subtotal as number | undefined,
      totalGst: Number(row.total_gst) || (row.checkout_pricing_snapshot as Record<string, unknown> | null)?.totalGst as number | undefined,
      totalDiscountAmount:
        Number(row.total_discount) ||
        ((row.checkout_pricing_snapshot as Record<string, unknown> | null)?.totalDiscountAmount as number | undefined),
    },
    paymentMethod: row.payment_method ?? undefined,
    paymentDetail: row.payment_detail ?? undefined,
    paymentTerms: row.payment_terms ?? undefined,
    orderNotes: row.order_notes ?? undefined,
    deliveryAddress: row.delivery_address ?? undefined,
    deliveryDetails: row.delivery_details ?? undefined,
    cancelReason: row.cancel_reason ?? undefined,
    createdBy: row.created_by_name ?? reqName,
    createdAt: row.created_at,
    updatedBy: row.updated_by_name ?? reqName,
    updatedAt: row.updated_at,
    updateCount: row.update_count ?? 0,
    cartItems: items,
  };

  const cancelledSubOrderIds = new Set(
    items
      .filter((it) => String(it.itemStatus || '').toLowerCase() === 'cancelled' && it.subOrderId)
      .map((it) => it.subOrderId as string),
  );
  if (cancelledSubOrderIds.size > 0 && cancelledSubOrderIds.size < items.length) {
    const remaining = calculateRemainingOrderPricing(mappedOrder, cancelledSubOrderIds);
    mappedOrder.totalAmountNum = remaining.grandTotal;
    mappedOrder.totalAmount = formatCurrency(remaining.grandTotal, undefined, { decimals: 2 });
  }

  return mappedOrder;
}

const PROCUREMENT_ORDER_SUMMARY_SELECT =
  'id,order_number,client_id,client_name,po_number,approval_status,requester_user_id,requester_email,requester_name,ordered_for,defer_purchase_orders,requester_role,assigned_name,assigned_role,assigned_on,assignment_notes,assignment_completed,auto_assignment_status,order_date,order_time,status,sla_time,sla_alert,total_amount,initial_total_amount,total_amount_display,shipping_delivery_fee,platform_fee,subtotal,total_gst,total_discount,payment_method,payment_detail,payment_terms,order_notes,delivery_address,delivery_details,checkout_pricing_snapshot,created_at,updated_at,procurement_order_items(id,order_id,sub_order_id,client_id,master_catalogue_item_id,vendor_id,vendor_product_id,product_code,sku_code,product_name,category,product_type,physical_type,fulfillment_type,image,specs,quantity,moq,unit_price,vendor_price,client_selling_price_excl_gst,landed_cost,checkout_unit_price_inclusive,checkout_unit_price_excl_gst,gst_rate,discount_pct,hsn_snapshot,selected_vendor_name,vendor_rating,lead_time,stock_reservation_id,vendor_allocations,item_status,shipped_at,delivered_at,cancelled_at,cancel_reason,carrier,tracking_number,tracking_link,dispatch_notes,reference_number,serial_numbers,dispatched_qty,delivered_qty,returned_qty,configuration,commercial_terms,metadata)';

export async function loadOrdersFromSupabase(clientId?: string, force = false): Promise<HydratedMyOrder[]> {
  assertSupabaseFrom();
  const scopeKey = clientId && isSupabaseUuid(clientId) ? `procurement_orders:${clientId}` : 'procurement_orders:all';
  return getCachedOrFetch(
    scopeKey,
    CACHE_STALE_TIMES.PROCUREMENT_ORDER_SUMMARIES_MS,
    async () => {
      let query = supabase
        .from('procurement_orders')
        .select(PROCUREMENT_ORDER_SUMMARY_SELECT)
        .order('created_at', { ascending: false });

      if (clientId && isSupabaseUuid(clientId)) {
        query = query.eq('client_id', clientId);
      }

      const { data, error } = await query;
      if (error) {
        throw new Error(error.message || 'Unable to load procurement orders from Supabase.');
      }

      const mapped = (Array.isArray(data) ? (data as DbProcurementOrderRow[]) : []).map(
        mapDbOrderRowToMyOrder,
      );
      if (clientId && isSupabaseUuid(clientId)) {
        return mapped.map((ord) => ({
          ...ord,
          assigned: 'Unassigned',
          assignedRole: '',
          assignedInitial: 'U',
          assignedOn: undefined,
          assignmentNotes: undefined,
          autoAssignmentStatus: undefined,
          assignmentCompleted: false,
        }));
      }
      return mapped;
    },
    { force },
  );
}

export async function loadOrderStatusCountsFromSupabase(
  clientId?: string,
  force = false,
): Promise<{ total: number; byStatus: Record<string, number> }> {
  assertSupabaseFrom();
  const scopeKey = clientId && isSupabaseUuid(clientId) ? `procurement_orders:counts:${clientId}` : 'procurement_orders:counts:all';
  return getCachedOrFetch(
    scopeKey,
    CACHE_STALE_TIMES.PROCUREMENT_ORDER_SUMMARIES_MS,
    async () => {
      let query = supabase.from('procurement_orders').select('status');
      if (clientId && isSupabaseUuid(clientId)) {
        query = query.eq('client_id', clientId);
      }
      const { data, error } = await query;
      if (error) throw new Error(error.message || 'Unable to load order status counts.');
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

export async function loadOrdersPageFromSupabase(options: {
  clientId?: string;
  page: number;
  pageSize?: number;
  search?: string;
  status?: string;
  sortBy?: 'created_at' | 'order_number' | 'total_amount' | 'status';
  sortDir?: 'asc' | 'desc';
  force?: boolean;
}): Promise<{ rows: HydratedMyOrder[]; totalCount: number }> {
  assertSupabaseFrom();
  const pageSize = Math.max(1, Math.min(100, options.pageSize ?? 20));
  const page = Math.max(1, options.page);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const search = (options.search || '').trim();
  const status = options.status || 'all';
  const sortBy = options.sortBy || 'created_at';
  const sortDir = options.sortDir || 'desc';

  const cacheKey = `procurement_orders:page:${options.clientId || 'all'}:${page}:${pageSize}:${status}:${sortBy}:${sortDir}:${search}`;

  return getCachedOrFetch(
    cacheKey,
    CACHE_STALE_TIMES.PROCUREMENT_ORDER_SUMMARIES_MS,
    async () => {
      let query = supabase
        .from('procurement_orders')
        .select(PROCUREMENT_ORDER_SUMMARY_SELECT, { count: 'exact' })
        .order(sortBy, { ascending: sortDir === 'asc' })
        .range(from, to);

      if (options.clientId && isSupabaseUuid(options.clientId)) {
        query = query.eq('client_id', options.clientId);
      }
      if (status !== 'all') {
        query = query.eq('status', status);
      }
      if (search) {
        const safe = search.replace(/[%_,]/g, ' ').trim();
        if (safe) {
          query = query.or(`order_number.ilike.%${safe}%,client_name.ilike.%${safe}%,requester_name.ilike.%${safe}%`);
        }
      }

      const { data, error, count } = await query;
      if (error) {
        throw new Error(error.message || 'Unable to load procurement orders from Supabase.');
      }
      return {
        rows: (Array.isArray(data) ? (data as DbProcurementOrderRow[]) : []).map(mapDbOrderRowToMyOrder),
        totalCount: count ?? 0,
      };
    },
    { force: options.force },
  );
}

export async function loadOrderByNumberFromSupabase(orderNumber: string): Promise<HydratedMyOrder | null> {
  assertSupabaseFrom();
  const key = String(orderNumber || '').trim();
  if (!key) return null;
  const { data, error } = await supabase
    .from('procurement_orders')
    .select('*,procurement_order_items(*)')
    .eq('order_number', key)
    .maybeSingle();
  if (error) {
    throw new Error(error.message || `Unable to load order ${key}.`);
  }
  if (!data) return null;
  return mapDbOrderRowToMyOrder(data as DbProcurementOrderRow);
}

export async function checkoutCartToOrderInSupabase(params: {
  idempotencyKey: string;
  clientId?: string;
  orderedFor?: string;
  paymentMethod?: string;
  paymentDetail?: string;
  paymentTerms?: string;
  orderNotes?: string;
  deliveryAddress?: string;
  deliveryDetails?: Record<string, unknown>;
  checkoutPricingSnapshot?: Record<string, unknown>;
  subtotal: number;
  totalGst: number;
  totalDiscount: number;
  shippingDeliveryFee: number;
  platformFee: number;
  totalAmount: number;
}): Promise<HydratedMyOrder> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }

  const { data, error } = await supabase.rpc('checkout_cart_to_order', {
    p_idempotency_key: params.idempotencyKey,
    p_client_id: params.clientId && isSupabaseUuid(params.clientId) ? params.clientId : null,
    p_ordered_for: params.orderedFor ?? null,
    p_payment_method: params.paymentMethod ?? null,
    p_payment_detail: params.paymentDetail ?? null,
    p_payment_terms: params.paymentTerms ?? null,
    p_order_notes: params.orderNotes ?? null,
    p_delivery_address: params.deliveryAddress ?? null,
    p_delivery_details: params.deliveryDetails ?? {},
    p_checkout_pricing_snapshot: params.checkoutPricingSnapshot ?? {},
    p_subtotal: params.subtotal,
    p_total_gst: params.totalGst,
    p_total_discount: params.totalDiscount,
    p_shipping_delivery_fee: params.shippingDeliveryFee,
    p_platform_fee: params.platformFee,
    p_total_amount: params.totalAmount,
  });

  if (error) {
    throw new Error(error.message || 'Checkout failed while creating procurement order.');
  }

  const orderRow = data as DbProcurementOrderRow;
  // Fetch with line items so UI has the complete HydratedMyOrder immediately
  const { data: fullData } = await supabase
    .from('procurement_orders')
    .select('*,procurement_order_items(*)')
    .eq('id', orderRow.id)
    .maybeSingle();

  return mapDbOrderRowToMyOrder((fullData as DbProcurementOrderRow | null) || orderRow);
}

export async function updateOrderStatusInSupabase(
  orderNumberOrUuid: string,
  status: MyOrderStatus,
  cancelReason?: string,
  dbOrderId?: string,
  eventId?: string,
): Promise<void> {
  assertSupabaseFrom();

  let targetUuid = dbOrderId && isSupabaseUuid(dbOrderId) ? dbOrderId : (isSupabaseUuid(orderNumberOrUuid) ? orderNumberOrUuid : undefined);
  if (!targetUuid) {
    const { data } = await supabase
      .from('procurement_orders')
      .select('id')
      .eq('order_number', orderNumberOrUuid)
      .maybeSingle();
    targetUuid = (data as { id?: string } | null)?.id;
  }
  if (!targetUuid) return;

  if (status === 'Cancelled') {
    const { error } = await supabase.rpc('cancel_procurement_order_and_release', {
      p_order_id: targetUuid,
      p_cancel_reason: cancelReason ?? null,
      p_event_id: eventId ?? null,
    });
    if (error) {
      throw new Error(error.message || 'Unable to cancel order and release stock reservations.');
    }
    return;
  }

  const { error } = await supabase
    .from('procurement_orders')
    .update({ status })
    .eq('id', targetUuid);
  if (error) {
    throw new Error(error.message || 'Unable to update order status.');
  }
}

export async function updateOrderApprovalMetaInSupabase(
  orderNumber: string,
  approvalStatus: string,
  deferPurchaseOrders: boolean,
): Promise<void> {
  assertSupabaseFrom();
  const { error } = await supabase
    .from('procurement_orders')
    .update({
      approval_status: approvalStatus,
      defer_purchase_orders: deferPurchaseOrders,
    })
    .eq('order_number', orderNumber);
  if (error) {
    throw new Error(error.message || 'Unable to update order approval status.');
  }
  void notifyBusinessEvent({
    category: 'procurement_notification',
    module: 'Orders',
    title: `Procurement Order ${approvalStatus}`,
    summary: `Procurement Order ${orderNumber} approval status updated to ${approvalStatus}.`,
    documentNumber: orderNumber,
    actionLink: `/orders/${orderNumber}`,
    dedupeKey: `ord-approval-${orderNumber}-${approvalStatus}`,
  });
}

export async function updateOrderAssignmentInSupabase(
  orderNumberOrUuid: string,
  payload: {
    assignedName: string;
    assignedRole?: string;
    assignedOn?: string;
    assignmentNotes?: string;
    assignmentCompleted: boolean;
    autoAssignmentStatus: 'pending' | 'assigned' | 'unassigned' | 'disabled';
  },
  dbOrderId?: string,
): Promise<void> {
  assertSupabaseFrom();

  let targetUuid = dbOrderId && isSupabaseUuid(dbOrderId)
    ? dbOrderId
    : (isSupabaseUuid(orderNumberOrUuid) ? orderNumberOrUuid : undefined);

  if (!targetUuid) {
    const { data } = await supabase
      .from('procurement_orders')
      .select('id')
      .eq('order_number', orderNumberOrUuid)
      .maybeSingle();
    targetUuid = (data as { id?: string } | null)?.id;
  }
  if (!targetUuid) return;

  const { error } = await supabase
    .from('procurement_orders')
    .update({
      assigned_name: payload.assignedName,
      assigned_role: payload.assignedRole || null,
      assigned_on: payload.assignedOn || null,
      assignment_notes: payload.assignmentNotes ?? null,
      assignment_completed: payload.assignmentCompleted,
      auto_assignment_status: payload.autoAssignmentStatus,
    })
    .eq('id', targetUuid);

  if (error) {
    throw new Error(error.message || 'Unable to update order assignment.');
  }
}

export interface OrderStatusHistoryNote {
  id: string;
  orderId: string;
  author: string;
  date: string;
  text: string;
  visibility: 'Internal Note' | 'External Note';
  kind?: 'activity' | 'status-change';
  createdAt?: string;
}

interface DbOrderStatusHistoryRow {
  id: string;
  order_id: string;
  client_id: string;
  event_id: string | null;
  event_type: string | null;
  note_text: string;
  visibility: string | null;
  actor_name: string | null;
  created_at: string;
}

function formatOrderNoteDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return (
    parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) +
    ' ' +
    parsed.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
  );
}

function mapOrderHistoryRowToNote(row: DbOrderStatusHistoryRow): OrderStatusHistoryNote {
  const eventType = String(row.event_type || '').toLowerCase();
  const kind =
    eventType === 'status-change'
      ? 'status-change'
      : eventType === 'activity'
        ? 'activity'
        : undefined;
  return {
    id: row.event_id || row.id,
    orderId: row.order_id,
    author: row.actor_name || 'System',
    date: formatOrderNoteDate(row.created_at),
    text: row.note_text,
    visibility: row.visibility === 'Internal Note' ? 'Internal Note' : 'External Note',
    ...(kind ? { kind } : {}),
    createdAt: row.created_at,
  };
}

async function resolveOrderUuidAndClientId(
  orderIdOrNumber: string,
  knownClientId?: string,
): Promise<{ orderUuid: string; clientId: string } | null> {
  if (!orderIdOrNumber) return null;
  const col = isSupabaseUuid(orderIdOrNumber) ? 'id' : 'order_number';
  const { data, error } = await supabase
    .from('procurement_orders')
    .select('id,client_id')
    .eq(col, orderIdOrNumber)
    .maybeSingle();

  if (error || !data) return null;
  const row = data as { id?: string; client_id?: string };
  if (!row.id) return null;
  const resolvedClientId = row.client_id || (knownClientId && isSupabaseUuid(knownClientId) ? knownClientId : '');
  if (!resolvedClientId) return null;
  return { orderUuid: row.id, clientId: resolvedClientId };
}

export async function loadOrderNotesFromSupabase(
  orderIdOrNumber: string,
): Promise<OrderStatusHistoryNote[]> {
  if (!orderIdOrNumber || typeof (supabase as { from?: unknown })?.from !== 'function') {
    return [];
  }

  const resolved = await resolveOrderUuidAndClientId(orderIdOrNumber);
  if (!resolved) return [];

  const { data, error } = await supabase
    .from('order_status_history')
    .select('id,order_id,client_id,event_id,event_type,note_text,visibility,actor_name,created_at')
    .eq('order_id', resolved.orderUuid)
    .order('created_at', { ascending: false });

  if (error || !Array.isArray(data)) {
    return [];
  }

  return (data as DbOrderStatusHistoryRow[]).map(mapOrderHistoryRowToNote);
}

export async function appendOrderNoteInSupabase(params: {
  orderIdOrNumber: string;
  clientId?: string;
  eventId?: string;
  eventType?: 'activity' | 'status-change' | 'note';
  previousStatus?: string | null;
  newStatus?: string | null;
  noteText: string;
  visibility?: 'Internal Note' | 'External Note';
  actorName?: string;
}): Promise<OrderStatusHistoryNote | null> {
  const trimmed = params.noteText?.trim();
  if (!trimmed || !params.orderIdOrNumber) return null;
  if (typeof (supabase as { from?: unknown })?.from !== 'function') return null;

  const resolved = await resolveOrderUuidAndClientId(params.orderIdOrNumber, params.clientId);
  if (!resolved) return null;

  const { data: userData } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
  const actorUserId = userData?.user?.id || null;
  const meta = (userData?.user as { user_metadata?: Record<string, unknown> } | null)?.user_metadata;
  const authDisplayName =
    (typeof meta?.full_name === 'string' && meta.full_name.trim()) ||
    (typeof meta?.name === 'string' && meta.name.trim()) ||
    userData?.user?.email?.trim() ||
    '';
  const requestedActor = params.actorName?.trim() || '';
  const actorName =
    requestedActor && requestedActor !== 'System' && requestedActor !== 'System Owner'
      ? requestedActor
      : authDisplayName || requestedActor || 'System';
  const visibility = params.visibility === 'Internal Note' ? 'Internal Note' : 'External Note';
  const eventId =
    params.eventId || `note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const { data, error } = await supabase
    .from('order_status_history')
    .upsert(
      {
        order_id: resolved.orderUuid,
        client_id: resolved.clientId,
        event_id: eventId,
        event_type: params.eventType || 'note',
        previous_status: params.previousStatus ?? null,
        new_status: params.newStatus ?? null,
        note_text: trimmed,
        visibility,
        actor_user_id: actorUserId,
        actor_name: actorName,
      },
      { onConflict: 'event_id', ignoreDuplicates: true },
    )
    .select('id,order_id,client_id,event_id,event_type,note_text,visibility,actor_name,created_at')
    .maybeSingle();

  if (error) {
    return null;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('orderNotesUpdated', { detail: { orderId: params.orderIdOrNumber } }),
    );
  }

  return data ? mapOrderHistoryRowToNote(data as DbOrderStatusHistoryRow) : null;
}
