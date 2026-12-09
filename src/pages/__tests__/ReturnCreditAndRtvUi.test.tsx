import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  authContext: {
    user_id: 'u-1',
    user_scope: 'nido_internal',
    role: { id: 'r-1', name: 'Finance Manager', is_system_owner: false },
    effective_admin_scope: false,
    permissions: {
      finance: { view: true, create: true, edit: true, approve: true },
      purchase_orders: { view: true, create: true, edit: true },
      orders: { view: true, create: true, edit: true },
    } as Record<string, Record<string, boolean>>,
    profile: { full_name: 'Test User', email: 'test@nido.local' },
  },
  hasAuthenticatedSupabaseSession: vi.fn(async () => true),
  loadCreditNotesFromSupabase: vi.fn(),
  loadDebitNotesFromSupabase: vi.fn(async () => []),
  saveCreditNoteAtomicInSupabase: vi.fn(async () => ({})),
  saveDebitNoteAtomicInSupabase: vi.fn(async () => ({})),
  loadReturnRequestsFromSupabase: vi.fn(),
  loadReturnedInventoryMovementsFromSupabase: vi.fn(),
  approveReturnCreditNoteInSupabase: vi.fn(),
  returnStockToVendorInSupabase: vi.fn(),
  loadVendorProductsFromSupabase: vi.fn(async () => []),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  getPOByNumber: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authContext: mocks.authContext,
    user: { id: 'u-1', name: 'Test User', email: 'test@nido.local' },
    isAuthenticated: true,
    isNidoAdmin: true,
    isClientPortalUser: false,
  }),
}));

vi.mock('@/contexts/MyOrdersContext', () => ({
  useMyOrders: () => ({
    orders: [],
    updateOrderStatus: vi.fn(),
    getOrderById: vi.fn(),
  }),
  isOrderAssignmentCompleted: () => true,
}));

vi.mock('@/lib/financeApi', () => ({
  hasAuthenticatedSupabaseSession: mocks.hasAuthenticatedSupabaseSession,
  loadCreditNotesFromSupabase: mocks.loadCreditNotesFromSupabase,
  loadDebitNotesFromSupabase: mocks.loadDebitNotesFromSupabase,
  saveCreditNoteAtomicInSupabase: mocks.saveCreditNoteAtomicInSupabase,
  saveDebitNoteAtomicInSupabase: mocks.saveDebitNoteAtomicInSupabase,
  toUiCreditNoteStatus: (s: string) => (['Issued', 'Applied'].includes(s) ? 'open' : 'draft'),
}));

vi.mock('@/lib/returnsApi', () => ({
  loadReturnRequestsFromSupabase: mocks.loadReturnRequestsFromSupabase,
  loadReturnedInventoryMovementsFromSupabase: mocks.loadReturnedInventoryMovementsFromSupabase,
  approveReturnCreditNoteInSupabase: mocks.approveReturnCreditNoteInSupabase,
  returnStockToVendorInSupabase: mocks.returnStockToVendorInSupabase,
}));

vi.mock('@/lib/vendorProductsApi', () => ({
  loadVendorProductsFromSupabase: mocks.loadVendorProductsFromSupabase,
}));

vi.mock('@/lib/creditNotePdf', () => ({
  downloadCreditNotePdf: vi.fn(async () => {}),
}));

vi.mock('@/lib/purchaseOrderStore', () => ({
  getPOByNumber: mocks.getPOByNumber,
  updatePO: vi.fn(),
  updatePOAndPersist: vi.fn(async () => ({})),
  getPOAggregateAfterLineCancellation: vi.fn(() => ({})),
  upsertAuthoritativePO: vi.fn(),
  appendPOActivity: vi.fn(),
}));

vi.mock('@/lib/vendorStore', () => ({
  getAllVendorProducts: () => [],
  updateVendorProduct: vi.fn(),
  convertReservedToAllocated: vi.fn(),
  releaseVendorReservation: vi.fn(),
  restoreAllocatedPhysicalStock: vi.fn(),
}));

