import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BillsPage from '@/pages/BillsPage';
import { I18nProvider } from '@/i18n/I18nProvider';
import { PageMetaProvider } from '@/contexts/PageMetaContext';
import * as financeApi from '@/lib/financeApi';

vi.mock('@/lib/vendorDataStore', () => ({
  getVendors: () => [],
}));

vi.mock('@/lib/clientStore', () => ({
  getClients: () => [],
}));

vi.mock('@/lib/purchaseOrderStore', () => ({
  getAllPOs: () => [],
  getPOByNumber: () => undefined,
  updatePO: vi.fn(),
}));

describe('BillsPage Three-Way Matching visibility & verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('shows 3-Way Match badges in the bill list, verifies without auto-approving, and remains visible on detail view without PDF toggle', async () => {
    vi.spyOn(financeApi, 'hasAuthenticatedSupabaseSession').mockResolvedValue(true);
    vi.spyOn(financeApi, 'loadVendorBillsFromSupabase').mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        bill_number: 'BILL-2001',
        internal_reference: null,
        vendor_id: null,
        vendor_name: 'Apex Supplies',
        vendor_invoice_number: 'INV-A1',
        bill_date: '2026-11-29',
        due_date: '2026-12-15',
        purchase_order_id: '33333333-3333-4333-8333-333333333333',
        po_number: 'PO-1001',
        goods_receipt_id: null,
        grn_number: null,
        subtotal: 1000,
        total_discount: 0,
        taxable_amount: 1000,
        cgst_amount: 90,
        sgst_amount: 90,
        igst_amount: 0,
        total_tax: 180,
        additional_charges: 0,
        tds_amount: 0,
        grand_total: 1180,
        amount_paid: 0,
        outstanding_balance: 1180,
        payment_terms: 'Net 30',
        notes: null,
        attachments: [],
        status: 'Draft',
        metadata: {},
        vendor_bill_items: [],
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        bill_number: 'BILL-2002',
        internal_reference: null,
        vendor_id: null,
        vendor_name: 'Beta Tech',
        vendor_invoice_number: 'INV-B1',
        bill_date: '2026-11-29',
        due_date: '2026-12-15',
        purchase_order_id: null,
        po_number: null,
        goods_receipt_id: null,
        grn_number: null,
        subtotal: 500,
        total_discount: 0,
        taxable_amount: 500,
        cgst_amount: 45,
        sgst_amount: 45,
        igst_amount: 0,
        total_tax: 90,
        additional_charges: 0,
        tds_amount: 0,
        grand_total: 590,
        amount_paid: 0,
        outstanding_balance: 590,
        payment_terms: 'Net 30',
        notes: null,
        attachments: [],
        status: 'Open',
        metadata: {},
        vendor_bill_items: [],
      },
    ]);

    const verifySpy = vi
      .spyOn(financeApi, 'verifyVendorBillThreeWayMatchInSupabase')
      .mockResolvedValue({
        matched: true,
        status: 'matched',
        discrepancies: [],
        checked_at: '2026-11-29T12:10:00Z',
      });

    render(
      <I18nProvider>
        <PageMetaProvider>
          <MemoryRouter initialEntries={['/transactions/purchase/bills']}>
            <Routes>
              <Route path="/transactions/purchase/bills" element={<BillsPage />} />
              <Route path="/transactions/purchase/bills/:id" element={<BillsPage />} />
            </Routes>
          </MemoryRouter>
        </PageMetaProvider>
      </I18nProvider>,
    );

    await waitFor(() => expect(screen.getByText('BILL-2001')).toBeInTheDocument());
    expect(screen.getByText('Not Yet Verified')).toBeInTheDocument();
    expect(screen.getByText('Unlinked to PO')).toBeInTheDocument();

    const verifyButtons = screen.getAllByRole('button', { name: /^Verify$/i });
    fireEvent.click(verifyButtons[0]);

    await waitFor(() =>
      expect(verifySpy).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111'),
    );
    expect(screen.getByText('Matched')).toBeInTheDocument();
    // Bill remains in DRAFT status (never auto-approved)
    expect(screen.getByText('DRAFT')).toBeInTheDocument();

    // Navigate into detail view and verify badge stays visible even when PDF view is toggled off
    fireEvent.click(screen.getByText('BILL-2001'));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Bill #BILL-2001' })).toBeInTheDocument(),
    );
    const toggleBtn = screen.getByText('Show PDF View').nextElementSibling as HTMLButtonElement;
    fireEvent.click(toggleBtn);
    expect(screen.getByText('Matched')).toBeInTheDocument();
  }, 15000);
});
