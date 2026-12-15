import type { PlatformEmailCategory } from '@/lib/emailDispatchApi';
import { INITIAL_EMAIL_BRANDING } from '@/lib/transactionSettings/mockData';
import { loadTransactionSettings } from '@/lib/transactionSettings/service';
import type { EmailBrandingSetting } from '@/lib/transactionSettings/types';

export interface RenderPlatformEmailParams {
  category: PlatformEmailCategory;
  recipientName?: string;
  documentNumber?: string;
  title?: string;
  summary: string;
  actionUrl?: string;
  actionLabel?: string;
  amountText?: string;
  includeFinancialDetails?: boolean;
  branding?: Partial<EmailBrandingSetting>;
}

export interface RenderedPlatformEmail {
  category: PlatformEmailCategory;
  subject: string;
  htmlBody: string;
  textBody: string;
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CATEGORY_TITLES: Record<PlatformEmailCategory, string> = {
  user_invitation: 'You are invited to NIDO Platform',
  password_recovery: 'Password Recovery Notification',
  procurement_notification: 'Procurement Workflow Update',
  purchase_order_notification: 'Purchase Order Notification',
  invoice_notification: 'Client Invoice Notification',
  bill_notification: 'Vendor Bill Notification',
  invoice_bill_notification: 'Billing Document Notification',
  payment_notification: 'Payment Confirmation',
  scheduled_report_delivery: 'Scheduled Report Delivery',
  support_ticket_update: 'Support Ticket Update',
  contract_renewal_reminder: 'Contract & Renewal Reminder',
};

export function renderBrandedPlatformEmail(
  params: RenderPlatformEmailParams,
): RenderedPlatformEmail {
  const savedBranding =
    typeof window !== 'undefined' ? loadTransactionSettings().emailBranding : undefined;
  const brand: EmailBrandingSetting = {
    ...INITIAL_EMAIL_BRANDING,
    ...savedBranding,
    ...params.branding,
  };
  const heading = params.title?.trim() || CATEGORY_TITLES[params.category];
  const docTag = params.documentNumber?.trim() ? ` [${params.documentNumber.trim()}]` : '';
  const subject = `${heading}${docTag} — ${brand.headerText}`;

  const safeHeading = escapeHtml(heading);
  const safeRecipient = escapeHtml(params.recipientName?.trim() || 'Team');
  const safeSummary = escapeHtml(params.summary);
  const safeHeader = escapeHtml(brand.headerText);
  const safeFooter = escapeHtml(brand.footerText);
  const safeSupport = escapeHtml(brand.supportEmail);
  const safeCopyright = escapeHtml(brand.copyrightText);
  const primaryColor = /^#[0-9a-fA-F]{6}$/.test(brand.primaryColor) ? brand.primaryColor : '#1F5FBE';

  const amountBlock =
    params.includeFinancialDetails && params.amountText?.trim()
      ? `<p style="margin:12px 0;padding:10px 12px;background:#f8fafc;border-left:3px solid ${primaryColor};font-weight:600;">Amount: ${escapeHtml(params.amountText.trim())}</p>`
      : '';

  const actionBlock = params.actionUrl?.trim()
    ? `<p style="margin:18px 0;"><a href="${escapeHtml(params.actionUrl.trim())}" style="display:inline-block;padding:10px 18px;background:${primaryColor};color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">${escapeHtml(params.actionLabel?.trim() || 'View in NIDO')}</a></p>`
    : '';

  const htmlBody = `
<div style="font-family:${escapeHtml(brand.fontFamily)};max-width:600px;margin:0 auto;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
  <div style="background:${primaryColor};color:#ffffff;padding:16px 20px;">
    <div style="font-size:12px;opacity:0.9;">${safeHeader}</div>
    <h2 style="margin:4px 0 0;font-size:18px;">${safeHeading}</h2>
  </div>
  <div style="padding:20px;color:#1e293b;font-size:14px;line-height:1.55;">
    <p>Hello ${safeRecipient},</p>
    <p>${safeSummary}</p>
    ${amountBlock}
    ${actionBlock}
  </div>
  <div style="background:#f8fafc;padding:14px 20px;font-size:12px;color:#64748b;border-top:1px solid #e2e8f0;">
    <div>${safeFooter}</div>
    <div style="margin-top:4px;">Support: ${safeSupport}</div>
    <div style="margin-top:4px;">${safeCopyright}</div>
  </div>
</div>`.trim();

  const textBody = [
    subject,
    '',
    `Hello ${params.recipientName?.trim() || 'Team'},`,
    params.summary,
    params.includeFinancialDetails && params.amountText?.trim()
      ? `Amount: ${params.amountText.trim()}`
      : '',
    params.actionUrl?.trim() ? `Link: ${params.actionUrl.trim()}` : '',
    '',
    brand.footerText,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    category: params.category,
    subject,
    htmlBody,
    textBody,
  };
}
