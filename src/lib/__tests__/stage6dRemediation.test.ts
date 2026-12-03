import { describe, expect, it, vi, beforeEach } from 'vitest';
import { supabase } from '@/lib/supabase';
import { resolveAuthoritativeDocumentNumber } from '@/lib/financeApi';
import { allocateInvoiceNumber } from '@/lib/invoiceStore';
import { allocateQuoteNumber } from '@/lib/quoteStore';
import { allocateSalesOrderNumber } from '@/lib/salesOrderStore';
import { allocatePaymentReceiptNumber } from '@/lib/paymentReceiptStore';

describe('Stage 6D Document Numbering & Integration Guards', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('uses server-side allocate_user_document_number when authenticated', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-1' } } as never },
      error: null,
    });
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: 'INV-202600042',
      error: null,
    } as never);

    const num = await allocateInvoiceNumber(false);
    expect(num).toBe('INV-202600042');
    expect(rpcSpy).toHaveBeenCalledWith('allocate_user_document_number', {
      p_seq_key: 'INV',
      p_custom_prefix: null,
    });
  });

  it('allocates PRO_INV, QT, SO, and PMT sequences via allocate_user_document_number', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-1' } } as never },
      error: null,
    });
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockImplementation(async (_fn, args) => {
      const seq = (args as { p_seq_key: string }).p_seq_key;
      return { data: `${seq}-000001`, error: null } as never;
    });

    expect(await allocateInvoiceNumber(true)).toBe('PRO_INV-000001');
    expect(await allocateQuoteNumber()).toBe('QT-000001');
    expect(await allocateSalesOrderNumber()).toBe('SO-000001');
    expect(await allocatePaymentReceiptNumber()).toBe('PMT-000001');
    expect(rpcSpy).toHaveBeenCalledTimes(4);
  });

  it('never silently fabricates a number when authenticated RPC fails', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'user-1' } } as never },
      error: null,
    });
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null,
      error: { message: 'Only internal NIDO users can allocate document numbers' },
    } as never);

    const fallback = vi.fn(() => 'INV-OFFLINE-1');
    await expect(resolveAuthoritativeDocumentNumber('INV', fallback)).rejects.toThrow(
      'Only internal NIDO users can allocate document numbers',
    );
    expect(fallback).not.toHaveBeenCalled();
  });

  it('uses isolated offline fallback only when no authenticated session exists', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: null },
      error: null,
    });
    const rpcSpy = vi.spyOn(supabase, 'rpc');
    const num = await resolveAuthoritativeDocumentNumber('QT', () => 'QT-000099');
    expect(num).toBe('QT-000099');
    expect(rpcSpy).not.toHaveBeenCalled();
  });
});
