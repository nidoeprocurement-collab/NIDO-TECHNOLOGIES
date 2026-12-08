import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const poRows = new Map<string, any>();
  const orderItemsById = new Map<string, { id: string; order_id: string; stock_reservation_id: string | null }>();
  const reservations: Array<{
    id: string;
    order_id: string;
    vendor_id: string;
    vendor_product_id: string;
    master_catalogue_item_id: string;
    quantity: number;
    status: 'active' | 'ordered' | 'released' | 'consumed';
  }> = [];
  const reservedStockByVendorProduct = new Map<string, number>();
  let failNextSave = false;
  const rpcCalls: Array<{ fn: string; args: any }> = [];

  return {
    poRows,
    orderItemsById,
    reservations,
    reservedStockByVendorProduct,
    rpcCalls,
    setFailNextSave: (val: boolean) => {
      failNextSave = val;
    },
    getFailNextSave: () => failNextSave,
    reset: () => {
      poRows.clear();
      orderItemsById.clear();
      reservations.length = 0;
      reservedStockByVendorProduct.clear();
      rpcCalls.length = 0;
      failNextSave = false;
    },
  };
});

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { user: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } } },
      })),
    },
    from: vi.fn((table: string) => {
      if (table === 'purchase_orders') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn((_col: string, value: string) => ({
              maybeSingle: vi.fn(async () => ({
                data: mocks.poRows.get(value) ?? null,
                error: null,
              })),
            })),
            order: vi.fn(async () => ({
              data: Array.from(mocks.poRows.values()),
              error: null,
            })),
          })),
        };
      }
      if (table === 'procurement_orders') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({
                data: {
                  id: '11111111-1111-4111-8111-111111111111',
                  client_id: '22222222-2222-4222-8222-222222222222',
                },
                error: null,
              })),
            })),
          })),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }),
    rpc: vi.fn(async (fn: string, args: any) => {
      mocks.rpcCalls.push({ fn, args });
      if (mocks.getFailNextSave()) {
        return { data: null, error: { message: 'Simulated network failure' } };
      }

      if (fn === 'upsert_purchase_order_atomic') {
        const poNumber = args.p_po.po_number;
        const existing = mocks.poRows.get(poNumber) || {};
        mocks.poRows.set(poNumber, {
          ...existing,
          id: existing.id || 'po-uuid-1',
          po_number: poNumber,
          order_id: existing.order_id ?? '11111111-1111-4111-8111-111111111111',
          order_number: args.p_po.order_number,
          vendor_id: args.p_po.vendor_id,
          vendor_name: args.p_po.vendor_name,
          subtotal: args.p_po.subtotal,
          sgst_pct: args.p_po.sgst_pct,
          cgst_pct: args.p_po.cgst_pct,
          sgst_amt: args.p_po.sgst_amt,
          cgst_amt: args.p_po.cgst_amt,
          grand_total: args.p_po.grand_total,
          qty: args.p_po.qty,
          status: args.p_po.status,
          stock_consumed: existing.stock_consumed ?? false,
          cancel_reason: args.p_po.cancel_reason,
          created_on: args.p_po.created_on || '2026-12-08',
          created_on_display: args.p_po.created_on_display || 'Dec 8, 2026',
          payment_terms: args.p_po.payment_terms || 'Net 30',
          purchase_order_items: (args.p_items || []).map((it: any) => {
            const prev = (existing.purchase_order_items || []).find(
              (p: any) => p.sub_order_id === it.sub_order_id,
            );
            return { ...prev, ...it };
          }),
          purchase_order_status_history: existing.purchase_order_status_history || [],
          purchase_order_documents: existing.purchase_order_documents || [],
        });
        return { data: 'po-uuid-1', error: null };
      }

      if (fn === 'cancel_purchase_order_and_release') {
        const existing = mocks.poRows.get(args.p_po_number);
        if (!existing) {
          return { data: null, error: { message: 'Purchase Order not found' } };
        }
        const snapshotItems = (existing.purchase_order_items || []).map((it: any) => ({ ...it }));
        let nextItems = snapshotItems;

        if (Array.isArray(args.p_items) && args.p_items.length > 0) {
          const seenSubIds = new Set<string>();
          for (const incoming of args.p_items) {
            if (!incoming.sub_order_id) {
              return { data: null, error: { message: 'Every item in p_items must include a non-empty sub_order_id' } };
            }
            if (seenSubIds.has(incoming.sub_order_id)) {
              return { data: null, error: { message: 'Duplicate sub_order_id entries are not allowed in p_items' } };
            }
            seenSubIds.add(incoming.sub_order_id);
            if (!snapshotItems.some((it: any) => it.sub_order_id === incoming.sub_order_id)) {
              return {
                data: null,
                error: { message: `One or more supplied items do not belong to Purchase Order ${args.p_po_number}` },
              };
            }
          }
          nextItems = snapshotItems.map((it: any) => {
            const incoming = args.p_items.find((p: any) => p.sub_order_id === it.sub_order_id);
            return incoming
              ? {
                  ...it,
                  item_status: incoming.item_status || it.item_status,
                  cancel_reason: incoming.cancel_reason || it.cancel_reason,
                  cancel_source: incoming.cancel_source || it.cancel_source,
                }
              : it;
          });
          const remainingActive = nextItems.filter(
            (it: any) => String(it.item_status || '').toLowerCase() !== 'cancelled',
          );
          if (remainingActive.length > 0) {
            return {
              data: null,
              error: { message: `Cannot cancel Purchase Order ${args.p_po_number} while ${remainingActive.length} active line item(s) remain` },
            };
          }
        } else {
          nextItems = snapshotItems.map((it: any) => ({
            ...it,
            item_status: 'Cancelled',
            cancel_reason: it.cancel_reason || args.p_cancel_reason,
            cancel_source: it.cancel_source || 'vendor-po',
          }));
        }

        // Scoped reservation release (linked stock_reservation_id first, unambiguous legacy fallback second)
        const isConsumed = Boolean(existing.stock_consumed ?? false);
        if (!isConsumed && existing.order_id) {
          const targetIds = new Set<string>();
          const legacyMasterIds = new Set<string>();

          for (const it of nextItems) {
            if (it.order_item_id) {
              const ordItem = mocks.orderItemsById.get(it.order_item_id);
              if (ordItem && ordItem.order_id !== existing.order_id) {
                return {
                  data: null,
                  error: { message: `Mismatched order item or stock reservation relationship for Purchase Order ${args.p_po_number}` },
                };
              }
              if (ordItem?.stock_reservation_id) {
                const res = mocks.reservations.find((r) => r.id === ordItem.stock_reservation_id);
                if (
                  !res ||
                  res.order_id !== existing.order_id ||
                  res.vendor_id !== existing.vendor_id ||
                  (it.master_catalogue_item_id && res.master_catalogue_item_id !== it.master_catalogue_item_id)
                ) {
                  return {
                    data: null,
                    error: { message: `Mismatched order item or stock reservation relationship for Purchase Order ${args.p_po_number}` },
                  };
                }
                const sharedOutsidePo = Array.from(mocks.orderItemsById.values()).some(
                  (other) =>
                    other.stock_reservation_id === ordItem.stock_reservation_id &&
                    other.id !== ordItem.id &&
                    !nextItems.some((ni: any) => ni.order_item_id === other.id),
                );
                if (sharedOutsidePo) {
                  return {
                    data: null,
                    error: { message: `Shared stock reservation ${ordItem.stock_reservation_id} cannot be released by cancelling Purchase Order ${args.p_po_number}` },
                  };
                }
                targetIds.add(ordItem.stock_reservation_id);
                continue;
              }
            }
            if (it.master_catalogue_item_id) {
              legacyMasterIds.add(it.master_catalogue_item_id);
            }
          }

          if (legacyMasterIds.size > 0) {
            for (const masterId of legacyMasterIds) {
              const siblingActive = Array.from(mocks.poRows.values()).some((sibPo: any) =>
                sibPo.id !== existing.id &&
                sibPo.order_id === existing.order_id &&
                sibPo.vendor_id === existing.vendor_id &&
                sibPo.status !== 'Cancelled' &&
                (sibPo.purchase_order_items || []).some(
                  (sibIt: any) =>
                    sibIt.master_catalogue_item_id === masterId &&
                    String(sibIt.item_status || '').toLowerCase() !== 'cancelled',
                ),
              );
              const hasActiveRes = mocks.reservations.some(
                (r) =>
                  r.order_id === existing.order_id &&
                  r.vendor_id === existing.vendor_id &&
                  r.master_catalogue_item_id === masterId &&
                  (r.status === 'active' || r.status === 'ordered'),
              );
              if (siblingActive && hasActiveRes) {
                return {
                  data: null,
                  error: { message: `Ambiguous legacy stock reservation ownership for Purchase Order ${args.p_po_number}; stock_reservation_id required` },
                };
              }
            }

            const ownedElsewhere = new Set<string>();
            for (const ord of mocks.orderItemsById.values()) {
              if (ord.stock_reservation_id) {
                const onThisPo = nextItems.some((it: any) => it.order_item_id === ord.id);
                if (!onThisPo) ownedElsewhere.add(ord.stock_reservation_id);
              }
            }

            const conflictingMatch = mocks.reservations.find(
              (res) =>
                res.order_id === existing.order_id &&
                res.vendor_id === existing.vendor_id &&
                legacyMasterIds.has(res.master_catalogue_item_id) &&
                (res.status === 'active' || res.status === 'ordered') &&
                ownedElsewhere.has(res.id),
            );
            if (conflictingMatch) {
              return {
                data: null,
                error: {
                  message: `Legacy stock reservation candidate for Purchase Order ${args.p_po_number} is referenced by another order or PO item`,
                },
              };
            }

            const candidates = mocks.reservations.filter(
              (res) =>
                res.order_id === existing.order_id &&
                res.vendor_id === existing.vendor_id &&
                legacyMasterIds.has(res.master_catalogue_item_id) &&
                (res.status === 'active' || res.status === 'ordered') &&
                !ownedElsewhere.has(res.id),
            );
            for (const masterId of legacyMasterIds) {
              const forMaster = candidates.filter((c) => c.master_catalogue_item_id === masterId);
              if (forMaster.length > 1) {
                return {
                  data: null,
                  error: {
                    message: `Multiple candidate stock reservations found for legacy allocation on Purchase Order ${args.p_po_number}; stock_reservation_id required`,
                  },
                };
              }
            }

            for (const res of candidates) {
              targetIds.add(res.id);
            }
          }

          const releasedByVendorProduct = new Map<string, number>();
          for (const res of mocks.reservations) {
            if (targetIds.has(res.id) && (res.status === 'active' || res.status === 'ordered')) {
              res.status = 'released';
              releasedByVendorProduct.set(
                res.vendor_product_id,
                (releasedByVendorProduct.get(res.vendor_product_id) || 0) + res.quantity,
              );
            }
          }
          for (const [vpId, qty] of releasedByVendorProduct.entries()) {
            const cur = mocks.reservedStockByVendorProduct.get(vpId) || 0;
            mocks.reservedStockByVendorProduct.set(vpId, Math.max(0, cur - qty));
          }
        }

        existing.purchase_order_items = nextItems;
        existing.status = 'Cancelled';
        existing.cancel_reason = args.p_cancel_reason || existing.cancel_reason;
        existing.qty = 0;
        existing.subtotal = 0;
        existing.sgst_amt = 0;
        existing.cgst_amt = 0;
        existing.grand_total = 0;
        return { data: existing, error: null };
      }

      return { data: null, error: null };
    }),
  },
}));

