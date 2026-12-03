import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SLAReportsTab from '@/components/configuration/sla/SLAReportsTab';
import * as authCtx from '@/contexts/AuthContext';
import * as permCtx from '@/contexts/PermissionsContext';
import * as financeApi from '@/lib/financeApi';
import * as stage6bApi from '@/lib/stage6bModulesApi';
import * as reportExport from '@/lib/reportExport';
import * as emailDispatch from '@/lib/emailDispatchApi';
import * as reportCenterStore from '@/lib/reportCenterStore';

describe('Stage 6S Remaining Workflow Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('SLAReportsTab enforces reports permission, loads Supabase SLA alerts with error retry, exports, emails, and schedules', async () => {
    vi.spyOn(authCtx, 'useAuth').mockReturnValueOnce({
      user: { id: 'u-0', email: 'viewer@nido.test', userType: 'nido_admin' },
      authContext: { role: { is_system_owner: false } },
    } as never);
    vi.spyOn(permCtx, 'usePermissions').mockReturnValueOnce({
      hasPermission: () => false,
      isSuperAdmin: false,
    } as never);
    const { unmount } = render(<SLAReportsTab />);
    expect(screen.getByText(/do not have permission to view or export SLA reports/i)).toBeInTheDocument();
    unmount();

    vi.spyOn(authCtx, 'useAuth').mockReturnValue({
      user: { id: 'u-1', email: 'ops@nido.test', userType: 'nido_admin' },
      authContext: { role: { is_system_owner: false } },
    } as never);
    vi.spyOn(permCtx, 'usePermissions').mockReturnValue({
      hasPermission: (m: string, a: string) => m === 'reports' && a === 'view',
      isSuperAdmin: false,
    } as never);
    vi.spyOn(financeApi, 'hasAuthenticatedSupabaseSession').mockResolvedValue(true);
    const alertsSpy = vi
      .spyOn(stage6bApi, 'fetchSlaAlertsFromSupabase')
      .mockRejectedValueOnce(new Error('SLA alert query failed'))
      .mockResolvedValueOnce([
        {
          id: 'alert-1',
          alert_key: 'sla-po-1001',
          module: 'Procurement',
          entity_reference: 'PO-1001',
          severity: 'High',
          message: 'PO delivery approaching SLA breach',
          resolved: false,
          created_at: '2026-11-29T10:00:00Z',
        } as never,
      ]);

    const exportSpy = vi.spyOn(reportExport, 'downloadReportExport').mockImplementation(() => {});
    vi.spyOn(reportExport, 'createReportExportAttachment').mockResolvedValue({
      filename: 'sla.pdf',
      content: 'AQID',
      mimeType: 'application/pdf',
    });
    const emailSpy = vi.spyOn(emailDispatch, 'dispatchPlatformEmail').mockResolvedValue({
      sent: true,
      providerId: 're_sla_1',
    });
    const schedSpy = vi.spyOn(reportCenterStore, 'saveReportCenterSchedule');

    render(<SLAReportsTab />);
    await waitFor(() => expect(screen.getByText('SLA alert query failed')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await waitFor(() => expect(screen.getByText(/1 alerts/i)).toBeInTheDocument());
    expect(alertsSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getAllByRole('button', { name: /Export PDF/i })[0]);
    expect(exportSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getAllByTitle('Email report now')[0]);
    await waitFor(() => expect(emailSpy).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getAllByTitle('Schedule weekly report')[0]);
    expect(schedSpy).toHaveBeenCalledTimes(1);
  }, 15000);
});
