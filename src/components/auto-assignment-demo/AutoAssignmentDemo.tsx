import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CircleHelp, Save, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import TierConfiguration from "./TierConfiguration";
import {
  CLIENT_TIERS,
  getEmployee,
  getNextAssignments,
  loadDemoState,
  reconcileDemoState,
  type ClientTier,
  type DemoState,
  type Employee,
  type TierConfig,
} from "./model";
import {
  getNidoAssignmentEmployees,
  loadLiveNidoAssignmentEmployees,
  NIDO_ROLES_EVENT,
  NIDO_USERS_EVENT,
} from "./platformEmployees";
import { hasAuthenticatedSupabaseSession } from "@/lib/financeApi";
import {
  getLiveAssignmentConfig,
  getLivePOAssignmentConfig,
  hydrateLiveAssignmentConfigFromSupabase,
  hydrateLivePOAssignmentConfigFromSupabase,
  saveLiveAssignmentConfig,
  saveLiveAssignmentConfigToSupabase,
  saveLivePOAssignmentConfig,
  saveLivePOAssignmentConfigToSupabase,
  type AssignmentConfig,
  type AssignmentRosterEmployee,
  type AssignmentTierConfig,
} from "@/lib/liveAssignmentStore";

function statusMessageFor(error: unknown) {
  return error instanceof Error && error.name === "QuotaExceededError"
    ? "Browser storage is full. This update is visible in this tab but was not saved."
    : "Browser storage is unavailable. This update is visible in this tab only; it was not saved.";
}

function toLocalRoster(employees: Employee[]): AssignmentRosterEmployee[] {
  return employees.map((employee) => ({
    id: employee.id,
    name: employee.name,
    role: employee.role,
    department: employee.department,
    active: employee.status === "Active",
    roleActive: employee.status === "Active",
  }));
}

function toLocalConfig(
  enabled: boolean,
  tiers: Record<ClientTier, TierConfig>,
  employees: Employee[],
): { enabled: boolean; tiers: AssignmentTierConfig[]; employees: AssignmentRosterEmployee[] } {
  return {
    enabled,
    employees: toLocalRoster(employees),
    tiers: CLIENT_TIERS.map((tier) => {
      const config = tiers[tier];
      const sequenceIds = config.sequence
        .filter((employeeId) => config.eligibleEmployeeIds.includes(employeeId))
        .filter((employeeId) => Boolean(getEmployee(employeeId, employees)));
      const sequence = sequenceIds.map((employeeId, index) => {
        const employee = getEmployee(employeeId, employees)!;
        return {
          id: employee.id,
          name: employee.name,
          role: employee.role,
          department: employee.department,
          active: employee.status === "Active",
          sequence: index + 1,
        };
      });
      const nextEmployeeId = sequence[
        Math.min(config.rotationPosition, Math.max(sequence.length - 1, 0))
      ]?.id ?? null;
      const fallbackEmployeeId = config.fallback && getEmployee(config.fallback, employees)
        ? config.fallback
        : null;

      return {
        tier,
        enabled: config.enabled,
        nextEmployeeId,
        fallbackBehavior: fallbackEmployeeId ? "fallback_employee" : "unassigned_notify",
        fallbackEmployeeId,
        employees: sequence,
      };
    }),
  };
}

function fromLocalConfig(
  config: AssignmentConfig,
  employees: Employee[],
  history: DemoState["history"],
): DemoState {
  const knownEmployeeIds = new Set(employees.map((employee) => employee.id));
  const tiers = {} as Record<ClientTier, TierConfig>;
  for (const tier of CLIENT_TIERS) {
    const savedTier = config.tiers.find((entry) => entry.tier === tier);
    const sequence = [...(savedTier?.employees || [])]
      .sort((left, right) => left.sequence - right.sequence)
      .map((employee) => employee.id)
      .filter((employeeId) => knownEmployeeIds.has(employeeId));
    const savedPosition = sequence.indexOf(savedTier?.nextEmployeeId || "");
    tiers[tier] = {
      tier,
      enabled: savedTier?.enabled === true,
      eligibleEmployeeIds: sequence,
      sequence,
      rotationPosition: savedPosition >= 0 ? savedPosition : 0,
      fallback: savedTier?.fallbackEmployeeId && knownEmployeeIds.has(savedTier.fallbackEmployeeId)
        ? savedTier.fallbackEmployeeId
        : null,
    };
  }
  return {
    enabled: config.enabled,
    tiers,
    history,
  };
}

function hasSavedLocalConfig(config: AssignmentConfig): boolean {
  return config.updatedBy !== "system" || config.tiers.some((tier) =>
    tier.enabled || tier.employees.length > 0 || Boolean(tier.fallbackEmployeeId),
  );
}

