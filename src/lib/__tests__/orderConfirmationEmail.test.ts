import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    functions: {
      invoke: invokeMock,
    },
  },
}));

import {
  buildOrderConfirmationEmail,
  getOrderConfirmationEmailRecord,
  resolveOrderConfirmationRecipient,
  retryOrderConfirmationEmail,
  sendOrderConfirmationEmail,
  type SendOrderConfirmationEmailParams,
} from '@/lib/orderConfirmationEmail';

function makeOrderParams(overrides: Partial<SendOrderConfirmationEmailParams> = {}): SendOrderConfirmationEmailParams {
  return {
    toEmail: 'buyer@clientone.com',
    recipientName: 'Arun Demo',
    clientName: 'Client One Pvt Ltd',
    orderNumber: 'ORD-2026-0001',
    orderDate: '2026-12-05',
    paymentMethod: 'Company BAN',
    paymentTerms: 'Net 30',
    deliveryAddress: '101 Business Park, Bengaluru',
    items: [
      {
        name: 'ThinkPad X1 Carbon',
        quantity: 2,
        productCode: 'MPC-001',
        unitPriceExclTax: 100000,
        taxRate: 18,
        taxAmount: 36000,
        lineTotal: 236000,
      },
    ],
    subtotal: 200000,
    discountAmount: 0,
    totalGst: 36000,
    shippingFee: 0,
    platformFee: 0,
    totalAmount: 236000,
    ...overrides,
  };
}

