import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildXlsxBase64,
  parseXlsxToCsv,
  parseXlsxToObjects,
} from '@/lib/excelHelpers';
import {
  upsertBankAccountInSupabase,
  upsertSavedReportInSupabase,
} from '@/lib/stage6iTransactionAndReportApi';
import { supabase } from '@/lib/supabase';

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

describe('Stage 6J Excel Helpers Edge Cases', () => {
  it('round-trips Unicode, currency, commas, quotes, and sanitizes long sheet names', async () => {
    const aoa = [
      ['Client Name', 'Amount (INR)', 'Notes'],
      ['Acme — Bengaluru', '₹1,25,000', 'Line 1, "Quoted"'],
    ];
    const b64 = await buildXlsxBase64(aoa, 'Sales / Purchases: Q1-Q4 [2026] Extended Summary');
    const buf = base64ToArrayBuffer(b64);

    const objs = await parseXlsxToObjects(buf);
    expect(objs).toEqual([
      {
        'Client Name': 'Acme — Bengaluru',
        'Amount (INR)': '₹1,25,000',
        Notes: 'Line 1, "Quoted"',
      },
    ]);

    const csv = await parseXlsxToCsv(buf);
    expect(csv).toContain('Client Name,Amount (INR),Notes');
    expect(csv).toContain('"Line 1, ""Quoted"""');
  });

  it('rejects empty, oversized, unsupported extension, and corrupted workbooks cleanly', async () => {
    const emptyFile = new File([], 'empty.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    await expect(parseXlsxToObjects(emptyFile)).rejects.toThrow('empty');

    const badExt = new File(['a,b\n1,2'], 'clients.csv', { type: 'text/csv' });
    await expect(parseXlsxToObjects(badExt)).rejects.toThrow('Unsupported file format');

    const oversized = {
      name: 'huge.xlsx',
      size: 16 * 1024 * 1024,
    } as unknown as File;
    Object.setPrototypeOf(oversized, File.prototype);
    await expect(parseXlsxToObjects(oversized)).rejects.toThrow('15 MB');

    const corrupt = new TextEncoder().encode('not-a-valid-xlsx-zip').buffer;
    await expect(parseXlsxToObjects(corrupt)).rejects.toThrow('Unable to read Excel workbook');
  });

  it('rejects worksheets with an empty header row', async () => {
    const b64 = await buildXlsxBase64([
      ['', '   '],
      ['Row 1', 'Val 1'],
    ]);
    await expect(parseXlsxToObjects(base64ToArrayBuffer(b64))).rejects.toThrow('empty header row');
  });
});

describe('Stage 6J Stale-State Overwrite Protection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('skips overwriting bank account or saved report when server updated_at is newer', async () => {
    const bankId = '11111111-1111-4111-8111-111111111111';
    const reportId = '22222222-2222-4222-8222-222222222222';
    const upsertMock = vi.fn();

    const maybeSingleBank = vi.fn().mockResolvedValue({
      data: {
        id: bankId,
        account_holder_name: 'Server Newer Holder',
        bank_name: 'HDFC',
        account_number: '1234567890',
        ifsc_code: 'HDFC0000001',
        updated_at: '2026-11-29T12:00:00.000Z',
      },
      error: null,
    });
    const maybeSingleReport = vi.fn().mockResolvedValue({
      data: {
        id: reportId,
        owner_user_id: '33333333-3333-4333-8333-333333333333',
        title: 'Server Newer Report',
        report_type: 'Orders',
        module: 'Orders',
        updated_at: '2026-11-29T12:00:00.000Z',
      },
      error: null,
    });

    (supabase as unknown as { from: unknown }).from = vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: table === 'organization_bank_accounts' ? maybeSingleBank : maybeSingleReport,
        })),
      })),
      upsert: upsertMock,
    }));

    const bankResult = await upsertBankAccountInSupabase({
      id: bankId,
      account_holder_name: 'Stale Local Holder',
      bank_name: 'HDFC',
      account_number: '1234567890',
      ifsc_code: 'HDFC0000001',
      expected_updated_at: '2026-11-29T10:00:00.000Z',
    });
    expect(bankResult.account_holder_name).toBe('Server Newer Holder');

    const reportResult = await upsertSavedReportInSupabase({
      id: reportId,
      owner_user_id: '33333333-3333-4333-8333-333333333333',
      title: 'Stale Local Report',
      report_type: 'Orders',
      module: 'Orders',
      expected_updated_at: '2026-11-29T10:00:00.000Z',
    });
    expect(reportResult.title).toBe('Server Newer Report');
    expect(upsertMock).not.toHaveBeenCalled();
  });
});
