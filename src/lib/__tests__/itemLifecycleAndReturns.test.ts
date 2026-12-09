import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { mockRpc, mockFrom } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: mockRpc,
    from: mockFrom,
  },
}));

import {
  updateProcurementOrderItemStatusInSupabase,
  loadItemStatusHistoryFromSupabase,
  recordPartialDispatchInSupabase,
  confirmDispatchDeliveryInSupabase,
  reassignProcurementItemVendorInSupabase,
} from '@/lib/itemLifecycleApi';
import {
  loadReturnRequestsFromSupabase,
  requestItemReturnInSupabase,
  reviewReturnRequestInSupabase,
  scheduleReturnPickupInSupabase,
  completeReturnPickupInSupabase,
  receiveAndInspectReturnInSupabase,
  approveReturnCreditNoteInSupabase,
  returnStockToVendorInSupabase,
} from '@/lib/returnsApi';
import { loadOrdersFromSupabase } from '@/lib/ordersApi';

describe('Item-Level Lifecycle, Partial Dispatch & Return Management', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls update_procurement_order_item_status RPC with tracking and delivered_at', async () => {
    const deliveredAt = '2026-12-08T10:00:00.000Z';
    mockRpc.mockResolvedValueOnce({
      data: { id: 'item-1', sub_order_id: 'SO-1', item_status: 'Delivered', delivered_at: deliveredAt },
      error: null,
    });

    const result = await updateProcurementOrderItemStatusInSupabase({
      orderId: '11111111-1111-1111-1111-111111111111',
      subOrderId: 'SO-1',
      newStatus: 'Delivered',
      carrier: 'BlueDart',
      trackingNumber: 'BD-9988',
      deliveredAt,
    });

    expect(mockRpc).toHaveBeenCalledWith('update_procurement_order_item_status', {
      p_order_id: '11111111-1111-1111-1111-111111111111',
      p_sub_order_id: 'SO-1',
      p_new_status: 'Delivered',
      p_note: null,
      p_reason: null,
      p_carrier: 'BlueDart',
      p_tracking_number: 'BD-9988',
      p_tracking_link: null,
      p_delivered_at: deliveredAt,
      p_serial_numbers: null,
    });
    expect(result.item_status).toBe('Delivered');
  });

  it('propagates Draft PO lock error when attempting to ship unconfirmed PO item', async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'Cannot mark item SO-1 as Shipped while its Purchase Order is still Draft' },
    });

    await expect(
      updateProcurementOrderItemStatusInSupabase({
        orderId: '11111111-1111-1111-1111-111111111111',
        subOrderId: 'SO-1',
        newStatus: 'Shipped',
      }),
    ).rejects.toThrow('Draft');
  });

  it('records partial dispatch and confirms delivery quantities via RPC', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        id: 'dt-1',
        shipment_reference: 'SHP-2026-0001',
        sub_order_id: 'SO-1',
        dispatch_qty: 2,
        delivered_qty: 0,
        delivery_status: 'Partially Shipped',
      },
      error: null,
    });

    const dispatch = await recordPartialDispatchInSupabase({
      poNumber: 'PO-2026-0001',
      subOrderId: 'SO-1',
      dispatchQty: 2,
      carrier: 'Delhivery',
      trackingNumber: 'DLV-123',
      serialNumbers: ['SN-001', 'SN-002'],
    });
    expect(dispatch.dispatch_qty).toBe(2);
    expect(dispatch.delivery_status).toBe('Partially Shipped');

    mockRpc.mockResolvedValueOnce({
      data: {
        id: 'dt-1',
        shipment_reference: 'SHP-2026-0001',
        delivered_qty: 2,
        delivery_status: 'Delivered',
      },
      error: null,
    });

    const delivered = await confirmDispatchDeliveryInSupabase({
      shipmentReference: 'SHP-2026-0001',
      deliveredQty: 2,
      receivedBy: 'Warehouse Team',
    });
    expect(delivered.delivered_qty).toBe(2);
    expect(delivered.delivery_status).toBe('Delivered');
  });

  it('loads item_status_history filtered by orderId and subOrderId', async () => {
    const orderChain = {
      order: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      then: undefined as unknown,
    };
    // Final awaited resolution
    Object.assign(orderChain, {
      eq: vi.fn(() => orderChain),
    });
    const finalResult = {
      data: [
        { id: 'h-1', sub_order_id: 'SO-1', previous_status: 'Shipped', new_status: 'Delivered' },
      ],
      error: null,
    };
    mockFrom.mockReturnValueOnce({
      select: vi.fn(() => ({
        order: vi.fn(() => ({
          eq: vi.fn(() => ({
            eq: vi.fn().mockResolvedValue(finalResult),
          })),
        })),
      })),
    });

    const history = await loadItemStatusHistoryFromSupabase({
      orderId: '11111111-1111-1111-1111-111111111111',
      subOrderId: 'SO-1',
    });
    expect(history).toHaveLength(1);
    expect(history[0].new_status).toBe('Delivered');
  });

  it('executes full return workflow RPCs and propagates 72-hour rejection', async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: '72-hour return window has expired for item SO-1' },
    });

    await expect(
      requestItemReturnInSupabase({
        orderId: '11111111-1111-1111-1111-111111111111',
        items: [{ sub_order_id: 'SO-1', requested_qty: 1 }],
        reason: 'Defective',
      }),
    ).rejects.toThrow('72-hour return window');

    mockRpc
      .mockResolvedValueOnce({ data: { id: 'rr-1', return_number: 'RET-2026-0001', status: 'Requested' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'rr-1', status: 'Approved' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'rr-1', status: 'Pickup Scheduled' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'rr-1', status: 'Pickup Completed' }, error: null })
      .mockResolvedValueOnce({
        data: {
          id: 'rrc-1',
          return_receipt_number: 'RRC-2026-0001',
          restocked_total_qty: 1,
          damaged_total_qty: 1,
          rejected_total_qty: 0,
        },
        error: null,
      });

    const req = await requestItemReturnInSupabase({
      orderId: '11111111-1111-1111-1111-111111111111',
      items: [{ sub_order_id: 'SO-1', requested_qty: 2 }],
      reason: 'Damaged in transit',
    });
    expect(req.status).toBe('Requested');

    const approved = await reviewReturnRequestInSupabase({
      returnRequestId: 'rr-1',
      decision: 'Approved',
      reviewNotes: 'Approved for pickup',
    });
    expect(approved.status).toBe('Approved');

    const scheduled = await scheduleReturnPickupInSupabase({
      returnRequestId: 'rr-1',
      pickupCarrier: 'BlueDart',
    });
    expect(scheduled.status).toBe('Pickup Scheduled');

    const pickedUp = await completeReturnPickupInSupabase({
      returnRequestId: 'rr-1',
    });
    expect(pickedUp.status).toBe('Pickup Completed');

    const receipt = await receiveAndInspectReturnInSupabase({
      returnRequestId: 'rr-1',
      receivedByName: 'Warehouse QA',
      items: [
        {
          sub_order_id: 'SO-1',
          received_qty: 2,
          accepted_resellable_qty: 1,
          damaged_qty: 1,
          rejected_qty: 0,
        },
      ],
      createCreditNote: true,
    });
    expect(receipt.restocked_total_qty).toBe(1);
    expect(receipt.damaged_total_qty).toBe(1);
  });

  it('loads return_requests with nested items, history, and receipts', async () => {
    mockFrom.mockReturnValueOnce({
      select: vi.fn(() => ({
        order: vi.fn(() => ({
          eq: vi.fn().mockResolvedValue({
            data: [{ id: 'rr-1', return_number: 'RET-2026-0001', return_request_items: [] }],
            error: null,
          }),
        })),
      })),
    });

    const rows = await loadReturnRequestsFromSupabase('11111111-1111-1111-1111-111111111111');
    expect(rows).toHaveLength(1);
    expect(rows[0].return_number).toBe('RET-2026-0001');
  });

  it('hydrates Supabase procurement_order_items lifecycle fields onto OrderCartItem', async () => {
    mockFrom.mockReturnValueOnce({
      select: vi.fn(() => ({
        order: vi.fn().mockResolvedValue({
          data: [
            {
              id: '11111111-1111-1111-1111-111111111111',
              order_number: 'ORD-2026-0001',
              client_id: '22222222-2222-2222-2222-222222222222',
              client_name: 'Acme Corp',
              po_number: 'PO-1',
              requester_user_id: 'u-1',
              requester_name: 'Alice',
              requester_email: 'alice@acme.com',
              department: 'IT',
              priority: 'Normal',
              approval_mode: 'auto',
              status: 'Delivered',
              vendor_assignment_status: 'completed',
              subtotal: 1000,
              total_gst: 180,
              total_amount: 1180,
              budget_impact: 1180,
              delivery_address: null,
              notes: null,
              metadata: null,
              submitted_at: '2026-12-08T08:00:00.000Z',
              procurement_order_items: [
                {
                  id: 'oi-1',
                  sub_order_id: 'SO-1',
                  master_catalogue_item_id: 'mc-1',
                  client_catalogue_item_id: null,
                  vendor_id: 'v-1',
                  client_id: '22222222-2222-2222-2222-222222222222',
                  product_code: 'PRD-1',
                  sku: 'SKU-1',
                  product_name: 'Laptop',
                  image: '',
                  category: 'Hardware',
                  specs: [],
                  moq: 1,
                  product_type: 'physical',
                  physical_type: 'stock',
                  fulfillment_type: 'physical',
                  quantity: 2,
                  unit_price: 500,
                  vendor_price: 450,
                  client_selling_price_excl_gst: 500,
                  landed_cost: 450,
                  checkout_unit_price_inclusive: 590,
                  checkout_unit_price_excl_gst: 500,
                  gst_rate: 18,
                  discount_pct: 0,
                  hsn_snapshot: '8471',
                  selected_vendor_name: 'Vendor A',
                  vendor_rating: 4.5,
                  lead_time: '3 days',
                  configuration: null,
                  configuration_price_adjustment: 0,
                  commercial_terms: null,
                  stock_reservation_id: null,
                  vendor_allocations: [],
                  item_status: 'Delivered',
                  shipped_at: '2026-12-08T09:00:00.000Z',
                  delivered_at: '2026-12-08T10:00:00.000Z',
                  carrier: 'BlueDart',
                  tracking_number: 'BD-101',
                  tracking_link: 'https://track.example/BD-101',
                  serial_numbers: ['SN-1', 'SN-2'],
                  dispatched_qty: 2,
                  delivered_qty: 2,
                  returned_qty: 0,
                  metadata: null,
                },
              ],
            },
          ],
          error: null,
        }),
      })),
    });

    const orders = await loadOrdersFromSupabase();
    expect(orders).toHaveLength(1);
    const item = orders[0].cartItems[0];
    expect(item.itemStatus).toBe('Delivered');
    expect(item.deliveredAt).toBe('2026-12-08T10:00:00.000Z');
    expect(item.carrier).toBe('BlueDart');
    expect(item.trackingNumber).toBe('BD-101');
    expect(item.serialNumbers).toEqual(['SN-1', 'SN-2']);
    expect(item.dispatchedQty).toBe(2);
    expect(item.deliveredQty).toBe(2);
  });

  it('enforces RLS, tenant isolation, 72h return window, and exact-once stock restoration in SQL migrations', () => {
    const m60 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261208000060_item_level_lifecycle_and_history.sql'),
      'utf8',
    );
    const m61 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261208000061_atomic_confirmed_po_stock_restoration.sql'),
      'utf8',
    );
    const m62 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261208000062_partial_dispatch_and_item_tracking.sql'),
      'utf8',
    );
    const m63 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261208000063_return_management_and_credit_notes.sql'),
      'utf8',
    );

    expect(m60).toContain('ENABLE ROW LEVEL SECURITY');
    expect(m60).toContain('app.current_client_id()');
    expect(m60).toContain('SET search_path = pg_catalog, public');
    expect(m60).toContain('REVOKE ALL ON FUNCTION public.update_procurement_order_item_status');

    expect(m61).toContain('stock_restored boolean NOT NULL DEFAULT false');
    expect(m61).toContain("('shipped', 'partially delivered', 'delivered')");
    expect(m61).toContain('NOT COALESCE(OLD.stock_restored, false)');

    expect(m62).toContain('v_new_dispatched > v_poi.quantity');
    expect(m62).toContain('v_new_dt_delivered > v_dt.dispatch_qty');

    expect(m63).toContain("v_oi.delivered_at + interval '72 hours'");
    expect(m63).toContain('Digital product % is not eligible for return');
    expect(m63).toContain('app.current_client_id()');
    expect(m63).toContain('Return Restocked');
    expect(m63).toContain('INSERT INTO public.credit_notes');

    const m65 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261208000065_stage2_return_inventory_credit_hardening.sql'),
      'utf8',
    );
    expect(m65).toContain("'Pending Approval'");
    expect(m65).toContain('INSERT INTO public.credit_note_items');
    expect(m65).toContain('enforce_credit_note_approval_gate');
    expect(m65).toContain('returned_inventory_movements');
    expect(m65).toContain('nido_resellable_warehouse');
    expect(m65).toContain('nido_damaged_quarantine');
    expect(m65).toContain('REVOKE UPDATE, DELETE ON public.item_status_history');
    expect(m65).toContain('REVOKE UPDATE, DELETE ON public.return_status_history');

    const m66 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261208000066_stage2_lock_partial_return_and_cn_fix.sql'),
      'utf8',
    );
    expect(m66).toContain('returned_inventory_movements_receipt_item_type_batch_key');
    expect(m66).toContain('v_new_received_total');
    expect(m66).toContain('v_is_return_linked');
    expect(m66).toContain('p_idempotency_key text DEFAULT NULL');
    expect(m66).not.toContain('FROM public.purchase_orders\r\n  WHERE id = NEW.purchase_order_id\r\n  FOR UPDATE');
    expect(m66).not.toContain('FROM public.purchase_orders\n  WHERE id = NEW.purchase_order_id\n  FOR UPDATE');
  });

  it('enforces approval protection and explicit RTV ownership in credit note and return RPC wrappers', async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'Forbidden: finance or sales approve permission required' },
    });

    await expect(
      approveReturnCreditNoteInSupabase({
        returnRequestId: 'rr-1',
        issue: true,
      }),
    ).rejects.toThrow('Forbidden: finance or sales approve permission required');

    mockRpc.mockResolvedValueOnce({
      data: { id: 'cn-1', status: 'Issued' },
      error: null,
    });

    const approvedCn = await approveReturnCreditNoteInSupabase({
      returnRequestId: 'rr-1',
      issue: true,
      note: 'Finance verified sales return',
    });
    expect(approvedCn.status).toBe('Issued');

    mockRpc.mockResolvedValueOnce({
      data: { id: 'mov-1', movement_type: 'vendor_rtv', destination_owner: 'vendor', quantity: 1 },
      error: null,
    });

    const rtv = await returnStockToVendorInSupabase({
      returnRequestItemId: 'rri-1',
      qty: 1,
      reason: 'Vendor agreed to RMA',
    });
    expect(rtv.destination_owner).toBe('vendor');
  });

  it('calls reassign_procurement_item_vendor RPC and enforces migration 67 authoritative lifecycle invariants', async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ po_number: 'PO-1002' }], error: null });
    mockFrom.mockReturnValueOnce({
      select: vi.fn(() => ({
        order: vi.fn().mockResolvedValue({ data: [], error: null }),
      })),
    });

    await reassignProcurementItemVendorInSupabase({
      orderId: '11111111-1111-1111-1111-111111111111',
      subOrderId: 'SO-1',
      newVendorId: '22222222-2222-2222-2222-222222222222',
      note: 'Reassigned to Vendor C',
    });

    expect(mockRpc).toHaveBeenCalledWith('reassign_procurement_item_vendor', {
      p_order_id: '11111111-1111-1111-1111-111111111111',
      p_sub_order_id: 'SO-1',
      p_new_vendor_id: '22222222-2222-2222-2222-222222222222',
      p_note: 'Reassigned to Vendor C',
    });

    const m67 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000067_authoritative_order_po_lifecycle.sql'),
      'utf8',
    );
    expect(m67).toContain('trg_procurement_order_initial_pending');
    expect(m67).toContain('trg_procurement_item_auto_draft_po');
    expect(m67).toContain('raise_purchase_order_and_consume_stock');
    expect(m67).toContain('Do NOT alter procurement_order_items.item_status here');
    expect(m67).toContain("('shipped', 'partially delivered', 'delivered')");
    expect(m67).toContain('Keep procurement_order_items active');
    expect(m67).toContain('reassign_procurement_item_vendor');
  });
});
