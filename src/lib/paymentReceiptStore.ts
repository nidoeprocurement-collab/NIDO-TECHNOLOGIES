const STORE_KEY = "nido_payment_receipts_v3";
const COUNTER_KEY = "nido_payment_receipt_counter";
import { getPrefix } from "./configService";
import { supabase } from "./supabase";
import {
  recordFinancialPaymentInSupabase,
  resolveAuthoritativeDocumentNumber,
} from "./financeApi";
import { dispatchPlatformEmail } from "./emailDispatchApi";
import { notifyBusinessEvent } from "./businessNotifications";
import { generateReceiptPdfBase64 } from "./paymentReceiptPdf";
import {
  fetchPaymentReceiptsFromSupabase,
  isValidUuid,
  runBackgroundSupabaseSync,
  upsertPaymentReceiptInSupabase,
} from "./stage6bModulesApi";

let cachedReceipts: PaymentReceipt[] | null = null;

export async function hydratePaymentReceiptsFromSupabase(): Promise<PaymentReceipt[]> {
  try {
    const rows = await fetchPaymentReceiptsFromSupabase();
    const mapped: PaymentReceipt[] = rows.map((r) => ({
      id: r.id,
      paymentNumber: r.payment_number,
      customerName: r.customer_name,
      invoiceNumber: r.invoice_number,
      paymentDate: r.payment_date,
      paymentMode: r.payment_mode,
      amountReceived: Number(r.amount_received),
      taxDeducted: r.tax_deducted,
      status: r.status,
      archived: r.archived,
      reference: r.reference ?? undefined,
      note: r.note ?? undefined,
      depositTo: r.deposit_to ?? undefined,
      bankCharges: r.bank_charges ?? undefined,
      placeOfSupply: r.place_of_supply ?? undefined,
      descriptionOfSupply: r.description_of_supply ?? undefined,
      taxCode: r.tax_code ?? undefined,
      productDetails: r.product_details as PaymentReceipt["productDetails"],
      attachments: r.attachments as PaymentReceiptAttachment[],
    }));
    cachedReceipts = mapped;
    window.dispatchEvent(new Event("nidoPaymentReceiptsUpdated"));
    return mapped;
  } catch {
    return getReceipts();
  }
}

export async function allocatePaymentReceiptNumber(): Promise<string> {
  return resolveAuthoritativeDocumentNumber("PMT", getNextReceiptNumber);
}

/** Returns the next configured payment number and increments the counter. */
export function getNextReceiptNumber(): string {
  const current = parseInt(localStorage.getItem(COUNTER_KEY) ?? "0", 10);
  const next = current + 1;
  localStorage.setItem(COUNTER_KEY, String(next));
  return `${getPrefix("payment") || "PMT-"}${String(next).padStart(6, "0")}`;
}

export interface PaymentReceipt {
  id: string;
  paymentNumber: string;
  clientId?: string;
  customerName: string;
  invoiceNumber: string;
  paymentDate: string;
  paymentMode: string;
  amountReceived: number;
  taxDeducted: "no" | "tds";
  status: "draft" | "paid";
  archived?: boolean;
  // optional extra fields stored by the form
  bankCharges?: string;
  depositTo?: string;
  reference?: string;
  note?: string;
  placeOfSupply?: string;
  descriptionOfSupply?: string;
  taxCode?: string;
  productType?: string;
  usersLicenses?: number;
  tenureBilling?: string;
  provisioningTime?: string;
  productDetails?: {
    description: string;
    digital: boolean;
    quantity: number;
    unitPrice: number;
    invoiceValue: number;
    tenureBilling?: string;
    provisioningTime?: string;
  }[];
  attachments?: PaymentReceiptAttachment[];
}

export interface PaymentReceiptAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl: string;
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function downloadReceiptAttachment(attachment: PaymentReceiptAttachment): void {
  const link = document.createElement("a");
  link.href = attachment.dataUrl;
  link.download = attachment.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function getReceipts(): PaymentReceipt[] {
  if (cachedReceipts) return cachedReceipts;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw) as PaymentReceipt[];
  } catch { /* ignore */ }
  return [];
}

export function getActiveReceipts(): PaymentReceipt[] {
  return getReceipts().filter((r) => !r.archived);
}

export function getArchivedReceipts(): PaymentReceipt[] {
  return getReceipts().filter((r) => !!r.archived);
}

