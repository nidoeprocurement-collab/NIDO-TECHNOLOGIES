import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyAndMaybeEmail, type PlatformEmailCategory } from '@/lib/emailDispatchApi';
import { renderBrandedPlatformEmail } from '@/lib/emailTemplates';
import * as notificationsApi from '@/lib/notificationsApi';
import { supabase } from '@/lib/supabase';

describe('Stage 6M Branded Email Templates', () => {
  it('renders all 10+ operational categories with XSS escaping and financial redaction', () => {
    const categories: PlatformEmailCategory[] = [
      'user_invitation',
      'password_recovery',
      'procurement_notification',
      'purchase_order_notification',
      'invoice_notification',
      'bill_notification',
      'payment_notification',
      'scheduled_report_delivery',
      'support_ticket_update',
      'contract_renewal_reminder',
    ];

    for (const category of categories) {
      const rendered = renderBrandedPlatformEmail({
        category,
        recipientName: '<script>alert(1)</script>',
        documentNumber: 'DOC-1001',
        summary: 'Workflow update for review',
        amountText: '₹50,000.00',
        includeFinancialDetails: category === 'invoice_notification',
      });
      expect(rendered.subject).toContain('[DOC-1001]');
      expect(rendered.htmlBody).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(rendered.htmlBody).not.toContain('<script>');
      if (category === 'invoice_notification') {
        expect(rendered.htmlBody).toContain('₹50,000.00');
      } else {
        expect(rendered.htmlBody).not.toContain('₹50,000.00');
      }
    }
  });
});

describe('Stage 6M Integrated Notification & Email Workflows', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps in-app notification working when email dispatch fails', async () => {
    vi.spyOn(notificationsApi, 'createUserNotificationInSupabase').mockResolvedValue({
      id: 'notif-1',
    } as never);
    vi.spyOn(notificationsApi, 'loadNotificationPreferencesFromSupabase').mockResolvedValue({
      user_id: '11111111-1111-4111-8111-111111111111',
      client_id: null,
      email_enabled: true,
      sms_enabled: false,
      in_app_enabled: true,
      category_preferences: {},
      updated_at: '2026-11-29T00:00:00Z',
    });
    (supabase as unknown as { functions: unknown }).functions = {
      invoke: vi.fn().mockResolvedValue({
        data: { sent: false, error: 'Resend API rejected request (502)' },
        error: null,
      }),
    };

    const res = await notifyAndMaybeEmail({
      recipientUserId: '11111111-1111-4111-8111-111111111111',
      recipientEmail: 'ops@nido.test',
      title: 'PO Approved',
      description: 'PO-1001 has been approved.',
      module: 'Orders',
      emailCategory: 'purchase_order_notification',
      emailSubject: 'PO-1001 Approved',
      emailHtmlBody: '<p>Approved</p>',
      dedupeKey: 'po-1001-approved',
    });

    expect(res.inAppCreated).toBe(true);
    expect(res.emailAttempted).toBe(true);
    expect(res.emailSent).toBe(false);
    expect(res.emailError).toContain('502');
  });

  it('respects user email preferences and handles duplicate suppression', async () => {
    vi.spyOn(notificationsApi, 'createUserNotificationInSupabase').mockResolvedValue({
      id: 'notif-2',
    } as never);
    const prefSpy = vi
      .spyOn(notificationsApi, 'loadNotificationPreferencesFromSupabase')
      .mockResolvedValueOnce({
        user_id: '11111111-1111-4111-8111-111111111111',
        client_id: null,
        email_enabled: false,
        sms_enabled: false,
        in_app_enabled: true,
        category_preferences: {},
        updated_at: '2026-11-29T00:00:00Z',
      })
      .mockResolvedValueOnce({
        user_id: '11111111-1111-4111-8111-111111111111',
        client_id: null,
        email_enabled: true,
        sms_enabled: false,
        in_app_enabled: true,
        category_preferences: {},
        updated_at: '2026-11-29T00:00:00Z',
      });
    const invokeMock = vi.fn().mockResolvedValue({
      data: { sent: false, deduplicated: true, error: 'Duplicate suppressed' },
      error: null,
    });
    (supabase as unknown as { functions: unknown }).functions = { invoke: invokeMock };

    const optOutRes = await notifyAndMaybeEmail({
      recipientUserId: '11111111-1111-4111-8111-111111111111',
      recipientEmail: 'ops@nido.test',
      title: 'Bill Pending',
      description: 'BILL-1002 created.',
      module: 'Bills',
      emailCategory: 'bill_notification',
      emailSubject: 'BILL-1002 Pending',
      emailHtmlBody: '<p>Pending</p>',
    });
    expect(optOutRes.inAppCreated).toBe(true);
    expect(optOutRes.emailAttempted).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();

    const dupRes = await notifyAndMaybeEmail({
      recipientUserId: '11111111-1111-4111-8111-111111111111',
      recipientEmail: 'ops@nido.test',
      title: 'Bill Pending',
      description: 'BILL-1002 created.',
      module: 'Bills',
      emailCategory: 'bill_notification',
      emailSubject: 'BILL-1002 Pending',
      emailHtmlBody: '<p>Pending</p>',
      dedupeKey: 'bill-1002-pending',
    });
    expect(prefSpy).toHaveBeenCalledTimes(2);
    expect(dupRes.emailDeduplicated).toBe(true);
    expect(dupRes.emailSent).toBe(false);
  });
});
