import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bizNotif from '@/lib/businessNotifications';
import {
  loadFinancialReconciliationSummaryFromSupabase,
  recordFinancialPaymentInSupabase,
  verifyVendorBillThreeWayMatchInSupabase,
} from '@/lib/financeApi';
import { updateOrderApprovalMetaInSupabase } from '@/lib/ordersApi';
import { supabase } from '@/lib/supabase';

describe('Stage 6P Three-Way Matching & Financial Reconciliation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('verifies 3-way match results and flags quantity/price mismatches without auto-approval', async () => {
    const rpcMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          matched: true,
          status: 'matched',
          discrepancies: [],
          checked_at: '2026-11-29T12:00:00Z',
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          matched: false,
          status: 'mismatch',
          discrepancies: [
            { type: 'qty_exceeds_accepted_grn', item: 'Router', billed_total: 10, accepted_qty: 6 },
            { type: 'unit_price_variance', item: 'Router', bill_price: 5500, po_price: 5000 },
          ],
          checked_at: '2026-11-29T12:01:00Z',
        },
        error: null,
      });
    (supabase as unknown as { rpc: unknown }).rpc = rpcMock;

    const matched = await verifyVendorBillThreeWayMatchInSupabase('bill-1');
    expect(matched.matched).toBe(true);
    expect(matched.discrepancies).toHaveLength(0);

    const mismatch = await verifyVendorBillThreeWayMatchInSupabase('bill-2');
    expect(mismatch.matched).toBe(false);
    expect(mismatch.status).toBe('mismatch');
    expect(mismatch.discrepancies).toHaveLength(2);
  });

  it('rejects paying an unapproved vendor bill and loads authoritative reconciliation summary', async () => {
    const rpcMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'Cannot pay vendor bill in Pending Approval status; approval required first' },
      })
      .mockResolvedValueOnce({
        data: {
          total_po_value: 500000,
          goods_received_value: 350000,
          vendor_bill_gross_value: 300000,
          vendor_bill_tds_withholding: 6000,
          vendor_bill_net_payable: 294000,
          vendor_outstanding_balance: 144000,
          vendor_payments_made: 150000,
          client_invoice_value: 420000,
          client_payments_received: 200000,
          client_outstanding_balance: 220000,
          partially_received_orders: 2,
          unbilled_accepted_grns: 1,
          bills_awaiting_approval: 3,
          payment_allocation_discrepancies: 0,
          generated_at: '2026-11-29T12:05:00Z',
        },
        error: null,
      });
    (supabase as unknown as { rpc: unknown }).rpc = rpcMock;

    await expect(
      recordFinancialPaymentInSupabase({
        ledgerType: 'payable',
        paymentMethod: 'NEFT',
        amount: 50000,
        partyName: 'Vendor Alpha',
        billId: '11111111-1111-4111-8111-111111111111',
        idempotencyKey: 'pay-unapproved-1',
      }),
    ).rejects.toThrow('approval required first');

    const summary = await loadFinancialReconciliationSummaryFromSupabase();
    expect(summary.vendor_bill_net_payable).toBe(294000);
    expect(summary.payment_allocation_discrepancies).toBe(0);
    expect(summary.unbilled_accepted_grns).toBe(1);
  });

  it('dispatches procurement approval notification after approval metadata update succeeds', async () => {
    const notifySpy = vi.spyOn(bizNotif, 'notifyBusinessEvent').mockResolvedValue(null);
    const eqMock = vi.fn().mockResolvedValue({ error: null });
    const updateMock = vi.fn(() => ({ eq: eqMock }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ update: updateMock }));

    await updateOrderApprovalMetaInSupabase('ORD-2026-009', 'Approved', false);
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'procurement_notification',
        documentNumber: 'ORD-2026-009',
        dedupeKey: 'ord-approval-ORD-2026-009-Approved',
      }),
    );
  });
});