function syncReceiptToSupabase(receipt: PaymentReceipt): void {
  runBackgroundSupabaseSync("payment receipt", () =>
    upsertPaymentReceiptInSupabase({
      id: isValidUuid(receipt.id) ? receipt.id : crypto.randomUUID(),
      payment_number: receipt.paymentNumber,
      client_id: isValidUuid(receipt.clientId) ? receipt.clientId : null,
      customer_name: receipt.customerName,
      invoice_number: receipt.invoiceNumber || "",
      payment_date: receipt.paymentDate || new Date().toISOString().slice(0, 10),
      payment_mode: receipt.paymentMode || "Bank Transfer",
      amount_received: receipt.amountReceived || 0,
      tax_deducted: receipt.taxDeducted || "no",
      status: receipt.status || "draft",
      archived: Boolean(receipt.archived),
      reference: receipt.reference ?? null,
      note: receipt.note ?? null,
      deposit_to: receipt.depositTo ?? null,
      bank_charges: receipt.bankCharges ?? null,
      place_of_supply: receipt.placeOfSupply ?? null,
      description_of_supply: receipt.descriptionOfSupply ?? null,
      tax_code: receipt.taxCode ?? null,
      product_details: receipt.productDetails ?? [],
      attachments: receipt.attachments ?? [],
      allocation_history: [],
    }),
  );
}

export function saveReceipt(receipt: PaymentReceipt): void {
  const all = getReceipts();
  const idx = all.findIndex((r) => r.id === receipt.id);
  if (idx >= 0) all[idx] = receipt;
  else all.unshift(receipt);
  if (cachedReceipts !== null) cachedReceipts = all;
  localStorage.setItem(STORE_KEY, JSON.stringify(all));
  syncReceiptToSupabase(receipt);
  try {
    if (typeof (supabase as { auth?: { getSession?: unknown } })?.auth?.getSession === "function") {
      void supabase.auth.getSession().then(({ data }) => {
        if (data?.session?.user?.id && receipt.amountReceived > 0) {
          const r = receipt as PaymentReceipt & { invoiceId?: string; clientId?: string };
          void recordFinancialPaymentInSupabase({
            ledgerType: "receivable",
            paymentMethod: receipt.paymentMode || "Bank Transfer",
            amount: receipt.amountReceived,
            partyName: receipt.customerName,
            status: receipt.status === "paid" ? "paid" : "draft",
            idempotencyKey: `rcpt_${receipt.id}_${receipt.status}`,
            invoiceId: r.invoiceId && /^[0-9a-f-]{36}$/i.test(r.invoiceId) ? r.invoiceId : undefined,
            clientId: r.clientId && /^[0-9a-f-]{36}$/i.test(r.clientId) ? r.clientId : undefined,
            utrReference: receipt.reference,
            paymentDate: receipt.paymentDate,
            notes: receipt.note,
          }).catch((err) => {
            console.warn("Failed to record financial payment ledger entry:", err);
          });
        }
      });
    }
  } catch {
    // ignore in offline/test mode
  }
  window.dispatchEvent(new Event("nidoPaymentReceiptsUpdated"));
}

export function archiveReceipt(id: string): void {
  const all = getReceipts().map((r) =>
    r.id === id ? { ...r, archived: true } : r,
  );
  if (cachedReceipts !== null) cachedReceipts = all;
  localStorage.setItem(STORE_KEY, JSON.stringify(all));
  const updated = all.find((r) => r.id === id);
  if (updated) syncReceiptToSupabase(updated);
  window.dispatchEvent(new Event("nidoPaymentReceiptsUpdated"));
}

export function getReceiptById(id: string): PaymentReceipt | undefined {
  return getReceipts().find((r) => r.id === id);
}

const THANK_YOU_OUTBOX_KEY = "nido_payment_receipt_email_outbox";

export interface PaymentReceiptEmailOutboxItem {
  id: string;
  receiptId: string;
  paymentNumber: string;
  recipients: string[];
  subject: string;
  amount: number;
  createdAt: string;
}

