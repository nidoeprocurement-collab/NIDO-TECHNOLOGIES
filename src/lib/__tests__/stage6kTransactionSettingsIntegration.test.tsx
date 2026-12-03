import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TransactionSettingsPage from '@/pages/TransactionSettingsPage';
import * as authCtx from '@/contexts/AuthContext';
import * as permCtx from '@/contexts/PermissionsContext';
import * as txService from '@/lib/transactionSettings/service';
import * as settingsApi from '@/lib/settingsApi';

describe('Stage 6K TransactionSettingsPage RBAC & Supabase Integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('hides bank details and digital signatures tabs for configuration-only users and does not call platform_settings', async () => {
    const hydrateSpy = vi.spyOn(txService, 'hydrateTransactionSettingsFromSupabase').mockResolvedValue();
    const platformSpy = vi.spyOn(settingsApi, 'loadPlatformSettingsFromSupabase');
    vi.spyOn(authCtx, 'useAuth').mockReturnValue({
      user: { id: 'u-cfg', email: 'cfg@nido.test', userType: 'nido_admin' } as never,
      authContext: { role: { is_system_owner: false } },
    } as never);
    vi.spyOn(permCtx, 'usePermissions').mockReturnValue({
      hasPermission: (mod: string) => mod === 'configuration',
      isSuperAdmin: false,
    } as never);

    render(
      <MemoryRouter>
        <TransactionSettingsPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(hydrateSpy).toHaveBeenCalledTimes(1));
    expect(platformSpy).not.toHaveBeenCalled();
    expect(screen.getByText('1. Terms & Conditions')).toBeInTheDocument();
    expect(screen.getByText('4. Email Templates')).toBeInTheDocument();
    expect(screen.queryByText('2. NIDO Bank Details')).not.toBeInTheDocument();
    expect(screen.queryByText('3. Digital Signatures')).not.toBeInTheDocument();
  });

  it('shows bank details and digital signatures tabs for finance users', async () => {
    const hydrateSpy = vi.spyOn(txService, 'hydrateTransactionSettingsFromSupabase').mockResolvedValue();
    vi.spyOn(authCtx, 'useAuth').mockReturnValue({
      user: { id: 'u-fin', email: 'fin@nido.test', userType: 'nido_admin' } as never,
      authContext: { role: { is_system_owner: false } },
    } as never);
    vi.spyOn(permCtx, 'usePermissions').mockReturnValue({
      hasPermission: (mod: string) => mod === 'finance' || mod === 'configuration',
      isSuperAdmin: false,
    } as never);

    render(
      <MemoryRouter>
        <TransactionSettingsPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(hydrateSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByText('2. NIDO Bank Details')).toBeInTheDocument();
    expect(screen.getByText('3. Digital Signatures')).toBeInTheDocument();
  });
});
