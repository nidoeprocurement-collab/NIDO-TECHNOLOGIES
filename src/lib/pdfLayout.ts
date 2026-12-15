import type jsPDF from 'jspdf';

/**
 * Ensures at least `neededHeight` points remain on the current PDF page.
 * If not, adds a new page and returns `margin` so subsequent blocks start
 * cleanly at the top of the new page with no empty gap or bottom-edge overlap.
 */
export function ensurePdfSpace(
  doc: jsPDF,
  currentY: number,
  neededHeight: number,
  margin: number,
): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (currentY + neededHeight > pageHeight - margin) {
    doc.addPage();
    return margin;
  }
  return currentY;
}

/**
 * Normalizes a comma/newline-separated address into a single comma-joined
 * string and wraps it to `maxWidth` so company, vendor, billing, and shipping
 * blocks stay compact (typically 5–7 lines total including header/contact lines).
 */
export function formatPdfAddressLines(
  doc: jsPDF,
  value: string | undefined,
  maxWidth: number,
  fontSize = 8.5,
): string[] {
  const normalized = (value || '')
    .replace(/\r?\n+/g, ', ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/^,\s*|,\s*$/g, '')
    .trim();
  if (!normalized) return [];
  doc.setFont('helvetica', 'normal').setFontSize(fontSize);
  const wrapped = doc.splitTextToSize(normalized, Math.max(40, maxWidth));
  return Array.isArray(wrapped)
    ? wrapped.map((line) => String(line).trim()).filter(Boolean)
    : [String(wrapped).trim()].filter(Boolean);
}
