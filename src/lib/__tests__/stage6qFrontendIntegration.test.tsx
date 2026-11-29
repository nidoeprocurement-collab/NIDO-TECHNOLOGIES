import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreeWayMatchBadge } from '@/components/finance/ThreeWayMatchBadge';
import { FinancialReconciliationCard } from '@/components/reports/FinancialReconciliationCard';
import * as authCtx from '@/contexts/AuthContext';
import * as financeApi from '@/lib/financeApi';

describe('Stage 6Q Frontend Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('ThreeWayMatchBadge verifies 3-way match via Supabase and displays discrepancies', async () => {
    const verifySpy = vi.spyOn(financeApi, 'verifyVendorBillThreeWayMatchInSupabase').mockResolvedValue({
      matched: false,
      status: 'mismatch',
      discrepancies: [
        { type: 'unit_price_variance', item: 'Router', bill_price: 5500, po_price: 5000 },
      ],
      checked_at: '2026-11-29T12:00:00Z',
    });

    render(
      <ThreeWayMatchBadge
        billId="11111111-1111-4111-8111-111111111111"
        billNumber="BILL-1009"
      />,
    );

    fireEvent.click(screen.getByText('Verify 3-Way Match'));
    await waitFor(() => expect(verifySpy).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111'));
    expect(screen.getByText('Mismatch (1)')).toBeInTheDocument();
  });

  it('FinancialReconciliationCard hides from client portal users and loads live metrics for internal finance', async () => {
    vi.spyOn(authCtx, 'useAuth').mockReturnValueOnce({
      user: { id: 'c-1', userType: 'client_portal', isSystemOwner: false } as never,
      hasPermission: () => true,
    } as never);
    const { container } = render(<FinancialReconciliationCard />);
    expect(container.firstChild).toBeNull();

    vi.spyOn(authCtx, 'useAuth').mockReturnValue({
      user: { id: 'n-1', userType: 'nido_internal', isSystemOwner: false } as never,
      hasPermission: (m: string) => m === 'finance',
    } as never);
    vi.spyOn(financeApi, 'hasAuthenticatedSupabaseSession').mockResolvedValue(true);
    const summarySpy = vi
      .spyOn(financeApi, 'loadFinancialReconciliationSummaryFromSupabase')
      .mockResolvedValue({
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
    fireEvent.click(screen.getByText('View Reconciliation'));
    await waitFor(() => expect(summarySpy).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/2 Unbilled GRN/i)).toBeInTheDocument();
  });
});
