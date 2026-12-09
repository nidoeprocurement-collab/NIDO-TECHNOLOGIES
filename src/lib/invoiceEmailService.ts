import { dispatchPlatformEmail } from './emailDispatchApi';
import { generateInvoicePdfBase64 } from './invoicePdf';
import type { StoredInvoice } from './invoiceStore';
import { getOrderConfirmationEmailRecord } from './orderConfirmationEmail';
import { supabase } from './supabase';

export type InvoiceEmailKind = 'invoice' | 'reminder';

export interface InvoiceEmailResult {
  recipients: string[];
  sentCount: number;
  success: boolean;
  error?: string;
}

export interface InvoiceEmailOutboxItem {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  kind: InvoiceEmailKind;
  recipients: string[];
  subject: string;
  amount: number;
  dueDate: string;
  attachmentName: string;
  providerId?: string;
  createdAt: string;
}

const OUTBOX_KEY = 'nido_invoice_email_outbox';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && EMAIL_REGEX.test(value.trim());
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatINR(amount: number): string {
  return `₹${Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function getInvoiceRecipients(invoice: StoredInvoice): string[] {
  return Array.from(
    new Set(
      (invoice.clientContacts?.length
        ? invoice.clientContacts
        : (invoice.clientContact || '').split(','))
        .map((email) => email.trim())
        .filter((email) => isValidEmail(email))
        .map(normalizeEmail),
    ),
  );
}

/**
 * Resolves the recipient email(s) for an invoice or proforma invoice.
 * When linked to an order, prioritizes the exact client email where the
 * order confirmation email was sent (`getOrderConfirmationEmailRecord` ->
 * `procurement_orders.requester_email`), then falls back to invoice contacts
 * and the client's primary/billing email in Supabase.
 */
export async function resolveInvoiceEmailRecipients(
  invoice: StoredInvoice,
): Promise<string[]> {
  const orderRef = String(
    invoice.originatingOrderId ||
      (invoice.poReference && /^ORD-/i.test(invoice.poReference.trim()) ? invoice.poReference : '') ||
      '',
  ).trim();

  let orderClientId: string | null = null;

  if (orderRef) {
    const localRecord = getOrderConfirmationEmailRecord(orderRef);
    if (localRecord && isValidEmail(localRecord.toEmail)) {
      return [normalizeEmail(localRecord.toEmail)];
    }

    if (typeof (supabase as { from?: unknown })?.from === 'function') {
      try {
        const column = UUID_REGEX.test(orderRef) ? 'id' : 'order_number';
        const { data: orderRow } = await supabase
          .from('procurement_orders')
          .select('requester_email, client_id')
          .eq(column, orderRef)
          .maybeSingle();

        const rec = orderRow as { requester_email?: string | null; client_id?: string | null } | null;
        if (rec?.client_id) {
          orderClientId = rec.client_id;
        }
        if (rec && isValidEmail(rec.requester_email)) {
          return [normalizeEmail(rec.requester_email)];
        }
      } catch {
        // Fall through to invoice contacts / client record
      }
    }
  }

  const invoiceContacts = getInvoiceRecipients(invoice);
  if (invoiceContacts.length > 0) {
    return invoiceContacts;
  }

  const clientId = orderClientId || (UUID_REGEX.test(String(invoice.clientId || '')) ? invoice.clientId : null);
  if (clientId && typeof (supabase as { from?: unknown })?.from === 'function') {
    try {
      const { data: clientRow } = await supabase
        .from('clients')
        .select('email, primary_contact_email')
        .eq('id', clientId)
        .maybeSingle();

      const clientRec = clientRow as { email?: string | null; primary_contact_email?: string | null } | null;
      const candidate = [clientRec?.primary_contact_email, clientRec?.email].find(isValidEmail);
      if (candidate) {
        return [normalizeEmail(candidate)];
      }
    } catch {
      // Fall through
    }
  }

  return [];
}

export function buildInvoiceEmailContent(
  invoice: StoredInvoice,
  kind: InvoiceEmailKind,
): { subject: string; htmlBody: string; textBody: string } {
  const isProforma = invoice.status === 'Proforma Invoice';
  const documentLabel = isProforma ? 'Proforma Invoice' : 'Invoice';
  const subject =
    kind === 'reminder'
      ? `Payment Reminder — ${documentLabel} ${invoice.invoiceNumber} (${formatINR(invoice.balanceDue ?? invoice.grandTotal)})`
      : `${documentLabel} ${invoice.invoiceNumber}${invoice.originatingOrderId ? ` — Order ${invoice.originatingOrderId}` : ''}`;

  const lineItems = (invoice.lineItems || []).filter((li) => String(li.name || '').trim());
  const rowsHtml = lineItems
    .map((li) => {
      const qty = Number(li.qty || 0);
      const unitPrice = Number(li.unitPrice || 0);
      const taxPct = Number(li.taxPct ?? 0);
      const lineTotal = Number(li.lineTotal ?? qty * unitPrice * (1 + taxPct / 100));
      return `
        <tr>
          <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:13px;color:#111827;">${escapeHtml(li.name)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:13px;color:#374151;text-align:center;">${qty}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:13px;color:#374151;text-align:right;">${escapeHtml(formatINR(unitPrice))}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:13px;color:#374151;text-align:right;">${taxPct}%</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:13px;font-weight:600;color:#111827;text-align:right;">${escapeHtml(formatINR(lineTotal))}</td>
        </tr>`;
    })
    .join('');

  const subtotal = Number(invoice.subtotal || 0);
  const discountTotal = Number(invoice.discountTotal || 0);
  const taxTotal = Number(invoice.taxTotal || 0);
  const shippingCharges = Number(invoice.shippingCharges || 0);
  const grandTotal = Number(invoice.grandTotal || 0);
  const balanceDue = Number(invoice.balanceDue ?? grandTotal);

  const htmlBody = `
<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background:#f4f6f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
            <tr>
              <td style="background:#0f172a;padding:20px 24px;color:#ffffff;">
                <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#93c5fd;font-weight:700;">NIDO Tech</div>
                <div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(kind === 'reminder' ? `Payment Reminder — ${documentLabel}` : documentLabel)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                <p style="margin:0 0 14px;font-size:14px;color:#374151;line-height:1.6;">
                  Hello ${escapeHtml(invoice.contactPerson || invoice.clientName || 'Customer')},
                </p>
                <p style="margin:0 0 18px;font-size:14px;color:#374151;line-height:1.6;">
                  ${
                    kind === 'reminder'
                      ? `This is a friendly reminder regarding ${escapeHtml(documentLabel.toLowerCase())} <strong>${escapeHtml(invoice.invoiceNumber)}</strong>. Please find the summary below and the PDF copy attached.`
                      : `Please find attached your ${escapeHtml(documentLabel.toLowerCase())} <strong>${escapeHtml(invoice.invoiceNumber)}</strong> along with the full details below.`
                  }
                </p>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:20px;">
                  <tr>
                    <td style="padding:12px 16px;font-size:13px;color:#475569;">
                      <div><strong>${escapeHtml(documentLabel)} #:</strong> ${escapeHtml(invoice.invoiceNumber)}</div>
                      ${invoice.originatingOrderId ? `<div style="margin-top:4px;"><strong>Order #:</strong> ${escapeHtml(invoice.originatingOrderId)}</div>` : ''}
                      <div style="margin-top:4px;"><strong>Client:</strong> ${escapeHtml(invoice.clientName || '—')}</div>
                    </td>
                    <td style="padding:12px 16px;font-size:13px;color:#475569;text-align:right;vertical-align:top;">
                      <div><strong>Date:</strong> ${escapeHtml(invoice.invoiceDate || '—')}</div>
                      <div style="margin-top:4px;"><strong>Due Date:</strong> ${escapeHtml(invoice.dueDate || '—')}</div>
                      <div style="margin-top:4px;"><strong>Terms:</strong> ${escapeHtml(invoice.paymentTerms || '—')}</div>
                    </td>
                  </tr>
                </table>

                ${
                  rowsHtml
                    ? `
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:18px;">
                  <thead>
                    <tr style="background:#f9fafb;">
                      <th style="padding:10px 12px;text-align:left;font-size:12px;color:#6b7280;text-transform:uppercase;border-bottom:1px solid #e5e7eb;">Item</th>
                      <th style="padding:10px 12px;text-align:center;font-size:12px;color:#6b7280;text-transform:uppercase;border-bottom:1px solid #e5e7eb;">Qty</th>
                      <th style="padding:10px 12px;text-align:right;font-size:12px;color:#6b7280;text-transform:uppercase;border-bottom:1px solid #e5e7eb;">Rate</th>
                      <th style="padding:10px 12px;text-align:right;font-size:12px;color:#6b7280;text-transform:uppercase;border-bottom:1px solid #e5e7eb;">GST</th>
                      <th style="padding:10px 12px;text-align:right;font-size:12px;color:#6b7280;text-transform:uppercase;border-bottom:1px solid #e5e7eb;">Amount</th>
                    </tr>
                  </thead>
                  <tbody>${rowsHtml}</tbody>
                </table>`
                    : ''
                }

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:18px;">
                  <tr>
                    <td style="font-size:13px;color:#4b5563;padding:3px 0;">Subtotal</td>
                    <td style="font-size:13px;color:#111827;text-align:right;padding:3px 0;">${escapeHtml(formatINR(subtotal))}</td>
                  </tr>
                  ${
                    discountTotal > 0
                      ? `<tr><td style="font-size:13px;color:#4b5563;padding:3px 0;">Discount</td><td style="font-size:13px;color:#16a34a;text-align:right;padding:3px 0;">-${escapeHtml(formatINR(discountTotal))}</td></tr>`
                      : ''
                  }
                  <tr>
                    <td style="font-size:13px;color:#4b5563;padding:3px 0;">Tax / GST</td>
                    <td style="font-size:13px;color:#111827;text-align:right;padding:3px 0;">${escapeHtml(formatINR(taxTotal))}</td>
                  </tr>
                  ${
                    shippingCharges > 0
                      ? `<tr><td style="font-size:13px;color:#4b5563;padding:3px 0;">Shipping &amp; Delivery</td><td style="font-size:13px;color:#111827;text-align:right;padding:3px 0;">${escapeHtml(formatINR(shippingCharges))}</td></tr>`
                      : ''
                  }
                  <tr>
                    <td style="font-size:15px;font-weight:700;color:#111827;padding:8px 0 4px;border-top:1px solid #e5e7eb;">Grand Total</td>
                    <td style="font-size:15px;font-weight:700;color:#111827;text-align:right;padding:8px 0 4px;border-top:1px solid #e5e7eb;">${escapeHtml(formatINR(grandTotal))}</td>
                  </tr>
                  ${
                    balanceDue > 0 && balanceDue !== grandTotal
                      ? `<tr><td style="font-size:13px;font-weight:600;color:#b45309;padding:2px 0;">Balance Due</td><td style="font-size:13px;font-weight:600;color:#b45309;text-align:right;padding:2px 0;">${escapeHtml(formatINR(balanceDue))}</td></tr>`
                      : ''
                  }
                </table>

                ${
                  invoice.notes
                    ? `<div style="padding:10px 14px;background:#f9fafb;border-radius:8px;font-size:12.5px;color:#4b5563;margin-bottom:14px;"><strong>Notes:</strong> ${escapeHtml(invoice.notes)}</div>`
                    : ''
                }
                <p style="margin:0;font-size:12.5px;color:#6b7280;">
                  Attachment: <strong>${escapeHtml(invoice.invoiceNumber)}.pdf</strong>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textLines = [
    `${kind === 'reminder' ? `Payment Reminder — ${documentLabel}` : documentLabel}: ${invoice.invoiceNumber}`,
    ...(invoice.originatingOrderId ? [`Order #: ${invoice.originatingOrderId}`] : []),
    `Client: ${invoice.clientName || '—'}`,
    `Date: ${invoice.invoiceDate || '—'} | Due Date: ${invoice.dueDate || '—'}`,
    `Payment Terms: ${invoice.paymentTerms || '—'}`,
    '',
    'Line Items:',
    ...lineItems.map(
      (li) =>
        `- ${li.name} x ${li.qty} @ ${formatINR(Number(li.unitPrice || 0))} (GST ${Number(li.taxPct ?? 0)}%) = ${formatINR(Number(li.lineTotal ?? Number(li.qty || 0) * Number(li.unitPrice || 0) * (1 + Number(li.taxPct ?? 0) / 100)))}`,
    ),
    '',
    `Subtotal: ${formatINR(subtotal)}`,
    ...(discountTotal > 0 ? [`Discount: -${formatINR(discountTotal)}`] : []),
    `Tax / GST: ${formatINR(taxTotal)}`,
    ...(shippingCharges > 0 ? [`Shipping & Delivery: ${formatINR(shippingCharges)}`] : []),
    `Grand Total: ${formatINR(grandTotal)}`,
    ...(balanceDue > 0 && balanceDue !== grandTotal ? [`Balance Due: ${formatINR(balanceDue)}`] : []),
    '',
    `Attached PDF: ${invoice.invoiceNumber}.pdf`,
  ];

  return {
    subject,
    htmlBody,
    textBody: textLines.join('\n'),
  };
}

