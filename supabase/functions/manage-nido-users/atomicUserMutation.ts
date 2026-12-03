export type AtomicNidoUserOperation =
  | 'update_user'
  | 'set_status'
  | 'unlock_user'
  | 'deactivate_user';

export interface AtomicRpcClient {
  rpc: (
    fn: string,
    params: {
      p_operation: AtomicNidoUserOperation;
      p_user_id: string;
      p_actor_auth_user_id: string;
      p_payload: Record<string, unknown>;
      p_request_id: string | null;
    },
  ) => Promise<{
    data: {
      user?: Record<string, unknown> | null;
      audit_id?: string | null;
      event_type?: string | null;
    } | null;
    error: { message: string; code?: string } | null;
  }>;
}

export interface AtomicMutationResult {
  ok: boolean;
  status: number;
  reason: string;
  message: string;
  user?: Record<string, unknown>;
  auditId?: string;
  eventType?: string;
}

/**
 * Executes a transactional user mutation and mandatory audit insert via
 * `public.manage_nido_user_atomic`. Never reports success unless both the
 * updated user record and the persisted `audit_id` are returned.
 */
export async function executeAtomicNidoUserMutation(
  admin: AtomicRpcClient,
  params: {
    operation: AtomicNidoUserOperation;
    userId: string;
    actorAuthUserId: string;
    payload?: Record<string, unknown>;
    requestId: string | null;
  },
): Promise<AtomicMutationResult> {
  try {
    const { data, error } = await admin.rpc('manage_nido_user_atomic', {
      p_operation: params.operation,
      p_user_id: params.userId,
      p_actor_auth_user_id: params.actorAuthUserId,
      p_payload: params.payload ?? {},
      p_request_id: params.requestId,
    });

    if (error) {
      return mapAtomicRpcError(error.message);
    }

    if (!data?.user || !data?.audit_id) {
      return {
        ok: false,
        status: 500,
        reason: 'atomic_mutation_incomplete',
        message: 'Atomic user mutation did not confirm both user update and audit record',
      };
    }

    return {
      ok: true,
      status: 200,
      reason: 'ok',
      message: 'OK',
      user: data.user,
      auditId: data.audit_id,
      eventType: data.event_type ?? undefined,
    };
  } catch {
    return {
      ok: false,
      status: 500,
      reason: 'atomic_mutation_failed',
      message: 'Unable to complete atomic user mutation',
    };
  }
}

function mapAtomicRpcError(rawMessage: string): AtomicMutationResult {
  const msg = rawMessage.toLowerCase();
  if (msg.includes('system owner')) {
    return {
      ok: false,
      status: 403,
      reason: 'system_owner_protected',
      message: 'The System Owner account is protected and cannot be modified',
    };
  }
  if (msg.includes('change their own role')) {
    return {
      ok: false,
      status: 403,
      reason: 'self_role_change_blocked',
      message: 'Users cannot change their own role',
    };
  }
  if (msg.includes('deactivate or suspend your own') || msg.includes('deactivate your own')) {
    return {
      ok: false,
      status: 409,
      reason: 'self_status_change_blocked',
      message: 'You cannot deactivate or suspend your own active account',
    };
  }
  if (msg.includes('not found')) {
    return {
      ok: false,
      status: 404,
      reason: 'user_not_found',
      message: 'Requested record was not found',
    };
  }
  if (msg.includes('selected role is inactive')) {
    return {
      ok: false,
      status: 409,
      reason: 'role_inactive',
      message: 'Selected role is inactive',
    };
  }
  if (msg.includes('unsupported operation') || msg.includes('must be') || msg.includes('required')) {
    return {
      ok: false,
      status: 400,
      reason: 'invalid_operation_input',
      message: 'Invalid user mutation parameters',
    };
  }
  return {
    ok: false,
    status: 500,
    reason: 'atomic_mutation_failed',
    message: 'Unable to complete atomic user mutation',
  };
}