describe('Order Confirmation Email Reliability & Diagnostics', () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockReset();
  });

  it('A. sends formatted confirmation email with order details and records sent status', async () => {
    invokeMock.mockResolvedValue({
      data: { sent: true, providerId: 're_abc123' },
      error: null,
    });

    const params = makeOrderParams();
    const { htmlBody, subject } = buildOrderConfirmationEmail(params);
    expect(subject).toContain('ORD-2026-0001');
    expect(htmlBody).toContain('ThinkPad X1 Carbon');
    expect(htmlBody).toContain('info@nidotechnologies.in');

    const result = await sendOrderConfirmationEmail(params, { maxRetries: 0 });
    expect(result.sent).toBe(true);
    expect(result.providerId).toBe('re_abc123');
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('send-platform-email', {
      body: expect.objectContaining({
        category: 'procurement_notification',
        to: ['buyer@clientone.com'],
        dedupeKey: 'order-confirmation:ORD-2026-0001:buyer@clientone.com',
        referenceType: 'procurement_order',
        referenceId: 'ORD-2026-0001',
      }),
    });

    const record = getOrderConfirmationEmailRecord('ORD-2026-0001');
    expect(record?.status).toBe('sent');
    expect(record?.providerId).toBe('re_abc123');
    expect(record?.attempts).toBe(1);
  });

  it('B. records temporary Edge Function failure and succeeds on safe retry without duplicating order', async () => {
    invokeMock
      .mockResolvedValueOnce({
        data: null,
        error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function' },
      })
      .mockResolvedValueOnce({
        data: { sent: true, providerId: 're_retry_999' },
        error: null,
      });

    const first = await sendOrderConfirmationEmail(makeOrderParams(), { maxRetries: 0 });
    expect(first.sent).toBe(false);
    expect(first.errorCategory).toBe('edge_function_unavailable');
    expect(getOrderConfirmationEmailRecord('ORD-2026-0001')?.status).toBe('failed');

    const retry = await retryOrderConfirmationEmail('ORD-2026-0001', { maxRetries: 0 });
    expect(retry.sent).toBe(true);
    expect(retry.providerId).toBe('re_retry_999');
    expect(invokeMock).toHaveBeenCalledTimes(2);

    const record = getOrderConfirmationEmailRecord('ORD-2026-0001');
    expect(record?.status).toBe('sent');
    expect(record?.attempts).toBe(2);
  });

  it('C. classifies Resend sender-domain rejection with clear diagnostic failure status', async () => {
    invokeMock.mockResolvedValue({
      data: {
        sent: false,
        error: 'Resend API rejected request (403): The nidotechnologies.in domain is not verified.',
      },
      error: null,
    });

    const result = await sendOrderConfirmationEmail(makeOrderParams(), { maxRetries: 0 });
    expect(result.sent).toBe(false);
    expect(result.errorCategory).toBe('sender_domain_unverified');
    expect(result.retryable).toBe(false);

    const record = getOrderConfirmationEmailRecord('ORD-2026-0001');
    expect(record?.status).toBe('failed');
    expect(record?.errorCategory).toBe('sender_domain_unverified');
  });

  it('D. rejects invalid recipient address upfront without calling Edge Function', async () => {
    const result = await sendOrderConfirmationEmail(
      makeOrderParams({ toEmail: 'not-a-valid-email' }),
      { maxRetries: 0 },
    );

    expect(result.sent).toBe(false);
    expect(result.errorCategory).toBe('invalid_payload');
    expect(invokeMock).not.toHaveBeenCalled();
    expect(getOrderConfirmationEmailRecord('ORD-2026-0001')?.status).toBe('failed');
  });

  it('E. repeated retry after sent status is idempotent and does not send duplicate emails', async () => {
    invokeMock.mockResolvedValue({
      data: { sent: true, providerId: 're_once' },
      error: null,
    });

    await sendOrderConfirmationEmail(makeOrderParams(), { maxRetries: 0 });
    const second = await retryOrderConfirmationEmail('ORD-2026-0001', { maxRetries: 0 });

    expect(second.deduplicated).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('F. preserves failed outbox state cleanly when provider errors occur', async () => {
    invokeMock.mockRejectedValue(new Error('Network offline'));

    const result = await sendOrderConfirmationEmail(
      makeOrderParams({ orderNumber: 'ORD-KEEP-SAVED' }),
      { maxRetries: 0 },
    );
    expect(result.sent).toBe(false);
    expect(result.errorCategory).toBe('temporary_network_error');

    const record = getOrderConfirmationEmailRecord('ORD-KEEP-SAVED');
    expect(record?.orderNumber).toBe('ORD-KEEP-SAVED');
    expect(record?.status).toBe('failed');
  });

  it('G. resolves correct recipient per client organization and portal vs internal context', () => {
    expect(
      resolveOrderConfirmationRecipient({
        isClientPortalUser: false,
        userEmail: 'internal.admin@nidotech.com',
        clientEmail: 'procurement@alpha.com',
        requesterEmail: 'requester@alpha.com',
      }),
    ).toBe('procurement@alpha.com');

    expect(
      resolveOrderConfirmationRecipient({
        isClientPortalUser: false,
        userEmail: 'internal.admin@nidotech.com',
        clientEmail: '',
        requesterEmail: 'requester@beta.com',
      }),
    ).toBe('requester@beta.com');

    expect(
      resolveOrderConfirmationRecipient({
        isClientPortalUser: true,
        userEmail: 'portal.buyer@gamma.com',
        clientEmail: 'procurement@gamma.com',
      }),
    ).toBe('portal.buyer@gamma.com');
  });

  it('H. renders 9-column Order Items table with totals row and preserves summary breakdown', () => {
    const { htmlBody } = buildOrderConfirmationEmail(
      makeOrderParams({
        items: [
          {
            name: 'Apple iPhone 18 Pro Glacier 256GB',
            quantity: 3,
            baseUnitPrice: 35400,
            discountPct: 1,
            discountAmount: 1062,
            unitPriceExclTax: 35046,
            taxableAmount: 105138,
            taxRate: 18,
            taxAmount: 18924.84,
            lineTotal: 124062.84,
          },
          {
            name: 'Kobra Box File Heavy Duty Lever Arch File',
            quantity: 5,
            baseUnitPrice: 560,
            discountPct: 1,
            discountAmount: 28,
            unitPriceExclTax: 554.4,
            taxableAmount: 2772,
            taxRate: 12,
            taxAmount: 332.64,
            lineTotal: 3104.64,
          },
        ],
        subtotal: 107910,
        discountAmount: 1090,
        totalGst: 19257.48,
        shippingFee: 400,
        platformFee: 100,
        totalAmount: 127667.48,
      }),
    );

    expect(htmlBody).toContain('Base Unit<br/>Price');
    expect(htmlBody).toContain('Discount');
    expect(htmlBody).toContain('Unit Price<br/>(Excl. Tax)');
    expect(htmlBody).toContain('Taxable<br/>Amount');
    expect(htmlBody).toContain('Tax<br/>Rate');
    expect(htmlBody).toContain('Tax<br/>Amount');
    expect(htmlBody).toContain('Total<br/>Amount');
    expect(htmlBody).toContain('1%');
    expect(htmlBody).toContain('Subtotal (Excl. Tax)');
    expect(htmlBody).toContain('Total GST');
    expect(htmlBody).toContain('Shipping &amp; Delivery');
    expect(htmlBody).toContain('Platform Fee');
    expect(htmlBody).toContain('Grand Total');
  });
});
