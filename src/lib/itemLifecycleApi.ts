import { supabase } from '@/lib/supabase';
import type { DbDeliveryTrackingRow } from '@/lib/deliveryTrackingApi';
import { loadPurchaseOrdersFromSupabase, type HydratedStoredPO } from '@/lib/purchaseOrdersApi';

export interface DbItemStatusHistoryRow {
  id: string;
  order_id: string | null;
  procurement_order_item_id: string | null;
  purchase_order_id: string | null;
  purchase_order_item_id: string | null;
  sub_order_id: string | null;
  entity_type: 'procurement_item' | 'purchase_order_item' | 'dispatch' | 'grn' | 'return_item' | 'stock';
  previous_status: string | null;
  new_status: string;
  qty: number | null;
  reason: string | null;
  note: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export async function updateProcurementOrderItemStatusInSupabase(params: {
  orderId: string;
  subOrderId: string;
  newStatus: string;
  note?: string;
  reason?: string;
  carrier?: string;
  trackingNumber?: string;
  trackingLink?: string;
  deliveredAt?: string;
  serialNumbers?: string[];
}): Promise<Record<string, unknown>> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('update_procurement_order_item_status', {
    p_order_id: params.orderId,
    p_sub_order_id: params.subOrderId,
    p_new_status: params.newStatus,
    p_note: params.note ?? null,
    p_reason: params.reason ?? null,
    p_carrier: params.carrier ?? null,
    p_tracking_number: params.trackingNumber ?? null,
    p_tracking_link: params.trackingLink ?? null,
    p_delivered_at: params.deliveredAt ?? null,
    p_serial_numbers: params.serialNumbers ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to update order item status in Supabase.');
  }
  return (data || {}) as Record<string, unknown>;
}

export async function cancelProcurementOrderItemInSupabase(params: {
  orderId: string;
  subOrderId: string;
  cancelReason?: string;
  eventId?: string;
}): Promise<Record<string, unknown>> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('cancel_procurement_order_item', {
    p_order_id: params.orderId,
    p_sub_order_id: params.subOrderId,
    p_cancel_reason: params.cancelReason ?? null,
    p_event_id: params.eventId ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to cancel order item in Supabase.');
  }
  return (data || {}) as Record<string, unknown>;
}

export async function loadItemStatusHistoryFromSupabase(params: {
  orderId?: string;
  subOrderId?: string;
}): Promise<DbItemStatusHistoryRow[]> {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  let query = supabase
    .from('item_status_history')
    .select('*')
    .order('created_at', { ascending: false });

  if (params.orderId) {
    query = query.eq('order_id', params.orderId);
  }
  if (params.subOrderId) {
    query = query.eq('sub_order_id', params.subOrderId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(error.message || 'Unable to load item status history from Supabase.');
  }
  return Array.isArray(data) ? (data as DbItemStatusHistoryRow[]) : [];
}

export async function recordPartialDispatchInSupabase(params: {
  poNumber: string;
  subOrderId: string;
  dispatchQty: number;
  carrier?: string;
  trackingNumber?: string;
  trackingLink?: string;
  expectedDeliveryDate?: string;
  deliveryNotes?: string;
  serialNumbers?: string[];
  shipmentReference?: string;
}): Promise<DbDeliveryTrackingRow> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('record_partial_dispatch', {
    p_po_number: params.poNumber,
    p_sub_order_id: params.subOrderId,
    p_dispatch_qty: params.dispatchQty,
    p_carrier: params.carrier ?? null,
    p_tracking_number: params.trackingNumber ?? null,
    p_tracking_link: params.trackingLink ?? null,
    p_expected_delivery_date: params.expectedDeliveryDate ?? null,
    p_delivery_notes: params.deliveryNotes ?? null,
    p_serial_numbers: params.serialNumbers ?? [],
    p_shipment_reference: params.shipmentReference ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to record partial dispatch in Supabase.');
  }
  return data as DbDeliveryTrackingRow;
}

export async function confirmDispatchDeliveryInSupabase(params: {
  shipmentReference: string;
  deliveredQty: number;
  receivedBy?: string;
  proofOfDelivery?: string;
  deliveryNotes?: string;
}): Promise<DbDeliveryTrackingRow> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('confirm_dispatch_delivery', {
    p_shipment_reference: params.shipmentReference,
    p_delivered_qty: params.deliveredQty,
    p_received_by: params.receivedBy ?? null,
    p_proof_of_delivery: params.proofOfDelivery ?? null,
    p_delivery_notes: params.deliveryNotes ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to confirm dispatch delivery in Supabase.');
  }
  return data as DbDeliveryTrackingRow;
}

export async function reassignProcurementItemVendorInSupabase(params: {
  orderId: string;
  subOrderId: string;
  newVendorId: string;
  note?: string;
}): Promise<HydratedStoredPO[]> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { error } = await supabase.rpc('reassign_procurement_item_vendor', {
    p_order_id: params.orderId,
    p_sub_order_id: params.subOrderId,
    p_new_vendor_id: params.newVendorId,
    p_note: params.note ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to reassign vendor and create Draft PO.');
  }
  return loadPurchaseOrdersFromSupabase();
}
