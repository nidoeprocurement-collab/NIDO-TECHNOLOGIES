export interface ActorRoleContext {
  user_scope?: string | null;
  role?: {
    id?: string | null;
    name?: string | null;
    is_system_owner?: boolean | null;
  } | null;
}

export interface GuardResult {
  allowed: boolean;
  status: number;
  message: string;
  reason: string;
}

export interface CapabilityAdminLookup {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (col: string, val: string) => {
        maybeSingle: () => Promise<{
          data: { can_suspend_users?: boolean | null } | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
}

/**
 * Prevents any authenticated user from changing their own role_id via
 * manage-nido-users, using authoritative auth_user_id values only.
 */
export function checkSelfRoleChangeGuard(
  actorAuthUserId: string,
  targetAuthUserId: string | null | undefined,
  currentRoleId: string,
  requestedRoleId: string,
): GuardResult {
  if (requestedRoleId !== currentRoleId && targetAuthUserId === actorAuthUserId) {
    return {
      allowed: false,
      status: 403,
      message: 'Users cannot change their own role',
      reason: 'self_role_change_blocked',
    };
  }
  return { allowed: true, status: 200, message: 'OK', reason: 'ok' };
}

/**
 * Enforces the dedicated `can_suspend_users` security capability before any
 * privileged account-status operation (suspend, deactivate, reactivate/set_status).
 * Denies by default when the capability row is missing or false.
 */
export async function checkSuspendUsersCapability(
  admin: CapabilityAdminLookup,
  context: ActorRoleContext,
): Promise<GuardResult> {
  if (context.user_scope !== 'nido_internal') {
    return {
      allowed: false,
      status: 403,
      message: 'Internal NIDO user context required',
      reason: 'internal_context_required',
    };
  }

  if (context.role?.is_system_owner === true) {
    return { allowed: true, status: 200, message: 'OK', reason: 'system_owner' };
  }

  const roleId = context.role?.id;
  if (!roleId) {
    return {
      allowed: false,
      status: 403,
      message: 'Dedicated can_suspend_users capability is required for user status changes',
      reason: 'missing_suspend_users_capability',
    };
  }

  const { data, error } = await admin
    .from('nido_role_security_capabilities')
    .select('can_suspend_users')
    .eq('role_id', roleId)
    .maybeSingle();

  if (error) {
    return {
      allowed: false,
      status: 500,
      message: 'Unable to verify user suspension capability',
      reason: 'capability_lookup_failed',
    };
  }

  if (data?.can_suspend_users !== true) {
    return {
      allowed: false,
      status: 403,
      message: 'Dedicated can_suspend_users capability is required for user status changes',
      reason: 'missing_suspend_users_capability',
    };
  }

  return { allowed: true, status: 200, message: 'OK', reason: 'ok' };
}
