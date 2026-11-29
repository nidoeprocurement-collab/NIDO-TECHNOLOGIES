import {
  notifyAndMaybeEmail,
  type IntegratedNotificationResult,
  type PlatformEmailCategory,
} from '@/lib/emailDispatchApi';
import { renderBrandedPlatformEmail } from '@/lib/emailTemplates';
import { supabase } from '@/lib/supabase';

export interface BusinessEventNotificationInput {
  category: PlatformEmailCategory;
  module: string;
  title: string;
  summary: string;
  documentNumber?: string;
  amountText?: string;
  includeFinancialDetails?: boolean;
  actionLink?: string;
  clientId?: string | null;
  recipientUserId?: string | null;
  recipientEmail?: string | null;
  dedupeKey: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
}

/**
 * Fires a post-commit business notification (in-app + optional email via
 * `notifyAndMaybeEmail`) after a primary database mutation succeeds.
 * Never throws so notification/email failures never roll back or break
 * the completed business transaction.
 */
export async function notifyBusinessEvent(
  input: BusinessEventNotificationInput,
): Promise<IntegratedNotificationResult | null> {
  try {
    let targetUserId = input.recipientUserId ?? null;
    let targetEmail = input.recipientEmail ?? undefined;

    if (!targetUserId && typeof (supabase as { auth?: { getUser?: unknown } })?.auth?.getUser === 'function') {
      const { data } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
      if (data?.user?.id) {
        targetUserId = data.user.id;
        if (!targetEmail && data.user.email) {
          targetEmail = data.user.email;
        }
      }
    }

    if (!targetUserId) {
      return null;
    }

    const rendered = renderBrandedPlatformEmail({
      category: input.category,
      documentNumber: input.documentNumber,
      title: input.title,
      summary: input.summary,
      amountText: input.amountText,
      includeFinancialDetails: Boolean(input.includeFinancialDetails),
      actionUrl: input.actionLink,
    });

    return await notifyAndMaybeEmail({
      recipientUserId: targetUserId,
      recipientEmail: targetEmail,
      clientId: input.clientId ?? undefined,
      title: input.title,
      description: input.summary,
      module: input.module,
      emailCategory: input.category,
      emailSubject: rendered.subject,
      emailHtmlBody: rendered.htmlBody,
      emailTextBody: rendered.textBody,
      entityReference: input.documentNumber,
      actionLink: input.actionLink,
      priority: input.priority ?? 'normal',
      dedupeKey: input.dedupeKey,
    });
  } catch {
    return null;
  }
}
