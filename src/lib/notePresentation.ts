export type NoteTeamKind = "vendor_team" | "client" | "nido_team" | "ordering_team" | "system";

export interface NotePresentation {
  kind: NoteTeamKind;
  label: string;
  color: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  displayAuthorWithRole: string;
}

const USER_COLOR_PALETTE = [
  "#2563eb", // Royal Blue
  "#0f766e", // Teal
  "#7c3aed", // Violet
  "#e11d48", // Rose
  "#059669", // Emerald
  "#4f46e5", // Indigo
  "#0891b2", // Cyan
  "#c026d3", // Fuchsia
  "#ea580c", // Orange
  "#db2777", // Pink
  "#0284c7", // Sky
  "#15803d", // Forest Green
];

function hashUserColor(author: string): string {
  const key = String(author || "").trim().toLowerCase();
  if (!key) return USER_COLOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return USER_COLOR_PALETTE[hash % USER_COLOR_PALETTE.length];
}

export function isSystemGeneratedNote(note: {
  author?: string;
  kind?: string;
}): boolean {
  const authorLower = String(note?.author || "").trim().toLowerCase();
  if (
    authorLower === "system" ||
    authorLower === "auto assignment" ||
    authorLower === "nido platform" ||
    authorLower === "nido system"
  ) {
    return true;
  }
  return note?.kind === "status-change" || note?.kind === "activity";
}

export function resolveNoteAuthorWithRole(
  author: string,
  users: Array<{ name?: string; email?: string; role?: string }> = [],
  fallbackRole?: string,
): string {
  const cleanAuthor = String(author || "System").trim() || "System";
  if (/\([^)]+\)\s*$/.test(cleanAuthor)) {
    return cleanAuthor;
  }
  const lower = cleanAuthor.toLowerCase();
  if (lower === "system" || lower === "auto assignment") {
    return `${cleanAuthor} (System Generated)`;
  }
  const matched = users.find(
    (u) =>
      String(u?.name || "").trim().toLowerCase() === lower ||
      String(u?.email || "").trim().toLowerCase() === lower,
  );
  const role = String(matched?.role || fallbackRole || "").trim();
  return role ? `${cleanAuthor} (${role})` : cleanAuthor;
}

function isInternalRoleLabel(roleText: string): boolean {
  const r = roleText.trim().toLowerCase();
  if (!r) return false;
  return (
    r.includes("system owner") ||
    r.includes("platform admin") ||
    r.includes("super admin") ||
    r.includes("procurement") ||
    r.includes("vendor coordinator") ||
    r.includes("vendor management") ||
    r.includes("finance") ||
    r.includes("operations") ||
    r.includes("accounts") ||
    r.includes("support") ||
    r.includes("manager") ||
    r.includes("executive") ||
    r.includes("lead") ||
    r.includes("director") ||
    r.includes("nido")
  );
}

function isClientNoteAuthor(
  rawAuthor: string,
  users: Array<{ name?: string; email?: string; role?: string }>,
  fallbackRole?: string,
): boolean {
  const trimmed = rawAuthor.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed) return false;
  if (lower === "client" || lower.startsWith("client (")) return true;

  const parenMatch = trimmed.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
  const baseName = (parenMatch ? parenMatch[1] : trimmed).trim().toLowerCase();
  const parenPart = (parenMatch ? parenMatch[2] : "").trim();

  const matchesInternalUser = users.some((u) => {
    const uName = String(u?.name || "").trim().toLowerCase();
    const uEmail = String(u?.email || "").trim().toLowerCase();
    return uName === lower || uEmail === lower || uName === baseName;
  });
  if (matchesInternalUser) return false;

  if (parenPart) {
    if (parenPart.toLowerCase() === "client" || parenPart.toLowerCase() === "portal user") {
      return true;
    }
    if (isInternalRoleLabel(parenPart)) return false;
    // Client notes are formatted as "Company Name (Requester Name)"
    return true;
  }

  if (fallbackRole && fallbackRole.trim().toLowerCase() === "client") {
    return true;
  }
  return false;
}

export function getNotePresentation(
  note: {
    text?: string;
    author?: string;
    kind?: string;
    color?: string;
  },
  users: Array<{ name?: string; email?: string; role?: string }> = [],
  fallbackRole?: string,
): NotePresentation {
  const text = String(note?.text || "").trim();
  const isSystem = isSystemGeneratedNote(note);
  const isVendorNote = /^\[(?:PO|VO)-[A-Za-z0-9_-]+\]/i.test(text);
  const displayAuthorWithRole = resolveNoteAuthorWithRole(
    note?.author || "System",
    users,
    fallbackRole,
  );

  if (isSystem) {
    const isStatusChange = note?.kind === "status-change";
    return {
      kind: "system",
      label: "System Generated",
      color: isStatusChange ? "#b45309" : "#475569",
      badgeBg: isStatusChange ? "#fef3c7" : "#f1f5f9",
      badgeText: isStatusChange ? "#92400e" : "#334155",
      badgeBorder: isStatusChange ? "#fcd34d" : "#cbd5e1",
      displayAuthorWithRole,
    };
  }

  const userColor = hashUserColor(note?.author || "");

  if (isVendorNote) {
    return {
      kind: "vendor_team",
      label: "Vendor Team",
      color: userColor,
      badgeBg: "#ccfbf1",
      badgeText: "#115e59",
      badgeBorder: "#5eead4",
      displayAuthorWithRole,
    };
  }

  if (isClientNoteAuthor(note?.author || "", users, fallbackRole)) {
    return {
      kind: "client",
      label: "Client",
      color: userColor,
      badgeBg: "#dcfce7",
      badgeText: "#166534",
      badgeBorder: "#86efac",
      displayAuthorWithRole,
    };
  }

  return {
    kind: "nido_team",
    label: "NIDO Team",
    color: userColor,
    badgeBg: "#dbeafe",
    badgeText: "#1e40af",
    badgeBorder: "#93c5fd",
    displayAuthorWithRole,
  };
}

export function isProvisionedOrDeliveredStatusNote(note: {
  kind?: string;
  text?: string;
  bold?: boolean;
}): boolean {
  if (note?.bold) return true;
  const text = String(note?.text || "");
  if (note?.kind !== "status-change") {
    return /\bstatus\s+changed\s+from\s+.+\s+to\s+(?:Provisioned|Delivered)\b/i.test(text);
  }
  return /\b(?:to\s+Provisioned|to\s+Delivered|marked\s+as\s+Provisioned|marked\s+as\s+Delivered|Provisioned|Delivered)\b/i.test(
    text,
  );
}

export function isVendorOrderOnlyNote(note: { text?: string }): boolean {
  return /^\s*\[(?:PO|VO)-[A-Za-z0-9_-]+\]/i.test(String(note?.text || ""));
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
 * Deduplicate notes by id and sort newest -> oldest
 * so Order Details and Vendor Order Detail show the most recent updates on top.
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
    const diff = extractNoteTimestampMs(b) - extractNoteTimestampMs(a);
    if (diff !== 0) return diff;
    return String(b.id || "").localeCompare(String(a.id || ""));
  });
}
