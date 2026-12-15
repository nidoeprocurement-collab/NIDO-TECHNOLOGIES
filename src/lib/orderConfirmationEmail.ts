import {
  dispatchPlatformEmail,
  type EmailErrorCategory,
  type PlatformEmailDispatchResult,
} from '@/lib/emailDispatchApi';
import { formatCurrency } from '@/lib/formatters';

export type OrderConfirmationEmailStatus = 'pending' | 'sent' | 'failed';

export interface OrderConfirmationEmailRecord {
  orderNumber: string;
  toEmail: string;
  status: OrderConfirmationEmailStatus;
  attempts: number;
  lastAttemptAt: string;
  sentAt?: string;
  providerId?: string;
  errorCategory?: EmailErrorCategory;
  lastError?: string;
  params: SendOrderConfirmationEmailParams;
}

export const ORDER_CONFIRMATION_EMAIL_EVENT = 'nidoOrderConfirmationEmailUpdated';
const OUTBOX_STORAGE_KEY = 'nido_order_confirmation_emails_v1';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readEmailOutbox(): Record<string, OrderConfirmationEmailRecord> {
  try {
    const raw = localStorage.getItem(OUTBOX_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, OrderConfirmationEmailRecord>)
      : {};
  } catch {
    return {};
  }
}

function writeEmailOutbox(outbox: Record<string, OrderConfirmationEmailRecord>): void {
  try {
    localStorage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(outbox));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(ORDER_CONFIRMATION_EMAIL_EVENT));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function getOrderConfirmationEmailRecord(
  orderNumber: string | undefined,
): OrderConfirmationEmailRecord | null {
  if (!orderNumber) return null;
  const outbox = readEmailOutbox();
  return outbox[orderNumber] ?? null;
}