export async function sendInvoiceEmail(
  invoice: StoredInvoice,
  kind: InvoiceEmailKind,
): Promise<InvoiceEmailResult> {
  const recipients = await resolveInvoiceEmailRecipients(invoice);
  if (recipients.length === 0) {
    return {
      recipients,
      sentCount: 0,
      success: false,
      error: 'No valid recipient email is configured for this invoice or its linked order.',
    };
  }

  let base64Pdf = '';
  try {
    const dataUri = await generateInvoicePdfBase64(invoice);
    base64Pdf = dataUri.includes(',') ? dataUri.slice(dataUri.indexOf(',') + 1) : dataUri;
  } catch (err) {
    return {
      recipients,
      sentCount: 0,
      success: false,
      error: err instanceof Error ? `Unable to generate PDF attachment: ${err.message}` : 'Unable to generate PDF attachment.',
    };
  }

  if (!base64Pdf.trim()) {
    return {
      recipients,
      sentCount: 0,
      success: false,
      error: 'Generated PDF attachment was empty.',
    };
  }

  const { subject, htmlBody, textBody } = buildInvoiceEmailContent(invoice, kind);
  const attachmentName = `${invoice.invoiceNumber}.pdf`;
  const result = await dispatchPlatformEmail({
    category: 'invoice_notification',
    to: recipients,
    subject,
    htmlBody,
    textBody,
    attachments: [
      {
        filename: attachmentName,
        content: base64Pdf,
        contentType: 'application/pdf',
      },
    ],
    dedupeKey: `invoice-email:${invoice.id}:${kind}:${Math.floor(Date.now() / 10_000)}`,
    referenceType: 'client_invoice',
    referenceId: invoice.id,
  });

  if (!result.sent) {
    return {
      recipients,
      sentCount: 0,
      success: false,
      error: result.error || 'Email delivery service rejected the request.',
    };
  }

  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    const outbox = raw ? (JSON.parse(raw) as InvoiceEmailOutboxItem[]) : [];
    const item: InvoiceEmailOutboxItem = {
      id: `${invoice.id}-${kind}-${Date.now()}`,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      kind,
      recipients,
      subject,
      amount: invoice.grandTotal,
      dueDate: invoice.dueDate,
      attachmentName,
      providerId: result.providerId,
      createdAt: new Date().toISOString(),
    };
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([item, ...outbox].slice(0, 100)));
  } catch {
    // Non-blocking audit cache
  }

  return { recipients, sentCount: recipients.length, success: true };
}

export function getInvoiceEmailOutbox(): InvoiceEmailOutboxItem[] {
  try {
    return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]') as InvoiceEmailOutboxItem[];
  } catch {
    return [];
  }
}
