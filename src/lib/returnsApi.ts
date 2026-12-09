import { supabase } from '@/lib/supabase';

export type ReturnRequestStatus =
  | 'Requested'
  | 'Approved'
  | 'Rejected'
  | 'Pickup Scheduled'
  | 'Pickup Completed'
  | 'Inspecting'
  | 'Completed'
  | 'Cancelled';

export interface DbReturnRequestItemRow {
  id: string;
  return_request_id: string;
  procurement_order_item_id: string;
  purchase_order_item_id: string | null;
  sub_order_id: string;
  master_catalogue_item_id: string | null;
  product_name: string;
  requested_qty: number;
  approved_qty: number;
  received_qty: number;
  accepted_resellable_qty: number;
  damaged_qty: number;
  rejected_qty: number;
  unit_price: number;
  line_credit_amount: number;
  reason: string;
  condition_notes: string | null;
  credit_note_id?: string | null;
  item_status: string;
  created_at: string;
  updated_at: string;
}

export interface DbReturnStatusHistoryRow {
  id: string;
  return_request_id: string;
  return_request_item_id: string | null;
  previous_status: string | null;
  new_status: string;
  note: string | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: string;
}

export interface DbReturnReceiptRow {
  id: string;
  return_receipt_number: string;
  return_request_id: string;
  received_by: string | null;
  received_by_name: string;
  received_at: string;
  inspection_summary: string | null;
  restocked_total_qty: number;
  damaged_total_qty: number;
  rejected_total_qty: number;
  created_at: string;
}

export interface DbReturnedInventoryMovementRow {
  id: string;
  return_receipt_id: string;
  return_request_id: string;
  return_request_item_id: string;
  client_id: string;
  vendor_id: string | null;
  master_catalogue_item_id: string | null;
  movement_type: 'nido_resellable_receipt' | 'nido_damaged_quarantine' | 'rejected_at_inspection' | 'vendor_rtv';
  movement_batch_key: string;
  source_owner: string;
  source_location: string;
  destination_owner: string;
  destination_location: string;
  quantity: number;
  reference_number: string;
  reason: string | null;
  created_at: string;
}

export interface DbReturnRequestRow {
  id: string;
  return_number: string;
  order_id: string;
  client_id: string;
  status: ReturnRequestStatus;
  request_reason: string;
  request_notes: string | null;
  requested_by: string | null;
  requested_by_name: string | null;
  requested_at: string;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_notes: string | null;
  pickup_scheduled_at: string | null;
  pickup_carrier: string | null;
  pickup_tracking_number: string | null;
  pickup_completed_at: string | null;
  completed_at: string | null;
  credit_note_id: string | null;
  created_at: string;
  updated_at: string;
  return_request_items?: DbReturnRequestItemRow[] | null;
  return_status_history?: DbReturnStatusHistoryRow[] | null;
  return_receipts?: DbReturnReceiptRow[] | null;
}

