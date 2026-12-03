import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  executeAtomicNidoUserMutation,
  type AtomicNidoUserOperation,
  type AtomicRpcClient,
} from '../../../supabase/functions/manage-nido-users/atomicUserMutation';
import {
  checkSelfRoleChangeGuard,
  checkSuspendUsersCapability,
} from '../../../supabase/functions/manage-nido-users/authGuards';

interface InMemoryUser {
  id: string;
  auth_user_id: string;
  employee_id: string;
  name: string;
  email: string;
  role_id: string;
  status: 'Active' | 'Inactive' | 'Suspended';
  is_system_owner: boolean;
}

interface InMemoryAuditRow {
  id: string;
  actor_auth_user_id: string;
  target_auth_user_id: string;
  target_email: string;
  target_scope: 'nido_internal';
  event_type: string;
  outcome: 'success';
  details: Record<string, unknown>;
  request_id: string | null;
}

/**
 * Simulates the transactional PostgreSQL semantics of `public.manage_nido_user_atomic`:
 * updates `nido_users` and inserts into `nido_provisioning_audit` in one transaction,
 * rolling back the user update if the audit insert fails.
 */
function makeTransactionalRpcHarness(opts?: { failAuditInsert?: boolean }) {
  const users: InMemoryUser[] = [
    {
      id: 'c3dff8a4-22b6-4e89-84b3-a1fc59ef800c',
      auth_user_id: '35066c87-68b3-41ed-9160-5f82dc18ac98',
      employee_id: 'EMP-TEST-C',
      name: 'Stage4D Test User C',
      email: 'praveennido+nido-test-c@gmail.com',
      role_id: 'ca81a252-6ba9-40aa-92f4-02ffa84fb9e3',
      status: 'Active',
      is_system_owner: false,
    },
    {
      id: 'a28d2f9d-0bcd-431e-92c8-f037ab183063',
      auth_user_id: '9a88e195-73b1-4a3b-b30f-2d16b7af1bf5',
      employee_id: 'NIDO-0001',
      name: 'System Owner',
      email: 'nidoeprocurement@gmail.com',
      role_id: '6b248137-9474-468f-b700-93797b0c5c1c',
      status: 'Active',
      is_system_owner: true,
    },
  ];
  const audits: InMemoryAuditRow[] = [];

  const rpc: AtomicRpcClient['rpc'] = vi.fn(async (_fn, params) => {
    const target = users.find((u) => u.id === params.p_user_id);
    if (!target) {
      return { data: null, error: { message: 'Internal user not found' } };
    }
    if (target.is_system_owner) {
      return {
        data: null,
        error: { message: 'The System Owner account is protected and cannot be modified' },
      };
    }
    if (!params.p_actor_auth_user_id) {
      return {
        data: null,
        error: { message: 'Actor and target user IDs are required' },
      };
    }

    const snapshot = { ...target };
    let eventType = '';
    let details: Record<string, unknown> = {
      target_table: 'nido_users',
      target_id: target.id,
    };

    if (params.p_operation === 'set_status') {
      const nextStatus = params.p_payload.status as InMemoryUser['status'];
      details = { ...details, previous_status: target.status, next_status: nextStatus };
      target.status = nextStatus;
      eventType = 'nido_users.set_status';
    } else if (params.p_operation === 'deactivate_user') {
      details = { ...details, previous_status: target.status };
      target.status = 'Inactive';
      eventType = 'nido_users.deactivate';
    } else if (params.p_operation === 'unlock_user') {
      details = { ...details, previous_status: target.status };
      target.status = 'Active';
      eventType = 'nido_users.unlock';
    } else if (params.p_operation === 'update_user') {
      const nextRoleId = (params.p_payload.role_id as string) || target.role_id;
      if (nextRoleId !== target.role_id && target.auth_user_id === params.p_actor_auth_user_id) {
        return {
          data: null,
          error: { message: 'Users cannot change their own role' },
        };
      }
      details = { ...details, previous_role_id: target.role_id, next_role_id: nextRoleId };
      target.name = String(params.p_payload.name ?? target.name);
      target.role_id = nextRoleId;
      eventType = 'nido_users.update';
    } else {
      return { data: null, error: { message: 'Unsupported operation' } };
    }

    if (opts?.failAuditInsert) {
      // PostgreSQL transaction rollback restores pre-update state
      Object.assign(target, snapshot);
      return {
        data: null,
        error: { message: 'insert into nido_provisioning_audit failed' },
      };
    }

    const auditId = `audit-${audits.length + 1}`;
    audits.push({
      id: auditId,
      actor_auth_user_id: params.p_actor_auth_user_id,
      target_auth_user_id: target.auth_user_id,
      target_email: target.email,
      target_scope: 'nido_internal',
      event_type: eventType,
      outcome: 'success',
      details,
      request_id: params.p_request_id,
    });

    return {
      data: { user: { ...target }, audit_id: auditId, event_type: eventType },
      error: null,
    };
  });

  return { client: { rpc }, users, audits };
}

