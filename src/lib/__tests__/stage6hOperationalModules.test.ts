import { describe, expect, it, vi, beforeEach } from 'vitest';
import { supabase } from '@/lib/supabase';
import {
  getVendorContractAttachmentSignedUrl,
  uploadVendorContractAttachment,
  upsertClientRenewalInSupabase,
  upsertRecurringExpenseInSupabase,
  upsertVendorContractInSupabase,
} from '@/lib/stage6hOperationalApi';

describe('Stage 6H Operational Modules (Recurring Expenses, Vendor Contracts, Client Renewals)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects disallowed MIME types and oversized files for vendor contract attachments', async () => {
    const badMime = new File(['hello'], 'script.exe', { type: 'application/x-msdownload' });
    await expect(uploadVendorContractAttachment('VC-001', badMime)).rejects.toThrow(
      'Unsupported file type',
    );

    const oversized = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.pdf', {
      type: 'application/pdf',
    });
    await expect(uploadVendorContractAttachment('VC-001', oversized)).rejects.toThrow(
      '10 MB size limit',
    );
  });

  it('uploads valid contract PDF to private vendor-contracts bucket and retrieves signed URL', async () => {
    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    const signedUrlMock = vi.fn().mockResolvedValue({
      data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/vendor-contracts/test.pdf?token=abc' },
      error: null,
    });
    const storageFromMock = vi.fn(() => ({
      upload: uploadMock,
      createSignedUrl: signedUrlMock,
    }));
    (supabase as unknown as { storage: unknown }).storage = { from: storageFromMock };

    const pdf = new File(['%PDF-1.4'], 'msa.pdf', { type: 'application/pdf' });
    const uploaded = await uploadVendorContractAttachment('VC-001', pdf);
    expect(uploaded.path).toContain('VC-001/');
    expect(uploaded.mimeType).toBe('application/pdf');
    expect(uploadMock).toHaveBeenCalledTimes(1);

    const url = await getVendorContractAttachmentSignedUrl(uploaded.path);
    expect(url).toContain('token=abc');
    expect(signedUrlMock).toHaveBeenCalledWith(uploaded.path, 300);
  });

  it('upserts recurring_expenses, vendor_contracts, and client_renewals via Supabase', async () => {
    const singleMock = vi.fn().mockResolvedValue({ data: { id: 'row-1' }, error: null });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const upsertMock = vi.fn(() => ({ select: selectMock }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ upsert: upsertMock }));

    await upsertRecurringExpenseInSupabase({
      id: 're-1',
      profile_name: 'Cloud Hosting',
      expense_account: 'IT & Software',
    });
    await upsertVendorContractInSupabase({
      contract_ref: 'VC-100',
      title: 'Annual Supply',
    });
    await upsertClientRenewalInSupabase({
      client_id: '11111111-1111-4111-8111-111111111111',
      client_name: 'UAT Client Alpha',
      product_name: 'Microsoft 365',
    });

    expect(upsertMock).toHaveBeenCalledTimes(3);
  });
});
