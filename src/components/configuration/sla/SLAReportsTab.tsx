import { useEffect, useMemo, useState } from "react";
import { FileText, Download, Calendar, Mail, ChevronRight, RefreshCw, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/hooks/use-toast";
import { getSLAAuditLog } from "@/lib/slaEngine";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { hasAuthenticatedSupabaseSession } from "@/lib/financeApi";
import { fetchSlaAlertsFromSupabase, type DbSlaAlertRow } from "@/lib/stage6bModulesApi";
import { createReportExportAttachment, downloadReportExport } from "@/lib/reportExport";
import { dispatchPlatformEmail } from "@/lib/emailDispatchApi";
import { saveReportCenterSchedule } from "@/lib/reportCenterStore";
import type { ReportExportFormat } from "@/components/reports/report-center/ReportsCenterUI";

const REPORT_TYPES = [
  { id: "vendor",       name: "Vendor SLA Report",         desc: "Vendor performance vs SLA commitments",      color: "blue"   },
  { id: "client",       name: "Client SLA Report",         desc: "Commitments delivered per client tier",      color: "purple" },
  { id: "procurement",  name: "Procurement SLA Report",    desc: "Stage-wise timeline compliance",             color: "indigo" },
  { id: "service",      name: "Service SLA Report",        desc: "Response & resolution metrics by category",  color: "green"  },
  { id: "approval",     name: "Approval SLA Report",       desc: "Approval turnaround and escalation data",    color: "amber"  },
  { id: "compliance",   name: "Monthly Compliance Report", desc: "Overall SLA compliance across all modules",  color: "teal"   },
  { id: "breach",       name: "SLA Breach Report",         desc: "All SLA violations with root cause",         color: "red"    },
  { id: "escalation",   name: "Escalation Report",         desc: "Escalated items and resolution status",      color: "orange" },
  { id: "trend",        name: "Performance Trend Report",  desc: "Month-over-month SLA trend analysis",        color: "cyan"   },
];

const COLOR_MAP: Record<string, string> = {
  blue:   "bg-blue-50 text-blue-700 border-blue-200",
  purple: "bg-purple-50 text-purple-700 border-purple-200",
  indigo: "bg-indigo-50 text-indigo-700 border-indigo-200",
  green:  "bg-green-50 text-green-700 border-green-200",
  amber:  "bg-amber-50 text-amber-700 border-amber-200",
  teal:   "bg-teal-50 text-teal-700 border-teal-200",
  red:    "bg-red-50 text-red-700 border-red-200",
  orange: "bg-orange-50 text-orange-700 border-orange-200",
  cyan:   "bg-cyan-50 text-cyan-700 border-cyan-200",
};

const SLA_COLUMNS = [
  { key: "date", label: "Date" },
  { key: "module", label: "Module" },
  { key: "reference", label: "Reference" },
  { key: "severity", label: "Severity / Action" },
  { key: "status", label: "Status" },
  { key: "detail", label: "Details" },
];

export default function SLAReportsTab() {
  const { user, authContext } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();
  const isSystemOwner = isSuperAdmin || Boolean(authContext?.role?.is_system_owner);
  const canViewReports = Boolean(
    isSystemOwner || hasPermission("reports", "view") || hasPermission("configuration", "view"),
  );

  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [format, setFormat] = useState<ReportExportFormat>("PDF");
  const [alerts, setAlerts] = useState<DbSlaAlertRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const auditLog = getSLAAuditLog();

  const loadAlerts = async () => {
    if (!canViewReports) return;
    setLoading(true);
    setLoadError(null);
    try {
      if (!(await hasAuthenticatedSupabaseSession())) {
        setAlerts([]);
        return;
      }
      setAlerts(await fetchSlaAlertsFromSupabase());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Unable to load live SLA alerts from Supabase.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAlerts();
  }, [canViewReports]);

  const filteredRows = useMemo(() => {
    const alertRows = alerts.map((a) => ({
      date: (a.created_at || "").slice(0, 10),
      module: a.module || "SLA",
      reference: a.entity_reference || a.alert_key,
      severity: a.severity || "Warning",
      status: a.resolved ? "Resolved" : "Open",
      detail: a.message || "",
    }));
    const auditRows = auditLog.map((e) => ({
      date: (e.timestamp || "").slice(0, 10),
      module: e.section || "SLA Config",
      reference: e.id,
      severity: e.action || "Updated",
      status: "Recorded",
      detail: `${e.actor}: ${e.details || ""}`,
    }));
    return [...alertRows, ...auditRows].filter((row) => {
      if (dateFrom && row.date && row.date < dateFrom) return false;
      if (dateTo && row.date && row.date > dateTo) return false;
      return true;
    });
  }, [alerts, auditLog, dateFrom, dateTo]);

  function rowsForReport(reportId: string) {
    if (reportId === "breach") {
      return filteredRows.filter((r) => /breach|critical|high|open/i.test(`${r.severity} ${r.status} ${r.detail}`));
    }
    if (reportId === "escalation") {
      return filteredRows.filter((r) => /escalat/i.test(`${r.module} ${r.severity} ${r.detail}`));
    }
    if (["vendor", "client", "procurement", "service", "approval"].includes(reportId)) {
      const scoped = filteredRows.filter((r) => r.module.toLowerCase().includes(reportId));
      return scoped.length > 0 ? scoped : filteredRows;
    }
    return filteredRows;
  }

  function handleExport(reportId: string, reportName: string) {
    const rows = rowsForReport(reportId);
    const headerContext = [
      `Date range: ${dateFrom || "All"} to ${dateTo || "All"}`,
      `Records: ${rows.length}`,
    ];
    downloadReportExport(format, reportName, SLA_COLUMNS, rows, { headerContext });
    toast({
      title: `${reportName} exported`,
      description: `${rows.length} record${rows.length === 1 ? "" : "s"} downloaded as ${format}.`,
    });
  }

  async function handleEmailReport(reportId: string, reportName: string) {
    const recipient = user?.email?.trim();
    if (!recipient) {
      toast({
        title: "Email unavailable",
        description: "No registered email address found for your account.",
        variant: "destructive",
      });
      return;
    }
    setBusyId(`email-${reportId}`);
    try {
      const rows = rowsForReport(reportId);
      const attachment = await createReportExportAttachment(format, reportName, SLA_COLUMNS, rows, {
        headerContext: [`Date range: ${dateFrom || "All"} to ${dateTo || "All"}`],
      });
      const res = await dispatchPlatformEmail({
        category: "scheduled_report_delivery",
        to: [recipient],
        subject: `NIDO SLA Report: ${reportName}`,
        htmlBody: `<p>Attached is the <strong>${reportName}</strong> (${rows.length} records).</p>`,
        textBody: `${reportName} (${rows.length} records) is attached.`,
        attachments: [
          {
            filename: attachment.filename,
            content: attachment.content,
            contentType: attachment.mimeType,
          },
        ],
        referenceType: "sla_report",
        referenceId: reportId,
      });
      if (!res.sent) {
        throw new Error(res.error || "Email provider did not accept delivery.");
      }
      toast({
        title: `${reportName} emailed`,
        description: `Sent to ${recipient} (provider ID: ${res.providerId || "accepted"}).`,
      });
    } catch (err) {
      toast({
        title: "SLA report email failed",
        description: err instanceof Error ? err.message : "Unable to deliver SLA report email.",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  }

  function handleScheduleWeekly(reportId: string, reportName: string) {
    const recipient = user?.email?.trim();
    if (!recipient) {
      toast({
        title: "Cannot schedule report",
        description: "Sign in with a valid email address to schedule weekly SLA reports.",
        variant: "destructive",
      });
      return;
    }
    const nextRun = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    saveReportCenterSchedule({
      name: `${reportName} (Weekly)`,
      reportType: "Nido Internal",
      module: "SLA Outcomes and Breaches",
      frequency: "Weekly",
      recipients: [recipient],
      nextRun,
      status: "active",
      dateRange: dateFrom || dateTo ? `${dateFrom || "Start"} to ${dateTo || "Now"}` : "Last 7 days",
      entityIds: [],
      allEntities: true,
      draft: {
        entityType: "internal",
        entityIds: [],
        allEntities: true,
        module: "SLA Outcomes and Breaches",
        selectedColumns: SLA_COLUMNS.map((c) => c.label),
        dateBasis: "Created date",
        dateFrom,
        dateTo,
        format,
        delivery: "email",
        recipients: recipient,
      },
    });
    toast({
      title: "Weekly schedule saved",
      description: `${reportName} scheduled weekly to ${recipient} and synced to Reports Center.`,
    });
  }

  if (!canViewReports) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        You do not have permission to view or export SLA reports.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900">SLA Reports</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Generate, export and schedule SLA performance reports backed by live Supabase alerts ({alerts.length} alerts)
          </p>
        </div>
        <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5" disabled={loading} onClick={() => void loadAlerts()}>
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          Refresh Live Alerts
        </Button>
      </div>

      {loadError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          <span className="flex items-center gap-2">
            <AlertTriangle size={14} /> {loadError}
          </span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void loadAlerts()}>
            Retry
          </Button>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="text-xs text-gray-500 mb-1 block">Date From</label>
          <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="h-8 text-sm w-36" />
        </div>
        <div>
          <label className="text-xs text-gray-500 mb-1 block">Date To</label>
          <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="h-8 text-sm w-36" />
        </div>
        <div>
          <label className="text-xs text-gray-500 mb-1 block">Export Format</label>
          <Select value={format} onValueChange={(v) => setFormat(v as ReportExportFormat)}>
            <SelectTrigger className="h-8 text-sm w-28"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="PDF">PDF</SelectItem>
              <SelectItem value="Excel">Excel</SelectItem>
              <SelectItem value="CSV">CSV</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Report Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {REPORT_TYPES.map(r => (
          <div key={r.id} className="bg-white border border-gray-200 rounded-xl p-4 hover:shadow-sm transition-shadow">
            <div className="flex items-start gap-3 mb-3">
              <div className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${COLOR_MAP[r.color]}`}>
                <FileText size={16} />
              </div>
              <div>
                <p className="text-sm font-semibold text-gray-800">{r.name}</p>
                <p className="text-xs text-gray-500 mt-0.5">{r.desc}</p>
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1 flex-1" onClick={() => handleExport(r.id, r.name)}>
                <Download size={11} /> Export {format}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs gap-1"
                title="Email report now"
                disabled={busyId === `email-${r.id}`}
                onClick={() => void handleEmailReport(r.id, r.name)}
              >
                <Mail size={11} />
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs gap-1"
                title="Schedule weekly report"
                onClick={() => handleScheduleWeekly(r.id, r.name)}
              >
                <Calendar size={11} />
              </Button>
            </div>
          </div>
        ))}
      </div>

      {/* Audit Log */}
      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-gray-200 flex items-center justify-between">
          <h3 className="font-semibold text-sm text-gray-800">SLA Configuration Audit Log</h3>
          <Badge className="bg-blue-50 text-blue-700 border-blue-200">{auditLog.length} entries</Badge>
        </div>
        {auditLog.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-gray-400">No changes recorded yet. Configuration changes will appear here.</div>
        ) : (
          <div className="divide-y divide-gray-100 max-h-72 overflow-y-auto">
            {auditLog.slice(0, 50).map(entry => (
              <div key={entry.id} className="px-4 py-3 flex items-start gap-3 hover:bg-slate-50/60">
                <ChevronRight size={12} className="text-gray-300 mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-gray-800">{entry.section}</span>
                    <Badge variant="outline" className="text-[10px] py-0">{entry.action}</Badge>
                    <span className="text-[11px] text-gray-400">{entry.timestamp}</span>
                  </div>
                  <p className="text-xs text-gray-600 mt-0.5">{entry.actor}: {entry.details}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