vi.mock('@/lib/catalogStore', () => ({
  getCatalogProducts: () => [],
}));

vi.mock('@/lib/businessNotifications', () => ({
  notifyBusinessEvent: vi.fn(async () => undefined),
}));

import {
  cancelPOInSupabase,
  loadPurchaseOrderByNumberFromSupabase,
  loadPurchaseOrdersFromSupabase,
} from '@/lib/purchaseOrdersApi';
import {
  getAllPOs,
  getPOAggregateAfterLineCancellation,
  getPOByNumber,
  resetAuthoritativePOsCache,
  updatePOAndPersist,
} from '@/lib/purchaseOrderStore';

function seedMultiItemPO(overrides: Partial<any> = {}) {
  mocks.poRows.set('PO-2026-100', {
    id: 'po-uuid-1',
    po_number: 'PO-2026-100',
    order_id: '11111111-1111-4111-8111-111111111111',
    order_number: 'ORD-2026-100',
    vendor_id: '33333333-3333-4333-8333-333333333333',
    vendor_name: 'TechHub Distributors',
    subtotal: 3000,
    sgst_pct: 6,
    cgst_pct: 6,
    sgst_amt: 180,
    cgst_amt: 180,
    grand_total: 3360,
    qty: 3,
    status: 'Draft',
    stock_consumed: false,
    created_on: '2026-12-08',
    created_on_display: 'Dec 8, 2026',
    payment_terms: 'Net 30',
    purchase_order_items: [
      {
        sub_order_id: 'SUB-1',
        order_item_id: 'OI-1',
        master_catalogue_item_id: 'MCI-1',
        item_name: 'Laptop A',
        product_code: 'PROD-1',
        qty: 1,
        unit_price: 1000,
        line_subtotal: 1000,
        gst_pct: 12,
        item_status: 'Pending',
      },
      {
        sub_order_id: 'SUB-2',
        order_item_id: 'OI-2',
        master_catalogue_item_id: 'MCI-2',
        item_name: 'Monitor B',
        product_code: 'PROD-2',
        qty: 2,
        unit_price: 1000,
        line_subtotal: 2000,
        gst_pct: 12,
        item_status: 'Pending',
      },
    ],
    purchase_order_status_history: [],
    purchase_order_documents: [],
    ...overrides,
  });
}

