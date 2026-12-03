import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  checkSelfRoleChangeGuard,
  checkSuspendUsersCapability,
  type CapabilityAdminLookup,
} from '../../../supabase/functions/manage-nido-users/authGuards';

function makeMockAdmin(
  row: { can_suspend_users?: boolean | null } | null,
  error: { message: string } | null = null,
): CapabilityAdminLookup {
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: row, error }),
        }),
      }),
    }),
  };
}

describe('Stage 4B — RBAC Security Remediation (manage-nido-users)', () => {
  it('denies user suspension/deactivation when can_suspend_users is missing or false (even if users.manage/delete exists)', async () => {
    const adminMissingRow = makeMockAdmin(null);
    const resMissing = await checkSuspendUsersCapability(adminMissingRow, {
      user_scope: 'nido_internal',
      role: { id: 'role-app-admin', name: 'Application Administrator', is_system_owner: false },
    });
    expect(resMissing.allowed).toBe(false);
    expect(resMissing.status).toBe(403);
    expect(resMissing.reason).toBe('missing_suspend_users_capability');

    const adminFalseRow = makeMockAdmin({ can_suspend_users: false });
    const resFalse = await checkSuspendUsersCapability(adminFalseRow, {
      user_scope: 'nido_internal',
      role: { id: 'role-app-admin', name: 'Application Administrator', is_system_owner: false },
    });
    expect(resFalse.allowed).toBe(false);
    expect(resFalse.status).toBe(403);
  });

  it('allows user status operations when can_suspend_users is explicitly true or caller is System Owner', async () => {
    const adminAllowed = makeMockAdmin({ can_suspend_users: true });
    const resSysAdmin = await checkSuspendUsersCapability(adminAllowed, {
      user_scope: 'nido_internal',
      role: { id: 'role-sys-admin', name: 'System Administrator', is_system_owner: false },
    });
    expect(resSysAdmin.allowed).toBe(true);

    const resOwner = await checkSuspendUsersCapability(makeMockAdmin(null), {
      user_scope: 'nido_internal',
      role: { id: 'role-owner', name: 'System Owner', is_system_owner: true },
    });
    expect(resOwner.allowed).toBe(true);
  });

  it('blocks users from changing their own role while allowing admins to change another user role', () => {
    const selfAttempt = checkSelfRoleChangeGuard(
      'auth-actor-1',
      'auth-actor-1',
      'role-a',
      'role-b',
    );
    expect(selfAttempt.allowed).toBe(false);
    expect(selfAttempt.status).toBe(403);
    expect(selfAttempt.reason).toBe('self_role_change_blocked');

    const adminOtherUser = checkSelfRoleChangeGuard(
      'auth-actor-1',
      'auth-target-2',
      'role-a',
      'role-b',
    );
    expect(adminOtherUser.allowed).toBe(true);
  });

  it('enforces capability, self-role, and System Owner protection before writes in manage-nido-users/index.ts and seeds only authorized roles', () => {
    const fnSrc = readFileSync(
      resolve(process.cwd(), 'supabase/functions/manage-nido-users/index.ts'),
      'utf8',
    );
    expect(fnSrc).toContain('checkSelfRoleChangeGuard');
    expect(fnSrc).toContain('checkSuspendUsersCapability');
    expect(fnSrc).toContain('targetRoleObj?.is_system_owner');
    expect(fnSrc).not.toContain("requireInternalPermission(context, 'users', 'delete')");
    expect(fnSrc).toMatch(/if \(actionName === 'unlock_user'\)[\s\S]*?requireInternalPermission\(context, 'users', 'manage'\)/);

    const migSql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261128000027_stage4b_security_capabilities_seed.sql',
      ),
      'utf8',
    );
    expect(migSql).toContain("r.name = 'System Administrator'");
    expect(migSql).not.toContain("'Application Administrator'");
    expect(migSql).not.toContain('can_force_password_change');
  });
});
