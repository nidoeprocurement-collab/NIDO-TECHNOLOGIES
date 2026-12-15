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
const PO_SETTINGS_KEY = "nido_live_po_auto_assignment_settings";
export const LIVE_ASSIGNMENT_UPDATED_EVENT = "nidoLiveAssignmentSettingsUpdated";
export const PO_LIVE_ASSIGNMENT_UPDATED_EVENT = "nidoLivePOAssignmentSettingsUpdated";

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

function getConfigForKey(storageKey: string): AssignmentConfig | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    return parseAssignmentConfig(JSON.parse(raw) as Partial<AssignmentConfig>);
  } catch {
    return null;
  }
}

function saveConfigForKey(
  storageKey: string,
  eventName: string,
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): AssignmentConfig {
  const saved: AssignmentConfig = {
    ...config,
    updatedAt: new Date().toISOString(),
    updatedBy: config.updatedBy || "local browser",
  };
  localStorage.setItem(storageKey, JSON.stringify(saved));
  window.dispatchEvent(new Event(eventName));
  return saved;
}

async function hydrateConfigFromSupabase(
  storageKey: string,
  eventName: string,
  settingsField: "autoAssignment" | "poAutoAssignment",
): Promise<AssignmentConfig | null> {
  const { organization, settings } = await loadDefaultNidoOrgSettingsFromSupabase();
  if (!organization || !settings || typeof settings[settingsField] !== "object" || settings[settingsField] === null) {
    return getConfigForKey(storageKey);
  }
  const parsed = parseAssignmentConfig(settings[settingsField] as Partial<AssignmentConfig>);
  if (!parsed) return getConfigForKey(storageKey);
  localStorage.setItem(storageKey, JSON.stringify(parsed));
  window.dispatchEvent(new Event(eventName));
  return parsed;
}

async function saveConfigToSupabase(
  storageKey: string,
  eventName: string,
  settingsField: "autoAssignment" | "poAutoAssignment",
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): Promise<AssignmentConfig> {
  const saved = saveConfigForKey(storageKey, eventName, {
    ...config,
    updatedBy: config.updatedBy || "Supabase",
  });
  const { organization, settings } = await loadDefaultNidoOrgSettingsFromSupabase();
  if (organization) {
    await saveDefaultNidoOrgSettingsToSupabase(organization.id, {
      ...(settings ?? {}),
      [settingsField]: saved,
    });
  }
  return saved;
}

export function getLiveAssignmentConfig(): AssignmentConfig | null {
  return getConfigForKey(SETTINGS_KEY);
}

export function saveLiveAssignmentConfig(
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): AssignmentConfig {
  return saveConfigForKey(SETTINGS_KEY, LIVE_ASSIGNMENT_UPDATED_EVENT, config);
}

export async function hydrateLiveAssignmentConfigFromSupabase(): Promise<AssignmentConfig | null> {
  return hydrateConfigFromSupabase(SETTINGS_KEY, LIVE_ASSIGNMENT_UPDATED_EVENT, "autoAssignment");
}

export async function saveLiveAssignmentConfigToSupabase(
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): Promise<AssignmentConfig> {
  return saveConfigToSupabase(SETTINGS_KEY, LIVE_ASSIGNMENT_UPDATED_EVENT, "autoAssignment", config);
}

export function getLivePOAssignmentConfig(): AssignmentConfig | null {
  return getConfigForKey(PO_SETTINGS_KEY);
}

export function saveLivePOAssignmentConfig(
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): AssignmentConfig {
  return saveConfigForKey(PO_SETTINGS_KEY, PO_LIVE_ASSIGNMENT_UPDATED_EVENT, config);
}

export async function hydrateLivePOAssignmentConfigFromSupabase(): Promise<AssignmentConfig | null> {
  return hydrateConfigFromSupabase(PO_SETTINGS_KEY, PO_LIVE_ASSIGNMENT_UPDATED_EVENT, "poAutoAssignment");
}

