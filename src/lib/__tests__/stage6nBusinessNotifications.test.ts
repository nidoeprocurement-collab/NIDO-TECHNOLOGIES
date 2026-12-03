import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyBusinessEvent } from '@/lib/businessNotifications';
import * as emailDispatch from '@/lib/emailDispatchApi';
import { saveVendorBillInSupabase } from '@/lib/financeApi';
import { supabase } from '@/lib/supabase';

describe('Stage 6N Post-Commit Business Event Notifications', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches post-commit notification with dedupeKey and never throws on failure', async () => {
    (supabase as unknown as { auth: unknown }).auth = {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: '11111111-1111-4111-8111-111111111111', email: 'fin@nido.test' } },
      }),
    };

    const notifySpy = vi.spyOn(emailDispatch, 'notifyAndMaybeEmail').mockResolvedValue({
      inAppCreated: true,
      emailAttempted: true,
      emailSent: false,
      emailError: 'Provider rejected',
    });

    const res = await notifyBusinessEvent({
      category: 'bill_notification',
      module: 'Bills',
      title: 'Vendor Bill Pending Approval',
      summary: 'BILL-1005 created.',
      documentNumber: 'BILL-1005',
      amountText: '₹12,000.00',
      includeFinancialDetails: true,
      dedupeKey: 'bill-BILL-1005-Pending Approval',
    });

    expect(res?.inAppCreated).toBe(true);
    expect(res?.emailSent).toBe(false);
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: '11111111-1111-4111-8111-111111111111',
        recipientEmail: 'fin@nido.test',
        dedupeKey: 'bill-BILL-1005-Pending Approval',
      }),
    );

    notifySpy.mockRejectedValueOnce(new Error('Network down'));
    await expect(
      notifyBusinessEvent({
        category: 'purchase_order_notification',
        module: 'Purchase Orders',
        title: 'PO Raised',
        summary: 'PO-1009 raised',
        dedupeKey: 'po-1009',
      }),
    ).resolves.toBeNull();
  });

  it('does not send notification when primary vendor bill save fails', async () => {
    const notifySpy = vi.spyOn(emailDispatch, 'notifyAndMaybeEmail');
    const singleMock = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'DB error' },
    });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const upsertMock = vi.fn(() => ({ select: selectMock }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ upsert: upsertMock }));

    await expect(
      saveVendorBillInSupabase({
        bill_number: 'BILL-ERR-1',
        vendor_name: 'Vendor X',
        bill_date: '2026-11-29',
        status: 'Draft',
      }),
    ).rejects.toThrow('DB error');

    expect(notifySpy).not.toHaveBeenCalled();
  });
});
