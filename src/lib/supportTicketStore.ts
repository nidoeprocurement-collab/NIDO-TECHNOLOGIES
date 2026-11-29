// Shared store for support tickets; syncs with Supabase `public.support_tickets`
// while preserving synchronous read compatibility for existing UI & tests.

import {
  fetchSupportTicketsFromSupabase,
  isValidUuid,
  runBackgroundSupabaseSync,
  upsertSupportTicketInSupabase,
} from "./stage6bModulesApi";

export interface SupportTicket {
  id: string;
  number: string;
  subject: string;
  status: string;   // "open" | "in_progress" | "resolved"
  priority: string; // "high" | "medium" | "low"
  created: string;  // YYYY-MM-DD
  clientId?: string;
  clientName?: string;
  createdBy?: string;
  createdById?: string;
  createdByEmail?: string;
  department?: string;
  assignedTo?: string;
  assignedRole?: string;
}

const KEY = "nido_support_tickets";
let cachedTickets: SupportTicket[] | null = null;

export async function hydrateSupportTicketsFromSupabase(): Promise<SupportTicket[]> {
  try {
    const rows = await fetchSupportTicketsFromSupabase();
    const mapped: SupportTicket[] = rows.map((r) => ({
      id: r.id,
      number: r.ticket_number,
      subject: r.subject,
      status: r.status,
      priority: r.priority,
      created: r.created_date,
      clientId: r.client_id ?? undefined,
      clientName: r.client_name || undefined,
      createdBy: r.created_by_name ?? undefined,
      createdById: r.created_by_id ?? undefined,
      createdByEmail: r.created_by_email ?? undefined,
      department: r.department ?? undefined,
      assignedTo: r.assigned_to ?? undefined,
      assignedRole: r.assigned_role ?? undefined,
    }));
    cachedTickets = mapped;
    window.dispatchEvent(new CustomEvent("supportTicketsUpdated"));
    return mapped;
  } catch {
    return getSupportTickets();
  }
}

export function getSupportTickets(): SupportTicket[] {
  if (cachedTickets) return cachedTickets;
  try {
    const summaryRaw = localStorage.getItem(KEY);
    const rawTickets = localStorage.getItem("nido_support_tickets_v1");
    const summary = summaryRaw ? JSON.parse(summaryRaw) as SupportTicket[] : [];
    const detailed = rawTickets ? JSON.parse(rawTickets) as SupportTicket[] : [];
    const byId = new Map<string, SupportTicket>();

    detailed.forEach((ticket) => {
      if (ticket?.id) byId.set(ticket.id, ticket);
    });
    summary.forEach((ticket) => {
      if (!ticket?.id) return;
      const original = byId.get(ticket.id);
      byId.set(ticket.id, {
        ...original,
        ...ticket,
        createdBy: ticket.createdBy || original?.createdBy,
        createdById: ticket.createdById || original?.createdById,
        createdByEmail: ticket.createdByEmail || original?.createdByEmail,
      });
    });
    return Array.from(byId.values());
  } catch {
    return [];
  }
}

export function saveSupportTickets(tickets: SupportTicket[]): void {
  if (cachedTickets !== null) cachedTickets = tickets;
  try {
    localStorage.setItem(KEY, JSON.stringify(tickets));
    window.dispatchEvent(new CustomEvent("supportTicketsUpdated"));
  } catch {
    // ignore
  }
  tickets.forEach((t) => {
    runBackgroundSupabaseSync("support ticket", () =>
      upsertSupportTicketInSupabase({
        id: isValidUuid(t.id) ? t.id : crypto.randomUUID(),
        ticket_number: t.number || t.id,
        client_id: isValidUuid(t.clientId) ? t.clientId : null,
        client_name: t.clientName ?? "",
        subject: t.subject,
        description: "",
        category: "General",
        priority: t.priority || "medium",
        status: t.status || "open",
        created_date: t.created || new Date().toISOString().slice(0, 10),
        created_by_name: t.createdBy ?? null,
        created_by_id: t.createdById ?? null,
        created_by_email: t.createdByEmail ?? null,
        department: t.department ?? null,
        assigned_to: t.assignedTo ?? null,
        assigned_role: t.assignedRole ?? null,
        resolution_notes: "",
        comments: [],
        attachments: [],
        history: [],
      }),
    );
  });
}