vi.mock('@/lib/orderActivityStore', () => ({
  appendOrderActivity: vi.fn(),
  createActivityNote: vi.fn((text: string) => ({ id: 'n-1', text })),
  getActivityActor: () => 'Test User',
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
  },
}));

import CreditNotesPage from '@/pages/CreditNotesPage';
import VendorOrderDetailPage from '@/pages/VendorOrderDetailPage';

describe('Stage 3 UI: Return-Linked Credit Note Approval & Return to Vendor (RTV)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.authContext.permissions = {
      finance: { view: true, create: true, edit: true, approve: true },
      purchase_orders: { view: true, create: true, edit: true },
      orders: { view: true, create: true, edit: true },
    };
  });

  afterEach(() => {
    cleanup();
  });

  it('approves return-linked credit notes via approveReturnCreditNoteInSupabase while preserving Draft -> Issued for standard notes', async () => {
    mocks.loadCreditNotesFromSupabase.mockResolvedValueOnce([
      {
        id: 'cn-ret-1',
        credit_note_number: 'CN-RET-001',
        party_type: 'client',
        party_name: 'Acme Corp',
        source_document_number: 'ORD-001',
        note_date: '2026-12-09',
        reason: 'Sales Return',
        taxable_value: 1000,
        gst_amount: 180,
        total_amount: 1180,
        status: 'Pending Approval',
        credit_note_items: [{ description: 'Laptop', quantity: 1, unit_price: 1000, gst_rate: 18 }],
      },
      {
        id: 'cn-std-1',
        credit_note_number: 'CN-STD-001',
        party_type: 'client',
        party_name: 'Beta Corp',
        source_document_number: 'INV-002',
        note_date: '2026-12-09',
        reason: 'Correction in invoice',
        taxable_value: 500,
        gst_amount: 90,
        total_amount: 590,
        status: 'Draft',
        credit_note_items: [{ description: 'Mouse', quantity: 1, unit_price: 500, gst_rate: 18 }],
      },
    ]);
    mocks.loadReturnRequestsFromSupabase.mockResolvedValueOnce([
      {
        id: 'rr-1',
        return_number: 'RET-2026-0001',
        credit_note_id: 'cn-ret-1',
        return_request_items: [],
      },
    ]);
    mocks.approveReturnCreditNoteInSupabase.mockResolvedValueOnce({ id: 'cn-ret-1', status: 'Issued' });

    render(
      <MemoryRouter>
        <CreditNotesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('CN-RET-001')).toBeTruthy();
      expect(screen.getByText('PENDING APPROVAL')).toBeTruthy();
      expect(screen.getByText('CN-STD-001')).toBeTruthy();
      expect(screen.getByText('DRAFT')).toBeTruthy();
    });

    // Click return-linked credit note row to open preview drawer & click Approve & Issue
    fireEvent.click(screen.getByText('CN-RET-001'));
    await waitFor(() => {
      expect(screen.getByText('Approve & Issue')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Approve & Issue'));

    await waitFor(() => {
      expect(mocks.approveReturnCreditNoteInSupabase).toHaveBeenCalledWith({
        returnRequestId: 'rr-1',
        issue: true,
        note: 'Approved and issued from Credit Notes (CN-RET-001)',
      });
    });
    expect(mocks.saveCreditNoteAtomicInSupabase).not.toHaveBeenCalled();

    // Standard non-return Draft credit note still uses saveCreditNoteAtomicInSupabase (Draft -> Issued)
    fireEvent.click(screen.getByText('CN-STD-001'));
    await waitFor(() => {
      expect(screen.getByText('Convert to Open')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Convert to Open'));

    await waitFor(() => {
      expect(mocks.saveCreditNoteAtomicInSupabase).toHaveBeenCalledWith(
        expect.objectContaining({
          noteNumber: 'CN-STD-001',
          status: 'Issued',
        }),
      );
    });
  });

  it('blocks unauthorized users from approving return-linked credit notes', async () => {
    mocks.authContext.permissions = {
      finance: { view: true, create: false, edit: false, approve: false },
      sales: { view: true, create: false, edit: false, approve: false },
    };
    mocks.loadCreditNotesFromSupabase.mockResolvedValueOnce([
      {
        id: 'cn-ret-2',
        credit_note_number: 'CN-RET-002',
        party_type: 'client',
        party_name: 'Acme Corp',
        source_document_number: 'ORD-002',
        note_date: '2026-12-09',
        reason: 'Sales Return',
        taxable_value: 1000,
        gst_amount: 0,
        total_amount: 1000,
        status: 'Pending Approval',
        credit_note_items: [],
      },
    ]);
    mocks.loadReturnRequestsFromSupabase.mockResolvedValueOnce([
      { id: 'rr-2', return_number: 'RET-2026-0002', credit_note_id: 'cn-ret-2', return_request_items: [] },
    ]);

    render(
      <MemoryRouter>
        <CreditNotesPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('CN-RET-002')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('CN-RET-002'));
    await waitFor(() => {
      expect(screen.getByText('Approve & Issue')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Approve & Issue'));

    expect(mocks.approveReturnCreditNoteInSupabase).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(
      expect.stringContaining('Finance approval permission is required'),
    );
  });

  it('executes partial Return to Vendor (RTV) in VendorOrderDetailPage, blocks over-qty, and refreshes records', async () => {
    const orderUuid = '11111111-1111-4111-8111-111111111111';
    const vendorUuid = '22222222-2222-4222-8222-222222222222';
    mocks.getPOByNumber.mockReturnValue({
      poNumber: 'PO-2026-0009',
      orderId: orderUuid,
      subOrderId: 'SO-9',
      vendorId: vendorUuid,
      vendorName: 'Dell Partner',
      clientId: '33333333-3333-4333-8333-333333333333',
      clientName: 'Acme Corp',
      status: 'Delivered',
      createdOn: '2026-12-09T05:00:00.000Z',
      paymentTerms: 'Net 30',
      subtotal: 2000,
      sgstPct: 9,
      sgstAmt: 180,
      cgstPct: 9,
      cgstAmt: 180,
      grandTotal: 2360,
      total: 2360,
      createdDate: '09/12/2026',
      items: [
        {
          id: 'poi-9',
          subOrderId: 'SO-9',
          item: 'Latitude 5440',
          name: 'Latitude 5440',
          sku: 'LAT-5440',
          productCode: 'PRD-5440',
          qty: 2,
          unitPrice: 1000,
          lineSubtotal: 2000,
          total: 2000,
          status: 'Delivered',
        },
      ],
      activities: [],
      documents: [],
    });

    mocks.loadReturnRequestsFromSupabase.mockResolvedValue([
      {
        id: 'rr-9',
        return_number: 'RET-2026-0009',
        order_id: orderUuid,
        status: 'Completed',
        return_request_items: [
          {
            id: 'rri-9',
            sub_order_id: 'SO-9',
            product_name: 'Latitude 5440',
            accepted_resellable_qty: 2,
            damaged_qty: 1,
          },
        ],
      },
    ]);
    mocks.loadReturnedInventoryMovementsFromSupabase.mockResolvedValue([
      {
        id: 'mov-prev',
        return_request_item_id: 'rri-9',
        movement_type: 'vendor_rtv',
        quantity: 1,
      },
    ]);
    mocks.returnStockToVendorInSupabase.mockResolvedValueOnce({
      id: 'mov-new',
      movement_type: 'vendor_rtv',
      quantity: 1,
    });

    render(
      <MemoryRouter initialEntries={['/vendor-orders/PO-2026-0009']}>
        <Routes>
          <Route path="/vendor-orders/:id" element={<VendorOrderDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const rtvButton = await screen.findByRole('button', { name: 'Return to Vendor' });
    expect((rtvButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(rtvButton);

    // Available Inspected Qty = (2 resellable + 1 damaged) - 1 already RTV = 2
    await waitFor(() => {
      expect(screen.getByText(/Available Inspected Qty:/i)).toBeTruthy();
      expect(screen.getByText(/Resellable: 2, Damaged: 1, Already RTV: 1/i)).toBeTruthy();
    });

    const qtyInput = screen.getByLabelText(/Return Quantity/i) as HTMLInputElement;
    const reasonInput = screen.getByLabelText(/RTV Reason/i) as HTMLTextAreaElement;
    const checkbox = screen.getByRole('checkbox');
    const confirmBtn = screen.getByRole('button', { name: 'Confirm Return to Vendor' }) as HTMLButtonElement;

    // Over-quantity (3 > 2) keeps confirm disabled
    fireEvent.change(qtyInput, { target: { value: '3' } });
    fireEvent.change(reasonInput, { target: { value: 'Vendor RMA approved' } });
    fireEvent.click(checkbox);
    expect(confirmBtn.disabled).toBe(true);
    expect(screen.getByText(/Enter a whole number between 1 and 2/i)).toBeTruthy();

    // Valid partial quantity (1 <= 2) enables confirm and submits
    fireEvent.change(qtyInput, { target: { value: '1' } });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mocks.returnStockToVendorInSupabase).toHaveBeenCalledWith(
        expect.objectContaining({
          returnRequestItemId: 'rri-9',
          qty: 1,
          reason: 'Vendor RMA approved',
        }),
      );
      expect(mocks.loadVendorProductsFromSupabase).toHaveBeenCalled();
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        'Returned 1 unit(s) to vendor and updated vendor stock.',
      );
    });
  });

  it('disables Return to Vendor when user lacks Procurement edit permission', async () => {
    mocks.authContext.permissions = {
      purchase_orders: { view: true, create: false, edit: false },
      orders: { view: true, create: false, edit: false },
    };
    const orderUuid = '11111111-1111-4111-8111-111111111111';
    mocks.getPOByNumber.mockReturnValue({
      poNumber: 'PO-2026-0010',
      orderId: orderUuid,
      subOrderId: 'SO-10',
      vendorId: '22222222-2222-4222-8222-222222222222',
      vendorName: 'Dell Partner',
      clientId: '33333333-3333-4333-8333-333333333333',
      clientName: 'Acme Corp',
      status: 'Delivered',
      createdOn: '2026-12-09T05:00:00.000Z',
      paymentTerms: 'Net 30',
      subtotal: 1000,
      sgstPct: 9,
      sgstAmt: 90,
      cgstPct: 9,
      cgstAmt: 90,
      grandTotal: 1180,
      total: 1180,
      createdDate: '09/12/2026',
      items: [
        { id: 'poi-10', subOrderId: 'SO-10', item: 'Monitor', name: 'Monitor', sku: 'MON-1', qty: 1, unitPrice: 1000, lineSubtotal: 1000, total: 1000, status: 'Delivered' },
      ],
      activities: [],
      documents: [],
    });
    mocks.loadReturnRequestsFromSupabase.mockResolvedValue([
      {
        id: 'rr-10',
        return_number: 'RET-2026-0010',
        order_id: orderUuid,
        status: 'Completed',
        return_request_items: [
          { id: 'rri-10', sub_order_id: 'SO-10', product_name: 'Monitor', accepted_resellable_qty: 1, damaged_qty: 0 },
        ],
      },
    ]);
    mocks.loadReturnedInventoryMovementsFromSupabase.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={['/vendor-orders/PO-2026-0010']}>
        <Routes>
          <Route path="/vendor-orders/:id" element={<VendorOrderDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const rtvButton = await screen.findByRole('button', { name: 'Return to Vendor' });
    expect((rtvButton as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.returnStockToVendorInSupabase).not.toHaveBeenCalled();
  });
});
