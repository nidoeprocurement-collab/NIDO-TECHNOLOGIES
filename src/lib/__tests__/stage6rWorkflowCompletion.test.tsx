import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OrganizationsPage from '@/pages/OrganizationsPage';
import LocationsPage from '@/pages/LocationsPage';
import DepartmentsPage from '@/pages/DepartmentsPage';
import RecurringBillsPage from '@/pages/RecurringBillsPage';
import * as authCtx from '@/contexts/AuthContext';
import * as permCtx from '@/contexts/PermissionsContext';
import * as stage6lApi from '@/lib/stage6lOperationalApi';
import * as financeApi from '@/lib/financeApi';
import { hydrateInvoicesFromSupabase, getInvoices } from '@/lib/invoiceStore';
import { toIsoNextRunAt } from '@/lib/reportCenterStore';
import { dispatchPlatformEmail } from '@/lib/emailDispatchApi';
import { supabase } from '@/lib/supabase';

const mockRealAuth = () => {
  vi.spyOn(authCtx, 'useAuth').mockReturnValue({
    user: { id: 'u-1', email: 'admin@nido.example.com', name: 'Admin', userType: 'nido_admin' },
    isNidoAdmin: true,
    isClientPortalUser: false,
    authContext: { role: { is_system_owner: false } },
  } as never);
  vi.spyOn(permCtx, 'usePermissions').mockReturnValue({
    hasPermission: () => true,
    hasRoutePermission: () => true,
    getModulePermissions: () => ({ view: true, create: true, edit: true, configure: true }),
    isSuperAdmin: false,
    roleName: 'Admin',
  } as never);
};

describe('Stage 6R End-to-End Workflow Completion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('OrganizationsPage, LocationsPage, DepartmentsPage, and RecurringBillsPage render using PermissionsContext and support error retry', async () => {
    mockRealAuth();
    const orgSpy = vi
      .spyOn(stage6lApi, 'fetchNidoOrganizations')
      .mockRejectedValueOnce(new Error('Org fetch failed'))
      .mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <OrganizationsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('Org fetch failed')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await waitFor(() =>
      expect(screen.getByText(/No NIDO internal organizations configured yet/i)).toBeInTheDocument(),
    );
    expect(orgSpy).toHaveBeenCalledTimes(2);

    vi.spyOn(stage6lApi, 'fetchOrganizationLocations').mockResolvedValueOnce([]);
    vi.spyOn(stage6lApi, 'fetchNidoOrganizations').mockResolvedValueOnce([]);
    render(
      <MemoryRouter>
        <LocationsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText(/Authorized Locations \(0\)/i)).toBeInTheDocument());

    vi.spyOn(stage6lApi, 'fetchOrganizationDepartments').mockResolvedValueOnce([]);
    vi.spyOn(stage6lApi, 'fetchOrganizationLocations').mockResolvedValueOnce([]);
    vi.spyOn(stage6lApi, 'fetchNidoOrganizations').mockResolvedValueOnce([]);
    render(
      <MemoryRouter>
        <DepartmentsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText(/No departments configured yet/i)).toBeInTheDocument());

    vi.spyOn(stage6lApi, 'fetchRecurringBillTemplates').mockResolvedValueOnce([]);
    vi.spyOn(stage6lApi, 'fetchRecurringBillRuns').mockResolvedValueOnce([]);
    render(
      <MemoryRouter>
        <RecurringBillsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: /Recurring Bills/i })).toBeInTheDocument());
  }, 15000);

  it('toIsoNextRunAt converts IST display timestamps to valid ISO-8601 timestamptz', () => {
    expect(toIsoNextRunAt('2026-11-30 09:00 IST')).toBe('2026-11-30T09:00:00+05:30');
    expect(toIsoNextRunAt('')).toBeNull();
  });

  it('hydrateInvoicesFromSupabase populates invoiceStore from authoritative Supabase rows', async () => {
    vi.spyOn(financeApi, 'hasAuthenticatedSupabaseSession').mockResolvedValue(true);
    vi.spyOn(financeApi, 'loadClientInvoicesFromSupabase').mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        invoiceNumber: 'INV-9001',
        clientName: 'Alpha Corp',
        contactPerson: 'Finance',
        billingAddress: 'Bengaluru',
        shippingAddress: 'Bengaluru',
        invoiceDate: '2026-11-29',
        dueDate: '2026-12-15',
        status: 'Sent',
        lineItems: [],
        subtotal: 1000,
        totalDiscount: 0,
        totalTax: 180,
        shippingCharges: 0,
        platformFee: 0,
        adjustment: 0,
        grandTotal: 1180,
        paymentTerms: 'Net 15',
        notes: '',
        termsConditions: '',
        payments: [],
        activity: [],
        createdAt: '2026-11-29T10:00:00Z',
        updatedAt: '2026-11-29T10:00:00Z',
      },
    ]);

    const rows = await hydrateInvoicesFromSupabase();
    expect(rows).toHaveLength(1);
    expect(getInvoices()[0]?.invoiceNumber).toBe('INV-9001');
  });

  it('dispatchPlatformEmail forwards attachments to send-platform-email', async () => {
    const invokeSpy = vi.fn().mockResolvedValue({
      data: { sent: true, providerId: 're_123' },
      error: null,
    });
    const prevFunctions = (supabase as unknown as { functions?: unknown }).functions;
    (supabase as unknown as { functions?: unknown }).functions = { invoke: invokeSpy };

    try {
      const res = await dispatchPlatformEmail({
        category: 'scheduled_report_delivery',
        to: ['finance@nido.example.com'],
        subject: 'NIDO Report',
        htmlBody: '<p>Attached</p>',
        attachments: [
          {
            filename: 'report.xlsx',
            content: 'AQID',
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
        ],
      });

      expect(res.sent).toBe(true);
      expect(invokeSpy).toHaveBeenCalledWith(
        'send-platform-email',
        expect.objectContaining({
          body: expect.objectContaining({
            attachments: expect.arrayContaining([
              expect.objectContaining({ filename: 'report.xlsx' }),
            ]),
          }),
        }),
      );
    } finally {
      (supabase as unknown as { functions?: unknown }).functions = prevFunctions;
    }
  });
});
