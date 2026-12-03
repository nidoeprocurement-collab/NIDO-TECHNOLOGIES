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

function computeNextRunIso(fromIso: string, frequency: string | null): string {
  const baseMs = Math.max(Date.parse(fromIso) || Date.now(), Date.now());
  const next = new Date(baseMs);
  switch (frequency) {
    case 'Daily':
      next.setUTCDate(next.getUTCDate() + 1);
      break;
    case 'Weekly':
      next.setUTCDate(next.getUTCDate() + 7);
      break;
    default:
      next.setUTCMonth(next.getUTCMonth() + 1);
      break;
  }
  return next.toISOString();
}

function escapeCsvCell(val: unknown): string {
  const str = val === null || val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function rowsToCsvBase64(rows: Record<string, unknown>[], fallbackHeaders: string[]): string {
  const headers = rows.length > 0 ? Object.keys(rows[0]) : fallbackHeaders;
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(',')),
  ];
  const csv = lines.join('\r\n');
  const bytes = new TextEncoder().encode(csv);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

async function fetchAuthoritativeReportRows(
  admin: ReturnType<typeof createAdminClient>,
  moduleName: string,
  clientId: string | null,
  isClientPortalOwner: boolean,
): Promise<{ rows: Record<string, unknown>[]; headers: string[] }> {
  const mod = String(moduleName || '').toLowerCase();
  const scopeClient = isClientPortalOwner && clientId ? clientId : null;

  if (mod.includes('purchase order') || mod.includes('vendor order')) {
    if (scopeClient) return { rows: [], headers: ['po_number', 'vendor_name', 'status', 'grand_total', 'created_at'] };
    const { data } = await admin.from('purchase_orders').select('po_number,order_number,vendor_name,status,grand_total,created_at').order('created_at', { ascending: false }).limit(500);
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['po_number', 'order_number', 'vendor_name', 'status', 'grand_total', 'created_at'] };
  }
  if (mod.includes('bill')) {
    if (scopeClient) return { rows: [], headers: ['bill_number', 'vendor_name', 'status', 'grand_total', 'outstanding_balance', 'bill_date'] };
    const { data } = await admin.from('vendor_bills').select('bill_number,vendor_name,po_number,status,grand_total,tds_amount,amount_paid,outstanding_balance,bill_date').order('created_at', { ascending: false }).limit(500);
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['bill_number', 'vendor_name', 'po_number', 'status', 'grand_total', 'tds_amount', 'amount_paid', 'outstanding_balance', 'bill_date'] };
  }
  if (mod.includes('invoice')) {
    let q = admin.from('client_invoices').select('invoice_number,client_name,status,grand_total,amount_received,outstanding_amount,invoice_date,due_date').order('created_at', { ascending: false }).limit(500);
    if (scopeClient) q = q.eq('client_id', scopeClient);
    const { data } = await q;
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['invoice_number', 'client_name', 'status', 'grand_total', 'amount_received', 'outstanding_amount', 'invoice_date', 'due_date'] };
  }
  if (mod.includes('order')) {
    let q = admin.from('procurement_orders').select('order_number,client_name,status,grand_total,created_at').order('created_at', { ascending: false }).limit(500);
    if (scopeClient) q = q.eq('client_id', scopeClient);
    const { data } = await q;
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['order_number', 'client_name', 'status', 'grand_total', 'created_at'] };
  }
  if (mod.includes('expense')) {
    if (scopeClient) return { rows: [], headers: ['expense_date', 'expense_account', 'vendor_name', 'amount', 'status'] };
    const { data } = await admin.from('expenses').select('expense_date,expense_account,vendor_name,amount,tax_amount,status').order('created_at', { ascending: false }).limit(500);
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['expense_date', 'expense_account', 'vendor_name', 'amount', 'tax_amount', 'status'] };
  }
  if (mod.includes('ticket')) {
    let q = admin.from('support_tickets').select('ticket_number,client_name,subject,priority,status,created_at').order('created_at', { ascending: false }).limit(500);
    if (scopeClient) q = q.eq('client_id', scopeClient);
    const { data } = await q;
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['ticket_number', 'client_name', 'subject', 'priority', 'status', 'created_at'] };
  }
  if (mod.includes('sla')) {
    if (scopeClient) return { rows: [], headers: ['module', 'entity_reference', 'severity', 'resolved', 'message', 'created_at'] };
    const { data } = await admin.from('sla_alerts').select('module,entity_reference,severity,resolved,message,created_at').order('created_at', { ascending: false }).limit(500);
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['module', 'entity_reference', 'severity', 'resolved', 'message', 'created_at'] };
  }
  if (mod.includes('payment')) {
    let q = admin.from('financial_transactions').select('transaction_reference,ledger_type,party_name,payment_method,amount,status,payment_date').order('created_at', { ascending: false }).limit(500);
    if (scopeClient) q = q.eq('client_id', scopeClient);
    const { data } = await q;
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['transaction_reference', 'ledger_type', 'party_name', 'payment_method', 'amount', 'status', 'payment_date'] };
  }
  if (mod.includes('contract')) {
    let q = admin.from('client_contracts').select('contract_code,contract_name,client_name,status,start_date,end_date').order('created_at', { ascending: false }).limit(500);
    if (scopeClient) q = q.eq('client_id', scopeClient);
    const { data } = await q;
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['contract_code', 'contract_name', 'client_name', 'status', 'start_date', 'end_date'] };
  }
  if (mod.includes('renewal')) {
    let q = admin.from('client_renewals').select('client_name,product_name,status,renewal_date,license_ref').order('renewal_date', { ascending: true }).limit(500);
    if (scopeClient) q = q.eq('client_id', scopeClient);
    const { data } = await q;
    return { rows: (data ?? []) as Record<string, unknown>[], headers: ['client_name', 'product_name', 'status', 'renewal_date', 'license_ref'] };
  }
  return { rows: [], headers: ['module', 'note'] };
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
        throw new HttpError(403, 'Only active internal NIDO users or scheduled cron can run report worker.');
      }
      actorUserId = user.id;
    }

    const nowIso = new Date().toISOString();
    const { data: dueReports, error: dueErr } = await admin
      .from('saved_reports')
      .select('*')
      .eq('is_scheduled', true)
      .eq('schedule_status', 'Active')
      .not('next_run_at', 'is', null)
      .lte('next_run_at', nowIso)
      .limit(25);

    if (dueErr) {
      throw new HttpError(500, dueErr.message || 'Unable to query due scheduled reports.');
    }

    let processed = 0;
    let delivered = 0;
    let failed = 0;

    for (const rep of dueReports ?? []) {
      const recipientsRaw = Array.isArray(rep.recipients) ? rep.recipients : [];
      const recipients = recipientsRaw
        .map((r: unknown) => String(r || '').trim().toLowerCase())
        .filter(Boolean);

      if (recipients.length === 0) {
        continue;
      }

      // Verify owner & client tenant ownership match
      const { data: ownerProfile } = await admin
        .from('app_user_profiles')
        .select('auth_user_id, client_id, user_type, status')
        .eq('auth_user_id', rep.owner_user_id)
        .maybeSingle();

      if (!ownerProfile || ownerProfile.status !== 'Active') {
        failed++;
        continue;
      }
      if (rep.client_id && ownerProfile.user_type === 'client_portal' && ownerProfile.client_id !== rep.client_id) {
        failed++;
        continue;
      }

      // Duplicate dispatch guard for this scheduled window
      const { data: existingRun } = await admin
        .from('report_execution_history')
        .select('id')
        .eq('report_id', rep.id)
        .eq('status', 'Completed')
        .gte('executed_at', rep.next_run_at)
        .limit(1)
        .maybeSingle();

      if (existingRun) {
        continue;
      }

      // Validate all recipient emails
      const validRecipients: string[] = [];
      let invalidRecipientError: string | null = null;
      for (const email of recipients.slice(0, 20)) {
        try {
          validateEmail(email);
          validRecipients.push(email);
        } catch (err) {
          invalidRecipientError = err instanceof Error ? err.message : 'Invalid recipient email.';
          break;
        }
      }

      let status = 'Failed';
      let errorMessage: string | null = invalidRecipientError;
      let rowCount = 0;

      if (!invalidRecipientError && validRecipients.length > 0) {
        const dataset = await fetchAuthoritativeReportRows(
          admin,
          String(rep.module || ''),
          rep.client_id ?? null,
          ownerProfile.user_type === 'client_portal',
        );
        rowCount = dataset.rows.length;
        const safeSlug = String(rep.title || 'nido-report')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'nido-report';
        const csvBase64 = rowsToCsvBase64(dataset.rows, dataset.headers);

        const sendRes = await sendResendEmail({
          category: 'scheduled_report_delivery',
          to: validRecipients,
          subject: `Scheduled Report: ${rep.title} (${rep.module})`,
          html: `<p>Your scheduled NIDO report <strong>${String(rep.title).replace(/</g, '&lt;')}</strong> (${String(rep.report_type).replace(/</g, '&lt;')}) is attached.</p><p>Rows included: <strong>${rowCount}</strong> · Frequency: ${String(rep.frequency || 'Weekly')}</p>`,
          text: `Scheduled NIDO report: ${rep.title} (${rep.report_type}). Rows included: ${rowCount}.`,
          attachments: [
            {
              filename: `${safeSlug}-${nowIso.slice(0, 10)}.csv`,
              content: csvBase64,
              contentType: 'text/csv',
            },
          ],
        });

        if (sendRes.sent && sendRes.providerId) {
          status = 'Completed';
          errorMessage = `Provider accepted (ID: ${sendRes.providerId})`;
          delivered++;
        } else {
          status = 'Failed';
          errorMessage = sendRes.error || 'Email delivery provider rejected or is not configured.';
          failed++;
        }
      } else {
        failed++;
      }

      await admin.from('report_execution_history').insert({
        report_id: rep.id,
        owner_user_id: rep.owner_user_id,
        client_id: rep.client_id,
        report_name: rep.title,
        report_type: rep.report_type,
        module: rep.module,
        format: 'CSV',
        delivery: 'Email',
        status,
        row_count: rowCount,
        error_message: errorMessage,
        executed_at: nowIso,
      });

      const nextRunIso = computeNextRunIso(rep.next_run_at, rep.frequency);
      await admin
        .from('saved_reports')
        .update({
          last_run_at: nowIso,
          next_run_at: nextRunIso,
          updated_at: nowIso,
        })
        .eq('id', rep.id);

      processed++;
    }

    await writeAudit(admin, {
      event_type: 'scheduled_reports_worker_run',
      outcome: 'success',
      actor_auth_user_id: actorUserId,
      target_scope: 'nido_internal',
      details: { processed, delivered, failed },
    });

    return json(req, { processed, delivered, failed }, 200);
  } catch (err) {
    return mapErrorToHttpResponse(req, err);
  }
});
