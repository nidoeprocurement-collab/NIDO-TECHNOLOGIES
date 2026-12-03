import { envValue } from './core.ts';

export type PlatformEmailCategory =
  | 'user_invitation'
  | 'password_recovery'
  | 'procurement_notification'
  | 'purchase_order_notification'
  | 'invoice_notification'
  | 'bill_notification'
  | 'invoice_bill_notification'
  | 'payment_notification'
  | 'scheduled_report_delivery'
  | 'support_ticket_update'
  | 'contract_renewal_reminder';

export interface SendResendEmailAttachment {
  filename: string;
  content: string;
  contentType?: string;
}

export interface SendResendEmailInput {
  category: PlatformEmailCategory;
  to: string[];
  subject: string;
  html: string;
  text?: string;
  attachments?: SendResendEmailAttachment[];
}

export interface SendResendEmailResult {
  sent: boolean;
  providerId?: string;
  error?: string;
}

export async function sendResendEmail(
  input: SendResendEmailInput,
): Promise<SendResendEmailResult> {
  const resendApiKey = envValue('RESEND_API_KEY');
  const fromEmail = envValue('RESEND_FROM_EMAIL') || envValue('NIDO_FROM_EMAIL');

  if (!resendApiKey || !fromEmail) {
    return {
      sent: false,
      error: 'Email delivery provider is not configured.',
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: input.to,
        subject: input.subject,
        html: input.html,
        ...(input.text ? { text: input.text } : {}),
        ...(Array.isArray(input.attachments) && input.attachments.length > 0
          ? {
              attachments: input.attachments.map((att) => ({
                filename: att.filename,
                content: att.content,
                ...(att.contentType ? { content_type: att.contentType } : {}),
              })),
            }
          : {}),
        tags: [{ name: 'category', value: input.category }],
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return {
        sent: false,
        error: `Resend API rejected request (${response.status}): ${errText.slice(0, 180)}`,
      };
    }

    const body = (await response.json().catch(() => ({}))) as { id?: string };
    if (!body?.id) {
      return {
        sent: false,
        error: 'Email provider did not return a delivery confirmation ID.',
      };
    }

    return { sent: true, providerId: body.id };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      sent: false,
      error: isAbort
        ? 'Email provider request timed out after 10000ms.'
        : err instanceof Error
          ? err.message
          : 'Network error communicating with email provider.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
