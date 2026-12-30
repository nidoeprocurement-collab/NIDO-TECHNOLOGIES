import { appendOrderNoteInSupabase } from "@/lib/ordersApi";

export type ActivityEventType = "activity" | "status-change";

export interface ActivityNote {
  id: string;
  author: string;
  initials?: string;
  color?: string;
  date: string;
  text: string;
  visibility: string;
  kind?: ActivityEventType;
  bold?: boolean;
}

const orderNotesKey = (orderId: string) => `nido_notes_${orderId}`;

function formatDate(date = new Date()): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }) + " " + date.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

let activeActivityActor: string | null = null;

export function setActivityActorName(name: string | null | undefined): void {
  const trimmed = typeof name === "string" ? name.trim() : "";
  activeActivityActor = trimmed || null;
}

export function getActivityActor(fallback = "System"): string {
  if (activeActivityActor) return activeActivityActor;
  try {
    const session = JSON.parse(localStorage.getItem("nido_user") || "null");
    return session?.name || session?.email || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Formats client-side note/activity authors as "Client Name (User Name)",
 * matching the format used when an order is placed.
 */
export function formatClientNoteActor(
  clientName?: string | null,
  userName?: string | null,
  fallback = "Client",
): string {
  const client = typeof clientName === "string" ? clientName.trim() : "";
  const user = typeof userName === "string" ? userName.trim() : "";
  if (client && user && client !== user) {
    return `${client} (${user})`;
  }
  return client || user || fallback;
}

export function createActivityNote(
  text: string,
  options: {
    actor?: string;
    eventType?: ActivityEventType;
    visibility?: string;
    id?: string;
    date?: string;
    bold?: boolean;
  } = {},
): ActivityNote {
  const actor = options.actor?.trim() || getActivityActor();
  const initials = actor
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0])
    .join("")
    .toUpperCase() || "SY";
  return {
    id: options.id || `activity_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    author: actor,
    initials,
    color: options.eventType === "status-change" ? "#d97706" : "#6b7280",
    date: options.date || formatDate(),
    text,
    visibility: options.visibility || "Internal Note",
    kind: options.eventType || "activity",
    ...(options.bold ? { bold: true } : {}),
  };
}

export function readOrderNotes(orderId: string): ActivityNote[] {
  if (!orderId) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(orderNotesKey(orderId)) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendOrderActivity(
  orderId: string,
  text: string,
  options: Parameters<typeof createActivityNote>[1] = {},
): ActivityNote | null {
  if (!orderId || !text.trim()) return null;
  const note = createActivityNote(text, options);
  const notes = readOrderNotes(orderId);
  if (notes.some(existing => existing.id === note.id)) return note;
  try {
    localStorage.setItem(orderNotesKey(orderId), JSON.stringify([note, ...notes]));
    window.dispatchEvent(new CustomEvent("orderNotesUpdated", { detail: { orderId } }));
  } catch {
    // The business action should not fail because the optional audit trail
    // could not be written.
  }
  void appendOrderNoteInSupabase({
    orderIdOrNumber: orderId,
    eventId: note.id,
    eventType: note.kind || "activity",
    noteText: note.text,
    visibility: note.visibility === "Internal Note" ? "Internal Note" : "External Note",
    actorName: note.author,
  }).catch(() => undefined);
  return note;
}

export function appendOrderActivityOnce(
  orderId: string,
  eventId: string,
  text: string,
  options: Parameters<typeof createActivityNote>[1] = {},
): ActivityNote | null {
  if (!orderId || !eventId) return null;
  const existing = readOrderNotes(orderId);
  if (existing.some(note => note.id === eventId)) return null;
  if (
    eventId === `activity_assignment_${orderId}` &&
    existing.some(note => /automatically assigned to/i.test(String(note.text || "")))
  ) {
    return null;
  }
  return appendOrderActivity(orderId, text, { ...options, id: eventId });
}

export function formatActivityDate(date = new Date()): string {
  return formatDate(date);
}