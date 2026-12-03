import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildNidoUserAuditRow,
  persistRequiredNidoUserAudit,
  type AuditInsertClient,
  type NidoProvisioningAuditRow,
  type NidoUserAuditEventType,
} from '../../../supabase/functions/manage-nido-users/auditLogger';

function makeSuccessAuditClient() {
  const inserted: NidoProvisioningAuditRow[] = [];
  const client: AuditInsertClient = {
    from: vi.fn().mockReturnValue({
      insert: vi.fn().mockImplementation(async (row: NidoProvisioningAuditRow) => {
        inserted.push(row);
        return { error: null };
      }),
    }),
  };
  return { client, inserted };
}

function makeFailingAuditClient(mode: 'db_error' | 'throw' = 'db_error'): AuditInsertClient {
  return {
    from: vi.fn().mockReturnValue({
      insert: vi.fn().mockImplementation(async () => {
        if (mode === 'throw') {
          throw new Error('connection_reset');
        }
        return { error: { message: 'violates check constraint' } };
      }),
    }),
  };
}

describe('Stage 4E — Audit Logging Remediation (manage-nido-users)', () => {
  const baseParams = {
    actorAuthUserId: 'f9d4fb3f-bf24-4e41-aadb-5aabb0a831ad',
    targetAuthUserId: '35066c87-68b3-41ed-9160-5f82dc18ac98',
    targetEmail: 'praveennido+nido-test-c@gmail.com',
    targetId: 'c3dff8a4-22b6-4e89-84b3-a1fc59ef800c',
    requestId: 'req-stage4e-001',
  };

  it.each<{
    label: string;
    eventType: NidoUserAuditEventType;
    details: Record<string, unknown>;
  }>([
    {
      label: 'set_status — suspend',
      eventType: 'nido_users.set_status',
      details: { previous_status: 'Active', next_status: 'Suspended' },
    },
    {
      label: 'set_status — reactivate',
      eventType: 'nido_users.set_status',
      details: { previous_status: 'Suspended', next_status: 'Active' },
    },
    {
      label: 'deactivate_user',
      eventType: 'nido_users.deactivate',
      details: { previous_status: 'Active' },
    },
    {
      label: 'update_user',
      eventType: 'nido_users.update',
      details: { previous_role_id: 'role-1', next_role_id: 'role-2' },
    },
    {
      label: 'unlock_user',
      eventType: 'nido_users.unlock',
      details: { previous_status: 'Suspended' },
    },
  ])('persists schema-aligned audit record for $label', async ({ eventType, details }) => {
    const { client, inserted } = makeSuccessAuditClient();
    const res = await persistRequiredNidoUserAudit(client, {
      ...baseParams,
      eventType,
      details,
    });

    expect(res).toEqual({ ok: true, status: 200, reason: 'ok', message: 'OK' });
    expect(client.from).toHaveBeenCalledWith('nido_provisioning_audit');
    expect(inserted).toHaveLength(1);

    const row = inserted[0];
    expect(row).toEqual({
      actor_auth_user_id: baseParams.actorAuthUserId,
      target_auth_user_id: baseParams.targetAuthUserId,
      target_email: baseParams.targetEmail,
      target_scope: 'nido_internal',
      event_type: eventType,
      outcome: 'success',
      details: {
        target_table: 'nido_users',
        target_id: baseParams.targetId,
        ...details,
      },
      request_id: baseParams.requestId,
    });

    // Ensure legacy invalid keys are never emitted
    const keys = Object.keys(row);
    for (const badKey of ['actorAuthUserId', 'targetAuthUserId', 'targetEmail', 'action', 'targetTable', 'targetId', 'metadata', 'requestId']) {
      expect(keys).not.toContain(badKey);
    }
  });

  it.each<{
    label: string;
    eventType: NidoUserAuditEventType;
    details: Record<string, unknown>;
  }>([
    {
      label: 'set_status — suspend',
      eventType: 'nido_users.set_status',
      details: { previous_status: 'Active', next_status: 'Suspended' },
    },
    {
      label: 'set_status — reactivate',
      eventType: 'nido_users.set_status',
      details: { previous_status: 'Suspended', next_status: 'Active' },
    },
    {
      label: 'deactivate_user',
      eventType: 'nido_users.deactivate',
      details: { previous_status: 'Active' },
    },
    {
      label: 'update_user',
      eventType: 'nido_users.update',
      details: { previous_role_id: 'role-1', next_role_id: 'role-2' },
    },
    {
      label: 'unlock_user',
      eventType: 'nido_users.unlock',
      details: { previous_status: 'Suspended' },
    },
  ])('returns explicit failure without swallowing errors when audit write fails for $label', async ({ eventType, details }) => {
    const dbErrRes = await persistRequiredNidoUserAudit(makeFailingAuditClient('db_error'), {
      ...baseParams,
      eventType,
      details,
    });
    expect(dbErrRes.ok).toBe(false);
    expect(dbErrRes.status).toBe(500);
    expect(dbErrRes.reason).toBe('audit_log_write_failed');

    const throwRes = await persistRequiredNidoUserAudit(makeFailingAuditClient('throw'), {
      ...baseParams,
      eventType,
      details,
    });
    expect(throwRes.ok).toBe(false);
    expect(throwRes.status).toBe(500);
    expect(throwRes.reason).toBe('audit_log_write_failed');
  });

  it('verifies manage-nido-users/index.ts enforces atomic mutation + audit persistence for all write actions and uses zero camelCase audit keys', () => {
    const fnSrc = readFileSync(
      resolve(process.cwd(), 'supabase/functions/manage-nido-users/index.ts'),
      'utf8',
    );
    expect(fnSrc).toContain('runAtomicUserMutation');
    expect(fnSrc).toContain("operation: 'update_user'");
    expect(fnSrc).toContain("operation: 'set_status'");
    expect(fnSrc).toContain("operation: 'unlock_user'");
    expect(fnSrc).toContain("operation: 'deactivate_user'");
    expect(fnSrc).not.toMatch(/writeAudit\([^)]*actorAuthUserId/);
    expect(fnSrc).not.toContain('targetTable:');
    expect(fnSrc).not.toContain('metadata:');

    const built = buildNidoUserAuditRow({
      ...baseParams,
      eventType: 'nido_users.set_status',
      details: { previous_status: 'Active', next_status: 'Suspended' },
    });
    expect(built.outcome).toBe('success');
    expect(built.target_scope).toBe('nido_internal');
  });
});
