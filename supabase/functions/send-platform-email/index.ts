import {
  HttpError,
  json,
  mapErrorToHttpResponse,
  originAllowed,
  parseJsonBody,
  preflight,
  requireCaller,
  requireString,
  validateEmail,
  writeAudit,
} from '../_shared/core.ts';
import { sendResendEmail, type PlatformEmailCategory } from '../_shared/email.ts';

const ALLOWED_CATEGORIES = new Set<PlatformEmailCategory>([
  'user_invitation',
  'password_recovery',
  'procurement_notification',
  'purchase_order_notification',
  'invoice_notification',
  'bill_notification',
  'invoice_bill_notification',
  'payment_notification',
  'scheduled_report_delivery',
  'support_ticket_update',
  'contract_renewal_reminder',
]);

// Categories that an active authenticated client portal user may trigger
// (e.g., their own order confirmation email after placing an order).
const CLIENT_PORTAL_ALLOWED_CATEGORIES = new Set<PlatformEmailCategory>([
  'procurement_notification',
]);

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  if (req.method !== 'POST') {
    return json(req, { sent: false, error: 'Method not allowed.', reason: 'method_not_allowed' }, 405);
  }

  if (!originAllowed(req)) {
    return json(req, { sent: false, error: 'Origin not allowed.', reason: 'origin_not_allowed' }, 403);
  }

  try {
    const caller = await requireCaller(req);
    const { admin, authUserId, context } = caller;
    const userScope = context.user_scope;
    const profileStatus = String((context.profile as Record<string, unknown> | undefined)?.status ?? '');

    if (profileStatus && profileStatus !== 'Active') {
      throw new HttpError(
        403,
        'Only active users can dispatch platform emails.',
        'inactive_user_forbidden',
      );
    }

    const body = await parseJsonBody<Record<string, unknown>>(req);
    const category = requireString(body.category, 'category') as PlatformEmailCategory;
    if (!ALLOWED_CATEGORIES.has(category)) {
      throw new HttpError(400, 'Unsupported email category.', 'unsupported_email_category');
    }

    const isInternal = userScope === 'nido_internal';
    const isClientPortal = userScope === 'client_portal';
    if (!isInternal && !(isClientPortal && CLIENT_PORTAL_ALLOWED_CATEGORIES.has(category))) {
      throw new HttpError(
        403,
        'You are not authorized to dispatch this email category.',
        'email_category_forbidden',
      );
    }

    const rawTo = Array.isArray(body.to) ? body.to : [];
    const recipients = rawTo
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean);
    if (recipients.length === 0 || recipients.length > 20) {
      throw new HttpError(
        400,
        'Provide between 1 and 20 valid email recipients.',
        'invalid_recipient_count',
      );
    }
    for (const email of recipients) {
      validateEmail(email);
    }

    const subject = requireString(body.subject, 'subject', 200);
    const htmlBody = requireString(body.htmlBody, 'htmlBody', 200_000);
    const textBody = typeof body.textBody === 'string' ? body.textBody : undefined;
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    const attachments = rawAttachments.slice(0, 3).flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const rec = item as Record<string, unknown>;
      const filename = typeof rec.filename === 'string' ? rec.filename.trim().slice(0, 180) : '';
      const content = typeof rec.content === 'string' ? rec.content.trim() : '';
      const contentType = typeof rec.contentType === 'string' ? rec.contentType.trim().slice(0, 120) : undefined;
      if (!filename || !content || content.length > 7_000_000) return [];
      return [{ filename, content, contentType }];
    });
    const dedupeKey = typeof body.dedupeKey === 'string' && body.dedupeKey.trim()
      ? body.dedupeKey.trim().slice(0, 120)
      : null;
    const referenceType = typeof body.referenceType === 'string' && body.referenceType.trim()
      ? body.referenceType.trim().slice(0, 64)
      : null;
    const referenceId = typeof body.referenceId === 'string' && body.referenceId.trim()
      ? body.referenceId.trim().slice(0, 120)
      : null;

    // Rate-limit: max 20 email dispatches per minute per actor
    const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();
    const { count: recentCount } = await admin
      .from('nido_provisioning_audit')
      .select('id', { count: 'exact', head: true })
      .eq('actor_auth_user_id', authUserId)
      .like('event_type', 'email_dispatch_%')
      .gte('created_at', oneMinuteAgo);
    if ((recentCount ?? 0) >= 20) {
      throw new HttpError(
        429,
        'Email dispatch rate limit exceeded. Please wait a minute.',
        'email_rate_limit_exceeded',
      );
    }

    // Duplicate-send protection within a 15-minute window
    if (dedupeKey) {
      const fifteenMinutesAgo = new Date(Date.now() - 15 * 60_000).toISOString();
      const { data: dupRow } = await admin
        .from('nido_provisioning_audit')
        .select('id')
        .eq('event_type', `email_dispatch_${category}`)
        .eq('outcome', 'success')
        .contains('details', { dedupe_key: dedupeKey })
        .gte('created_at', fifteenMinutesAgo)
        .limit(1)
        .maybeSingle();
      if (dupRow) {
        return json(req, {
          sent: false,
          deduplicated: true,
          reason: 'deduplicated',
          error: 'Duplicate email request suppressed within 15-minute window.',
        }, 200);
      }
    }

    const result = await sendResendEmail({
      category,
      to: recipients,
      subject,
      html: htmlBody,
      text: textBody,
      attachments: attachments.length > 0 ? attachments : undefined,
    });

    await writeAudit(admin, {
      event_type: `email_dispatch_${category}`,
      outcome: result.sent ? 'success' : 'failure',
      actor_auth_user_id: authUserId,
      target_scope: isInternal ? 'nido_internal' : 'client_portal',
      details: {
        category,
        recipient_count: recipients.length,
        dedupe_key: dedupeKey,
        reference_type: referenceType,
        reference_id: referenceId,
        provider_id: result.providerId ?? null,
        error: result.error ?? null,
      },
    });

    return json(
      req,
      {
        ...result,
        reason: result.sent ? 'sent' : 'provider_error',
      },
      result.sent ? 200 : 503,
    );
  } catch (err) {
    const mapped = mapErrorToHttpResponse(err);
    return json(
      req,
      {
        sent: false,
        error: mapped.publicMessage,
        reason: mapped.reason,
      },
      mapped.status,
      mapped.headers,
    );
  }
});
