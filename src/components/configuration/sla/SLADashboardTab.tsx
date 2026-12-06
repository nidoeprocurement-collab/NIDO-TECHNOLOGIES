import { useEffect, useMemo, useState } from "react";
import { CheckCircle, AlertTriangle, XCircle, Clock, TrendingUp, Layers, Wrench, ClipboardList, Users, Truck } from "lucide-react";
import { getVendorSLA, getClientSLA, getProcurementSLA, getServiceSLA, getApprovalSLA, getEscalationRules } from "@/lib/slaEngine";
import { hasAuthenticatedSupabaseSession } from "@/lib/financeApi";
import { fetchSlaAlertsFromSupabase, type DbSlaAlertRow } from "@/lib/stage6bModulesApi";

type DashboardFilter = "all" | "vendor" | "clients" | "procurement" | "services" | "approvals";

function KPICard({
  label,
  value,
  sub,
  color,
  Icon,
  active,
  onClick,
}: {
  label: string;
  value: string | number;
  sub: string;
  color: string;
  Icon: React.ElementType;
  active?: boolean;
  onClick?: () => void;
}) {
  const colors: Record<string, string> = {
    green:  "bg-green-50 text-green-700 border-green-200",
    blue:   "bg-blue-50 text-blue-700 border-blue-200",
    amber:  "bg-amber-50 text-amber-700 border-amber-200",
    red:    "bg-red-50 text-red-700 border-red-200",
    purple: "bg-purple-50 text-purple-700 border-purple-200",
  };
  const iconColors: Record<string, string> = {
    green: "text-green-500", blue: "text-blue-500", amber: "text-amber-500", red: "text-red-500", purple: "text-purple-500",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={Boolean(active)}
      className={`border rounded-xl p-4 text-left w-full cursor-pointer transition-all hover:shadow-sm ${colors[color]} ${active ? "ring-2 ring-offset-1 ring-blue-500 shadow-sm" : ""}`}
    >
      <div className="flex items-start justify-between mb-2">
        <div>
          <p className="text-xs font-medium opacity-80">{label}</p>
          <p className="text-2xl font-bold mt-1">{value}</p>
        </div>
        <Icon size={20} className={iconColors[color]} />
      </div>
      <p className="text-xs opacity-70">{sub}</p>
    </button>
  );
}

