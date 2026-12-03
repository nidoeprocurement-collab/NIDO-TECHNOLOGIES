import {
  createAdminClient,
  enforceRateLimit,
  HttpError,
  json,
  mapErrorToHttpResponse,
  optionalString,
  originAllowed,
  parseJsonBody,
  preflight,
  RATE_LIMITS,
  requireCaller,
  requireInternalPermission,
  requireString,
  safeLogMessage,
  writeAudit,
} from '../_shared/core.ts';
import {
  checkSelfRoleChangeGuard,
  checkSuspendUsersCapability,
} from './authGuards.ts';
import {
  executeAtomicNidoUserMutation,
  type AtomicNidoUserOperation,
  type AtomicRpcClient,
} from './atomicUserMutation.ts';

async function runAtomicUserMutation(
  admin: ReturnType<typeof createAdminClient>,
  params: {
    operation: AtomicNidoUserOperation;
    userId: string;
    actorAuthUserId: string;
    payload?: Record<string, unknown>;
    requestId: string | null;
  },
): Promise<{ user: Record<string, unknown>; auditId: string }> {
  const res = await executeAtomicNidoUserMutation(
    admin as unknown as AtomicRpcClient,
    params,
  );
  if (!res.ok || !res.user || !res.auditId) {
    throw new HttpError(res.status, res.message, res.reason);
  }
  return { user: res.user, auditId: res.auditId };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertUuid(value: unknown, field: string): string {
  const str = requireString(value, field, 80);
  if (!UUID_REGEX.test(str)) {
    throw new HttpError(400, `${field} must be a valid UUID`, 'invalid_uuid');
  }
  return str;
}

const ALLOWED_STATUSES = new Set(['Active', 'Inactive', 'Suspended']);

Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  if (req.method !== 'POST') return json(req, { error: 'Method not allowed' }, 405);
  if (!originAllowed(req)) return json(req, { error: 'Origin not allowed' }, 403);

  let admin: ReturnType<typeof createAdminClient> | undefined;
  let actorId: string | null = null;
  let actionName = 'unknown';
  let targetAuthUserId: string | null = null;
  let targetEmail: string | null = null;
  const requestId = req.headers.get('x-request-id');

  try {
    const caller = await requireCaller(req);
    admin = caller.admin;
    actorId = caller.authUserId;
    const { context } = caller;

    if (context.user_scope !== 'nido_internal') {
      throw new HttpError(
        403,
        'Internal NIDO user context required',
        'internal_context_required',
      );
    }

    const body = await parseJsonBody(req);
    actionName = requireString(body.action, 'action', 64);

    await enforceRateLimit(
      admin,
      RATE_LIMITS.manage_nido_users,
      actorId,
      requestId,
    );

    if (actionName === 'list_login_history') {
      requireInternalPermission(context, 'users', 'view');
      const userId = assertUuid(body.user_id, 'user_id');

      const { data: history, error: histErr } = await admin
        .from('nido_login_history')
        .select('id,email,outcome,failure_reason,ip_address,user_agent,created_at')
        .eq('nido_user_id', userId)
        .order('created_at', { ascending: false })
        .limit(50);

      if (histErr) {
        throw new HttpError(
          500,
          'Unable to load login history',
          'login_history_lookup_failed',
          histErr.message,
        );
      }

      return json(req, {
        success: true,
        action: actionName,
        history: history ?? [],
      });
    }

    const userId = assertUuid(body.user_id, 'user_id');

    const { data: targetUser, error: userLookupErr } = await admin
      .from('nido_users')
      .select(
        'id,auth_user_id,name,email,role_id,status,department,designation,job_title,phone,nido_roles(id,name,is_system_owner)',
      )
      .eq('id', userId)
      .maybeSingle();

    if (userLookupErr) {
      throw new HttpError(
        500,
        'Unable to load target user',
        'user_lookup_failed',
        userLookupErr.message,
      );
    }
    if (!targetUser) {
      throw new HttpError(404, 'Internal user not found', 'user_not_found');
    }

    targetAuthUserId = targetUser.auth_user_id ?? null;
    targetEmail = targetUser.email ?? null;
    const targetRoleObj = Array.isArray(targetUser.nido_roles)
      ? targetUser.nido_roles[0]
      : targetUser.nido_roles;
    if (targetRoleObj?.is_system_owner) {
      throw new HttpError(
        403,
        'The System Owner account is protected and cannot be modified',
        'system_owner_protected',
      );
    }

    if (actionName === 'update_user') {
      requireInternalPermission(context, 'users', 'edit');

      const name = requireString(body.name, 'name', 120);
      const department = optionalString(body.department, 120) ?? '';
      const designation = optionalString(body.designation, 120);
      const jobTitle = optionalString(body.job_title, 120);
      const phone = optionalString(body.phone, 40);
      const roleId = body.role_id ? assertUuid(body.role_id, 'role_id') : targetUser.role_id;

      if (roleId !== targetUser.role_id) {
        const selfRoleGuard = checkSelfRoleChangeGuard(
          actorId,
          targetUser.auth_user_id,
          targetUser.role_id,
          roleId,
        );
        if (!selfRoleGuard.allowed) {
          throw new HttpError(selfRoleGuard.status, selfRoleGuard.message, selfRoleGuard.reason);
        }
        requireInternalPermission(context, 'users', 'manage');
        const { data: nextRole, error: roleErr } = await admin
          .from('nido_roles')
          .select('id,status,is_system_owner')
          .eq('id', roleId)
          .maybeSingle();
        if (roleErr || !nextRole) {
          throw new HttpError(404, 'Selected role was not found', 'role_not_found');
        }
        if (nextRole.is_system_owner) {
          throw new HttpError(403, 'Cannot assign System Owner role', 'system_owner_protected');
        }
        if (nextRole.status !== 'Active') {
          throw new HttpError(409, 'Selected role is inactive', 'role_inactive');
        }
      }

      const atomic = await runAtomicUserMutation(admin, {
        operation: 'update_user',
        userId,
        actorAuthUserId: actorId,
        payload: {
          name,
          department,
          designation,
          job_title: jobTitle,
          phone,
          role_id: roleId,
        },
        requestId,
      });

      return json(req, {
        success: true,
        action: actionName,
        user: atomic.user,
        audit_id: atomic.auditId,
      });
    }

    if (actionName === 'set_status') {
      const capGuard = await checkSuspendUsersCapability(admin, context);
      if (!capGuard.allowed) {
        throw new HttpError(capGuard.status, capGuard.message, capGuard.reason);
      }
      const nextStatus = requireString(body.status, 'status', 32);
      if (!ALLOWED_STATUSES.has(nextStatus)) {
        throw new HttpError(
          400,
          'status must be Active, Inactive, or Suspended',
          'invalid_user_status',
        );
      }
      if (targetUser.auth_user_id === actorId && nextStatus !== 'Active') {
        throw new HttpError(
          409,
          'You cannot deactivate or suspend your own active account',
          'self_status_change_blocked',
        );
      }

      const atomic = await runAtomicUserMutation(admin, {
        operation: 'set_status',
        userId,
        actorAuthUserId: actorId,
        payload: { status: nextStatus },
        requestId,
      });

      return json(req, {
        success: true,
        action: actionName,
        user: atomic.user,
        audit_id: atomic.auditId,
      });
    }

    if (actionName === 'unlock_user') {
      requireInternalPermission(context, 'users', 'manage');

      const atomic = await runAtomicUserMutation(admin, {
        operation: 'unlock_user',
        userId,
        actorAuthUserId: actorId,
        payload: {},
        requestId,
      });

      return json(req, {
        success: true,
        action: actionName,
        user: atomic.user,
        audit_id: atomic.auditId,
      });
    }

    if (actionName === 'deactivate_user') {
      const capGuard = await checkSuspendUsersCapability(admin, context);
      if (!capGuard.allowed) {
        throw new HttpError(capGuard.status, capGuard.message, capGuard.reason);
      }
      if (targetUser.auth_user_id === actorId) {
        throw new HttpError(
          409,
          'You cannot deactivate your own active account',
          'self_deactivation_blocked',
        );
      }

      // Safe deactivation preserves audit and foreign-key integrity atomically
      const atomic = await runAtomicUserMutation(admin, {
        operation: 'deactivate_user',
        userId,
        actorAuthUserId: actorId,
        payload: {},
        requestId,
      });

      return json(req, {
        success: true,
        action: actionName,
        user: atomic.user,
        audit_id: atomic.auditId,
      });
    }

    throw new HttpError(400, `Unsupported action: ${actionName}`, 'unsupported_action');
  } catch (err) {
    const mapped = mapErrorToHttpResponse(err);
    if (admin) {
      await writeAudit(admin, {
        actor_auth_user_id: actorId,
        target_auth_user_id: targetAuthUserId,
        target_email: targetEmail,
        target_scope: 'nido_internal',
        event_type: `nido_users.${actionName}.failed`,
        outcome: 'failure',
        details: {
          target_table: 'nido_users',
          reason: mapped.reason,
          status: mapped.status,
          error: safeLogMessage(err),
        },
        request_id: requestId,
      });
    }
    return json(
      req,
      { error: mapped.publicMessage, reason: mapped.reason },
      mapped.status,
      mapped.headers,
    );
  }
});

