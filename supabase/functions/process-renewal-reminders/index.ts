import {
  createAdminClient,
  HttpError,
  json,
  mapErrorToHttpResponse,
  originAllowed,
  preflight,
  validateEmail,
  writeAudit,
} from '../_shared/core.ts';
import { sendResendEmail } from '../_shared/email.ts';

function formatIstDateIso(now = new Date()): string {
  // Use Asia/Kolkata calendar date so reminders match Indian business dates.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  const origin = req.headers.get('origin');
  if (origin && !originAllowed(origin)) {
    return json(req, { error: 'Origin not allowed.' }, 403);
  }

  try {
    const admin = createAdminClient();
    const cronSecret = Deno.env.get('NIDO_CRON_SECRET') || '';
    const providedCronSecret = req.headers.get('x-cron-secret') || '';

    let actorUserId: string | null = null;
    if (cronSecret && providedCronSecret && providedCronSecret === cronSecret) {
      actorUserId = null;
    } else {
      const authHeader = req.headers.get('Authorization') || '';
      const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (!jwt) {
        throw new HttpError(401, 'Missing authorization token.');
      }
      const {
        data: { user },
        error: authErr,
      } = await admin.auth.getUser(jwt);
      if (authErr || !user) {
        throw new HttpError(401, 'Invalid or expired session.');
      }
      const { data: profile } = await admin
        .from('app_user_profiles')
        .select('user_type, status')
        .eq('auth_user_id', user.id)
        .maybeSingle();
      if (!profile || profile.user_type !== 'nido_internal' || profile.status !== 'Active') {
        throw new HttpError(403, 'Only active internal NIDO users or scheduled cron can run renewal reminders.');
      }
      actorUserId = user.id;
    }

    const todayIso = formatIstDateIso();
    const todayMs = Date.parse(`${todayIso}T00:00:00Z`);

    const { data: renewals, error: fetchErr } = await admin
      .from('client_renewals')
      .select('*')
      .not('status', 'in', '("Draft","Renewed","Cancelled")');

    if (fetchErr) {
      throw new HttpError(500, fetchErr.message || 'Unable to load client renewals.');
    }

    let checked = 0;
    let sentCount = 0;
    let skipped = 0;

    for (const row of renewals ?? []) {
      checked++;
      const expiryIso = String(row.renewal_date || row.current_expiry_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryIso)) {
        skipped++;
        continue;
      }

      const expiryMs = Date.parse(`${expiryIso}T00:00:00Z`);
      const daysLeft = Math.ceil((expiryMs - todayMs) / 86_400_000);

      // Only send BEFORE (or on) the expiry date — never after it has already expired.
      if (daysLeft < 0) {
        skipped++;
        continue;
      }

      const rawRecipients = Array.isArray(row.notify_to) ? row.notify_to : [];
      const validRecipients: string[] = [];
      for (const candidate of rawRecipients) {
        const email = String(candidate || '').trim().toLowerCase();
        if (!email) continue;
        try {
          validateEmail(email);
          if (!validRecipients.includes(email)) validRecipients.push(email);
        } catch {
          // Ignore malformed email entries
        }
      }

      // Send ONLY to the specified email IDs; if none were selected, do not email anyone.
      if (validRecipients.length === 0) {
        skipped++;
        continue;
      }

      const reminderDaysList: number[] = Array.isArray(row.reminder_days_list) && row.reminder_days_list.length > 0
        ? row.reminder_days_list
            .map((d: unknown) => Number.parseInt(String(d), 10))
            .filter((n: number) => Number.isFinite(n) && n >= 0)
        : Number.isFinite(Number(row.reminder_days))
          ? [Number(row.reminder_days)]
          : [];

      const existingSentKeys: string[] = Array.isArray(row.sent_reminder_keys)
        ? row.sent_reminder_keys.map((k: unknown) => String(k || ''))
        : [];

      const dueMilestones = [...new Set(reminderDaysList)]
        .filter((daysBefore) => daysLeft <= daysBefore)
        .filter((daysBefore) => !existingSentKeys.includes(`${expiryIso}:${daysBefore}`))
        .sort((a, b) => a - b);

      if (dueMilestones.length === 0) {
        continue;
      }

      const renewalCode = String(row.license_ref || row.id);
      const clientName = String(row.client_name || 'Client');
      const productName = String(row.product_name || 'Subscription / License');
      const customMessage = String(row.notification_message || '').trim();
      const daysText = daysLeft === 0 ? 'expires today' : `expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;

      const subject = `Renewal Reminder (${renewalCode}): ${productName} for ${clientName} (${daysText})`;
      const html = `
        <div style="font-family: Arial, sans-serif; color: #111827; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 10px; overflow: hidden;">
          <div style="background: #1d4ed8; color: #ffffff; padding: 16px 22px;">
            <div style="font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.9;">Renewal Reminder</div>
            <div style="font-size: 18px; font-weight: 700; margin-top: 4px;">${escapeHtml(renewalCode)} — ${escapeHtml(productName)}</div>
          </div>
          <div style="padding: 20px 22px; font-size: 14px; line-height: 1.6;">
            <p style="margin-top: 0;">This is a scheduled renewal reminder for <strong>${escapeHtml(clientName)}</strong>.</p>
            <table style="width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px;">
              <tr><td style="padding: 6px 0; color: #6b7280; width: 160px;">Renewal ID</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(renewalCode)}</td></tr>
              <tr><td style="padding: 6px 0; color: #6b7280;">Product / License</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(productName)}</td></tr>
              <tr><td style="padding: 6px 0; color: #6b7280;">Client</td><td style="padding: 6px 0;">${escapeHtml(clientName)}</td></tr>
              <tr><td style="padding: 6px 0; color: #6b7280;">Expiry Date</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(expiryIso)} (${escapeHtml(daysText)})</td></tr>
              ${row.order_id ? `<tr><td style="padding: 6px 0; color: #6b7280;">Order ID</td><td style="padding: 6px 0;">${escapeHtml(String(row.order_id))}</td></tr>` : ''}
            </table>
            ${customMessage ? `<div style="margin-top: 14px; padding: 12px 14px; background: #f8fafc; border-left: 3px solid #2563eb; border-radius: 4px;">${escapeHtml(customMessage)}</div>` : ''}
          </div>
        </div>
      `;
      const text = [
        `Renewal Reminder: ${renewalCode}`,
        `Client: ${clientName}`,
        `Product: ${productName}`,
        `Expiry Date: ${expiryIso} (${daysText})`,
        row.order_id ? `Order ID: ${row.order_id}` : '',
        customMessage ? `Message: ${customMessage}` : '',
      ].filter(Boolean).join('\n');

      const emailRes = await sendResendEmail({
        category: 'contract_renewal_reminder',
        to: validRecipients,
        subject,
        html,
        text,
      });

      if (!emailRes.sent) {
        continue;
      }

      const nextSentKeys = [
        ...new Set([
          ...existingSentKeys,
          ...dueMilestones.map((daysBefore) => `${expiryIso}:${daysBefore}`),
        ]),
      ];

      await admin
        .from('client_renewals')
        .update({
          sent_reminder_keys: nextSentKeys,
          last_reminded_at: new Date().toISOString(),
        })
        .eq('id', row.id);

      await writeAudit(admin, {
        actor_user_id: actorUserId,
        action: 'renewal_reminder_sent',
        entity_type: 'client_renewal',
        entity_id: String(row.id),
        metadata: {
          renewal_code: renewalCode,
          recipients: validRecipients,
          days_left: daysLeft,
          milestones: dueMilestones,
          provider_id: emailRes.providerId || null,
        },
      });

      sentCount++;
    }

    return json(req, {
      ok: true,
      today: todayIso,
      checked,
      sent: sentCount,
      skipped,
    });
  } catch (err) {
    return mapErrorToHttpResponse(req, err, 'process_renewal_reminders');
  }
});
