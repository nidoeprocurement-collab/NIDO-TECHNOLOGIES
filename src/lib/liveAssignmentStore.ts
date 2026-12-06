import { hasAuthenticatedSupabaseSession } from "./financeApi";
import { loadNidoRolesAndPermissionsFromSupabase } from "./nidoRolesApi";
import { loadNidoUsersFromSupabase } from "./nidoUsersApi";
import {
  loadDefaultNidoOrgSettingsFromSupabase,
  saveDefaultNidoOrgSettingsToSupabase,
} from "./settingsApi";

export type AssignmentTierName = "Premium" | "Medium" | "Standard";
export type AssignmentFallback = "unassigned_notify" | "fallback_employee";

export interface AssignmentEmployee {
  id: string;
  name: string;
  role: string;
  department: string;
  active: boolean;
  sequence: number;
}

export interface AssignmentTierConfig {
  tier: AssignmentTierName;
  enabled: boolean;
  nextEmployeeId: string | null;
  fallbackBehavior: AssignmentFallback;
  fallbackEmployeeId: string | null;
  employees: AssignmentEmployee[];
}

export interface AssignmentRosterEmployee {
  id: string;
  name: string;
  role: string;
  department: string;
  active: boolean;
  roleActive: boolean;
}

export interface AssignmentConfig {
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string;
  tiers: AssignmentTierConfig[];
  employees?: AssignmentRosterEmployee[];
}

export interface LocalAssignmentResult {
  assignedEmployeeId: string | null;
  assignedEmployeeName: string | null;
  status: "assigned" | "unassigned" | "disabled";
}

const SETTINGS_KEY = "nido_live_auto_assignment_settings";
export const LIVE_ASSIGNMENT_UPDATED_EVENT = "nidoLiveAssignmentSettingsUpdated";

function normalizeTier(value: string): AssignmentTierName {
  const tier = value.trim().toLowerCase();
  if (tier === "premium") return "Premium";
  if (tier === "medium") return "Medium";
  return "Standard";
}

function parseAssignmentConfig(parsed: Partial<AssignmentConfig> | null | undefined): AssignmentConfig | null {
  if (!parsed || !Array.isArray(parsed.tiers)) return null;
  const tiers = parsed.tiers.flatMap((tier) => {
    if (!tier || !["Premium", "Medium", "Standard"].includes(tier.tier)) return [];
    return [{
      tier: tier.tier,
      enabled: tier.enabled !== false,
      nextEmployeeId: typeof tier.nextEmployeeId === "string" ? tier.nextEmployeeId : null,
      fallbackBehavior: tier.fallbackBehavior === "fallback_employee"
        ? "fallback_employee" as const
        : "unassigned_notify" as const,
      fallbackEmployeeId: typeof tier.fallbackEmployeeId === "string" ? tier.fallbackEmployeeId : null,
      employees: Array.isArray(tier.employees)
        ? tier.employees.filter((employee) => employee && typeof employee.id === "string")
        : [],
    }];
  });
  return {
    enabled: parsed.enabled !== false,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    updatedBy: typeof parsed.updatedBy === "string" ? parsed.updatedBy : "local browser",
    tiers: tiers as AssignmentTierConfig[],
    employees: Array.isArray(parsed.employees) ? parsed.employees : [],
  };
}

export function getLiveAssignmentConfig(): AssignmentConfig | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return null;
    return parseAssignmentConfig(JSON.parse(raw) as Partial<AssignmentConfig>);
  } catch {
    return null;
  }
}

export function saveLiveAssignmentConfig(
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): AssignmentConfig {
  const saved: AssignmentConfig = {
    ...config,
    updatedAt: new Date().toISOString(),
    updatedBy: config.updatedBy || "local browser",
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(saved));
  window.dispatchEvent(new Event(LIVE_ASSIGNMENT_UPDATED_EVENT));
  return saved;
}

export async function hydrateLiveAssignmentConfigFromSupabase(): Promise<AssignmentConfig | null> {
  const { organization, settings } = await loadDefaultNidoOrgSettingsFromSupabase();
  if (!organization || !settings || typeof settings.autoAssignment !== "object" || settings.autoAssignment === null) {
    return getLiveAssignmentConfig();
  }
  const parsed = parseAssignmentConfig(settings.autoAssignment as Partial<AssignmentConfig>);
  if (!parsed) return getLiveAssignmentConfig();
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
  window.dispatchEvent(new Event(LIVE_ASSIGNMENT_UPDATED_EVENT));
  return parsed;
}