describe('Purchase Order & Item Synchronization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reset();
    resetAuthoritativePOsCache();
    localStorage.clear();
  });

  it('partial cancellation preserves non-18% GST followed by full atomic PO cancellation', async () => {
    seedMultiItemPO({ status: 'Confirmed', stock_consumed: true });
    const initial = await loadPurchaseOrderByNumberFromSupabase('PO-2026-100');

    const partialLines = initial!.items.map((li) =>
      li.subOrderId === 'SUB-1'
        ? { ...li, status: 'Cancelled', cancelReason: 'Out of stock', cancelSource: 'vendor-po' as const }
        : li,
    );

    const partial = await updatePOAndPersist(
      'PO-2026-100',
      getPOAggregateAfterLineCancellation(partialLines),
    );

    expect(partial.status).toBe('Confirmed');
    expect(partial.subtotal).toBe(2000);
    expect(partial.sgstAmt).toBe(120);
    expect(partial.cgstAmt).toBe(120);
    expect(partial.grandTotal).toBe(2240);

    const finalLines = partial.items.map((li) =>
      li.subOrderId === 'SUB-2'
        ? { ...li, status: 'Cancelled', cancelReason: 'Discontinued', cancelSource: 'vendor-po' as const }
        : li,
    );
    const full = await updatePOAndPersist('PO-2026-100', {
      ...getPOAggregateAfterLineCancellation(finalLines),
      status: 'Cancelled',
      cancelReason: 'Discontinued',
    });

    expect(full.status).toBe('Cancelled');
    expect(full.subtotal).toBe(0);
    expect(full.grandTotal).toBe(0);
    expect(full.items[0].cancelReason).toBe('Out of stock');
    expect(full.items[1].cancelReason).toBe('Discontinued');
    expect(mocks.rpcCalls.filter((c) => c.fn === 'cancel_purchase_order_and_release')).toHaveLength(1);
  });

  it('releases ONLY the cancelled PO reservation via stock_reservation_id when sibling PO shares order/vendor/product', async () => {
    mocks.orderItemsById.set('OI-A', {
      id: 'OI-A',
      order_id: '11111111-1111-4111-8111-111111111111',
      stock_reservation_id: 'RES-A',
    });
    mocks.orderItemsById.set('OI-B', {
      id: 'OI-B',
      order_id: '11111111-1111-4111-8111-111111111111',
      stock_reservation_id: 'RES-B',
    });
    mocks.reservedStockByVendorProduct.set('VP-SHARED', 7);
    mocks.reservations.push(
      {
        id: 'RES-A',
        order_id: '11111111-1111-4111-8111-111111111111',
        vendor_id: '33333333-3333-4333-8333-333333333333',
        vendor_product_id: 'VP-SHARED',
        master_catalogue_item_id: 'MCI-SHARED',
        quantity: 3,
        status: 'ordered',
      },
      {
        id: 'RES-B',
        order_id: '11111111-1111-4111-8111-111111111111',
        vendor_id: '33333333-3333-4333-8333-333333333333',
        vendor_product_id: 'VP-SHARED',
        master_catalogue_item_id: 'MCI-SHARED',
        quantity: 4,
        status: 'ordered',
      },
    );

    seedMultiItemPO({
      id: 'po-uuid-A',
      po_number: 'PO-2026-100',
      purchase_order_items: [
        {
          sub_order_id: 'SUB-A',
          order_item_id: 'OI-A',
          master_catalogue_item_id: 'MCI-SHARED',
          item_name: 'Shared Monitor',
          product_code: 'PROD-S',
          qty: 3,
          unit_price: 1000,
          line_subtotal: 3000,
          gst_pct: 18,
          item_status: 'Pending',
        },
      ],
    });
    mocks.poRows.set('PO-2026-101', {
      id: 'po-uuid-B',
      po_number: 'PO-2026-101',
      order_id: '11111111-1111-4111-8111-111111111111',
      order_number: 'ORD-2026-100',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_name: 'TechHub Distributors',
      status: 'Draft',
      stock_consumed: false,
      created_on: '2026-12-08',
      created_on_display: 'Dec 8, 2026',
      payment_terms: 'Net 30',
      purchase_order_items: [
        {
          sub_order_id: 'SUB-B',
          order_item_id: 'OI-B',
          master_catalogue_item_id: 'MCI-SHARED',
          item_name: 'Shared Monitor',
          product_code: 'PROD-S',
          qty: 4,
          unit_price: 1000,
          line_subtotal: 4000,
          gst_pct: 18,
          item_status: 'Pending',
        },
      ],
      purchase_order_status_history: [],
      purchase_order_documents: [],
    });

    await cancelPOInSupabase('PO-2026-100', 'Cancel PO A only');

    expect(mocks.reservations.find((r) => r.id === 'RES-A')?.status).toBe('released');
    expect(mocks.reservations.find((r) => r.id === 'RES-B')?.status).toBe('ordered');
    expect(mocks.reservedStockByVendorProduct.get('VP-SHARED')).toBe(4);
  });

  it('legacy NULL stock_reservation_id with unambiguous ownership releases cleanly', async () => {
    seedMultiItemPO({ status: 'Draft', stock_consumed: false });
    mocks.reservedStockByVendorProduct.set('VP-1', 5);
    mocks.reservations.push({
      id: 'RES-LEGACY-1',
      order_id: '11111111-1111-4111-8111-111111111111',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_product_id: 'VP-1',
      master_catalogue_item_id: 'MCI-1',
      quantity: 2,
      status: 'ordered',
    });

    await cancelPOInSupabase('PO-2026-100', 'Legacy unambiguous');
    expect(mocks.reservations[0].status).toBe('released');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(3);

    // Retrying cancellation must not release again
    await cancelPOInSupabase('PO-2026-100', 'Retry');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(3);
  });

  it('fails safely when two unlinked active candidate reservations match the same legacy allocation', async () => {
    seedMultiItemPO({ status: 'Draft', stock_consumed: false });
    mocks.reservedStockByVendorProduct.set('VP-1', 6);
    mocks.reservations.push(
      {
        id: 'RES-LEGACY-A',
        order_id: '11111111-1111-4111-8111-111111111111',
        vendor_id: '33333333-3333-4333-8333-333333333333',
        vendor_product_id: 'VP-1',
        master_catalogue_item_id: 'MCI-1',
        quantity: 1,
        status: 'ordered',
      },
      {
        id: 'RES-LEGACY-B',
        order_id: '11111111-1111-4111-8111-111111111111',
        vendor_id: '33333333-3333-4333-8333-333333333333',
        vendor_product_id: 'VP-1',
        master_catalogue_item_id: 'MCI-1',
        quantity: 2,
        status: 'active',
      },
    );

    await expect(
      cancelPOInSupabase('PO-2026-100', 'Multiple legacy candidates'),
    ).rejects.toThrow('Multiple candidate stock reservations found');

    expect(mocks.reservations[0].status).toBe('ordered');
    expect(mocks.reservations[1].status).toBe('active');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(6);
  });

  it('fails safely when legacy fallback candidate reservation is referenced by a different order', async () => {
    seedMultiItemPO({ status: 'Draft', stock_consumed: false });
    mocks.reservedStockByVendorProduct.set('VP-1', 6);
    mocks.reservations.push({
      id: 'RES-CROSS-ORDER',
      order_id: '11111111-1111-4111-8111-111111111111',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_product_id: 'VP-1',
      master_catalogue_item_id: 'MCI-1',
      quantity: 2,
      status: 'ordered',
    });
    // Belongs to a DIFFERENT order_id!
    mocks.orderItemsById.set('OI-OTHER-ORDER', {
      id: 'OI-OTHER-ORDER',
      order_id: '99999999-9999-4999-8999-999999999999',
      stock_reservation_id: 'RES-CROSS-ORDER',
    });

    await expect(
      cancelPOInSupabase('PO-2026-100', 'Cross-order reservation'),
    ).rejects.toThrow('referenced by another order or PO item');

    expect(mocks.reservations[0].status).toBe('ordered');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(6);
  });

  it('legacy NULL stock_reservation_id fails safely when sibling non-cancelled PO shares item', async () => {
    seedMultiItemPO({ id: 'po-uuid-1', po_number: 'PO-2026-100', status: 'Draft', stock_consumed: false });
    mocks.poRows.set('PO-2026-101', {
      id: 'po-uuid-2',
      po_number: 'PO-2026-101',
      order_id: '11111111-1111-4111-8111-111111111111',
      order_number: 'ORD-2026-100',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_name: 'TechHub Distributors',
      status: 'Draft',
      stock_consumed: false,
      created_on: '2026-12-08',
      created_on_display: 'Dec 8, 2026',
      payment_terms: 'Net 30',
      purchase_order_items: [
        {
          sub_order_id: 'SUB-99',
          master_catalogue_item_id: 'MCI-1',
          item_name: 'Laptop A',
          product_code: 'PROD-1',
          qty: 1,
          unit_price: 1000,
          line_subtotal: 1000,
          gst_pct: 12,
          item_status: 'Pending',
        },
      ],
      purchase_order_status_history: [],
      purchase_order_documents: [],
    });
    mocks.reservedStockByVendorProduct.set('VP-1', 5);
    mocks.reservations.push({
      id: 'RES-AMBIG',
      order_id: '11111111-1111-4111-8111-111111111111',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_product_id: 'VP-1',
      master_catalogue_item_id: 'MCI-1',
      quantity: 2,
      status: 'ordered',
    });

    await expect(
      cancelPOInSupabase('PO-2026-100', 'Ambiguous legacy'),
    ).rejects.toThrow('Ambiguous legacy stock reservation ownership');

    expect(mocks.reservations[0].status).toBe('ordered');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(5);
  });

  it('rejects duplicate sub_order_id entries in p_items and rolls back completely', async () => {
    seedMultiItemPO({ status: 'Confirmed', stock_consumed: true });
    await loadPurchaseOrderByNumberFromSupabase('PO-2026-100');

    await expect(
      updatePOAndPersist('PO-2026-100', {
        status: 'Cancelled',
        cancelReason: 'Duplicate line',
        items: [
          {
            subOrderId: 'SUB-1',
            item: 'Laptop A',
            sku: '',
            productCode: 'PROD-1',
            category: '',
            hsnCode: '',
            specs: [],
            referenceNumber: '',
            qty: 1,
            unitPrice: 1000,
            lineSubtotal: 1000,
            status: 'Cancelled',
          },
          {
            subOrderId: 'SUB-1',
            item: 'Laptop A',
            sku: '',
            productCode: 'PROD-1',
            category: '',
            hsnCode: '',
            specs: [],
            referenceNumber: '',
            qty: 1,
            unitPrice: 1000,
            lineSubtotal: 1000,
            status: 'Cancelled',
          },
        ],
      }),
    ).rejects.toThrow('Duplicate sub_order_id entries');

    resetAuthoritativePOsCache();
    const reopened = await loadPurchaseOrderByNumberFromSupabase('PO-2026-100');
    expect(reopened?.status).toBe('Confirmed');
    expect(reopened?.items.every((li) => li.status === 'Pending')).toBe(true);
  });

  it('treats NULL stock_consumed safely as false and releases active reservations once', async () => {
    seedMultiItemPO({ status: 'Draft', stock_consumed: null });
    mocks.reservedStockByVendorProduct.set('VP-1', 4);
    mocks.reservations.push({
      id: 'res-null',
      order_id: '11111111-1111-4111-8111-111111111111',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_product_id: 'VP-1',
      master_catalogue_item_id: 'MCI-1',
      quantity: 1,
      status: 'active',
    });

    await cancelPOInSupabase('PO-2026-100', 'Null stock_consumed');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(3);
  });

  it('rejects mismatched linked reservation relationship and rolls back PO, reservation, and stock', async () => {
    mocks.orderItemsById.set('OI-MISMATCH', {
      id: 'OI-MISMATCH',
      order_id: '11111111-1111-4111-8111-111111111111',
      stock_reservation_id: 'RES-WRONG-VENDOR',
    });
    mocks.reservedStockByVendorProduct.set('VP-OTHER', 9);
    mocks.reservations.push({
      id: 'RES-WRONG-VENDOR',
      order_id: '11111111-1111-4111-8111-111111111111',
      vendor_id: '99999999-9999-4999-8999-999999999999', // different vendor!
      vendor_product_id: 'VP-OTHER',
      master_catalogue_item_id: 'MCI-1',
      quantity: 2,
      status: 'ordered',
    });
    seedMultiItemPO({
      id: 'po-uuid-mismatch',
      po_number: 'PO-2026-100',
      status: 'Draft',
      stock_consumed: false,
      purchase_order_items: [
        {
          sub_order_id: 'SUB-1',
          order_item_id: 'OI-MISMATCH',
          master_catalogue_item_id: 'MCI-1',
          item_name: 'Laptop A',
          product_code: 'PROD-1',
          qty: 2,
          unit_price: 1000,
          line_subtotal: 2000,
          gst_pct: 12,
          item_status: 'Pending',
        },
      ],
    });
    await loadPurchaseOrderByNumberFromSupabase('PO-2026-100');

    await expect(
      updatePOAndPersist('PO-2026-100', {
        status: 'Cancelled',
        cancelReason: 'Mismatched reservation',
        items: [
          {
            subOrderId: 'SUB-1',
            item: 'Laptop A',
            sku: '',
            productCode: 'PROD-1',
            category: '',
            hsnCode: '',
            specs: [],
            referenceNumber: '',
            qty: 2,
            unitPrice: 1000,
            lineSubtotal: 2000,
            status: 'Cancelled',
          },
        ],
      }),
    ).rejects.toThrow('Mismatched order item or stock reservation relationship');

    expect(mocks.reservations[0].status).toBe('ordered');
    expect(mocks.reservedStockByVendorProduct.get('VP-OTHER')).toBe(9);
    resetAuthoritativePOsCache();
    const reopened = await loadPurchaseOrderByNumberFromSupabase('PO-2026-100');
    expect(reopened?.status).toBe('Draft');
    expect(reopened?.items[0].status).toBe('Pending');
  });

  it('rejects cancelling when two procurement_order_items share the same stock_reservation_id across POs', async () => {
    mocks.orderItemsById.set('OI-1', {
      id: 'OI-1',
      order_id: '11111111-1111-4111-8111-111111111111',
      stock_reservation_id: 'RES-SHARED',
    });
    mocks.orderItemsById.set('OI-2', {
      id: 'OI-2',
      order_id: '11111111-1111-4111-8111-111111111111',
      stock_reservation_id: 'RES-SHARED',
    });
    mocks.reservedStockByVendorProduct.set('VP-1', 6);
    mocks.reservations.push({
      id: 'RES-SHARED',
      order_id: '11111111-1111-4111-8111-111111111111',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_product_id: 'VP-1',
      master_catalogue_item_id: 'MCI-1',
      quantity: 3,
      status: 'ordered',
    });
    seedMultiItemPO({
      id: 'po-uuid-1',
      po_number: 'PO-2026-100',
      status: 'Draft',
      stock_consumed: false,
      purchase_order_items: [
        {
          sub_order_id: 'SUB-1',
          order_item_id: 'OI-1',
          master_catalogue_item_id: 'MCI-1',
          item_name: 'Laptop A',
          product_code: 'PROD-1',
          qty: 1,
          unit_price: 1000,
          line_subtotal: 1000,
          gst_pct: 12,
          item_status: 'Pending',
        },
      ],
    });
    mocks.poRows.set('PO-2026-101', {
      id: 'po-uuid-2',
      po_number: 'PO-2026-101',
      order_id: '11111111-1111-4111-8111-111111111111',
      order_number: 'ORD-2026-100',
      vendor_id: '33333333-3333-4333-8333-333333333333',
      vendor_name: 'TechHub Distributors',
      status: 'Draft',
      stock_consumed: false,
      created_on: '2026-12-08',
      created_on_display: 'Dec 8, 2026',
      payment_terms: 'Net 30',
      purchase_order_items: [
        {
          sub_order_id: 'SUB-2',
          order_item_id: 'OI-2',
          master_catalogue_item_id: 'MCI-1',
          item_name: 'Laptop A',
          product_code: 'PROD-1',
          qty: 2,
          unit_price: 1000,
          line_subtotal: 2000,
          gst_pct: 12,
          item_status: 'Pending',
        },
      ],
      purchase_order_status_history: [],
      purchase_order_documents: [],
    });

    await expect(
      cancelPOInSupabase('PO-2026-100', 'Shared reservation'),
    ).rejects.toThrow('Shared stock reservation');

    expect(mocks.reservations[0].status).toBe('ordered');
    expect(mocks.reservedStockByVendorProduct.get('VP-1')).toBe(6);
    resetAuthoritativePOsCache();
    expect((await loadPurchaseOrderByNumberFromSupabase('PO-2026-100'))?.status).toBe('Draft');
    expect((await loadPurchaseOrderByNumberFromSupabase('PO-2026-101'))?.status).toBe('Draft');
  });

  it('rolls back authoritative cache and rejects when database cancellation fails', async () => {
    seedMultiItemPO({ status: 'Confirmed', stock_consumed: true });
    const initial = await loadPurchaseOrderByNumberFromSupabase('PO-2026-100');
    mocks.setFailNextSave(true);

    const cancelledLines = initial!.items.map((li) => ({
      ...li,
      status: 'Cancelled',
      cancelReason: 'DB outage',
      cancelSource: 'vendor-po' as const,
    }));

    await expect(
      updatePOAndPersist('PO-2026-100', {
        ...getPOAggregateAfterLineCancellation(cancelledLines),
        status: 'Cancelled',
        cancelReason: 'DB outage',
      }),
    ).rejects.toThrow('Simulated network failure');

    const cached = getPOByNumber('PO-2026-100');
    expect(cached?.status).toBe('Confirmed');
    expect(cached?.items.every((li) => li.status === 'Pending')).toBe(true);
    expect(getAllPOs()).toHaveLength(1);
    const list = await loadPurchaseOrdersFromSupabase();
    expect(list[0].status).toBe('Confirmed');
    expect(getPOByNumber('PO-DOES-NOT-EXIST')).toBeUndefined();
  });
});
