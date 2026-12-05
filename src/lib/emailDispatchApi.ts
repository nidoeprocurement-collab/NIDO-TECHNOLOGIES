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

export type EmailErrorCategory =
  | 'edge_function_unavailable'
  | 'auth_failure'
  | 'invalid_payload'
  | 'sender_domain_unverified'
  | 'provider_failure'
  | 'temporary_network_error';

export interface PlatformEmailDispatchResult {
  sent: boolean;
  deduplicated?: boolean;
  providerId?: string;
  error?: string;
  errorCategory?: EmailErrorCategory;
  retryable?: boolean;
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

const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function classifyProviderErrorMessage(message: string): {
  category: EmailErrorCategory;
  retryable: boolean;
} {
  const lower = message.toLowerCase();
  if (
    lower.includes('domain') &&
    (lower.includes('verify') || lower.includes('verified') || lower.includes('not verified'))
  ) {
    return { category: 'sender_domain_unverified', retryable: false };
  }
  if (lower.includes('invalid') && (lower.includes('email') || lower.includes('recipient'))) {
    return { category: 'invalid_payload', retryable: false };
  }
  if (
    lower.includes('not configured') ||
    lower.includes('rejected request (401)') ||
    lower.includes('rejected request (403)') ||
    lower.includes('rejected request (422)')
  ) {
    return { category: 'provider_failure', retryable: false };
  }
  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('rejected request (5') ||
    lower.includes('rejected request (429)')
  ) {
    return { category: 'temporary_network_error', retryable: true };
  }
  return { category: 'provider_failure', retryable: false };
}

async function classifyInvokeError(error: unknown): Promise<{
  message: string;
  category: EmailErrorCategory;
  retryable: boolean;
}> {
  const errObj = (error ?? {}) as {
    name?: string;
    message?: string;
    context?: Response;
  };
  const rawMessage = errObj.message || 'Email delivery provider is unavailable.';

  if (errObj.context && typeof errObj.context.json === 'function') {
    const status = errObj.context.status;
    let bodyJson: { error?: string; reason?: string } | null = null;
    try {
      bodyJson = (await errObj.context.clone().json()) as { error?: string; reason?: string };
    } catch {
      bodyJson = null;
    }
    const serverMsg = bodyJson?.error || rawMessage;
    const reason = bodyJson?.reason || '';

    if (reason === 'origin_not_allowed') {
      return {
        message: 'Edge Function origin is not allowed for this browser URL.',
        category: 'edge_function_unavailable',
        retryable: false,
      };
    }
    if (status === 401 || status === 403) {
      return {
        message: serverMsg || 'Authentication failed while calling email service.',
        category: 'auth_failure',
        retryable: false,
      };
    }
    if (status === 400 || status === 422) {
      return {
        message: serverMsg || 'Invalid email request payload.',
        category: 'invalid_payload',
        retryable: false,
      };
    }
    if (status === 404) {
      return {
        message: 'Email Edge Function is not deployed or unavailable.',
        category: 'edge_function_unavailable',
        retryable: false,
      };
    }
    const classified = classifyProviderErrorMessage(serverMsg);
    return {
      message: serverMsg,
      category: status >= 500 && classified.category === 'provider_failure'
        ? 'provider_failure'
        : classified.category,
      retryable: status === 502 || status === 503 || status === 504 || classified.retryable,
    };
  }

  const lower = rawMessage.toLowerCase();
  if (
    errObj.name === 'FunctionsFetchError' ||
    lower.includes('failed to send a request to the edge function') ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror')
  ) {
    return {
      message: 'Edge Function request could not reach the server (network/CORS/deployment error).',
      category: 'edge_function_unavailable',
      retryable: true,
    };
  }
  if (errObj.name === 'FunctionsRelayError') {
    return {
      message: 'Edge Function relay error while contacting email service.',
      category: 'temporary_network_error',
      retryable: true,
    };
  }
  return {
    message: rawMessage,
    category: 'temporary_network_error',
    retryable: true,
  };
}

async function invokeSendPlatformEmailOnce(
  request: PlatformEmailDispatchRequest,
): Promise<PlatformEmailDispatchResult> {
  try {
    const { data, error } = await supabase.functions.invoke('send-platform-email', {
      body: request,
    });
    if (error) {
      const classified = await classifyInvokeError(error);
      return {
        sent: false,
        error: classified.message,
        errorCategory: classified.category,
        retryable: classified.retryable,
      };
    }
    const payload = (data ?? {}) as {
      sent?: boolean;
      deduplicated?: boolean;
      providerId?: string;
      error?: string;
      reason?: string;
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
    const msg = payload.error || 'Email delivery provider is not configured.';
    const classified = classifyProviderErrorMessage(msg);
    return {
      sent: false,
      error: msg,
      errorCategory: classified.category,
      retryable: classified.retryable,
    };
  } catch (err) {
    const classified = await classifyInvokeError(err);
    return {
      sent: false,
      error: classified.message,
      errorCategory: classified.category,
      retryable: classified.retryable,
    };
  }
}

/**
 * Dispatches transactional email exclusively through the server-side
 * `send-platform-email` Supabase Edge Function so Resend API keys remain
 * strictly server-side. Never reports `sent: true` unless the Edge Function
 * confirms provider acceptance.
 */
export async function dispatchPlatformEmail(
  request: PlatformEmailDispatchRequest,
  options?: { maxRetries?: number; retryDelayMs?: number },
): Promise<PlatformEmailDispatchResult> {
  if (!Array.isArray(request.to) || request.to.length === 0) {
    return {
      sent: false,
      error: 'At least one recipient email address is required.',
      errorCategory: 'invalid_payload',
      retryable: false,
    };
  }

  for (const addr of request.to) {
    if (!BASIC_EMAIL_REGEX.test(String(addr || '').trim())) {
      return {
        sent: false,
        error: `Invalid recipient email address: ${addr}`,
        errorCategory: 'invalid_payload',
        retryable: false,
      };
    }
  }

  const maxRetries = options?.maxRetries ?? 1;
  const retryDelayMs = options?.retryDelayMs ?? 1200;

  let result = await invokeSendPlatformEmailOnce(request);
  let attempt = 0;
  while (!result.sent && !result.deduplicated && result.retryable && attempt < maxRetries) {
    attempt += 1;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    result = await invokeSendPlatformEmailOnce(request);
  }
  return result;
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