export async function saveLiveAssignmentConfigToSupabase(
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): Promise<AssignmentConfig> {
  const saved = saveLiveAssignmentConfig({
    ...config,
    updatedBy: config.updatedBy || "Supabase",
  });
  const { organization, settings } = await loadDefaultNidoOrgSettingsFromSupabase();
  if (organization) {
    await saveDefaultNidoOrgSettingsToSupabase(organization.id, {
      ...(settings ?? {}),
      autoAssignment: saved,
    });
  }
  return saved;
}

export function assignOrderLocally(options: {
  clientTier: string;
  roster: AssignmentRosterEmployee[];
}): LocalAssignmentResult {
  const config = getLiveAssignmentConfig();
  if (!config) {
    return { assignedEmployeeId: null, assignedEmployeeName: null, status: "unassigned" };
  }
  if (!config.enabled) {
    return { assignedEmployeeId: null, assignedEmployeeName: null, status: "disabled" };
  }

  const tier = config.tiers.find((item) => item.tier === normalizeTier(options.clientTier));
  if (!tier || !tier.enabled) {
    return { assignedEmployeeId: null, assignedEmployeeName: null, status: "disabled" };
  }

  const activeById = new Map(
    options.roster
      .filter((employee) => employee.active && employee.roleActive)
      .map((employee) => [employee.id, employee]),
  );
  const sequence = [...tier.employees].sort((left, right) => left.sequence - right.sequence);
  const startIndex = Math.max(0, sequence.findIndex((employee) => employee.id === tier.nextEmployeeId));
  let selected: AssignmentRosterEmployee | undefined;
  let selectedIndex = -1;

  for (let offset = 0; offset < sequence.length; offset += 1) {
    const index = (startIndex + offset) % sequence.length;
    const employee = activeById.get(sequence[index].id);
    if (employee) {
      selected = employee;
      selectedIndex = index;
      break;
    }
  }

  if (selected && selectedIndex >= 0 && sequence.length) {
    const next = sequence[(selectedIndex + 1) % sequence.length];
    const savedConfig = getLiveAssignmentConfig();
    if (savedConfig) {
      savedConfig.tiers = savedConfig.tiers.map((item) =>
        item.tier === tier.tier ? { ...item, nextEmployeeId: next.id } : item,
      );
      savedConfig.updatedAt = new Date().toISOString();
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(savedConfig));
      window.dispatchEvent(new Event(LIVE_ASSIGNMENT_UPDATED_EVENT));
      void hasAuthenticatedSupabaseSession()
        .then((hasSession) => {
          if (hasSession) {
            return saveLiveAssignmentConfigToSupabase(savedConfig);
          }
          return undefined;
        })
        .catch(() => undefined);
    }
    return {
      assignedEmployeeId: selected.id,
      assignedEmployeeName: selected.name,
      status: "assigned",
    };
  }

  if (tier.fallbackBehavior === "fallback_employee" && tier.fallbackEmployeeId) {
    const fallback = activeById.get(tier.fallbackEmployeeId);
    if (fallback) {
      return {
        assignedEmployeeId: fallback.id,
        assignedEmployeeName: fallback.name,
        status: "assigned",
      };
    }
  }

  return { assignedEmployeeId: null, assignedEmployeeName: null, status: "unassigned" };
}

export async function resolveAndAssignOrderLive(options: {
  clientTier: string;
  fallbackRoster?: AssignmentRosterEmployee[];
}): Promise<LocalAssignmentResult & { assignedRole: string }> {
  let roster: AssignmentRosterEmployee[] = options.fallbackRoster ?? [];
  try {
    const hasSession = await hasAuthenticatedSupabaseSession();
    if (hasSession) {
      await hydrateLiveAssignmentConfigFromSupabase().catch(() => null);
      const [users, rolesResult] = await Promise.all([
        loadNidoUsersFromSupabase().catch(() => null),
        loadNidoRolesAndPermissionsFromSupabase().catch(() => null),
      ]);
      if (users && users.length > 0) {
        const activeRoles = new Set(
          (rolesResult?.roles ?? [])
            .filter((r) => r.status === "Active")
            .map((r) => r.name),
        );
        roster = users.map((u) => ({
          id: u.id,
          name: u.name.trim() || u.email || "Unnamed employee",
          role: u.role || "",
          department: u.department || "",
          active: u.status === "Active" && !u.locked,
          roleActive: activeRoles.size === 0 ? true : activeRoles.has(u.role),
        }));
      }
    }
  } catch {
    // Fallback to local config and roster
  }

  if (roster.length === 0) {
    roster = getLiveAssignmentConfig()?.employees ?? [];
  }

  const result = assignOrderLocally({
    clientTier: options.clientTier,
    roster,
  });
  const matched = result.assignedEmployeeId
    ? roster.find((entry) => entry.id === result.assignedEmployeeId)
    : undefined;

  return {
    ...result,
    assignedRole: matched?.role || "",
  };
}
