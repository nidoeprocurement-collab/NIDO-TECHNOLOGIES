import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import VendorOrdersPage from '../VendorOrdersPage';

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@/lib/purchaseOrdersApi', () => ({
  loadPurchaseOrdersPageFromSupabase: vi.fn(async () => ({ rows: [], totalCount: 0 })),
}));

vi.mock('@/lib/slaEngine', () => ({
  getProcurementSLA: () => [],
  hydrateSlaEngineFromSupabase: vi.fn(async () => undefined),
}));

vi.mock('@/lib/orderStatusStore', () => ({
  useOrderStatusConfig: () => ({ statuses: [] }),
}));

describe('VendorOrdersPage', () => {
  it('mounts and renders the Vendor Orders heading and pagination without TDZ errors', async () => {
    render(<VendorOrdersPage />);

    expect(await screen.findByText('Vendor Orders')).toBeTruthy();
    expect(screen.getAllByText(/No live purchase orders match these filters/i).length).toBeGreaterThan(0);
  });
});
