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
  const safeHeader = escapeHtml(brand.headerText || 'CORPORATE ESSENTIALS');
  const safeFooter = escapeHtml(
    brand.footerText || 'Automated transactional notification from NIDO CorpEssentials.',
  );
  const safeAddress = escapeHtml(
    brand.companyAddress || '#41/1, 2nd Floor, 10th Cross, 11th Main, Wilson Garden, Bengaluru – 560027',
  );
  const safeSupport = escapeHtml(brand.supportEmail || 'info@nidotechnologies.in');
  const safeSupportPhone = escapeHtml(brand.supportPhone || '+91 98444 40412');
  const safeWebsiteUrl = escapeHtml(brand.websiteUrl || 'https://nidotechnologies.in');
  const safeWebsiteLabel = safeWebsiteUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const safeCopyright = escapeHtml(
    brand.copyrightText || 'Empowering Businesses. Simplifying Operations.',
  );
  const primaryColor = /^#[0-9a-fA-F]{6}$/.test(brand.primaryColor) ? brand.primaryColor : '#4338CA';
  const secondaryColor = /^#[0-9a-fA-F]{6}$/.test(brand.secondaryColor) ? brand.secondaryColor : '#0F172A';
  const logoSrc =
    brand.logoDataUrl ||
    (typeof window !== 'undefined' && window.location?.origin
      ? `${window.location.origin}/email/nido-logo.jpg`
      : 'https://nidotechnologies.in/email/nido-logo.jpg');
  const eyebrow = escapeHtml(
    params.category === 'contract_renewal_reminder' ? 'RENEWAL UPCOMING' : 'TRANSACTION NOTIFICATION',
  );

  const detailsRows = [
    params.documentNumber?.trim()
      ? `<tr><th scope="row" align="left" style="font-weight:normal;color:#475569;border-top:1px solid #E2E8F0;width:40%">Reference</th><td align="right" style="font-weight:bold;overflow-wrap:anywhere;border-top:1px solid #E2E8F0">${escapeHtml(params.documentNumber.trim())}</td></tr>`
      : '',
    params.includeFinancialDetails && params.amountText?.trim()
      ? `<tr><th scope="row" align="left" style="font-weight:normal;color:#475569;border-top:1px solid #E2E8F0;width:40%">Amount</th><td align="right" style="font-weight:bold;overflow-wrap:anywhere;border-top:1px solid #E2E8F0">${escapeHtml(params.amountText.trim())}</td></tr>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  const detailsTable = detailsRows
    ? `<table width="100%" cellspacing="0" cellpadding="10" style="border:1px solid #E2E8F0;border-radius:8px;font-size:14px"><tr><th colspan="2" align="left" bgcolor="#F8FAFC">Details at a glance</th></tr>${detailsRows}</table>`
    : '';

  const actionBlock = params.actionUrl?.trim()
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px auto"><tr><td bgcolor="${primaryColor}" style="border-radius:8px;mso-padding-alt:14px 24px"><a href="${escapeHtml(params.actionUrl.trim())}" style="display:inline-block;padding:14px 24px;color:#FFFFFF;text-decoration:none;font-weight:bold">${escapeHtml(params.actionLabel?.trim() || 'View details')} &rarr;</a></td></tr></table>`
    : '';

  const htmlBody = `
<div style="margin:0;background:#F1F4FA;font-family:${escapeHtml(brand.fontFamily || 'Arial,Helvetica,sans-serif')};color:#0F172A">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#F1F4FA">
    <tr>
      <td align="center" style="padding:24px 10px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden">
          <tr><td height="5" bgcolor="#4F46E5" style="background:linear-gradient(90deg,#A21CAF,#4F46E5,#06B6D4)"></td></tr>
          <tr>
            <td style="padding:24px 28px">
              <img src="${escapeHtml(logoSrc)}" width="120" alt="NIDO-TECH" style="display:block;max-width:120px;height:auto">
              <p style="margin:8px 0 0;font-size:12px;color:#475569">${safeHeader}</p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#F8F9FF" style="padding:28px;text-align:center">
              <p style="font-size:12px;font-weight:bold;color:#92400E;letter-spacing:1px;margin:0 0 12px">${eyebrow}</p>
              <h1 style="font-size:26px;line-height:1.25;margin:0;color:#0F172A">${safeHeading}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;font-size:15px;line-height:1.65;color:#0F172A">
              <p style="margin-top:0">Hello ${safeRecipient},</p>
              <p>${safeSummary}</p>
              ${detailsTable}
              ${actionBlock}
              <p style="font-size:13px;color:#475569">Need assistance? <a href="mailto:${safeSupport}" style="color:${primaryColor}">Contact our team</a> or call ${safeSupportPhone}.</p>
              <p style="margin-bottom:0">Best regards,<br><strong>Team NIDO-TECH</strong></p>
            </td>
          </tr>
          <tr>
            <td bgcolor="${secondaryColor}" align="center" style="padding:24px;color:#E2E8F0;font-size:12px;line-height:1.6">
              <strong style="color:#FFFFFF">${safeCopyright}</strong><br>
              <a href="${safeWebsiteUrl}" style="color:#C7D2FE">${safeWebsiteLabel}</a><br>
              ${safeAddress}<br><br>
              ${safeFooter}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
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