export function resolveOrderConfirmationRecipient(input: {
  isClientPortalUser: boolean;
  userEmail?: string | null;
  clientEmail?: string | null;
  requesterEmail?: string | null;
}): string {
  const candidates = input.isClientPortalUser
    ? [input.userEmail, input.clientEmail, input.requesterEmail]
    : [input.clientEmail, input.requesterEmail, input.userEmail];

  for (const candidate of candidates) {
    const trimmed = String(candidate ?? '').trim();
    if (trimmed && EMAIL_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

export interface OrderConfirmationEmailItem {
  name: string;
  quantity: number;
  image?: string;
  productCode?: string;
  baseUnitPrice?: number;
  discountPct?: number;
  discountAmount?: number;
  unitPriceExclTax?: number;
  taxableAmount?: number;
  taxRate?: number;
  taxAmount?: number;
  lineTotal: number;
}

export interface SendOrderConfirmationEmailParams {
  toEmail: string;
  recipientName?: string;
  clientName?: string;
  orderNumber: string;
  orderDate: string;
  paymentMethod?: string;
  paymentTerms?: string;
  deliveryAddress?: string;
  items: OrderConfirmationEmailItem[];
  subtotal: number;
  discountAmount?: number;
  totalGst: number;
  shippingFee?: number;
  platformFee?: number;
  totalAmount: number;
  trackOrderUrl?: string;
}

export interface SendOrderShippedEmailParams {
  orderNumber: string;
  toEmail: string;
  recipientName?: string;
  clientName?: string;
  itemName: string;
  subOrderId?: string;
  quantity?: number;
  trackingNumber?: string;
  carrier?: string;
  courierMode?: string;
  service?: string;
  trackingUrl?: string;
  trackOrderUrl?: string;
}

function buildTrackOrderUrl(orderNumber: string, explicitUrl?: string): string {
  if (explicitUrl && explicitUrl.trim()) return explicitUrl.trim();
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://nido-technologies.vercel.app';
  return `${origin}/portal/orders/${encodeURIComponent(orderNumber)}`;
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(amount: number): string {
  return formatCurrency(Number(amount) || 0, undefined, { decimals: 2 });
}

export function buildOrderConfirmationEmail(params: SendOrderConfirmationEmailParams): {
  subject: string;
  htmlBody: string;
  textBody: string;
} {
  const safeOrderNo = escapeHtml(params.orderNumber);
  const trackOrderUrl = buildTrackOrderUrl(params.orderNumber, params.trackOrderUrl);
  const safeTrackOrderUrl = escapeHtml(trackOrderUrl);
  const safeRecipient = escapeHtml(params.recipientName?.trim() || params.clientName?.trim() || 'Valued Customer');
  const safeClient = escapeHtml(params.clientName?.trim() || '—');
  const safeDate = escapeHtml(params.orderDate);
  const safePaymentMethod = escapeHtml(params.paymentMethod?.trim() || '—');
  const safePaymentTerms = escapeHtml(params.paymentTerms?.trim() || '—');
  const safeAddress = escapeHtml(params.deliveryAddress?.trim() || '—');

  const normalizedItems = params.items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const unitExcl = item.unitPriceExclTax != null ? Number(item.unitPriceExclTax) || 0 : null;
    const baseUnit = item.baseUnitPrice != null ? Number(item.baseUnitPrice) || 0 : unitExcl;
    const discountPct = Number(item.discountPct) || 0;
    const discountAmount = Number(item.discountAmount) || 0;
    const taxableAmount =
      item.taxableAmount != null
        ? Number(item.taxableAmount) || 0
        : unitExcl != null
          ? unitExcl * qty
          : Math.max(0, (Number(item.lineTotal) || 0) - (Number(item.taxAmount) || 0));
    const taxAmount = Number(item.taxAmount) || 0;
    const lineTotal = Number(item.lineTotal) || 0;
    return {
      ...item,
      qty,
      unitExcl,
      baseUnit,
      discountPct,
      discountAmount,
      taxableAmount,
      taxAmount,
      lineTotal,
    };
  });

  const tableTotals = normalizedItems.reduce(
    (acc, row) => ({
      qty: acc.qty + row.qty,
      discountAmount: acc.discountAmount + row.discountAmount,
      taxableAmount: acc.taxableAmount + row.taxableAmount,
      taxAmount: acc.taxAmount + row.taxAmount,
      lineTotal: acc.lineTotal + row.lineTotal,
    }),
    { qty: 0, discountAmount: 0, taxableAmount: 0, taxAmount: 0, lineTotal: 0 },
  );

  const itemRowsHtml = normalizedItems
    .map((item) => {
      const safeName = escapeHtml(item.name);
      const safeCode = item.productCode
        ? `<div style="font-size:11px;color:#64748b;margin-top:2px;">Code: ${escapeHtml(item.productCode)}</div>`
        : '';
      const hasHttpImage = typeof item.image === 'string' && /^https?:\/\//i.test(item.image.trim());
      const thumbHtml = hasHttpImage
        ? `<td style="padding:0 10px 0 0;vertical-align:middle;width:38px;"><img src="${escapeHtml(item.image!.trim())}" alt="${safeName}" width="36" height="36" style="display:block;width:36px;height:36px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;" /></td>`
        : '';
      const baseUnitCell = item.baseUnit != null ? escapeHtml(fmtMoney(item.baseUnit)) : '—';
      const hasDiscount = item.discountPct > 0 || item.discountAmount > 0;
      const discountCell = hasDiscount
        ? `<div style="color:#15803d;font-weight:600;line-height:1.35;">${Number(item.discountPct.toFixed(2))}%<br/><span style="font-weight:500;">(${escapeHtml(fmtMoney(item.discountAmount))})</span></div>`
        : '<span style="color:#94a3b8;">—</span>';
      const unitExclCell = item.unitExcl != null ? escapeHtml(fmtMoney(item.unitExcl)) : '—';
      const taxRateCell = item.taxRate != null ? `${Number(item.taxRate)}%` : '—';
      return `
        <tr>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#0f172a;vertical-align:middle;">
            <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
              <tr>
                ${thumbHtml}
                <td style="vertical-align:middle;">
                  <div style="font-weight:600;color:#0f172a;line-height:1.35;">${safeName}</div>
                  ${safeCode}
                </td>
              </tr>
            </table>
          </td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#334155;text-align:center;white-space:nowrap;vertical-align:middle;">${baseUnitCell}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;text-align:center;white-space:nowrap;vertical-align:middle;">${discountCell}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#334155;text-align:center;white-space:nowrap;vertical-align:middle;">${unitExclCell}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#334155;text-align:center;vertical-align:middle;">${item.qty}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#334155;text-align:center;white-space:nowrap;vertical-align:middle;">${escapeHtml(fmtMoney(item.taxableAmount))}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#334155;text-align:center;white-space:nowrap;vertical-align:middle;">${escapeHtml(taxRateCell)}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12px;color:#334155;text-align:center;white-space:nowrap;vertical-align:middle;">${escapeHtml(fmtMoney(item.taxAmount))}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a;font-weight:700;text-align:right;white-space:nowrap;vertical-align:middle;">${escapeHtml(fmtMoney(item.lineTotal))}</td>
        </tr>`;
    })
    .join('');

  const itemFooterRowHtml = `
        <tr style="background:#f8fafc;">
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#0f172a;border-right:1px solid #f1f5f9;">Total</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#64748b;text-align:center;border-right:1px solid #f1f5f9;">—</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#0f172a;text-align:center;white-space:nowrap;border-right:1px solid #f1f5f9;">${tableTotals.discountAmount > 0 ? escapeHtml(fmtMoney(tableTotals.discountAmount)) : '—'}</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#64748b;text-align:center;border-right:1px solid #f1f5f9;">—</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#0f172a;text-align:center;border-right:1px solid #f1f5f9;">${tableTotals.qty}</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#0f172a;text-align:center;white-space:nowrap;border-right:1px solid #f1f5f9;">${escapeHtml(fmtMoney(tableTotals.taxableAmount))}</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#64748b;text-align:center;border-right:1px solid #f1f5f9;">—</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#0f172a;text-align:center;white-space:nowrap;border-right:1px solid #f1f5f9;">${escapeHtml(fmtMoney(tableTotals.taxAmount))}</td>
          <td style="padding:10px 8px;font-size:12px;font-weight:700;color:#0f172a;text-align:right;white-space:nowrap;">${escapeHtml(fmtMoney(tableTotals.lineTotal))}</td>
        </tr>`;

  const discountRowHtml =
    (params.discountAmount ?? 0) > 0
      ? `<tr>
          <td style="padding:6px 0;font-size:13px;color:#15803d;">Discount</td>
          <td style="padding:6px 0;font-size:13px;color:#15803d;font-weight:600;text-align:right;">-${escapeHtml(fmtMoney(params.discountAmount ?? 0))}</td>
        </tr>`
      : '';

  const shippingRowHtml =
    (params.shippingFee ?? 0) > 0
      ? `<tr>
          <td style="padding:6px 0;font-size:13px;color:#475569;">Shipping &amp; Delivery</td>
          <td style="padding:6px 0;font-size:13px;color:#0f172a;text-align:right;">${escapeHtml(fmtMoney(params.shippingFee ?? 0))}</td>
        </tr>`
      : '';

  const platformFeeRowHtml =
    (params.platformFee ?? 0) > 0
      ? `<tr>
          <td style="padding:6px 0;font-size:13px;color:#475569;">Platform Fee</td>
          <td style="padding:6px 0;font-size:13px;color:#0f172a;text-align:right;">${escapeHtml(fmtMoney(params.platformFee ?? 0))}</td>
        </tr>`
      : '';

  const htmlBody = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
  </head>
  <body style="margin:0;padding:24px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:780px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="background:linear-gradient(135deg,#1d4ed8 0%,#2563eb 100%);padding:24px 28px;color:#ffffff;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="vertical-align:middle;">
                <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;opacity:0.9;">NIDO Technologies</div>
                <h1 style="margin:6px 0 4px;font-size:22px;font-weight:700;color:#ffffff;">Thank You For Your Order!</h1>
                <p style="margin:0;font-size:13px;color:#dbeafe;">Your order <strong>#${safeOrderNo}</strong> has been received and is being processed.</p>
              </td>
              <td style="text-align:right;vertical-align:middle;padding-left:16px;">
                <a href="${safeTrackOrderUrl}" style="display:inline-block;padding:10px 18px;background:#ffffff;color:#1d4ed8;font-size:13px;font-weight:700;text-decoration:none;border-radius:8px;white-space:nowrap;">Track Your Order</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
            Hello <strong>${safeRecipient}</strong>,<br/>
            Thank you for placing your order with <strong>NIDO Technologies</strong>. Below are your complete order and product details.
          </p>

          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:20px;">
            <tr>
              <td style="padding:12px 16px;font-size:12px;color:#475569;width:50%;vertical-align:top;">
                <div style="margin-bottom:6px;"><strong>Order ID:</strong> #${safeOrderNo}</div>
                <div style="margin-bottom:6px;"><strong>Order Date:</strong> ${safeDate}</div>
                <div><strong>Client:</strong> ${safeClient}</div>
              </td>
              <td style="padding:12px 16px;font-size:12px;color:#475569;width:50%;vertical-align:top;">
                <div style="margin-bottom:6px;"><strong>Payment Method:</strong> ${safePaymentMethod}</div>
                <div style="margin-bottom:6px;"><strong>Payment Terms:</strong> ${safePaymentTerms}</div>
                <div><strong>Delivery Address:</strong> ${safeAddress}</div>
              </td>
            </tr>
          </table>

          <h2 style="margin:0 0 10px;font-size:14px;font-weight:700;color:#0f172a;">Order Items (${params.items.length})</h2>
          <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;border-collapse:collapse;margin-bottom:20px;">
            <thead>
              <tr style="background:#f8fafc;">
                <th style="padding:10px 8px;text-align:left;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Item</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Base Unit<br/>Price</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Discount</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Unit Price<br/>(Excl. Tax)</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Qty</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Taxable<br/>Amount</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Tax<br/>Rate</th>
                <th style="padding:10px 8px;text-align:center;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;border-right:1px solid #e2e8f0;">Tax<br/>Amount</th>
                <th style="padding:10px 8px;text-align:right;font-size:10px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e2e8f0;">Total<br/>Amount</th>
              </tr>
            </thead>
            <tbody>
              ${itemRowsHtml}
              ${itemFooterRowHtml}
            </tbody>
          </table>

          <table width="100%" cellpadding="0" cellspacing="0" style="max-width:320px;margin-left:auto;margin-bottom:22px;">
            <tr>
              <td style="padding:6px 0;font-size:13px;color:#475569;">Subtotal (Excl. Tax)</td>
              <td style="padding:6px 0;font-size:13px;color:#0f172a;text-align:right;">${escapeHtml(fmtMoney(params.subtotal))}</td>
            </tr>
            ${discountRowHtml}
            <tr>
              <td style="padding:6px 0;font-size:13px;color:#475569;">Total GST</td>
              <td style="padding:6px 0;font-size:13px;color:#0f172a;text-align:right;">${escapeHtml(fmtMoney(params.totalGst))}</td>
            </tr>
            ${shippingRowHtml}
            ${platformFeeRowHtml}
            <tr>
              <td style="padding:10px 0 0;border-top:2px solid #e2e8f0;font-size:15px;font-weight:700;color:#0f172a;">Grand Total</td>
              <td style="padding:10px 0 0;border-top:2px solid #e2e8f0;font-size:15px;font-weight:700;color:#1d4ed8;text-align:right;">${escapeHtml(fmtMoney(params.totalAmount))}</td>
            </tr>
          </table>

          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:14px 16px;font-size:13px;color:#1e3a8a;line-height:1.5;">
            Have any queries or need assistance with your order? Please contact us at
            <a href="mailto:info@nidotechnologies.in" style="color:#1d4ed8;font-weight:600;text-decoration:underline;">info@nidotechnologies.in</a>.
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;text-align:center;">
          Thank you for choosing NIDO Technologies · Support: info@nidotechnologies.in
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textLines = [
    `Thank You For Your Order!`,
    `Order ID: #${params.orderNumber}`,
    `Order Date: ${params.orderDate}`,
    `Client: ${params.clientName || '—'}`,
    `Payment Method: ${params.paymentMethod || '—'}`,
    `Payment Terms: ${params.paymentTerms || '—'}`,
    '',
    'Order Items:',
    ...params.items.map(
      (item) => `- ${item.name} x ${item.quantity}: ${fmtMoney(item.lineTotal)}`,
    ),
    '',
    `Subtotal (Excl. Tax): ${fmtMoney(params.subtotal)}`,
    ...((params.discountAmount ?? 0) > 0 ? [`Discount: -${fmtMoney(params.discountAmount ?? 0)}`] : []),
    `Total GST: ${fmtMoney(params.totalGst)}`,
    ...((params.shippingFee ?? 0) > 0 ? [`Shipping & Delivery: ${fmtMoney(params.shippingFee ?? 0)}`] : []),
    ...((params.platformFee ?? 0) > 0 ? [`Platform Fee: ${fmtMoney(params.platformFee ?? 0)}`] : []),
    `Grand Total: ${fmtMoney(params.totalAmount)}`,
    '',
    `Track Your Order: ${trackOrderUrl}`,
    '',
    'If you have any queries regarding your order, please contact us at info@nidotechnologies.in.',
  ];

  return {
    subject: `Order Confirmation #${params.orderNumber} — Thank You For Your Order`,
    htmlBody,
    textBody: textLines.join('\n'),
  };
}

export async function sendOrderConfirmationEmail(
  params: SendOrderConfirmationEmailParams,
  options?: { maxRetries?: number; retryDelayMs?: number },
): Promise<PlatformEmailDispatchResult> {
  const email = params.toEmail.trim().toLowerCase();
  const outbox = readEmailOutbox();
  const existing = outbox[params.orderNumber];

  if (existing && existing.status === 'sent' && existing.toEmail.toLowerCase() === email) {
    return {
      sent: false,
      deduplicated: true,
      providerId: existing.providerId,
      error: 'Confirmation email already sent for this order.',
    };
  }

  const nowIso = new Date().toISOString();
  const nextAttempts = (existing?.attempts ?? 0) + 1;

  if (!email || !EMAIL_REGEX.test(email)) {
    const failedRecord: OrderConfirmationEmailRecord = {
      orderNumber: params.orderNumber,
      toEmail: params.toEmail.trim(),
      status: 'failed',
      attempts: nextAttempts,
      lastAttemptAt: nowIso,
      errorCategory: 'invalid_payload',
      lastError: email
        ? `Invalid recipient email address: ${params.toEmail}`
        : 'Recipient email address is missing.',
      params,
    };
    outbox[params.orderNumber] = failedRecord;
    writeEmailOutbox(outbox);
    return {
      sent: false,
      errorCategory: 'invalid_payload',
      retryable: false,
      error: failedRecord.lastError,
    };
  }

  outbox[params.orderNumber] = {
    orderNumber: params.orderNumber,
    toEmail: email,
    status: 'pending',
    attempts: nextAttempts,
    lastAttemptAt: nowIso,
    params: { ...params, toEmail: email },
  };
  writeEmailOutbox(outbox);

  const { subject, htmlBody, textBody } = buildOrderConfirmationEmail({ ...params, toEmail: email });
  const result = await dispatchPlatformEmail(
    {
      category: 'procurement_notification',
      to: [email],
      subject,
      htmlBody,
      textBody,
      dedupeKey: `order-confirmation:${params.orderNumber}:${email}`,
      referenceType: 'procurement_order',
      referenceId: params.orderNumber,
    },
    options,
  );

  const latestOutbox = readEmailOutbox();
  if (result.sent || result.deduplicated) {
    latestOutbox[params.orderNumber] = {
      orderNumber: params.orderNumber,
      toEmail: email,
      status: 'sent',
      attempts: nextAttempts,
      lastAttemptAt: nowIso,
      sentAt: existing?.sentAt || new Date().toISOString(),
      providerId: result.providerId || existing?.providerId,
      params: { ...params, toEmail: email },
    };
  } else {
    latestOutbox[params.orderNumber] = {
      orderNumber: params.orderNumber,
      toEmail: email,
      status: 'failed',
      attempts: nextAttempts,
      lastAttemptAt: nowIso,
      errorCategory: result.errorCategory,
      lastError: result.error || 'Email delivery failed.',
      params: { ...params, toEmail: email },
    };
  }
  writeEmailOutbox(latestOutbox);
  return result;
}

export async function retryOrderConfirmationEmail(
  orderNumber: string,
  options?: { maxRetries?: number; retryDelayMs?: number },
): Promise<PlatformEmailDispatchResult> {
  const record = getOrderConfirmationEmailRecord(orderNumber);
  if (!record) {
    return {
      sent: false,
      errorCategory: 'invalid_payload',
      retryable: false,
      error: 'No pending or failed confirmation email found for this order.',
    };
  }
  return sendOrderConfirmationEmail(record.params, options);
}

export function buildOrderShippedEmail(params: SendOrderShippedEmailParams): {
  subject: string;
  htmlBody: string;
  textBody: string;
} {
  const safeOrderNo = escapeHtml(params.orderNumber);
  const safeRecipient = escapeHtml(params.recipientName || params.clientName || 'Customer');
  const safeItemName = escapeHtml(params.itemName);
  const safeSubOrderId = escapeHtml(params.subOrderId || '');
  const safeTrackingNumber = escapeHtml(params.trackingNumber || '—');
  const safeCarrier = escapeHtml(params.carrier || '—');
  const safeMode = escapeHtml(params.courierMode || '');
  const safeService = escapeHtml(params.service || '');
  const safeTrackingUrl = params.trackingUrl ? escapeHtml(params.trackingUrl) : '';
  const trackOrderUrl = buildTrackOrderUrl(params.orderNumber, params.trackOrderUrl);
  const safeTrackOrderUrl = escapeHtml(trackOrderUrl);

  const htmlBody = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
  </head>
  <body style="margin:0;padding:24px;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:720px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="background:linear-gradient(135deg,#1d4ed8 0%,#2563eb 100%);padding:24px 28px;color:#ffffff;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="vertical-align:middle;">
                <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;opacity:0.9;">NIDO Technologies</div>
                <h1 style="margin:6px 0 4px;font-size:22px;font-weight:700;color:#ffffff;">Your Order Has Shipped!</h1>
                <p style="margin:0;font-size:13px;color:#dbeafe;">Order <strong>#${safeOrderNo}</strong> is on the way.</p>
              </td>
              <td style="text-align:right;vertical-align:middle;padding-left:16px;">
                <a href="${safeTrackOrderUrl}" style="display:inline-block;padding:10px 18px;background:#ffffff;color:#1d4ed8;font-size:13px;font-weight:700;text-decoration:none;border-radius:8px;white-space:nowrap;">Track Your Order</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;">
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
            Hello <strong>${safeRecipient}</strong>,<br/>
            Your order <strong>#${safeOrderNo}</strong> item <strong>${safeItemName}</strong>${safeSubOrderId ? ` (${safeSubOrderId})` : ''}${params.quantity ? ` · Qty: ${params.quantity}` : ''} has been marked as <strong>Shipped</strong>.
          </p>

          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:20px;">
            <tr>
              <td style="padding:14px 16px;font-size:13px;color:#334155;line-height:1.7;">
                <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#1d4ed8;margin-bottom:8px;">Shipment &amp; Tracking Details</div>
                <div><strong>Tracking Number:</strong> #${safeTrackingNumber}</div>
                <div><strong>Carrier / Courier:</strong> ${safeCarrier}${safeMode ? ` (${safeMode})` : ''}</div>
                ${safeService ? `<div><strong>Service Used:</strong> ${safeService}</div>` : ''}
                ${safeTrackingUrl ? `<div><strong>Carrier Tracking URL:</strong> <a href="${safeTrackingUrl}" style="color:#1d4ed8;text-decoration:underline;word-break:break-all;">${safeTrackingUrl}</a></div>` : ''}
              </td>
            </tr>
          </table>

          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:14px 16px;font-size:13px;color:#1e3a8a;line-height:1.5;">
            You can view full order details anytime by clicking <a href="${safeTrackOrderUrl}" style="color:#1d4ed8;font-weight:600;text-decoration:underline;">Track Your Order</a>, or contact us at <a href="mailto:info@nidotechnologies.in" style="color:#1d4ed8;font-weight:600;text-decoration:underline;">info@nidotechnologies.in</a>.
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;text-align:center;">
          Thank you for choosing NIDO Technologies · Support: info@nidotechnologies.in
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textLines = [
    `Your Order #${params.orderNumber} Has Shipped!`,
    `Hello ${params.recipientName || params.clientName || 'Customer'},`,
    `Item: ${params.itemName}${params.subOrderId ? ` (${params.subOrderId})` : ''}${params.quantity ? ` x ${params.quantity}` : ''}`,
    `Tracking Number: #${params.trackingNumber || '—'}`,
    `Carrier / Courier: ${params.carrier || '—'}${params.courierMode ? ` (${params.courierMode})` : ''}`,
    ...(params.service ? [`Service Used: ${params.service}`] : []),
    ...(params.trackingUrl ? [`Carrier Tracking URL: ${params.trackingUrl}`] : []),
    `Track Your Order: ${trackOrderUrl}`,
  ];

  return {
    subject: `Order Shipped #${params.orderNumber} — ${params.itemName}`,
    htmlBody,
    textBody: textLines.join('\n'),
  };
}

export async function sendOrderShippedEmail(
  params: SendOrderShippedEmailParams,
): Promise<PlatformEmailDispatchResult> {
  const toEmail = params.toEmail.trim();
  if (!toEmail) {
    return {
      sent: false,
      errorCategory: 'invalid_payload',
      retryable: false,
      error: 'No requester email available for shipped notification.',
    };
  }
  const { subject, htmlBody, textBody } = buildOrderShippedEmail({ ...params, toEmail });
  return dispatchPlatformEmail({
    category: 'procurement_notification',
    to: [toEmail],
    subject,
    htmlBody,
    textBody,
    dedupeKey: `order-shipped:${params.orderNumber}:${params.subOrderId || params.itemName}:${params.trackingNumber || ''}:${toEmail.toLowerCase()}`,
    referenceType: 'procurement_order',
    referenceId: params.orderNumber,
  });
}
