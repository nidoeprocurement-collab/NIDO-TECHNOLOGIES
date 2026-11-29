import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreeWayMatchBadge } from '@/components/finance/ThreeWayMatchBadge';
import { FinancialReconciliationCard } from '@/components/reports/FinancialReconciliationCard';
import * as authCtx from '@/contexts/AuthContext';
import * as permCtx from '@/contexts/PermissionsContext';
import * as financeApi from '@/lib/financeApi';

const mockInternalAuth = () => {
  vi.spyOn(authCtx, 'useAuth').mockReturnValue({
    user: { id: 'n-1', email: 'fin@nido.example.com', name: 'Finance User', userType: 'nido_admin' },
    isNidoAdmin: true,
    isClientPortalUser: false,
    authContext: { role: { is_system_owner: false } },
  } as never);
};

describe('Stage 6Q Frontend Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('ThreeWayMatchBadge shows Not Yet Verified, Unlinked to PO, Mismatch discrepancies, and Re-verify to Matched', async () => {
    const verifySpy = vi
      .spyOn(financeApi, 'verifyVendorBillThreeWayMatchInSupabase')
      .mockResolvedValueOnce({
        matched: false,
        status: 'mismatch',
        discrepancies: [
          { type: 'unit_price_variance', item: 'Router', bill_price: 5500, po_price: 5000 },
        ],
        checked_at: '2026-11-29T12:00:00Z',
      })
      .mockResolvedValueOnce({
        matched: true,
        status: 'matched',
        discrepancies: [],
        checked_at: '2026-11-29T12:05:00Z',
      });

    const { rerender } = render(
      <ThreeWayMatchBadge
        billId="11111111-1111-4111-8111-111111111111"
        billNumber="BILL-1009"
        hasPoLink={true}
      />,
    );

    expect(screen.getByText('Not Yet Verified')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Verify 3-Way Match'));
    await waitFor(() =>
      expect(verifySpy).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111'),
    );
    expect(screen.getByText('Mismatch (1)')).toBeInTheDocument();
    expect(screen.getByText(/UNIT PRICE VARIANCE/i)).toBeInTheDocument();

    fireEvent.click(screen.getAllByText('Re-verify Match')[0]);
    await waitFor(() => expect(screen.getByText('Matched')).toBeInTheDocument());

    rerender(
      <ThreeWayMatchBadge
        billId="22222222-2222-4222-8222-222222222222"
        billNumber="BILL-1010"
        initialMatch={null}
        hasPoLink={false}
      />,
    );
    expect(screen.getByText('Unlinked to PO')).toBeInTheDocument();
  });

  it('ThreeWayMatchBadge displays RPC error cleanly without crashing', async () => {
    vi.spyOn(financeApi, 'verifyVendorBillThreeWayMatchInSupabase').mockRejectedValueOnce(
      new Error('RPC verification failed'),
    );
    render(
      <ThreeWayMatchBadge
        billId="11111111-1111-4111-8111-111111111111"
        billNumber="BILL-1011"
      />,
    );
    fireEvent.click(screen.getByText('Verify 3-Way Match'));
    await waitFor(() => expect(screen.getByText('RPC verification failed')).toBeInTheDocument());
  });

  it('FinancialReconciliationCard enforces client portal and permission isolation', () => {
    vi.spyOn(authCtx, 'useAuth').mockReturnValueOnce({
      user: { id: 'c-1', userType: 'client_user' },
      isNidoAdmin: false,
      isClientPortalUser: true,
      authContext: null,
    } as never);
    vi.spyOn(permCtx, 'usePermissions').mockReturnValueOnce({
      hasPermission: () => true,
      isSuperAdmin: false,
    } as never);
    const { container } = render(<FinancialReconciliationCard />);
    expect(container.firstChild).toBeNull();

    mockInternalAuth();
    vi.spyOn(permCtx, 'usePermissions').mockReturnValueOnce({
      hasPermission: () => false,
      isSuperAdmin: false,
    } as never);
    const { container: noPermContainer } = render(<FinancialReconciliationCard />);
    expect(noPermContainer.firstChild).toBeNull();
  });

  it('FinancialReconciliationCard loads populated metrics, handles empty zero data, and retries on error', async () => {
    mockInternalAuth();
    vi.spyOn(permCtx, 'usePermissions').mockReturnValue({
      hasPermission: (m: string, a: string) => m === 'reports' && a === 'view',
      isSuperAdmin: false,
    } as never);
    vi.spyOn(financeApi, 'hasAuthenticatedSupabaseSession').mockResolvedValue(true);

    const summarySpy = vi
      .spyOn(financeApi, 'loadFinancialReconciliationSummaryFromSupabase')
      .mockRejectedValueOnce(new Error('Database RPC timeout'))
      .mockResolvedValueOnce({
        total_po_value: 0,
        goods_received_value: 0,
        vendor_bill_gross_value: 0,
        vendor_bill_tds_withholding: 0,
        vendor_bill_net_payable: 0,
        vendor_outstanding_balance: 0,
        vendor_payments_made: 0,
        client_invoice_value: 0,
        client_payments_received: 0,
        client_outstanding_balance: 0,
        partially_received_orders: 0,
        unbilled_accepted_grns: 0,
        bills_awaiting_approval: 0,
        payment_allocation_discrepancies: 0,
        generated_at: '2026-11-29T12:00:00Z',
      })
      .mockResolvedValueOnce({
        total_po_value: 250000,
        goods_received_value: 200000,
        vendor_bill_gross_value: 180000,
        vendor_bill_tds_withholding: 3600,
        vendor_bill_net_payable: 176400,
        vendor_outstanding_balance: 76400,
        vendor_payments_made: 100000,
        client_invoice_value: 300000,
        client_payments_received: 150000,
        client_outstanding_balance: 150000,
        partially_received_orders: 1,
        unbilled_accepted_grns: 2,
        bills_awaiting_approval: 1,
        payment_allocation_discrepancies: 0,
        generated_at: '2026-11-29T12:00:00Z',
      });

    render(<FinancialReconciliationCard />);

    await waitFor(() => expect(screen.getByText('Database RPC timeout')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() =>
      expect(screen.getByText(/No qualifying Purchase Orders, GRNs, Vendor Bills/i)).toBeInTheDocument(),
    );
    expect(screen.getByText(/0 Unbilled GRN · 0 Pending Bills/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));
    await waitFor(() => expect(screen.getByText(/2 Unbilled GRN/i)).toBeInTheDocument());
    expect(summarySpy).toHaveBeenCalledTimes(3);
  });
});