export interface AutoAssignmentDemoProps {
  mode?: "order" | "purchase_order";
}

export default function AutoAssignmentDemo({ mode = "order" }: AutoAssignmentDemoProps) {
  const isPO = mode === "purchase_order";
  const getConfigFn = isPO ? getLivePOAssignmentConfig : getLiveAssignmentConfig;
  const hydrateConfigFn = isPO ? hydrateLivePOAssignmentConfigFromSupabase : hydrateLiveAssignmentConfigFromSupabase;
  const saveLocalConfigFn = isPO ? saveLivePOAssignmentConfig : saveLiveAssignmentConfig;
  const saveSupabaseConfigFn = isPO ? saveLivePOAssignmentConfigToSupabase : saveLiveAssignmentConfigToSupabase;
  const targetLabel = isPO ? "vendor purchase orders" : "client orders";

  const [employees, setEmployees] = useState<Employee[]>(() => getNidoAssignmentEmployees());
  const [boot] = useState(() => loadDemoState(employees));
  const employeesRef = useRef(employees);
  const [state, setState] = useState<DemoState>(boot.state);
  const [draft, setDraft] = useState(() => ({
    enabled: boot.state.enabled,
    tiers: { ...boot.state.tiers },
  }));
  const [notice, setNotice] = useState(boot.error);
  const [noticeKind, setNoticeKind] = useState<"error" | "success" | "warning">(boot.error ? "error" : "success");
  const [needsPersistence, setNeedsPersistence] = useState(Boolean(boot.error));
  const [configLoading, setConfigLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    employeesRef.current = employees;
  }, [employees]);

  useEffect(() => {
    const refreshRoster = () => {
      const nextEmployees = getNidoAssignmentEmployees();
      setEmployees(nextEmployees);
      setState((current) => reconcileDemoState(current, nextEmployees));
      setDraft((current) => {
        const normalized = reconcileDemoState({
          enabled: current.enabled,
          tiers: current.tiers,
          history: [],
        }, nextEmployees);
        return { enabled: current.enabled, tiers: normalized.tiers };
      });
    };
    const refreshFromStorage = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith("nido_config_")) refreshRoster();
    };

    window.addEventListener(NIDO_USERS_EVENT, refreshRoster);
    window.addEventListener(NIDO_ROLES_EVENT, refreshRoster);
    window.addEventListener("storage", refreshFromStorage);
    return () => {
      window.removeEventListener(NIDO_USERS_EVENT, refreshRoster);
      window.removeEventListener(NIDO_ROLES_EVENT, refreshRoster);
      window.removeEventListener("storage", refreshFromStorage);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const applyConfig = (config: AssignmentConfig | null, sourceLabel: string) => {
      if (!active) return;
      if (config && hasSavedLocalConfig(config)) {
        setState((current) => fromLocalConfig(config, employeesRef.current, current.history));
        setDraft(() => {
          const local = fromLocalConfig(config, employeesRef.current, []);
          return { enabled: local.enabled, tiers: { ...local.tiers } };
        });
        setNeedsPersistence(false);
        setNotice(sourceLabel);
        setNoticeKind("success");
      } else {
        setNeedsPersistence(true);
        setNotice(`No assignment rules have been saved yet. Save rules to use them for new ${targetLabel}.`);
        setNoticeKind("warning");
      }
    };

    const localConfig = getConfigFn();
    applyConfig(localConfig, "Local assignment rules loaded.");

    void (async () => {
      try {
        const hasSession = await hasAuthenticatedSupabaseSession();
        if (!hasSession || !active) return;

        const [liveEmployees, liveConfig] = await Promise.all([
          loadLiveNidoAssignmentEmployees().catch(() => null),
          hydrateConfigFn().catch(() => null),
        ]);
        if (!active) return;

        if (liveEmployees) {
          employeesRef.current = liveEmployees;
          setEmployees(liveEmployees);
          setState((current) => reconcileDemoState(current, liveEmployees));
          setDraft((current) => {
            const normalized = reconcileDemoState({
              enabled: current.enabled,
              tiers: current.tiers,
              history: [],
            }, liveEmployees);
            return { enabled: current.enabled, tiers: normalized.tiers };
          });
        }
        if (liveConfig) {
          applyConfig(liveConfig, "Live assignment rules synced from Supabase.");
        }
      } catch {
        // Keep local fallback
      } finally {
        if (active) setConfigLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const configDirty = draft.enabled !== state.enabled || CLIENT_TIERS.some((tier) =>
    JSON.stringify(draft.tiers[tier]) !== JSON.stringify(state.tiers[tier]),
  );
  const canSave = !configLoading && !saving && (configDirty || needsPersistence);
  const activeEligibleIds = new Set(CLIENT_TIERS.flatMap((tier) =>
    state.tiers[tier].enabled
      ? state.tiers[tier].eligibleEmployeeIds.filter((employeeId) => getEmployee(employeeId, employees)?.status === "Active")
      : [],
  ));
  const configuredCount = CLIENT_TIERS.filter((tier) => state.tiers[tier].enabled).length;

  const updateDraftTier = (tier: ClientTier, config: TierConfig) => {
    setDraft((current) => ({ ...current, tiers: { ...current.tiers, [tier]: config } }));
  };

  const saveConfiguration = async () => {
    setSaving(true);
    try {
      const payload = toLocalConfig(draft.enabled, draft.tiers, employees);
      const hasSession = await hasAuthenticatedSupabaseSession().catch(() => false);
      const saved = hasSession
        ? await saveSupabaseConfigFn(payload)
        : saveLocalConfigFn(payload);
      const next = fromLocalConfig(saved, employees, state.history);
      const nextDraft = { enabled: next.enabled, tiers: { ...next.tiers } };
      setState(next);
      setDraft(nextDraft);
      setNeedsPersistence(false);
      setNotice(
        hasSession
          ? `Live assignment rules saved to Supabase. New ${targetLabel} will use these tier settings.`
          : `Assignment rules saved in this browser. New ${targetLabel} here will use these tier settings.`,
      );
      setNoticeKind("success");
    } catch (error) {
      setNeedsPersistence(true);
      setNotice(error instanceof Error
        ? `Assignment rules could not be saved: ${error.message}`
        : "Assignment rules could not be saved in this browser.");
      setNoticeKind("error");
    } finally {
      setSaving(false);
    }
  };

  const cancelConfiguration = () => {
    setDraft({ enabled: state.enabled, tiers: { ...state.tiers } });
    setNotice("Unsaved configuration changes were discarded.");
    setNoticeKind("success");
  };

  const formatEmployee = (id: string | null) => getEmployee(id, employees)?.name ?? "Unassigned";

  return (
    <div className="space-y-5 pb-8">
      <div className="relative overflow-hidden rounded-xl border border-slate-800 bg-slate-900 text-white shadow-sm">
        <div className="absolute inset-y-0 right-0 hidden w-1/3 bg-gradient-to-l from-sky-900/40 to-transparent md:block" />
        <div className="relative flex flex-col gap-5 p-5 sm:p-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/25 bg-sky-300/10 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-200">
                <Sparkles className="h-3 w-3" /> {isPO ? "Live vendor PO rules" : "Live order rules"}
              </span>
              <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                {isPO
                  ? "Administration / Purchase Order Assignment / Auto Assignment Configuration"
                  : "Administration / Order Assignment / Auto Assignment Configuration"}
              </span>
            </div>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
              {isPO ? "Purchase Order assignment control" : "Order assignment control"}
            </h2>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-300">
              {isPO
                ? "Configure tier-specific rotation rules that control automatic assignment for new vendor purchase orders."
                : "Configure tier-specific rotation rules that control automatic assignment for new client orders."}
            </p>
          </div>
          <div className="flex shrink-0 flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.06] p-4 sm:min-w-[265px] sm:flex-row sm:items-center lg:flex-col lg:items-stretch">
            <div className="flex flex-1 items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-white">Auto Assignment</p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {configLoading ? "Loading live rules…" : draft.enabled ? "Master rule enabled" : "Master rule paused"}
                </p>
              </div>
              <Switch checked={draft.enabled} onCheckedChange={(checked) => setDraft((current) => ({ ...current, enabled: checked }))} aria-label="Enable master auto assignment rule" />
            </div>
            <div className="flex gap-2 border-t border-white/10 pt-3 sm:border-l sm:border-t-0 sm:pl-3 sm:pt-0 lg:border-l-0 lg:border-t lg:pl-0 lg:pt-3">
              <Button type="button" onClick={saveConfiguration} disabled={!canSave} className="h-9 flex-1 bg-sky-600 text-xs text-white hover:bg-sky-500 disabled:bg-slate-700 disabled:text-slate-400">
                <Save className="mr-2 h-3.5 w-3.5" /> {saving ? "Saving…" : "Save changes"}
              </Button>
              <Button type="button" onClick={cancelConfiguration} disabled={!configDirty} variant="outline" className="h-9 border-white/15 bg-transparent px-3 text-xs text-slate-200 hover:bg-white/10 hover:text-white disabled:opacity-40">
                Cancel
              </Button>
            </div>
          </div>
        </div>
      </div>

      {notice && (
        <div role={noticeKind === "error" ? "alert" : "status"} className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-xs leading-relaxed ${
          noticeKind === "error" ? "border-rose-200 bg-rose-50 text-rose-800"
            : noticeKind === "warning" ? "border-amber-200 bg-amber-50 text-amber-900"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
        }`}>
          {noticeKind === "error" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Check className="mt-0.5 h-4 w-4 shrink-0" />}
          <span>{notice}</span>
        </div>
      )}

      {configDirty && (
        <p className="flex items-center gap-2 rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-900">
          <CircleHelp className="h-4 w-4 shrink-0" /> Configuration edits are drafts. Save changes to apply the updated rules to new {targetLabel}.
        </p>
      )}

      <section aria-label="Assignment overview" className="grid gap-3 sm:grid-cols-2">
        {[
          { label: "Enabled tiers", value: `${configuredCount} / 3`, note: state.enabled ? "Master rule is on" : "Master rule is paused", color: "text-sky-800", marker: "bg-sky-600" },
          { label: "Eligible employees", value: String(activeEligibleIds.size).padStart(2, "0"), note: "Unique active employees in enabled tiers", color: "text-indigo-800", marker: "bg-indigo-600" },
        ].map((metric) => (
          <Card key={metric.label} className="border-slate-200 shadow-sm">
            <CardContent className="flex items-start gap-3 p-4">
              <span className={`mt-1 h-8 w-1 rounded-full ${metric.marker}`} />
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">{metric.label}</p>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className={`font-mono text-2xl font-semibold tracking-tight ${metric.color}`}>{metric.value}</span>
                  <span className="truncate text-[10px] text-slate-400">{metric.note}</span>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </section>

      <section aria-label="Tier configuration">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-700">01 / Configuration</p>
            <h2 className="mt-1 text-lg font-semibold tracking-tight text-slate-900">Tier-specific rules</h2>
          </div>
          <p className="text-xs text-slate-500">Each tier keeps an independent sequence and rotation position.</p>
        </div>
        <div className="grid gap-4 xl:grid-cols-3">
          {CLIENT_TIERS.map((tier) => (
              <TierConfiguration key={tier} config={draft.tiers[tier]} employees={employees} onChange={(config) => updateDraftTier(tier, config)} />
          ))}
        </div>
      </section>

      <section>
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-700">02 / Preview</p>
            <h2 className="mt-1 text-base font-semibold text-slate-900">Next five assignments</h2>
            <p className="mt-1 text-xs text-slate-500">Preview reads from saved rules only. It never changes rotation position.</p>
          </div>
          <div className="grid gap-3 p-4 lg:grid-cols-3">
            {CLIENT_TIERS.map((tier) => {
              const config = state.tiers[tier];
              const preview = state.enabled && config.enabled
                ? getNextAssignments(config, 5, employees)
                : Array.from({ length: 5 }, (_, index) => ({ sequence: index + 1, employeeId: null, method: "Unassigned" as const }));
              return (
                <div key={tier} className="overflow-hidden rounded-lg border border-slate-200">
                  <div className="flex items-center justify-between bg-slate-50 px-3 py-2.5">
                    <span className="text-xs font-semibold text-slate-800">{tier}</span>
                    <Badge variant="outline" className={`h-5 text-[9px] font-medium ${config.enabled && state.enabled ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-white text-slate-500"}`}>
                      {state.enabled && config.enabled ? "RULE ON" : "PAUSED"}
                    </Badge>
                  </div>
                  <ol>
                    {preview.map((entry) => (
                      <li key={`${tier}-${entry.sequence}`} className="flex items-center gap-2 border-t border-slate-100 px-3 py-2 text-xs">
                        <span className="w-5 font-mono text-[10px] text-slate-400">{String(entry.sequence).padStart(2, "0")}</span>
                        <span className={`min-w-0 flex-1 truncate font-medium ${entry.employeeId ? "text-slate-700" : "text-amber-700"}`}>{formatEmployee(entry.employeeId)}</span>
                        <span className="shrink-0 text-[9px] text-slate-400">{entry.method}</span>
                      </li>
                    ))}
                  </ol>
                  <p className="border-t border-slate-100 px-3 py-2 text-[10px] text-slate-400">
                    Position {config.sequence.length ? `${config.rotationPosition + 1} of ${config.sequence.length}` : "not set"}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section>
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-700">Assignment behavior</p>
          <h2 className="mt-1 text-base font-semibold text-slate-900">Rules at a glance</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              ["01", "Serial rotation", "Moves through each tier’s saved employee sequence in order."],
              ["02", "Inactive employees", "Skipped during selection; they remain visible in configuration."],
              ["03", "Fallback handling", "Uses the selected fallback, or leaves the order unassigned."],
            ].map(([number, title, description]) => (
              <div key={number} className="border-l-2 border-sky-200 pl-3">
                <span className="font-mono text-[10px] text-sky-700">{number}</span>
                <h3 className="mt-1 text-xs font-semibold text-slate-800">{title}</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