export async function saveLivePOAssignmentConfigToSupabase(
  config: Omit<AssignmentConfig, "updatedAt" | "updatedBy"> & { updatedBy?: string },
): Promise<AssignmentConfig> {
  return saveConfigToSupabase(PO_SETTINGS_KEY, PO_LIVE_ASSIGNMENT_UPDATED_EVENT, "poAutoAssignment", config);
}

function assignLocallyForTarget(options: {
  storageKey: string;
  eventName: string;
  settingsField: "autoAssignment" | "poAutoAssignment";
  clientTier: string;
  roster: AssignmentRosterEmployee[];
}): LocalAssignmentResult {
  const config = getConfigForKey(options.storageKey);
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
    const savedConfig = getConfigForKey(options.storageKey);
    if (savedConfig) {
      savedConfig.tiers = savedConfig.tiers.map((item) =>
        item.tier === tier.tier ? { ...item, nextEmployeeId: next.id } : item,
      );
      savedConfig.updatedAt = new Date().toISOString();
      localStorage.setItem(options.storageKey, JSON.stringify(savedConfig));
      window.dispatchEvent(new Event(options.eventName));
      void hasAuthenticatedSupabaseSession()
        .then((hasSession) => {
          if (hasSession) {
            return saveConfigToSupabase(
              options.storageKey,
              options.eventName,
              options.settingsField,
              savedConfig,
            );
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

async function resolveAndAssignLiveForTarget(options: {
  storageKey: string;
  eventName: string;
  settingsField: "autoAssignment" | "poAutoAssignment";
  clientTier: string;
  fallbackRoster?: AssignmentRosterEmployee[];
}): Promise<LocalAssignmentResult & { assignedRole: string }> {
  let roster: AssignmentRosterEmployee[] = options.fallbackRoster ?? [];
  try {
    const hasSession = await hasAuthenticatedSupabaseSession();
    if (hasSession) {
      await hydrateConfigFromSupabase(
        options.storageKey,
        options.eventName,
        options.settingsField,
      ).catch(() => null);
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
    roster = getConfigForKey(options.storageKey)?.employees ?? [];
  }

  const result = assignLocallyForTarget({
    storageKey: options.storageKey,
    eventName: options.eventName,
    settingsField: options.settingsField,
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

export function assignOrderLocally(options: {
  clientTier: string;
  roster: AssignmentRosterEmployee[];
}): LocalAssignmentResult {
  return assignLocallyForTarget({
    storageKey: SETTINGS_KEY,
    eventName: LIVE_ASSIGNMENT_UPDATED_EVENT,
    settingsField: "autoAssignment",
    clientTier: options.clientTier,
    roster: options.roster,
  });
}

export async function resolveAndAssignOrderLive(options: {
  clientTier: string;
  fallbackRoster?: AssignmentRosterEmployee[];
}): Promise<LocalAssignmentResult & { assignedRole: string }> {
  return resolveAndAssignLiveForTarget({
    storageKey: SETTINGS_KEY,
    eventName: LIVE_ASSIGNMENT_UPDATED_EVENT,
    settingsField: "autoAssignment",
    clientTier: options.clientTier,
    fallbackRoster: options.fallbackRoster,
  });
}

export function assignPurchaseOrderLocally(options: {
  clientTier: string;
  roster: AssignmentRosterEmployee[];
}): LocalAssignmentResult {
  return assignLocallyForTarget({
    storageKey: PO_SETTINGS_KEY,
    eventName: PO_LIVE_ASSIGNMENT_UPDATED_EVENT,
    settingsField: "poAutoAssignment",
    clientTier: options.clientTier,
    roster: options.roster,
  });
}

export async function resolveAndAssignPurchaseOrderLive(options: {
  clientTier: string;
  fallbackRoster?: AssignmentRosterEmployee[];
}): Promise<LocalAssignmentResult & { assignedRole: string }> {
  return resolveAndAssignLiveForTarget({
    storageKey: PO_SETTINGS_KEY,
    eventName: PO_LIVE_ASSIGNMENT_UPDATED_EVENT,
    settingsField: "poAutoAssignment",
    clientTier: options.clientTier,
    fallbackRoster: options.fallbackRoster,
  });
}
