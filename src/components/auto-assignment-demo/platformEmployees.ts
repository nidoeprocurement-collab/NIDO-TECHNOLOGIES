import { getRoles, getUsers, NIDO_ROLES_EVENT, NIDO_USERS_EVENT, type NidoRole, type NidoUser } from "@/lib/nidoUsersStore";
import { loadNidoUsersFromSupabase } from "@/lib/nidoUsersApi";
import { loadNidoRolesAndPermissionsFromSupabase } from "@/lib/nidoRolesApi";
import type { Employee } from "./model";

export { NIDO_ROLES_EVENT, NIDO_USERS_EVENT };

export function buildAssignmentEmployees(users: NidoUser[], roles: NidoRole[]): Employee[] {
  const activeRoleNames = new Set(
    roles
      .filter((role) => role.status === "Active")
      .map((role) => role.name),
  );

  return users
    .map((user) => ({
      id: user.id,
      employeeId: user.employeeId || "ID unavailable",
      name: user.name.trim() || user.email || "Unnamed employee",
      department: user.department || "Unassigned department",
      role: user.role || "Unassigned role",
      status: user.status === "Active" && !user.locked && (activeRoleNames.size === 0 || activeRoleNames.has(user.role))
        ? "Active" as const
        : "Inactive" as const,
    }))
    .sort((left, right) =>
      Number(right.status === "Active") - Number(left.status === "Active")
      || left.name.localeCompare(right.name),
    );
}

export function getNidoAssignmentEmployees(): Employee[] {
  return buildAssignmentEmployees(getUsers(), getRoles());
}

export async function loadLiveNidoAssignmentEmployees(): Promise<Employee[]> {
  const [users, rolesResult] = await Promise.all([
    loadNidoUsersFromSupabase(),
    loadNidoRolesAndPermissionsFromSupabase(),
  ]);
  return buildAssignmentEmployees(users, rolesResult.roles);
}