describe('Stage 4F — Atomic RBAC Mutations and Audit Persistence', () => {
  const actorId = 'f9d4fb3f-bf24-4e41-aadb-5aabb0a831ad';
  const targetUserId = 'c3dff8a4-22b6-4e89-84b3-a1fc59ef800c';

  it.each<{
    label: string;
    operation: AtomicNidoUserOperation;
    payload: Record<string, unknown>;
    expectedEvent: string;
    expectedStatus: InMemoryUser['status'];
  }>([
    {
      label: 'set_status — suspend',
      operation: 'set_status',
      payload: { status: 'Suspended' },
      expectedEvent: 'nido_users.set_status',
      expectedStatus: 'Suspended',
    },
    {
      label: 'deactivate_user',
      operation: 'deactivate_user',
      payload: {},
      expectedEvent: 'nido_users.deactivate',
      expectedStatus: 'Inactive',
    },
    {
      label: 'unlock_user',
      operation: 'unlock_user',
      payload: {},
      expectedEvent: 'nido_users.unlock',
      expectedStatus: 'Active',
    },
    {
      label: 'update_user',
      operation: 'update_user',
      payload: { name: 'Updated Test C', role_id: 'role-new-1' },
      expectedEvent: 'nido_users.update',
      expectedStatus: 'Active',
    },
  ])(
    'commits $label and creates exactly one matching audit row atomically',
    async ({ operation, payload, expectedEvent, expectedStatus }) => {
      const { client, users, audits } = makeTransactionalRpcHarness();
      const res = await executeAtomicNidoUserMutation(client, {
        operation,
        userId: targetUserId,
        actorAuthUserId: actorId,
        payload,
        requestId: 'req-4f-1',
      });

      expect(res.ok).toBe(true);
      expect(res.status).toBe(200);
      expect(res.auditId).toBe('audit-1');
      expect(users[0].status).toBe(expectedStatus);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actor_auth_user_id: actorId,
        target_auth_user_id: users[0].auth_user_id,
        target_email: users[0].email,
        target_scope: 'nido_internal',
        event_type: expectedEvent,
        outcome: 'success',
        request_id: 'req-4f-1',
      });
    },
  );

  it('rolls back the user mutation and rejects with 500 if audit insert fails', async () => {
    const { client, users, audits } = makeTransactionalRpcHarness({ failAuditInsert: true });
    const res = await executeAtomicNidoUserMutation(client, {
      operation: 'set_status',
      userId: targetUserId,
      actorAuthUserId: actorId,
      payload: { status: 'Suspended' },
      requestId: 'req-4f-rollback',
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(500);
    expect(res.reason).toBe('atomic_mutation_failed');
    expect(users[0].status).toBe('Active');
    expect(audits).toHaveLength(0);
  });

  it('rejects incomplete RPC responses when audit_id is missing', async () => {
    const incompleteClient: AtomicRpcClient = {
      rpc: vi.fn().mockResolvedValue({
        data: { user: { id: targetUserId, status: 'Suspended' }, audit_id: null },
        error: null,
      }),
    };
    const res = await executeAtomicNidoUserMutation(incompleteClient, {
      operation: 'set_status',
      userId: targetUserId,
      actorAuthUserId: actorId,
      payload: { status: 'Suspended' },
      requestId: null,
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(500);
    expect(res.reason).toBe('atomic_mutation_incomplete');
  });

  it('prevents RPC invocation when can_suspend_users capability is missing', async () => {
    const { client } = makeTransactionalRpcHarness();
    const capAdmin = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({
              data: { can_suspend_users: false },
              error: null,
            }),
          }),
        }),
      }),
    };

    const guard = await checkSuspendUsersCapability(capAdmin, {
      user_scope: 'nido_internal',
      role: { id: 'role-app-admin', name: 'Application Administrator', is_system_owner: false },
    });
    expect(guard.allowed).toBe(false);
    expect(guard.status).toBe(403);
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('keeps self-role changes blocked at both guard and atomic RPC layers', async () => {
    const guard = checkSelfRoleChangeGuard(actorId, actorId, 'role-a', 'role-b');
    expect(guard.allowed).toBe(false);
    expect(guard.status).toBe(403);

    const { client } = makeTransactionalRpcHarness();
    const res = await executeAtomicNidoUserMutation(client, {
      operation: 'update_user',
      userId: targetUserId,
      actorAuthUserId: '35066c87-68b3-41ed-9160-5f82dc18ac98',
      payload: { name: 'Self Escalate', role_id: 'role-admin' },
      requestId: 'req-self-role',
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(res.reason).toBe('self_role_change_blocked');
  });

  it('protects System Owner and rejects invalid actor, target, or operation inputs', async () => {
    const { client, users, audits } = makeTransactionalRpcHarness();

    const ownerRes = await executeAtomicNidoUserMutation(client, {
      operation: 'deactivate_user',
      userId: 'a28d2f9d-0bcd-431e-92c8-f037ab183063',
      actorAuthUserId: actorId,
      requestId: 'req-owner',
    });
    expect(ownerRes.ok).toBe(false);
    expect(ownerRes.status).toBe(403);
    expect(ownerRes.reason).toBe('system_owner_protected');
    expect(users[1].status).toBe('Active');

    const badTargetRes = await executeAtomicNidoUserMutation(client, {
      operation: 'set_status',
      userId: '00000000-0000-4000-8000-000000000999',
      actorAuthUserId: actorId,
      payload: { status: 'Suspended' },
      requestId: 'req-missing',
    });
    expect(badTargetRes.ok).toBe(false);
    expect(badTargetRes.status).toBe(404);
    expect(badTargetRes.reason).toBe('user_not_found');

    const badOpRes = await executeAtomicNidoUserMutation(client, {
      operation: 'invalid_op' as AtomicNidoUserOperation,
      userId: targetUserId,
      actorAuthUserId: actorId,
      requestId: 'req-bad-op',
    });
    expect(badOpRes.ok).toBe(false);
    expect(badOpRes.status).toBe(400);
    expect(badOpRes.reason).toBe('invalid_operation_input');
    expect(audits).toHaveLength(0);
  });

  it('verifies SQL migration and Edge Function preserve security, unlock, and failure audit behavior', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261128000028_stage4f_atomic_nido_user_mutations.sql',
      ),
      'utf8',
    );
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('SET search_path = pg_catalog, public, app');
    expect(sql).toContain('IF NOT app.is_trusted_backend() THEN');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.manage_nido_user_atomic');
    expect(sql).toContain('FROM PUBLIC, anon, authenticated');
    expect(sql).toContain('TO service_role');
    expect(sql).toContain('v_target.current_role_is_system_owner');

    const fnSrc = readFileSync(
      resolve(process.cwd(), 'supabase/functions/manage-nido-users/index.ts'),
      'utf8',
    );
    expect(fnSrc).toMatch(/if \(actionName === 'unlock_user'\)[\s\S]*?requireInternalPermission\(context, 'users', 'manage'\)/);
    expect(fnSrc).toContain('event_type: `nido_users.${actionName}.failed`');
    expect(fnSrc).toContain("outcome: 'failure'");
  });
});