export async function sendThankYouNoteEmail(
  receipt: PaymentReceipt,
  recipients: string[],
): Promise<{ recipients: string[]; sentCount: number; success: boolean; error?: string }> {
  const uniqueRecipients = Array.from(
    new Set(recipients.map((email) => email.trim()).filter(Boolean)),
  );
  if (uniqueRecipients.length === 0) {
    return { recipients: [], sentCount: 0, success: false, error: "No recipient email addresses provided." };
  }

  let base64Pdf = "";
  try {
    const dataUri = await generateReceiptPdfBase64(receipt);
    base64Pdf = dataUri.includes(",") ? dataUri.slice(dataUri.indexOf(",") + 1) : dataUri;
  } catch (err) {
    return {
      recipients: uniqueRecipients,
      sentCount: 0,
      success: false,
      error: err instanceof Error ? `Unable to generate receipt PDF: ${err.message}` : "Unable to generate receipt PDF.",
    };
  }

  if (!base64Pdf.trim()) {
    return {
      recipients: uniqueRecipients,
      sentCount: 0,
      success: false,
      error: "Generated payment receipt PDF was empty.",
    };
  }

  const amountFormatted = `₹${Number(receipt.amountReceived || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
  const subject = `Payment Receipt ${receipt.paymentNumber} — ${receipt.customerName}`;
  const attachmentName = `${receipt.paymentNumber}.pdf`;
  const esc = (v: unknown) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const htmlBody = `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:24px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden;">
      <tr>
        <td style="padding:20px 24px;background:#1f5fbe;color:#ffffff;">
          <div style="font-size:18px;font-weight:700;">Payment Receipt ${esc(receipt.paymentNumber)}</div>
          <div style="font-size:13px;opacity:0.9;margin-top:4px;">Thank you for your payment</div>
        </td>
      </tr>
      <tr>
        <td style="padding:22px 24px;font-size:14px;line-height:1.6;">
          <p style="margin:0 0 12px;">Dear ${esc(receipt.customerName || "Customer")},</p>
          <p style="margin:0 0 16px;">We have received your payment. Please find the attached payment receipt PDF (<strong>${esc(attachmentName)}</strong>) for your records.</p>
          <table width="100%" cellpadding="6" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;margin-bottom:16px;">
            <tr><td style="color:#6b7280;">Receipt Number</td><td style="font-weight:600;text-align:right;">${esc(receipt.paymentNumber)}</td></tr>
            <tr><td style="color:#6b7280;">Payment Date</td><td style="font-weight:600;text-align:right;">${esc(receipt.paymentDate || "—")}</td></tr>
            <tr><td style="color:#6b7280;">Payment Mode</td><td style="font-weight:600;text-align:right;">${esc(receipt.paymentMode || "—")}</td></tr>
            ${receipt.invoiceNumber ? `<tr><td style="color:#6b7280;">Invoice Reference</td><td style="font-weight:600;text-align:right;">${esc(receipt.invoiceNumber)}</td></tr>` : ""}
            <tr><td style="color:#6b7280;">Amount Received</td><td style="font-weight:700;color:#047857;text-align:right;">${esc(amountFormatted)}</td></tr>
          </table>
          <p style="margin:0;font-size:12.5px;color:#6b7280;">Attachment: <strong>${esc(attachmentName)}</strong></p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textBody = [
    `Payment Receipt: ${receipt.paymentNumber}`,
    `Customer: ${receipt.customerName}`,
    `Payment Date: ${receipt.paymentDate || "—"}`,
    `Payment Mode: ${receipt.paymentMode || "—"}`,
    ...(receipt.invoiceNumber ? [`Invoice Reference: ${receipt.invoiceNumber}`] : []),
    `Amount Received: ${amountFormatted}`,
    "",
    `Attached PDF: ${attachmentName}`,
  ].join("\n");

  const dispatchResult = await dispatchPlatformEmail({
    category: "payment_notification",
    to: uniqueRecipients,
    subject,
    htmlBody,
    textBody,
    attachments: [
      {
        filename: attachmentName,
        content: base64Pdf,
        contentType: "application/pdf",
      },
    ],
    dedupeKey: `payment-receipt-email:${receipt.id}:${Math.floor(Date.now() / 10_000)}`,
    referenceType: "payment_receipt",
    referenceId: receipt.id,
  });

  if (!dispatchResult.sent) {
    return {
      recipients: uniqueRecipients,
      sentCount: 0,
      success: false,
      error: dispatchResult.error || "Failed to send payment receipt email.",
    };
  }

  let outbox: PaymentReceiptEmailOutboxItem[] = [];
  try {
    outbox = JSON.parse(localStorage.getItem(THANK_YOU_OUTBOX_KEY) || "[]") as PaymentReceiptEmailOutboxItem[];
  } catch {
    outbox = [];
  }

  const item: PaymentReceiptEmailOutboxItem = {
    id: `${receipt.id}-thank-you-${Date.now()}`,
    receiptId: receipt.id,
    paymentNumber: receipt.paymentNumber,
    recipients: uniqueRecipients,
    subject,
    amount: receipt.amountReceived,
    createdAt: new Date().toISOString(),
  };

  localStorage.setItem(THANK_YOU_OUTBOX_KEY, JSON.stringify([item, ...outbox].slice(0, 100)));

  void notifyBusinessEvent({
    category: "payment_notification",
    module: "Payment Receipts",
    title: `Payment Receipt Mail Sent — ${receipt.paymentNumber}`,
    summary: `Payment receipt ${receipt.paymentNumber} (${amountFormatted}) with PDF attachment was sent to ${uniqueRecipients.join(", ")}.`,
    documentNumber: receipt.paymentNumber,
    actionLink: "/sales/payment-receipts",
    dedupeKey: `payment-receipt-mail-sent-${receipt.id}`,
  });

  return { recipients: uniqueRecipients, sentCount: uniqueRecipients.length, success: true };
}