function SLABar({ label, pct, color }: { label: string; pct: number; color: string }) {
  const barColor = color === "green" ? "bg-green-500" : color === "amber" ? "bg-amber-500" : "bg-red-500";
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs text-gray-600">
        <span>{label}</span>
        <span className="font-semibold">{pct}%</span>
      </div>
      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function SLADashboardTab() {
  const [slaVersion, setSlaVersion] = useState(0);
  const [activeFilter, setActiveFilter] = useState<DashboardFilter>("all");
  const [alerts, setAlerts] = useState<DbSlaAlertRow[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(true);

  useEffect(() => {
    const onUpdated = () => setSlaVersion((v) => v + 1);
    window.addEventListener("slaEngineUpdated", onUpdated);
    return () => window.removeEventListener("slaEngineUpdated", onUpdated);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const hasSession = await hasAuthenticatedSupabaseSession();
        if (!hasSession) {
          if (active) setAlertsLoading(false);
          return;
        }
        const rows = await fetchSlaAlertsFromSupabase();
        if (active) setAlerts(rows);
      } catch {
        // Fallback silently to empty live alerts if backend is unreachable
      } finally {
        if (active) setAlertsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const alertSummary = useMemo(() => {
    const total = alerts.length;
    const open = alerts.filter((a) => a.status === "open" || a.status === "acknowledged" || a.status === "escalated").length;
    const critical = alerts.filter((a) => (a.severity === "critical" || a.severity === "high") && a.status !== "resolved").length;
    const resolved = alerts.filter((a) => a.status === "resolved").length;
    return { total, open, critical, resolved };
  }, [alerts]);

  const stats = useMemo(() => {
    const vendor   = getVendorSLA();
    const clients  = getClientSLA();
    const proc     = getProcurementSLA();
    const services = getServiceSLA();
    const approvals= getApprovalSLA();
    const escalations = getEscalationRules();

    const activeVendor   = vendor.enabled ? 1 : 0;
    const activeClients  = clients.filter(c => c.enabled).length;
    const activeProc     = proc.filter(s => s.enabled).length;
    const activeServices = services.filter(s => s.enabled).length;
    const activeApprovals= approvals.filter(a => a.enabled).length;
    const activeEscl     = escalations.filter(e => e.enabled).length;

    const totalActive = activeVendor + activeClients + activeProc + activeServices + activeApprovals + activeEscl;

    return { vendor, clients, proc, services, approvals, escalations, activeVendor, activeClients, activeProc, activeServices, activeApprovals, activeEscl, totalActive };
  }, [slaVersion]);

  const toggleFilter = (filter: DashboardFilter) => {
    setActiveFilter((prev) => (prev === filter ? "all" : filter));
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-gray-900">SLA Dashboard</h2>
          <p className="text-xs text-gray-500 mt-0.5">Overview of all active SLA policies and compliance indicators</p>
        </div>
        {activeFilter !== "all" && (
          <button
            type="button"
            onClick={() => setActiveFilter("all")}
            className="text-xs font-medium text-blue-600 hover:text-blue-700"
          >
            Show all
          </button>
        )}
      </div>

      {/* KPI Cards (interactive filters) */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <KPICard label="Total Active SLAs"  value={stats.totalActive}       sub="across all modules"       color="blue"   Icon={Layers}        active={activeFilter === "all"}         onClick={() => setActiveFilter("all")} />
        <KPICard label="Vendor SLA"         value={stats.activeVendor ? "On" : "Off"} sub={`${stats.vendor.onTimeDeliveryPct}% on-time target`} color={stats.activeVendor ? "green" : "amber"} Icon={Truck} active={activeFilter === "vendor"} onClick={() => toggleFilter("vendor")} />
        <KPICard label="Client Tiers"       value={stats.activeClients}     sub="tiers configured"         color="purple" Icon={Users}         active={activeFilter === "clients"}     onClick={() => toggleFilter("clients")} />
        <KPICard label="Procurement Stages" value={stats.activeProc}        sub={`of ${stats.proc.length} stages`} color="blue" Icon={ClipboardList} active={activeFilter === "procurement"} onClick={() => toggleFilter("procurement")} />
        <KPICard label="Service Categories" value={stats.activeServices}    sub={`of ${stats.services.length} types`} color="green" Icon={Wrench} active={activeFilter === "services"} onClick={() => toggleFilter("services")} />
        <KPICard label="Approval Workflows" value={stats.activeApprovals}   sub={`of ${stats.approvals.length} types`} color="amber" Icon={CheckCircle} active={activeFilter === "approvals"} onClick={() => toggleFilter("approvals")} />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Vendor Performance Targets */}
        {(activeFilter === "all" || activeFilter === "vendor") && (
          <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
            <h3 className="font-semibold text-sm text-gray-800 flex items-center gap-2"><Truck size={14} className="text-blue-500" /> Vendor Performance Targets</h3>
            <SLABar label="On-Time Delivery"   pct={stats.vendor.onTimeDeliveryPct}  color={stats.vendor.onTimeDeliveryPct >= 90 ? "green" : stats.vendor.onTimeDeliveryPct >= 75 ? "amber" : "red"} />
            <SLABar label="Order Fulfilment"   pct={stats.vendor.orderFulfilmentPct} color={stats.vendor.orderFulfilmentPct >= 90 ? "green" : "amber"} />
            <SLABar label="Acceptance Rate"    pct={stats.vendor.acceptanceRatePct}  color={stats.vendor.acceptanceRatePct >= 85 ? "green" : "amber"} />
          </div>
        )}

        {/* Client Tiers SLA Summary (shown when Client Tiers filter is active) */}
        {activeFilter === "clients" && (
          <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3 md:col-span-2">
            <h3 className="font-semibold text-sm text-gray-800 flex items-center gap-2"><Users size={14} className="text-purple-500" /> Client Tiers SLA Coverage</h3>
            {stats.clients.length === 0 ? (
              <p className="text-xs text-gray-500">No client tiers configured yet.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {stats.clients.map(c => (
                  <div key={c.id} className="flex items-center justify-between rounded-lg border border-gray-100 bg-slate-50 px-3 py-2 text-xs">
                    <span className="font-medium text-gray-700">{c.tierName}</span>
                    {c.enabled
                      ? <span className="flex items-center gap-0.5 text-green-600 font-medium"><CheckCircle size={11} /> Active</span>
                      : <span className="flex items-center gap-0.5 text-gray-400"><XCircle size={11} /> Off</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Procurement SLA Coverage */}
        {(activeFilter === "all" || activeFilter === "procurement") && (
          <div className={`bg-white border border-gray-200 rounded-xl p-5 space-y-3 ${activeFilter === "procurement" ? "md:col-span-2" : ""}`}>
            <h3 className="font-semibold text-sm text-gray-800 flex items-center gap-2"><ClipboardList size={14} className="text-purple-500" /> Procurement SLA Coverage</h3>
            {(activeFilter === "procurement" ? stats.proc : stats.proc.slice(0, 6)).map(s => (
              <div key={s.id} className="flex items-center justify-between text-xs">
                <span className="text-gray-600 truncate">{s.stage}</span>
                <div className="flex items-center gap-2 shrink-0 ml-2">
                  <span className="text-gray-500">{s.targetTimeHrs}h target</span>
                  {s.enabled
                    ? <span className="flex items-center gap-0.5 text-green-600 font-medium"><CheckCircle size={11} /> Active</span>
                    : <span className="flex items-center gap-0.5 text-gray-400"><XCircle size={11} /> Off</span>
                  }
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Service SLA Summary */}
        {(activeFilter === "all" || activeFilter === "services") && (
          <div className={`bg-white border border-gray-200 rounded-xl p-5 space-y-3 ${activeFilter === "services" ? "md:col-span-2" : ""}`}>
            <h3 className="font-semibold text-sm text-gray-800 flex items-center gap-2"><Wrench size={14} className="text-green-500" /> Service SLA Summary</h3>
            {stats.services.map(s => (
              <div key={s.id} className="flex items-center justify-between text-xs">
                <span className="text-gray-600">{s.category}</span>
                <div className="flex items-center gap-2">
                  <span className="text-amber-600 font-medium flex items-center gap-0.5"><Clock size={10} /> {s.firstResponseTimeHrs}h resp</span>
                  <span className="text-green-600 font-medium">{s.resolutionTimeHrs}h res</span>
                  {s.enabled ? <CheckCircle size={11} className="text-green-500" /> : <XCircle size={11} className="text-gray-300" />}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Escalation Engine Status */}
        {(activeFilter === "all" || activeFilter === "approvals") && (
          <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
            <h3 className="font-semibold text-sm text-gray-800 flex items-center gap-2"><AlertTriangle size={14} className="text-amber-500" /> Escalation Engine</h3>
            {stats.escalations.map(e => (
              <div key={e.level} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  {e.enabled ? <CheckCircle size={11} className="text-green-500" /> : <XCircle size={11} className="text-gray-300" />}
                  <span className="text-gray-700 font-medium">{e.label}</span>
                  <span className="text-gray-500">→ {e.notifyRole}</span>
                </div>
                <div className="flex items-center gap-1 text-gray-400">
                  <Clock size={10} /> {e.triggerAfterHrs}h
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Approval SLA Overview */}
      {(activeFilter === "all" || activeFilter === "approvals") && (
        <div className="bg-white border border-gray-200 rounded-xl p-5">
          <h3 className="font-semibold text-sm text-gray-800 mb-3 flex items-center gap-2"><TrendingUp size={14} className="text-blue-500" /> Approval SLA Overview</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-3 py-2 text-left text-gray-500 font-medium">Approval Type</th>
                <th className="px-3 py-2 text-center text-gray-500 font-medium">Response</th>
                <th className="px-3 py-2 text-center text-gray-500 font-medium">Deadline</th>
                <th className="px-3 py-2 text-center text-gray-500 font-medium">L1 Escalation</th>
                <th className="px-3 py-2 text-center text-gray-500 font-medium">Auto Escalate</th>
                <th className="px-3 py-2 text-center text-gray-500 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {stats.approvals.map(a => (
                <tr key={a.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-gray-800">{a.approvalType}</td>
                  <td className="px-3 py-2 text-center text-gray-600">{a.responseTimeHrs}h</td>
                  <td className="px-3 py-2 text-center text-gray-600">{a.approvalDeadlineHrs}h</td>
                  <td className="px-3 py-2 text-center text-amber-600">{a.escalationLevel1Hrs}h</td>
                  <td className="px-3 py-2 text-center">{a.autoEscalation ? <CheckCircle size={12} className="text-green-500 mx-auto" /> : <XCircle size={12} className="text-gray-300 mx-auto" />}</td>
                  <td className="px-3 py-2 text-center">{a.enabled ? <span className="text-green-600 font-medium">Active</span> : <span className="text-gray-400">Off</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </div>
      )}

      {/* Live SLA Alerts Summary */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm">
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
            <AlertTriangle size={14} className="text-amber-600" /> Live SLA Alerts
          </h4>
          <span className="text-[11px] text-gray-500">
            {alertsLoading ? "Syncing live alerts..." : "Synced from Supabase"}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-lg border border-gray-100 bg-slate-50 p-3">
            <p className="text-[11px] font-medium text-gray-500">Total Alerts</p>
            <p className="text-lg font-bold text-gray-900 mt-0.5">{alertsLoading ? "—" : alertSummary.total}</p>
          </div>
          <div className="rounded-lg border border-amber-100 bg-amber-50/50 p-3">
            <p className="text-[11px] font-medium text-amber-700">Open / Escalated</p>
            <p className="text-lg font-bold text-amber-700 mt-0.5">{alertsLoading ? "—" : alertSummary.open}</p>
          </div>
          <div className="rounded-lg border border-red-100 bg-red-50/50 p-3">
            <p className="text-[11px] font-medium text-red-700">Critical / High</p>
            <p className="text-lg font-bold text-red-700 mt-0.5">{alertsLoading ? "—" : alertSummary.critical}</p>
          </div>
          <div className="rounded-lg border border-green-100 bg-green-50/50 p-3">
            <p className="text-[11px] font-medium text-green-700">Resolved</p>
            <p className="text-lg font-bold text-green-700 mt-0.5">{alertsLoading ? "—" : alertSummary.resolved}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
