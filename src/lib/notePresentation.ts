export type NoteTeamKind = "vendor_team" | "ordering_team";

export interface NoteTeamStyle {
  kind: NoteTeamKind;
  label: string;
  color: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
}

const VENDOR_TEAM_STYLE: NoteTeamStyle = {
  kind: "vendor_team",
  label: "Vendor Team",
  color: "#0f766e",
  badgeBg: "#ccfbf1",
  badgeText: "#115e59",
  badgeBorder: "#5eead4",
};

const ORDERING_TEAM_STYLE: NoteTeamStyle = {
  kind: "ordering_team",
  label: "Ordering Team",
  color: "#2563eb",
  badgeBg: "#dbeafe",
  badgeText: "#1e40af",
  badgeBorder: "#93c5fd",
};

export function getNoteTeamStyle(note: {
  text?: string;
  author?: string;
  color?: string;
}): NoteTeamStyle {
  const text = String(note?.text || "").trim();
  if (/^\[(?:PO|VO)-[A-Za-z0-9_-]+\]/i.test(text)) {
    return VENDOR_TEAM_STYLE;
  }
  if (note?.color === VENDOR_TEAM_STYLE.color) {
    return VENDOR_TEAM_STYLE;
  }
  return ORDERING_TEAM_STYLE;
}

export function extractNoteTimestampMs(note: {
  id?: string;
  createdAt?: string;
  date?: string;
}): number {
  if (note?.createdAt) {
    const parsedCreated = Date.parse(note.createdAt);
    if (Number.isFinite(parsedCreated)) return parsedCreated;
  }
  if (note?.date) {
    const parsedDate = Date.parse(note.date);
    if (Number.isFinite(parsedDate)) return parsedDate;
  }
  const idMatch = String(note?.id || "").match(/(\d{13})/);
  if (idMatch) {
    const fromId = Number(idMatch[1]);
    if (Number.isFinite(fromId)) return fromId;
  }
  return 0;
}

/**
 * Deduplicate notes by id and sort sequentially (oldest -> newest)
 * so Order Details and Vendor Order Detail show the exact same timeline.
 */
export function sortNotesSequentially<
  T extends { id?: string; createdAt?: string; date?: string },
>(notes: T[]): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const item of notes) {
    if (!item) continue;
    const key = String(item.id || "");
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    deduped.push(item);
  }
  return deduped.sort((a, b) => {
    const diff = extractNoteTimestampMs(a) - extractNoteTimestampMs(b);
    if (diff !== 0) return diff;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
}
