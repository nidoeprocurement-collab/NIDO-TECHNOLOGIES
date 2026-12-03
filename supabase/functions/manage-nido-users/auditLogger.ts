export type NidoUserAuditEventType =
  | 'nido_users.update'
  | 'nido_users.set_status'
  | 'nido_users.unlock'
  | 'nido_users.deactivate';

export interface NidoUserAuditParams {
  actorAuthUserId: string;
  targetAuthUserId: string | null;
  targetEmail: string | null;
  eventType: NidoUserAuditEventType;
  targetId: string;
  requestId: string | null;
  details?: Record<string, unknown>;
}

export interface NidoProvisioningAuditRow {
  actor_auth_user_id: string | null;
  target_auth_user_id: string | null;
  target_email: string | null;
  target_scope: 'nido_internal';
  event_type: string;
  outcome: 'success' | 'failure';
  details: Record<string, unknown>;
  request_id: string | null;
}

export interface AuditInsertClient {
  from: (table: string) => {
    insert: (row: NidoProvisioningAuditRow) => Promise<{
      error: { message: string } | null;
    }>;
  };
}

export interface AuditPersistResult {
  ok: boolean;
  status: number;
  reason: string;
  message: string;
}

/**
 * Builds a schema-aligned `public.nido_provisioning_audit` row for
 * `manage-nido-users` privileged operations.
 */
export function buildNidoUserAuditRow(
  params: NidoUserAuditParams,
): NidoProvisioningAuditRow {
  return {
    actor_auth_user_id: params.actorAuthUserId,
    target_auth_user_id: params.targetAuthUserId,
    target_email: params.targetEmail,
    target_scope: 'nido_internal',
    event_type: params.eventType,
    outcome: 'success',
    details: {
      target_table: 'nido_users',
      target_id: params.targetId,
      ...(params.details ?? {}),
    },
    request_id: params.requestId,
  };
}

/**
 * Persists a required audit record to `public.nido_provisioning_audit`.
 * Never swallows insert errors silently so callers do not report an
 * administrative write as successful when audit persistence fails.
 */
export async function persistRequiredNidoUserAudit(
  admin: AuditInsertClient,
  params: NidoUserAuditParams,
): Promise<AuditPersistResult> {
  const row = buildNidoUserAuditRow(params);
  try {
    const { error } = await admin.from('nido_provisioning_audit').insert(row);
    if (error) {
      return {
        ok: false,
        status: 500,
        reason: 'audit_log_write_failed',
        message: 'Unable to persist required audit record',
      };
    }
    return { ok: true, status: 200, reason: 'ok', message: 'OK' };
  } catch {
    return {
      ok: false,
      status: 500,
      reason: 'audit_log_write_failed',
      message: 'Unable to persist required audit record',
    };
  }
}
