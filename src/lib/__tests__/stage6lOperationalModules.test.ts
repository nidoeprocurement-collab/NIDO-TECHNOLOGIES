import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateRecurringBillTotals,
  computeBillDueDate,
  computeNextRecurringBillDate,
  processDueRecurringBillsNow,
  upsertOrganizationDepartment,
  upsertOrganizationLocation,
  upsertRecurringBillTemplate,
} from '@/lib/stage6lOperationalApi';
import { dispatchPlatformEmail } from '@/lib/emailDispatchApi';
import { supabase } from '@/lib/supabase';

describe('Stage 6L Recurring Bills Calculations & Persistence', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('computes intra-state CGST/SGST and interstate IGST totals accurately', () => {
    const items = [
      { description: 'Cloud Server', quantity: 2, unitPrice: 1000, discount: 100, gstRate: 18 },
    ];

    const intra = calculateRecurringBillTotals(items, 0, 50, false);
    expect(intra.subtotal).toBe(2000);
    expect(intra.totalDiscount).toBe(100);
    expect(intra.taxableAmount).toBe(1900);
    expect(intra.cgstAmount).toBe(171);
    expect(intra.sgstAmount).toBe(171);
    expect(intra.igstAmount).toBe(0);
    expect(intra.taxTotal).toBe(342);
    expect(intra.grandTotal).toBe(2292);

    const inter = calculateRecurringBillTotals(items, 0, 0, true);
    expect(inter.cgstAmount).toBe(0);
    expect(inter.sgstAmount).toBe(0);
    expect(inter.igstAmount).toBe(342);
    expect(inter.grandTotal).toBe(2242);
  });

  it('calculates next generation dates across all 5 frequencies and due dates', () => {
    expect(computeNextRecurringBillDate('2026-01-15', 'Weekly')).toBe('2026-01-22');
    expect(computeNextRecurringBillDate('2026-01-15', 'Monthly')).toBe('2026-02-15');
    expect(computeNextRecurringBillDate('2026-01-15', 'Quarterly')).toBe('2026-04-15');
    expect(computeNextRecurringBillDate('2026-01-15', 'Half-Yearly')).toBe('2026-07-15');
    expect(computeNextRecurringBillDate('2026-01-15', 'Yearly')).toBe('2027-01-15');
    expect(computeBillDueDate('2026-01-01', 30)).toBe('2026-01-31');
  });

  it('saves recurring bill templates with requires_approval=true and triggers idempotent RPC', async () => {
    const singleMock = vi.fn().mockResolvedValue({ data: { id: 'tpl-1' }, error: null });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const upsertMock = vi.fn((payload: Record<string, unknown>) => {
      expect(payload.requires_approval).toBe(true);
      expect(payload.grand_total).toBe(1180);
      return { select: selectMock };
    });
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ upsert: upsertMock }));
    const rpcMock = vi.fn().mockResolvedValue({ data: 2, error: null });
    (supabase as unknown as { rpc: unknown }).rpc = rpcMock;

    await upsertRecurringBillTemplate({
      template_name: 'Office Lease',
      vendor_name: 'ABC Infra',
      frequency: 'Monthly',
      start_date: '2026-11-01',
      next_generation_date: '2026-11-01',
      items: [{ description: 'Rent', quantity: 1, unitPrice: 1000, discount: 0, gstRate: 18 }],
    });

    const generated = await processDueRecurringBillsNow('2026-11-29');
    expect(generated).toBe(2);
    expect(rpcMock).toHaveBeenCalledWith('process_due_recurring_bills', {
      p_as_of: '2026-11-29',
      p_template_id: null,
    });
  });
});

describe('Stage 6L Locations & Departments Tenant Separation', () => {
  it('enforces separated nido_org vs client_org ownership boundaries', async () => {
    await expect(
      upsertOrganizationLocation({
        scope_type: 'nido_org',
        location_code: 'BLR',
        name: 'Bengaluru',
      }),
    ).rejects.toThrow('NIDO organization');

    await expect(
      upsertOrganizationLocation({
        scope_type: 'client_org',
        location_code: 'MUM',
        name: 'Mumbai',
      }),
    ).rejects.toThrow('client organization');

    await expect(
      upsertOrganizationDepartment({
        scope_type: 'client_org',
        department_code: 'IT',
        name: 'IT Ops',
      }),
    ).rejects.toThrow('client organization');
  });
});

describe('Stage 6L Email Dispatch Architecture', () => {
  it('returns truthful failure when Resend is unconfigured and only reports sent on providerId', async () => {
    const invokeMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: { sent: false, error: 'Email delivery provider is not configured.' },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { sent: true, providerId: 're_123456' },
        error: null,
      });
    (supabase as unknown as { functions: unknown }).functions = { invoke: invokeMock };

    const unconfigured = await dispatchPlatformEmail({
      category: 'invoice_bill_notification',
      to: ['finance@client.test'],
      subject: 'Invoice Ready',
      htmlBody: '<p>Invoice attached</p>',
    });
    expect(unconfigured.sent).toBe(false);
    expect(unconfigured.error).toContain('not configured');

    const sent = await dispatchPlatformEmail({
      category: 'scheduled_report_delivery',
      to: ['ops@nido.test'],
      subject: 'Monthly Report',
      htmlBody: '<p>Report</p>',
    });
    expect(sent).toEqual({ sent: true, providerId: 're_123456' });
  });
});