function assertRpc() {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

export async function loadReturnRequestsFromSupabase(orderId?: string): Promise<DbReturnRequestRow[]> {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  let query = supabase
    .from('return_requests')
    .select('*,return_request_items(*),return_status_history(*),return_receipts(*)')
    .order('created_at', { ascending: false });

  if (orderId) {
    query = query.eq('order_id', orderId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(error.message || 'Unable to load return requests from Supabase.');
  }
  return Array.isArray(data) ? (data as DbReturnRequestRow[]) : [];
}

export async function requestItemReturnInSupabase(params: {
  orderId: string;
  items: Array<{ sub_order_id: string; requested_qty: number; reason?: string; condition_notes?: string }>;
  reason: string;
  notes?: string;
}): Promise<DbReturnRequestRow> {
  assertRpc();
  const { data, error } = await supabase.rpc('request_item_return', {
    p_order_id: params.orderId,
    p_items: params.items,
    p_reason: params.reason,
    p_notes: params.notes ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to submit return request.');
  }
  return data as DbReturnRequestRow;
}

export async function reviewReturnRequestInSupabase(params: {
  returnRequestId: string;
  decision: 'Approved' | 'Rejected';
  reviewNotes?: string;
}): Promise<DbReturnRequestRow> {
  assertRpc();
  const { data, error } = await supabase.rpc('review_return_request', {
    p_return_request_id: params.returnRequestId,
    p_decision: params.decision,
    p_review_notes: params.reviewNotes ?? null,
    p_approved_items: null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to review return request.');
  }
  return data as DbReturnRequestRow;
}

export async function scheduleReturnPickupInSupabase(params: {
  returnRequestId: string;
  pickupScheduledAt?: string;
  pickupCarrier?: string;
  pickupTrackingNumber?: string;
  note?: string;
}): Promise<DbReturnRequestRow> {
  assertRpc();
  const { data, error } = await supabase.rpc('schedule_return_pickup', {
    p_return_request_id: params.returnRequestId,
    p_pickup_scheduled_at: params.pickupScheduledAt ?? new Date().toISOString(),
    p_pickup_carrier: params.pickupCarrier ?? null,
    p_pickup_tracking_number: params.pickupTrackingNumber ?? null,
    p_note: params.note ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to schedule return pickup.');
  }
  return data as DbReturnRequestRow;
}

export async function completeReturnPickupInSupabase(params: {
  returnRequestId: string;
  note?: string;
}): Promise<DbReturnRequestRow> {
  assertRpc();
  const { data, error } = await supabase.rpc('complete_return_pickup', {
    p_return_request_id: params.returnRequestId,
    p_note: params.note ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to complete return pickup.');
  }
  return data as DbReturnRequestRow;
}

export async function receiveAndInspectReturnInSupabase(params: {
  returnRequestId: string;
  receivedByName: string;
  items: Array<{
    return_request_item_id?: string;
    sub_order_id?: string;
    received_qty: number;
    accepted_resellable_qty: number;
    damaged_qty: number;
    rejected_qty: number;
    condition_notes?: string;
  }>;
  inspectionSummary?: string;
  createCreditNote?: boolean;
}): Promise<DbReturnReceiptRow> {
  assertRpc();
  const { data, error } = await supabase.rpc('receive_and_inspect_return', {
    p_return_request_id: params.returnRequestId,
    p_received_by_name: params.receivedByName,
    p_items: params.items,
    p_inspection_summary: params.inspectionSummary ?? null,
    p_create_credit_note: params.createCreditNote ?? true,
  });
  if (error) {
    throw new Error(error.message || 'Unable to record return receipt and inspection.');
  }
  return data as DbReturnReceiptRow;
}

export async function approveReturnCreditNoteInSupabase(params: {
  returnRequestId: string;
  issue?: boolean;
  note?: string;
}): Promise<Record<string, unknown>> {
  assertRpc();
  const { data, error } = await supabase.rpc('approve_return_credit_note', {
    p_return_request_id: params.returnRequestId,
    p_issue: params.issue ?? false,
    p_note: params.note ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to approve return credit note.');
  }
  return (data || {}) as Record<string, unknown>;
}

export async function loadReturnedInventoryMovementsFromSupabase(
  returnRequestId?: string,
): Promise<DbReturnedInventoryMovementRow[]> {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  let query = supabase
    .from('returned_inventory_movements')
    .select('*')
    .order('created_at', { ascending: false });

  if (returnRequestId) {
    query = query.eq('return_request_id', returnRequestId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(error.message || 'Unable to load returned inventory movements from Supabase.');
  }
  return Array.isArray(data) ? (data as DbReturnedInventoryMovementRow[]) : [];
}

export async function returnStockToVendorInSupabase(params: {
  returnRequestItemId: string;
  qty: number;
  reason?: string;
  idempotencyKey?: string;
}): Promise<Record<string, unknown>> {
  assertRpc();
  const { data, error } = await supabase.rpc('return_stock_to_vendor', {
    p_return_request_item_id: params.returnRequestItemId,
    p_qty: params.qty,
    p_reason: params.reason ?? null,
    p_idempotency_key: params.idempotencyKey ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to return stock to vendor.');
  }
  return (data || {}) as Record<string, unknown>;
}
