import {
  createUserNotificationInSupabase,
  loadNotificationPreferencesFromSupabase,
} from '@/lib/notificationsApi';
import { supabase } from '@/lib/supabase';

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

export interface PlatformEmailAttachment {
  filename: string;
  content: string;
  contentType?: string;
}

export interface PlatformEmailDispatchRequest {
  category: PlatformEmailCategory;
  to: string[];
  subject: string;
  htmlBody: string;
  textBody?: string;
  attachments?: PlatformEmailAttachment[];
  dedupeKey?: string;
  referenceType?: string;
  referenceId?: string;
}

export interface PlatformEmailDispatchResult {
  sent: boolean;
  deduplicated?: boolean;
  providerId?: string;
  error?: string;
}

export interface IntegratedNotificationResult {
  inAppCreated: boolean;
  inAppError?: string;
  emailAttempted: boolean;
  emailSent: boolean;
  emailDeduplicated?: boolean;
  emailProviderId?: string;
  emailError?: string;
}

/**
 * Dispatches transactional email exclusively through the server-side
 * `send-platform-email` Supabase Edge Function so Resend API keys remain
 * strictly server-side. Never reports `sent: true` unless the Edge Function
 * confirms provider acceptance.
 */
export async function dispatchPlatformEmail(
  request: PlatformEmailDispatchRequest,
): Promise<PlatformEmailDispatchResult> {
  if (!Array.isArray(request.to) || request.to.length === 0) {
    return { sent: false, error: 'At least one recipient email address is required.' };
  }

  try {
    const { data, error } = await supabase.functions.invoke('send-platform-email', {
      body: request,
    });
    if (error) {
      return {
        sent: false,
        error: error.message || 'Email delivery provider is unavailable.',
      };
    }
    const payload = (data ?? {}) as {
      sent?: boolean;
      deduplicated?: boolean;
      providerId?: string;
      error?: string;
    };
    if (payload.deduplicated) {
      return {
        sent: false,
        deduplicated: true,
        error: payload.error || 'Duplicate email suppressed.',
      };
    }
    if (payload.sent === true && payload.providerId) {
      return { sent: true, providerId: payload.providerId };
    }
    return {
      sent: false,
      error: payload.error || 'Email delivery provider is not configured.',
    };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'Email delivery failed.',
    };
  }
}

/**
 * Creates an in-app notification and optionally dispatches an email if the
 * recipient's preferences allow email for the category. In-app notifications
 * always succeed independently of email provider outcomes.
 */
export async function notifyAndMaybeEmail(params: {
  recipientUserId: string;
  recipientEmail?: string;
  clientId?: string;
  title: string;
  description: string;
  module: string;
  emailCategory: PlatformEmailCategory;
  emailSubject: string;
  emailHtmlBody: string;
  emailTextBody?: string;
  entityReference?: string;
  actionLink?: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  dedupeKey?: string;
}): Promise<IntegratedNotificationResult> {
  let inAppCreated = false;
  let inAppError: string | undefined;

  try {
    await createUserNotificationInSupabase({
      recipientUserId: params.recipientUserId,
      clientId: params.clientId,
      title: params.title,
      description: params.description,
      module: params.module,
      entityReference: params.entityReference,
      actionLink: params.actionLink,
      priority: params.priority ?? 'normal',
      dedupeKey: params.dedupeKey,
    });
    inAppCreated = true;
  } catch (err) {
    inAppError = err instanceof Error ? err.message : 'Unable to create in-app notification.';
  }

  if (!params.recipientEmail?.trim()) {
    return {
      inAppCreated,
      inAppError,
      emailAttempted: false,
      emailSent: false,
    };
  }

  try {
    const prefs = await loadNotificationPreferencesFromSupabase(params.recipientUserId);
    const categoryPref = prefs?.category_preferences?.[params.emailCategory];
    if (prefs && (prefs.email_enabled === false || categoryPref === false)) {
      return {
        inAppCreated,
        inAppError,
        emailAttempted: false,
        emailSent: false,
        emailError: 'Recipient disabled email notifications for this category.',
      };
    }
  } catch {
    // Proceed to server-side dispatch if preferences lookup is unavailable
  }

  const emailRes = await dispatchPlatformEmail({
    category: params.emailCategory,
    to: [params.recipientEmail.trim().toLowerCase()],
    subject: params.emailSubject,
    htmlBody: params.emailHtmlBody,
    textBody: params.emailTextBody,
    dedupeKey: params.dedupeKey,
  });

  return {
    inAppCreated,
    inAppError,
    emailAttempted: true,
    emailSent: emailRes.sent,
    emailDeduplicated: emailRes.deduplicated,
    emailProviderId: emailRes.providerId,
    emailError: emailRes.error,
  };
}
