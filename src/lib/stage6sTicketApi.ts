import { supabase } from '@/lib/supabase';
import { hasAuthenticatedSupabaseSession } from '@/lib/financeApi';
import { notifyBusinessEvent } from '@/lib/businessNotifications';

export interface DbTicketMessageRow {
  id: string;
  ticket_id: string;
  client_id: string | null;
  sender_user_id: string | null;
  sender_name: string;
  sender_role: string;
  message_type: 'message' | 'internal_note' | 'system';
  body: string;
  attachments: unknown[];
  idempotency_key: string | null;
  created_at: string;
}

export interface DbTicketSummaryRow {
  id: string;
  ticket_number: string;
  client_id: string | null;
  client_name: string;
  subject: string;
  description: string;
  priority: string;
  status: string;
  cc_users: string[] | null;
  history: Array<Record<string, unknown>> | null;
  updated_at: string;
}

export async function fetchTicketByNumberOrIdFromSupabase(
  ticketIdOrNumber: string,
): Promise<DbTicketSummaryRow | null> {
  if (!(await hasAuthenticatedSupabaseSession())) return null;
  const isUuid = /^[0-9a-f-]{36}$/i.test(ticketIdOrNumber);
  const query = supabase
    .from('support_tickets')
    .select(
      'id,ticket_number,client_id,client_name,subject,description,priority,status,cc_users,history,updated_at',
    );
  const { data, error } = isUuid
    ? await query.eq('id', ticketIdOrNumber).maybeSingle()
    : await query.eq('ticket_number', ticketIdOrNumber).maybeSingle();
  if (error) throw new Error(error.message || 'Unable to load support ticket.');
  return (data as DbTicketSummaryRow | null) ?? null;
}

export async function fetchTicketMessagesFromSupabase(
  ticketUuid: string,
): Promise<DbTicketMessageRow[]> {
  if (!(await hasAuthenticatedSupabaseSession())) return [];
  const { data, error } = await supabase
    .from('support_ticket_messages')
    .select('*')
    .eq('ticket_id', ticketUuid)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message || 'Unable to load ticket conversation.');
  return Array.isArray(data) ? (data as DbTicketMessageRow[]) : [];
}

export async function postTicketMessageToSupabase(input: {
  ticketId: string;
  ticketNumber: string;
  clientId?: string | null;
  senderName: string;
  senderRole: string;
  body: string;
  messageType?: 'message' | 'internal_note' | 'system';
  idempotencyKey: string;
}): Promise<DbTicketMessageRow> {
  const { data: sessionData } = await supabase.auth.getSession();
  const uid = sessionData?.session?.user?.id ?? null;
  const { data, error } = await supabase
    .from('support_ticket_messages')
    .upsert(
      {
        ticket_id: input.ticketId,
        client_id: input.clientId ?? null,
        sender_user_id: uid,
        sender_name: input.senderName,
        sender_role: input.senderRole,
        message_type: input.messageType ?? 'message',
        body: input.body,
        idempotency_key: input.idempotencyKey,
      },
      { onConflict: 'idempotency_key' },
    )
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save ticket reply.');

  void notifyBusinessEvent({
    category: 'support_ticket_update',
    title: `Ticket ${input.ticketNumber} updated`,
    message: `${input.senderName} replied to ticket ${input.ticketNumber}.`,
    referenceType: 'support_ticket',
    referenceId: input.ticketId,
  });

  return data as DbTicketMessageRow;
}

export async function updateTicketMetadataInSupabase(input: {
  ticketId: string;
  ticketNumber: string;
  priority?: string;
  status?: string;
  ccUsers?: string[];
  auditSummary?: string;
  actorName?: string;
}): Promise<void> {
  if (!(await hasAuthenticatedSupabaseSession())) return;
  const patch: Record<string, unknown> = {};
  if (input.priority !== undefined) patch.priority = input.priority.toLowerCase();
  if (input.status !== undefined) patch.status = input.status.toLowerCase().replace(/ /g, '_');
  if (input.ccUsers !== undefined) patch.cc_users = input.ccUsers;

  if (input.auditSummary) {
    const { data: existing } = await supabase
      .from('support_tickets')
      .select('history')
      .eq('id', input.ticketId)
      .maybeSingle();
    const prevHistory = Array.isArray(existing?.history) ? existing.history : [];
    patch.history = [
      ...prevHistory,
      {
        id: `hist-${Date.now()}`,
        at: new Date().toISOString(),
        actor: input.actorName || 'Support User',
        action: input.auditSummary,
      },
    ];
  }

  const { error } = await supabase
    .from('support_tickets')
    .update(patch)
    .eq('id', input.ticketId);
  if (error) throw new Error(error.message || 'Unable to update ticket.');

  if (input.auditSummary) {
    void notifyBusinessEvent({
      category: 'support_ticket_update',
      title: `Ticket ${input.ticketNumber} updated`,
      message: input.auditSummary,
      referenceType: 'support_ticket',
      referenceId: input.ticketId,
    });
  }
}
