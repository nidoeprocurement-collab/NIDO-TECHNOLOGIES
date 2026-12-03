import { describe, expect, it, vi, beforeEach } from 'vitest';
import { supabase } from '@/lib/supabase';
import {
  deleteSavedReportInSupabase,
  getOrganizationSignatureSignedUrl,
  insertReportExecutionHistoryInSupabase,
  uploadOrganizationSignatureFile,
  upsertBankAccountInSupabase,
  upsertDocumentSettingInSupabase,
  upsertSavedReportInSupabase,
} from '@/lib/stage6iTransactionAndReportApi';

describe('Stage 6I Transaction Settings & Report Center Persistence', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('validates signature file MIME type and 2MB limit and uses private signed URLs', async () => {
    const badFile = new File(['abc'], 'sig.svg', { type: 'image/svg+xml' });
    await expect(uploadOrganizationSignatureFile('sig-1', badFile)).rejects.toThrow(
      'Only PNG or JPEG signature images are allowed.',
    );

    const bigFile = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'sig.png', {
      type: 'image/png',
    });
    await expect(uploadOrganizationSignatureFile('sig-1', bigFile)).rejects.toThrow(
      'Signature image must be under 2 MB.',
    );

    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    const signedMock = vi.fn().mockResolvedValue({
      data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/organization-signatures/s.png?token=xyz' },
      error: null,
    });
    (supabase as unknown as { storage: unknown }).storage = {
      from: vi.fn(() => ({ upload: uploadMock, createSignedUrl: signedMock })),
    };

    const validPng = new File([new Uint8Array([137, 80, 78, 71])], 'sig.png', { type: 'image/png' });
    const path = await uploadOrganizationSignatureFile('sig-1', validPng);
    expect(path).toContain('sig-1/');
    const url = await getOrganizationSignatureSignedUrl(path);
    expect(url).toContain('token=xyz');
    expect(signedMock).toHaveBeenCalledWith(path, 300);
  });

  it('persists sensitive bank accounts separately from general document settings and saves reports', async () => {
    const singleMock = vi.fn().mockResolvedValue({ data: { id: 'row-1' }, error: null });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const upsertMock = vi.fn(() => ({ select: selectMock }));
    const insertMock = vi.fn(() => ({ select: selectMock }));
    const eqMock = vi.fn().mockResolvedValue({ error: null });
    const deleteMock = vi.fn(() => ({ eq: eqMock }));
    const fromMock = vi.fn(() => ({ upsert: upsertMock, insert: insertMock, delete: deleteMock }));
    (supabase as unknown as { from: unknown }).from = fromMock;

    await upsertBankAccountInSupabase({
      account_holder_name: 'NIDO Tech',
      bank_name: 'HDFC',
      account_number: '50200012345678',
      ifsc_code: 'HDFC0001234',
    });
    await upsertDocumentSettingInSupabase({
      nido_org_id: null,
      setting_kind: 'document_terms',
      setting_key: 'sales_client:Invoice',
      payload: { termsHtml: '<p>Net 30</p>' },
      current_version: 1,
      is_enabled: true,
    });
    await upsertSavedReportInSupabase({
      owner_user_id: '11111111-1111-4111-8111-111111111111',
      title: 'Monthly Orders',
      report_type: 'Orders',
      module: 'Orders',
    });
    await insertReportExecutionHistoryInSupabase({
      report_id: null,
      owner_user_id: '11111111-1111-4111-8111-111111111111',
      client_id: null,
      report_name: 'Monthly Orders',
      report_type: 'Orders',
      module: 'Orders',
      format: 'Excel',
      delivery: 'Download',
      status: 'Completed',
      row_count: 12,
      error_message: null,
    });
    await deleteSavedReportInSupabase('22222222-2222-4222-8222-222222222222');

    expect(fromMock).toHaveBeenCalledWith('organization_bank_accounts');
    expect(fromMock).toHaveBeenCalledWith('organization_document_settings');
    expect(fromMock).toHaveBeenCalledWith('saved_reports');
    expect(fromMock).toHaveBeenCalledWith('report_execution_history');
  });
});
