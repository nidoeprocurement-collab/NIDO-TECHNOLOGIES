import writeXlsxFile from 'write-excel-file/browser';
import readXlsxFile from 'read-excel-file/browser';

type ExcelCell = {
  value: string | number | boolean | null;
  fontWeight?: 'bold';
};

function toExcelRows(aoa: unknown[][], boldHeaderRowIndex = 0): ExcelCell[][] {
  return aoa.map((row, rowIdx) =>
    row.map((cell) => ({
      value: cell === null || cell === undefined ? '' : typeof cell === 'object' ? JSON.stringify(cell) : String(cell),
      ...(rowIdx === boldHeaderRowIndex ? { fontWeight: 'bold' as const } : {}),
    })),
  );
}

async function blobToArrayBuffer(blob: unknown): Promise<ArrayBuffer> {
  if (blob instanceof ArrayBuffer) {
    return blob;
  }
  if (ArrayBuffer.isView(blob)) {
    return blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) as ArrayBuffer;
  }
  const maybeBlob = blob as Blob & { stream?: () => ReadableStream<Uint8Array> };
  if (maybeBlob && typeof maybeBlob.arrayBuffer === 'function') {
    return maybeBlob.arrayBuffer();
  }
  if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined' && maybeBlob instanceof Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read Blob as ArrayBuffer'));
      reader.readAsArrayBuffer(maybeBlob);
    });
  }
  if (typeof Response !== 'undefined' && maybeBlob) {
    return new Response(maybeBlob as BodyInit).arrayBuffer();
  }
  throw new Error(`Unsupported Excel output type: ${Object.prototype.toString.call(blob)}`);
}

const MAX_XLSX_IMPORT_BYTES = 15 * 1024 * 1024;

function sanitizeSheetName(name: string): string {
  const cleaned = String(name || 'Report')
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim();
  return (cleaned || 'Report').slice(0, 31);
}

export async function buildXlsxBase64(aoa: unknown[][], sheetName = 'Report', boldHeaderRowIndex = 0): Promise<string> {
  const result = await writeXlsxFile(toExcelRows(aoa, boldHeaderRowIndex), { sheet: sanitizeSheetName(sheetName) });
  const blobOrBuffer =
    result && typeof (result as unknown as { toBlob?: () => Promise<Blob> | Blob }).toBlob === 'function'
      ? await (result as unknown as { toBlob: () => Promise<Blob> | Blob }).toBlob()
      : result;
  const bytes = new Uint8Array(await blobToArrayBuffer(blobOrBuffer));
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export async function downloadXlsxFile(aoa: unknown[][], fileName: string, sheetName = 'Report', boldHeaderRowIndex = 0): Promise<void> {
  await writeXlsxFile(toExcelRows(aoa, boldHeaderRowIndex), {
    fileName,
    sheet: sanitizeSheetName(sheetName),
  });
}

function extractFirstSheetRows(parsed: unknown): unknown[][] {
  if (!Array.isArray(parsed) || parsed.length === 0) return [];
  const first = parsed[0];
  if (first && !Array.isArray(first) && typeof first === 'object' && 'data' in first) {
    const sheets = parsed as Array<{ data?: unknown }>;
    const nonEmpty = sheets.find((s) => Array.isArray(s.data) && s.data.length > 0);
    const chosen = nonEmpty ?? sheets[0];
    return Array.isArray(chosen?.data) ? (chosen.data as unknown[][]) : [];
  }
  return parsed as unknown[][];
}

async function readWorkbookRows(input: File | ArrayBuffer): Promise<unknown[][]> {
  if (typeof File !== 'undefined' && input instanceof File) {
    if (input.size === 0) {
      throw new Error('The selected Excel file is empty.');
    }
    if (input.size > MAX_XLSX_IMPORT_BYTES) {
      throw new Error('Excel file exceeds the 15 MB import limit.');
    }
    const lowerName = input.name.toLowerCase();
    if (lowerName && !lowerName.endsWith('.xlsx')) {
      throw new Error('Unsupported file format. Please upload a valid .xlsx Excel workbook.');
    }
  }
  try {
    return extractFirstSheetRows(await readXlsxFile(input));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to read Excel workbook: ${msg || 'Invalid or corrupted .xlsx file.'}`);
  }
}

export async function parseXlsxToObjects(input: File | ArrayBuffer): Promise<Record<string, string>[]> {
  const rows = await readWorkbookRows(input);
  if (!rows || rows.length === 0) return [];
  const headers = rows[0].map((cell) => String(cell ?? '').trim());
  if (headers.every((h) => !h)) {
    throw new Error('The Excel worksheet has an empty header row.');
  }
  return rows.slice(1).map((row) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = String(row[idx] ?? '').trim();
    });
    return obj;
  });
}

export async function parseXlsxToCsv(input: File | ArrayBuffer): Promise<string> {
  const rows = await readWorkbookRows(input);
  if (!rows || rows.length === 0) {
    throw new Error('The Excel workbook contains no rows.');
  }
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const text = cell === null || cell === undefined ? '' : String(cell);
          return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(','),
    )
    .join('\r\n');
}
