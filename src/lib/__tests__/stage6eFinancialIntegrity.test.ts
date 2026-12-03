import { describe, expect, it, vi, beforeEach } from 'vitest';
import { supabase } from '@/lib/supabase';
import {
  normalizeFinancialNoteStatus,
  saveClientInvoiceAtomicInSupabase,
  saveCreditNoteAtomicInSupabase,
  saveDebitNoteAtomicInSupabase,
  saveSalesQuoteAtomicInSupabase,
  toUiCreditNoteStatus,
  toUiVendorCreditStatus,
} from '@/lib/financeApi';
import type { StoredInvoice } from '@/lib/invoiceStore';

describe('Stage 6E Financial Integrity & Canonical Status Mapping', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes financial note statuses consistently between DB and UI', () => {
    expect(normalizeFinancialNoteStatus('draft')).toBe('Draft');
    expect(normalizeFinancialNoteStatus('open')).toBe('Issued');
    expect(normalizeFinancialNoteStatus('APPLIED')).toBe('Applied');
    expect(normalizeFinancialNoteStatus('Pending')).toBe('Pending Approval');

    expect(toUiCreditNoteStatus('Draft')).toBe('draft');
    expect(toUiCreditNoteStatus('Issued')).toBe('open');
    expect(toUiVendorCreditStatus('Draft')).toBe('DRAFT');
    expect(toUiVendorCreditStatus('Issued')).toBe('OPEN');
    expect(toUiVendorCreditStatus('Applied')).toBe('APPLIED');
  });

  it('routes invoice, quote, credit note, and debit note saves through server-calculated atomic RPCs', async () => {
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { id: 'doc-1' },
      error: null,
    } as never);

    const invoice: StoredInvoice = {
      id: 'inv-1',
      invoiceNumber: 'INV-202600001',
      clientName: 'Acme Corp',
      contactPerson: 'Jane',
      billingAddress: 'BLR',
      shippingAddress: 'BLR',
      invoiceDate: '2026-11-29',
      dueDate: '2026-12-29',
      status: 'Draft',
      lineItems: [
        {
          id: 'li-1',
          description: 'Laptop',
          quantity: 2,
          rate: 50000,
          discount: 1000,
          taxPercent: 18,
        },
      ],
      grossSubtotal: 100000,
      totalDiscount: 1000,
      subtotal: 99000,
      totalTax: 17820,
      shippingCharges: 500,
      platformFee: 100,
      adjustment: 0,
      grandTotal: 117420,
      notes: '',
      payments: [],
      activity: [],
      createdAt: '',
      updatedAt: '',
    };

    await saveClientInvoiceAtomicInSupabase(invoice, 'Finance Admin');
    expect(rpcSpy).toHaveBeenCalledWith(
      'save_client_invoice_atomic',
      expect.objectContaining({
        p_payload: expect.objectContaining({
          invoice_number: 'INV-202600001',
          shipping_charges: 500,
          platform_fee: 100,
        }),
      }),
    );

    await saveSalesQuoteAtomicInSupabase({ quote_number: 'QT-000001', client_name: 'Acme Corp', line_items: [] });
    expect(rpcSpy).toHaveBeenCalledWith('save_sales_quote_atomic', {
      p_payload: { quote_number: 'QT-000001', client_name: 'Acme Corp', line_items: [] },
    });

    await saveCreditNoteAtomicInSupabase({
      partyType: 'client',
      partyName: 'Acme Corp',
      reason: 'Sales Return',
      shippingCharges: 200,
      adjustment: -10,
      taxMode: 'tds',
      tdsTcsAmount: 50,
      status: 'open',
      items: [{ description: 'Laptop', quantity: 1, unit_price: 5000, gst_rate: 18 }],
    });
    expect(rpcSpy).toHaveBeenCalledWith(
      'save_credit_note_atomic',
      expect.objectContaining({
        p_payload: expect.objectContaining({
          party_type: 'client',
          status: 'Issued',
          tax_mode: 'tds',
          tds_tcs_amount: 50,
          shipping_charges: 200,
        }),
      }),
    );

    await saveDebitNoteAtomicInSupabase({
      partyType: 'vendor',
      partyName: 'Vendor One',
      reason: 'Correction in invoice',
      status: 'APPLIED',
      items: [{ description: 'Item', quantity: 1, unit_price: 1000, gst_rate: 18 }],
    });
    expect(rpcSpy).toHaveBeenCalledWith(
      'save_debit_note_atomic',
      expect.objectContaining({
        p_payload: expect.objectContaining({
          party_type: 'vendor',
          status: 'Applied',
        }),
      }),
    );
  });
});
