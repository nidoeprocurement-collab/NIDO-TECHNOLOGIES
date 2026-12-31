import { useState, useEffect, useRef, type ChangeEvent, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Pencil,
  Download,
  Calendar,
  RefreshCw,
  CheckCircle2,
  Clock3,
  CalendarDays,
  MapPin,
  ExternalLink,
  Upload,
  FileText,
  Trash2,
  X,
  Check,
  Activity,
} from "lucide-react";
import jsPDF from "jspdf";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/contexts/AuthContext";
import { getServiceRequests } from "@/lib/serviceRequestsStore";

// ─── Per-AMC data ─────────────────────────────────────────────────────────────
interface AMCData {
  id: string;
  status: "Active" | "Completed" | "Cancelled";
  assetName: string;
  location: string;
  // stat bar
  amcPeriod: string;
  periodRange: string;
  visitFrequency: string;
  visitFrequencyNote: string;
  totalScheduledVisits: number;
  visitType: string;
  completedVisits: number;
  lastVisitDate: string;
  remainingVisits: number;
  nextVisitDate: string;
  // contract details left
  client: string;
  requestType: string;
  category: string;
  brand: string;
  model: string;
  serialNumber: string;
  assetTag: string;
  // contract details right
  contractStartDate: string;
  contractEndDate: string;
  amcType: string;
  sla: string;
  workingDays: string;
  assignedVendor: string;
  assignedEngineer: string;
  reminderBeforeVisit: string;
  // next visit card
  nextVisitDay: string;
  nextVisitMonth: string;
  nextVisitYear: string;
  nextVisitCountdown: string;
  nextVisitTime: string;
  nextVisitLocation: string;
  // summary
  autoTicketCreation: "Enabled" | "Disabled";
  // activity
  createdDate: string;
}

// ─── Static fallback data (demo entries) ──────────────────────────────────────
const AMC_DATA: Record<string, AMCData> = {
  "AMC-2026-00124": {
    id: "AMC-2026-00124", status: "Active",
    assetName: "Dell Latitude 5420", location: "Bangalore - Main Office",
    amcPeriod: "1 Year", periodRange: "01 Jul 2026 - 30 Jun 2027",
    visitFrequency: "Monthly", visitFrequencyNote: "Auto ticket every 1 Month",
    totalScheduledVisits: 12, visitType: "Preventive Maintenance",
    completedVisits: 1, lastVisitDate: "Last on 01 Jul 2026",
    remainingVisits: 11, nextVisitDate: "Next on 15 Aug 2026",
    client: "Apex Tech Solutions", requestType: "AMC", category: "Laptops",
    brand: "Dell", model: "Latitude 5420", serialNumber: "DL5420A1B2C3D4", assetTag: "AST-1001",
    contractStartDate: "01 Jul 2026", contractEndDate: "30 Jun 2027",
    amcType: "Comprehensive", sla: "48 Hours", workingDays: "Mon - Fri (9 AM - 6 PM)",
    assignedVendor: "Dell Authorized Service", assignedEngineer: "Ramesh K.", reminderBeforeVisit: "3 Days",
    nextVisitDay: "15", nextVisitMonth: "AUG 2026", nextVisitYear: "",
    nextVisitCountdown: "In 23 days", nextVisitTime: "10:00 AM - 12:00 PM",
    nextVisitLocation: "Bangalore - Main Office",
    autoTicketCreation: "Enabled", createdDate: "29 Jun 2026",
  },
  "AMC-2026-00110": {
    id: "AMC-2026-00110", status: "Active",
    assetName: "Cisco Switch WS-C2960X", location: "Hyderabad - Branch",
    amcPeriod: "1 Year", periodRange: "05 Jul 2026 - 04 Jul 2027",
    visitFrequency: "Quarterly", visitFrequencyNote: "Auto ticket every 3 Months",
    totalScheduledVisits: 4, visitType: "Preventive Maintenance",
    completedVisits: 1, lastVisitDate: "Last on 05 Jul 2026",
    remainingVisits: 3, nextVisitDate: "Next on 05 Oct 2026",
    client: "Apex Tech Solutions", requestType: "AMC", category: "Networking",
    brand: "Cisco", model: "WS-C2960X-48TS-L", serialNumber: "CS2960A1B2C3D4", assetTag: "AST-1003",
    contractStartDate: "05 Jul 2026", contractEndDate: "04 Jul 2027",
    amcType: "Comprehensive", sla: "72 Hours", workingDays: "Mon - Sat (9 AM - 6 PM)",
    assignedVendor: "Cisco Authorized Service", assignedEngineer: "Vikram Singh", reminderBeforeVisit: "5 Days",
    nextVisitDay: "05", nextVisitMonth: "OCT 2026", nextVisitYear: "",
    nextVisitCountdown: "In 66 days", nextVisitTime: "09:00 AM - 11:00 AM",
    nextVisitLocation: "Hyderabad - Branch",
    autoTicketCreation: "Enabled", createdDate: "03 Jul 2026",
  },
  "AMC-2026-00085": {
    id: "AMC-2026-00085", status: "Active",
    assetName: "Dell PowerEdge R440", location: "Bangalore - Main Office",
    amcPeriod: "2 Years", periodRange: "01 Jul 2026 - 30 Jun 2028",
    visitFrequency: "Monthly", visitFrequencyNote: "Auto ticket every 1 Month",
    totalScheduledVisits: 24, visitType: "Preventive Maintenance",
    completedVisits: 1, lastVisitDate: "Last on 01 Jul 2026",
    remainingVisits: 23, nextVisitDate: "Next on 01 Aug 2026",
    client: "Apex Tech Solutions", requestType: "AMC", category: "Servers",
    brand: "Dell", model: "PowerEdge R440", serialNumber: "DP440A1B2C3D4", assetTag: "AST-1007",
    contractStartDate: "01 Jul 2026", contractEndDate: "30 Jun 2028",
    amcType: "Comprehensive", sla: "24 Hours", workingDays: "Mon - Fri (9 AM - 6 PM)",
    assignedVendor: "Dell Authorized Service", assignedEngineer: "Ramesh K.", reminderBeforeVisit: "3 Days",
    nextVisitDay: "01", nextVisitMonth: "AUG 2026", nextVisitYear: "",
    nextVisitCountdown: "In 9 days", nextVisitTime: "10:00 AM - 12:00 PM",
    nextVisitLocation: "Bangalore - Main Office",
    autoTicketCreation: "Enabled", createdDate: "29 Jun 2026",
  },
  "AMC-2026-00061": {
    id: "AMC-2026-00061", status: "Active",
    assetName: "Cisco IP Phone 7945", location: "Bangalore - Main Office",
    amcPeriod: "1 Year", periodRange: "18 Jun 2026 - 17 Jun 2027",
    visitFrequency: "Monthly", visitFrequencyNote: "Auto ticket every 1 Month",
    totalScheduledVisits: 12, visitType: "Preventive Maintenance",
    completedVisits: 1, lastVisitDate: "Last on 18 Jun 2026",
    remainingVisits: 11, nextVisitDate: "Next on 18 Jul 2026",
    client: "Apex Tech Solutions", requestType: "AMC", category: "Communication",
    brand: "Cisco", model: "IP Phone 7945G", serialNumber: "CP7945A1B2C3D4", assetTag: "AST-1010",
    contractStartDate: "18 Jun 2026", contractEndDate: "17 Jun 2027",
    amcType: "Standard", sla: "48 Hours", workingDays: "Mon - Fri (9 AM - 6 PM)",
    assignedVendor: "Cisco Authorized Service", assignedEngineer: "Ramesh K.", reminderBeforeVisit: "3 Days",
    nextVisitDay: "18", nextVisitMonth: "JUL 2026", nextVisitYear: "",
    nextVisitCountdown: "In 5 days", nextVisitTime: "09:30 AM - 11:30 AM",
    nextVisitLocation: "Bangalore - Main Office",
    autoTicketCreation: "Enabled", createdDate: "16 Jun 2026",
  },
  "AMC-2026-00042": {
    id: "AMC-2026-00042", status: "Active",
    assetName: "APC UPS 3000VA", location: "Hyderabad - Branch",
    amcPeriod: "1 Year", periodRange: "06 Jun 2026 - 05 Jun 2027",
    visitFrequency: "Quarterly", visitFrequencyNote: "Auto ticket every 3 Months",
    totalScheduledVisits: 4, visitType: "Battery & Load Testing",
    completedVisits: 1, lastVisitDate: "Last on 06 Jun 2026",
    remainingVisits: 3, nextVisitDate: "Next on 06 Sep 2026",
    client: "Apex Tech Solutions", requestType: "AMC", category: "Power & UPS",
    brand: "APC", model: "Smart-UPS 3000VA", serialNumber: "APC3000A1B2C3", assetTag: "AST-1012",
    contractStartDate: "06 Jun 2026", contractEndDate: "05 Jun 2027",
    amcType: "Standard", sla: "72 Hours", workingDays: "Mon - Sat (9 AM - 6 PM)",
    assignedVendor: "APC Authorized Service", assignedEngineer: "Suresh B.", reminderBeforeVisit: "5 Days",
    nextVisitDay: "06", nextVisitMonth: "SEP 2026", nextVisitYear: "",
    nextVisitCountdown: "In 37 days", nextVisitTime: "10:00 AM - 12:00 PM",
    nextVisitLocation: "Hyderabad - Branch",
    autoTicketCreation: "Disabled", createdDate: "04 Jun 2026",
  },
  "AMC-2026-00019": {
    id: "AMC-2026-00019", status: "Active",
    assetName: "Fortinet FortiGate 60F", location: "Bangalore - Main Office",
    amcPeriod: "1 Year", periodRange: "18 May 2026 - 17 May 2027",
    visitFrequency: "Monthly", visitFrequencyNote: "Auto ticket every 1 Month",
    totalScheduledVisits: 12, visitType: "Firmware & Security Audit",
    completedVisits: 2, lastVisitDate: "Last on 18 Jun 2026",
    remainingVisits: 10, nextVisitDate: "Next on 18 Jul 2026",
    client: "Apex Tech Solutions", requestType: "AMC", category: "Security",
    brand: "Fortinet", model: "FortiGate 60F", serialNumber: "FG60FA1B2C3D4", assetTag: "AST-1015",
    contractStartDate: "18 May 2026", contractEndDate: "17 May 2027",
    amcType: "Comprehensive", sla: "24 Hours", workingDays: "Mon - Fri (9 AM - 6 PM)",
    assignedVendor: "Fortinet Authorized Service", assignedEngineer: "Vikram Singh", reminderBeforeVisit: "3 Days",
    nextVisitDay: "18", nextVisitMonth: "JUL 2026", nextVisitYear: "",
    nextVisitCountdown: "In 5 days", nextVisitTime: "09:00 AM - 11:00 AM",
    nextVisitLocation: "Bangalore - Main Office",
    autoTicketCreation: "Enabled", createdDate: "16 May 2026",
  },
};

// ─── Date helpers ─────────────────────────────────────────────────────────────
const MONTHS_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const MONTHS_UPPER = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];

function fmtDateDisplay(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso; // already formatted
  return `${String(d.getDate()).padStart(2, "0")} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function freqNoteLabel(freq: string): string {
  switch (freq) {
    case "Monthly":     return "Auto ticket every 1 Month";
    case "Quarterly":   return "Auto ticket every 3 Months";
    case "Half-Yearly": return "Auto ticket every 6 Months";
    case "Annually":    return "Auto ticket every 1 Year";
    default:            return `Auto ticket — ${freq}`;
  }
}

function freqIntervalDays(freq: string): number {
  switch (freq) {
    case "Monthly":     return 31;
    case "Quarterly":   return 92;
    case "Half-Yearly": return 183;
    case "Annually":    return 365;
    default:            return 31;
  }
}

function daysUntil(iso: string): number {
  if (!iso) return 0;
  const now  = new Date();
  const then = new Date(iso);
  return Math.round((then.getTime() - now.getTime()) / 86400000);
}

/** Build an AMCData object from a live stored service request */
function buildFromStored(req: ReturnType<typeof getServiceRequests>[number]): AMCData {
  const p = (req.payload ?? {}) as Record<string, string | number>;

  const startIso  = String(p.startDate  || "");
  const endIso    = String(p.endDate    || "");
  const amcPeriod = String(p.amcPeriod  || "1 Year");
  const visitFreq = String(p.visitFreq  || "Monthly");
  const totalV    = Number(p.totalVisits || 0);
  const brand     = String(p.brand      || "");
  const model     = String(p.model      || "");
  const prefDate  = String(p.prefDate   || "");

  // Compute next visit date
  const parsedStartForNext = startIso ? new Date(startIso) : null;
  const nextVisitIso = prefDate || (parsedStartForNext && !isNaN(parsedStartForNext.getTime())
    ? addDays(parsedStartForNext, freqIntervalDays(visitFreq)).toISOString().slice(0, 10)
    : "");

  let nextDay = "-", nextMonthUpper = "-", nextCountdown = "-", nextVisitTime = "10:00 AM - 12:00 PM";
  if (nextVisitIso) {
    const nd = new Date(nextVisitIso);
    nextDay          = String(nd.getDate()).padStart(2, "0");
    nextMonthUpper   = `${MONTHS_UPPER[nd.getMonth()]} ${nd.getFullYear()}`;
    const diff       = daysUntil(nextVisitIso);
    nextCountdown    = diff > 0 ? `In ${diff} days` : diff === 0 ? "Today" : `${Math.abs(diff)} days ago`;
  }
  if (prefDate) nextVisitTime = "10:00 AM - 12:00 PM";

  const contractStart = fmtDateDisplay(startIso);
  const contractEnd   = fmtDateDisplay(endIso);
  const periodRange   = (contractStart !== "-" && contractEnd !== "-") ? `${contractStart} - ${contractEnd}` : "-";

  // Status mapping
  const rawStatus = req.status || "Scheduled";
  const status: AMCData["status"] = rawStatus === "Completed" ? "Completed"
    : rawStatus === "Cancelled" ? "Cancelled"
    : "Active";

  return {
    id:                   req.id,
    status,
    assetName:            req.itemAsset || `${brand} ${model}`.trim() || "-",
    location:             req.location  || String(p.location || "-"),
    amcPeriod,
    periodRange,
    visitFrequency:       visitFreq,
    visitFrequencyNote:   freqNoteLabel(visitFreq),
    totalScheduledVisits: totalV,
    visitType:            "Preventive Maintenance",
    completedVisits:      0,
    lastVisitDate:        "-",
    remainingVisits:      totalV,
    nextVisitDate:        nextVisitIso ? `Next on ${fmtDateDisplay(nextVisitIso)}` : "-",
    client:               String(p.client    || req.requestedBy || "-"),
    requestType:          "AMC",
    category:             String(p.category  || "-"),
    brand,
    model,
    serialNumber:         String(p.serialNumber || "-"),
    assetTag:             req.assetTag || String(p.assetTag || "-"),
    contractStartDate:    contractStart,
    contractEndDate:      contractEnd,
    amcType:              "Comprehensive",
    sla:                  "48 Hours",
    workingDays:          "Mon - Fri (9 AM - 6 PM)",
    assignedVendor:       "-",
    assignedEngineer:     req.requestedBy || "-",
    reminderBeforeVisit:  "3 Days",
    nextVisitDay:         nextDay,
    nextVisitMonth:       nextMonthUpper,
    nextVisitYear:        "",
    nextVisitCountdown:   nextCountdown,
    nextVisitTime,
    nextVisitLocation:    req.location || String(p.location || "-"),
    autoTicketCreation:   "Enabled",
    createdDate:          req.requestDate || "-",
  };
}

/** Load AMCData: stored requests take precedence, then static fallback */
function loadAMCData(requestId: string): AMCData {
  const stored = getServiceRequests().find(r => r.id === requestId);
  if (stored) return buildFromStored(stored);
  return AMC_DATA[requestId] ?? AMC_DATA["AMC-2026-00124"];
}

// ─── Visit row data ───────────────────────────────────────────────────────────
interface VisitRow {
  visitNo: number;
  plannedDate: string;
  status: "Completed" | "Scheduled" | "Pending";
  serviceTicket: string;
  completedOn: string;
  engineer: string;
  notes: string;
}

function parseDisplayOrIsoDate(value: string): Date | null {
  if (!value || value === "-") return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

function addMonthsSafe(date: Date, months: number): Date {
  const d = new Date(date);
  const targetMonth = d.getMonth() + months;
  d.setMonth(targetMonth);
  return d;
}

function freqMonthsIncrement(freq: string): number {
  switch (freq) {
    case "Monthly":     return 1;
    case "Quarterly":   return 3;
    case "Half-Yearly": return 6;
    case "Annually":    return 12;
    default:            return 1;
  }
}

function buildVisitSchedule(d: AMCData): VisitRow[] {
  const rows: VisitRow[] = [];
  const total = Math.max(1, d.totalScheduledVisits || 5);
  const startDate = parseDisplayOrIsoDate(d.contractStartDate);
  const nextDateFromCard =
    d.nextVisitDay !== "-" && d.nextVisitMonth !== "-"
      ? parseDisplayOrIsoDate(`${d.nextVisitDay} ${d.nextVisitMonth}`)
      : null;
  const stepMonths = freqMonthsIncrement(d.visitFrequency);

  for (let idx = 0; idx < total; idx++) {
    const visitNo = idx + 1;
    let plannedDate = "-";
    if (startDate) {
      plannedDate = fmtDateDisplay(addMonthsSafe(startDate, idx * stepMonths).toISOString());
    } else if (idx === d.completedVisits && nextDateFromCard) {
      plannedDate = fmtDateDisplay(nextDateFromCard.toISOString());
    }

    if (idx < d.completedVisits) {
      rows.push({
        visitNo,
        plannedDate,
        status: "Completed",
        serviceTicket: `ST-${d.id.replace("AMC-", "")}-${visitNo}`,
        completedOn: plannedDate,
        engineer: d.assignedEngineer !== "-" ? d.assignedEngineer : "-",
        notes: "Preventive maintenance completed.",
      });
    } else if (idx === d.completedVisits) {
      rows.push({
        visitNo,
        plannedDate: nextDateFromCard ? fmtDateDisplay(nextDateFromCard.toISOString()) : plannedDate,
        status: "Scheduled",
        serviceTicket: "-",
        completedOn: "-",
        engineer: d.assignedEngineer !== "-" ? d.assignedEngineer : "-",
        notes: "Scheduled visit",
      });
    } else {
      rows.push({
        visitNo,
        plannedDate,
        status: "Pending",
        serviceTicket: "-",
        completedOn: "-",
        engineer: "-",
        notes: "-",
      });
    }
  }

  return rows;
}

interface AMCDocument {
  id: string;
  name: string;
  size: number;
  type: string;
  uploadedBy: string;
  uploadedAt: string;
  dataUrl?: string;
}

interface AMCActivityEntry {
  id: string;
  title: string;
  detail: string;
  author: string;
  role?: string;
  timestamp: string;
}

function readStoredJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as T | null | undefined;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const visitStatusColors: Record<VisitRow["status"], string> = {
  Completed: "bg-green-100 text-green-700",
  Scheduled: "bg-blue-100 text-blue-700",
  Pending:   "bg-gray-100 text-gray-500",
};

function Badge({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${className}`}>
      {children}
    </span>
  );
}

function DetailRow({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex py-2 border-b border-gray-50 last:border-0">
      <span className="text-xs text-gray-400 w-44 flex-shrink-0">{label}</span>
      <span className={`text-xs ${bold ? "font-semibold text-gray-900" : "text-gray-700"}`}>{value || "-"}</span>
    </div>
  );
}

function SummaryRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between py-2 border-b border-gray-50 last:border-0">
      <span className="text-xs text-gray-500">{label}</span>
      <span className={`text-xs font-semibold ${highlight ? "text-blue-600" : "text-gray-800"}`}>{value || "-"}</span>
    </div>
  );
}

function EditVisitModal({
  visit,
  onClose,
  onSave,
}: {
  visit: VisitRow;
  onClose: () => void;
  onSave: (updated: VisitRow) => void;
}) {
  const [status, setStatus] = useState<VisitRow["status"]>(visit.status);
  const [plannedDate, setPlannedDate] = useState(visit.plannedDate === "-" ? "" : visit.plannedDate);
  const [serviceTicket, setServiceTicket] = useState(visit.serviceTicket === "-" ? "" : visit.serviceTicket);
  const [completedOn, setCompletedOn] = useState(visit.completedOn === "-" ? "" : visit.completedOn);
  const [engineer, setEngineer] = useState(visit.engineer === "-" ? "" : visit.engineer);
  const [notes, setNotes] = useState(visit.notes === "-" ? "" : visit.notes);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSave({
      visitNo: visit.visitNo,
      plannedDate: plannedDate.trim() || "-",
      status,
      serviceTicket: serviceTicket.trim() || "-",
      completedOn: completedOn.trim() || "-",
      engineer: engineer.trim() || "-",
      notes: notes.trim() || "-",
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-bold text-gray-900">Edit Visit #{visit.visitNo}</h2>
            <p className="mt-0.5 text-xs text-gray-500">Update visit schedule, ticket, engineer, and completion details</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-gray-700">Status</label>
            <select
              value={status}
              onChange={e => setStatus(e.target.value as VisitRow["status"])}
              className="h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            >
              <option value="Pending">Pending</option>
              <option value="Scheduled">Scheduled</option>
              <option value="Completed">Completed</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-gray-700">Planned Date</label>
            <input
              type="text"
              value={plannedDate}
              onChange={e => setPlannedDate(e.target.value)}
              placeholder="e.g. 15 Aug 2026"
              className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-gray-700">Service Ticket</label>
            <input
              type="text"
              value={serviceTicket}
              onChange={e => setServiceTicket(e.target.value)}
              placeholder="e.g. ST-2026-00124-2"
              className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-gray-700">Completed On</label>
            <input
              type="text"
              value={completedOn}
              onChange={e => setCompletedOn(e.target.value)}
              placeholder="e.g. 15 Aug 2026"
              className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-gray-700">Engineer</label>
            <input
              type="text"
              value={engineer}
              onChange={e => setEngineer(e.target.value)}
              placeholder="Enter assigned engineer name"
              className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-gray-700">Notes</label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
              placeholder="Enter visit notes or maintenance remarks..."
              className="w-full resize-none rounded-lg border border-gray-200 p-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-gray-100 bg-gray-50/70 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-gray-200 bg-white px-4 text-xs font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Check className="h-3.5 w-3.5" /> Save Visit
          </button>
        </div>
      </form>
    </div>
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
export default function AMCRequestDetailPage({ requestId }: { requestId: string }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [activeTab, setActiveTab] = useState<"Visit Schedule" | "Documents" | "Activity Log">("Visit Schedule");
  const [editingVisit, setEditingVisit] = useState<VisitRow | null>(null);

  // Live data: reload whenever store changes
  const [d, setD] = useState<AMCData>(() => loadAMCData(requestId));

  const visitsStorageKey = `nido_amc_visits_${d.id}`;
  const docsStorageKey = `nido_amc_documents_${d.id}`;
  const activityStorageKey = `nido_amc_activity_${d.id}`;

  const [visits, setVisits] = useState<VisitRow[]>(() => {
    const stored = readStoredJson<VisitRow[] | null>(visitsStorageKey, null);
    if (Array.isArray(stored) && stored.length > 0) return stored;
    return buildVisitSchedule(d);
  });

  const [documents, setDocuments] = useState<AMCDocument[]>(() =>
    readStoredJson<AMCDocument[]>(docsStorageKey, []),
  );

  const [activityLog, setActivityLog] = useState<AMCActivityEntry[]>(() => {
    const stored = readStoredJson<AMCActivityEntry[] | null>(activityStorageKey, null);
    if (Array.isArray(stored) && stored.length > 0) return stored;
    const seeded: AMCActivityEntry[] = [];
    if (d.completedVisits > 0) {
      seeded.push({
        id: `act_init_visit_${d.id}`,
        title: "Visit completed",
        detail: `Visit #1 completed on ${d.contractStartDate}`,
        author: d.assignedEngineer !== "-" ? d.assignedEngineer : "System",
        timestamp: d.contractStartDate,
      });
    }
    seeded.push({
      id: `act_init_created_${d.id}`,
      title: "AMC Request Created",
      detail: `Service request ${d.id} created for ${d.assetName}`,
      author: d.assignedEngineer !== "-" ? d.assignedEngineer : "System",
      timestamp: d.createdDate,
    });
    return seeded;
  });

  const appendActivity = (title: string, detail: string) => {
    const now = new Date();
    const timestamp =
      now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
      " " +
      now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const entry: AMCActivityEntry = {
      id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      detail,
      author: user?.name || user?.email || "System",
      role: user?.role,
      timestamp,
    };
    setActivityLog(current => [entry, ...current]);
  };

  useEffect(() => {
    const fresh = loadAMCData(requestId);
    setD(fresh);
    const storedVisits = readStoredJson<VisitRow[] | null>(`nido_amc_visits_${fresh.id}`, null);
    setVisits(Array.isArray(storedVisits) && storedVisits.length > 0 ? storedVisits : buildVisitSchedule(fresh));
    setDocuments(readStoredJson<AMCDocument[]>(`nido_amc_documents_${fresh.id}`, []));
  }, [requestId]);

  useEffect(() => {
    const onServiceUpdated = () => {
      const fresh = loadAMCData(requestId);
      setD(fresh);
    };
    window.addEventListener("serviceRequestsUpdated", onServiceUpdated);
    return () => window.removeEventListener("serviceRequestsUpdated", onServiceUpdated);
  }, [requestId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(visitsStorageKey, JSON.stringify(visits));
    } catch {
      // ignore storage errors
    }
  }, [visitsStorageKey, visits]);

  useEffect(() => {
    try {
      window.localStorage.setItem(docsStorageKey, JSON.stringify(documents));
    } catch {
      // ignore storage errors
    }
  }, [docsStorageKey, documents]);

  useEffect(() => {
    try {
      window.localStorage.setItem(activityStorageKey, JSON.stringify(activityLog));
    } catch {
      // ignore storage errors
    }
  }, [activityStorageKey, activityLog]);

  const completedVisitsCount = visits.filter(v => v.status === "Completed").length;
  const remainingVisitsCount = Math.max(0, visits.length - completedVisitsCount);
  const lastCompletedVisit = [...visits].reverse().find(v => v.status === "Completed");
  const nextScheduledRow = visits.find(v => v.status === "Scheduled") || visits.find(v => v.status === "Pending");

  const nextVisitDateParsed = nextScheduledRow ? parseDisplayOrIsoDate(nextScheduledRow.plannedDate) : null;
  const nextVisitDisplayDay = nextVisitDateParsed
    ? String(nextVisitDateParsed.getDate()).padStart(2, "0")
    : d.nextVisitDay;
  const nextVisitDisplayMonth = nextVisitDateParsed
    ? `${MONTHS_UPPER[nextVisitDateParsed.getMonth()]} ${nextVisitDateParsed.getFullYear()}`
    : d.nextVisitMonth;
  const nextVisitDisplayCountdown = nextVisitDateParsed
    ? (() => {
        const diff = daysUntil(nextVisitDateParsed.toISOString());
        return diff > 0 ? `In ${diff} days` : diff === 0 ? "Today" : `${Math.abs(diff)} days ago`;
      })()
    : d.nextVisitCountdown;
  const nextVisitSubText = nextScheduledRow && nextScheduledRow.plannedDate !== "-"
    ? `Next on ${nextScheduledRow.plannedDate}`
    : d.nextVisitDate;

  const isPortalRoute = window.location.pathname.startsWith("/portal/");

  const handleEditContract = () => {
    navigate(`${isPortalRoute ? "/portal" : ""}/my-services/requests/${d.id}/edit`);
  };

  const handleDownloadContract = () => {
    try {
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      let y = 44;
      doc.setFontSize(16);
      doc.text(`Service Contract — ${d.id}`, 40, y);
      y += 18;
      doc.setFontSize(10);
      doc.setTextColor(100);
      doc.text(`${d.assetName} | ${d.location} | Status: ${d.status}`, 40, y);
      y += 22;
      doc.setTextColor(20);
      doc.setFontSize(12);
      doc.text("Contract Details & Summary", 40, y);
      y += 14;
      doc.setFontSize(9);
      const summaryLines = [
        `Client: ${d.client}`,
        `Category / Brand / Model: ${d.category} / ${d.brand} / ${d.model}`,
        `Serial Number: ${d.serialNumber}   |   Asset Tag: ${d.assetTag}`,
        `Contract Period: ${d.contractStartDate} - ${d.contractEndDate} (${d.amcPeriod})`,
        `AMC Type: ${d.amcType}   |   SLA: ${d.sla}   |   Working Days: ${d.workingDays}`,
        `Assigned Vendor: ${d.assignedVendor}   |   Assigned Engineer: ${d.assignedEngineer}`,
        `Total Visits: ${visits.length}   |   Completed: ${completedVisitsCount}   |   Remaining: ${remainingVisitsCount}`,
        `Visit Frequency: ${d.visitFrequency}   |   Auto Ticket Creation: ${d.autoTicketCreation}`,
      ];
      summaryLines.forEach(line => {
        doc.text(line, 40, y);
        y += 14;
      });
      y += 10;
      doc.setFontSize(12);
      doc.text("Visit Schedule", 40, y);
      y += 16;
      doc.setFontSize(8.5);
      visits.forEach(v => {
        if (y > 760) {
          doc.addPage();
          y = 44;
        }
        doc.text(
          `#${v.visitNo}  |  ${v.plannedDate}  |  ${v.status}  |  Ticket: ${v.serviceTicket}  |  Completed: ${v.completedOn}  |  Engineer: ${v.engineer}`,
          40,
          y,
        );
        y += 13;
      });
      doc.save(`${d.id}-contract.pdf`);
      appendActivity("Contract Downloaded", `Contract PDF (${d.id}-contract.pdf) downloaded.`);
      toast.success(`Downloaded ${d.id}-contract.pdf`);
    } catch {
      toast.error("Failed to generate contract PDF.");
    }
  };

  const handleViewFullSchedule = () => {
    setActiveTab("Visit Schedule");
    setTimeout(() => {
      document.getElementById("amc-tabs-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };

  const handleSaveVisitEdit = (updated: VisitRow) => {
    setVisits(current => current.map(item => (item.visitNo === updated.visitNo ? updated : item)));
    setEditingVisit(null);
    appendActivity(
      `Visit #${updated.visitNo} Updated`,
      `Status: ${updated.status} · Planned: ${updated.plannedDate} · Ticket: ${updated.serviceTicket} · Completed On: ${updated.completedOn} · Engineer: ${updated.engineer}${updated.notes !== "-" ? ` · Notes: ${updated.notes}` : ""}`,
    );
    toast.success(`Visit #${updated.visitNo} updated.`);
  };

  const handleUploadDocuments = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;
    const now = new Date();
    const uploadedAt =
      now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
      " " +
      now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const uploadedBy = user?.name || user?.email || "System";

    files.forEach(file => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : undefined;
        const newDoc: AMCDocument = {
          id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          size: file.size,
          type: file.type || "application/octet-stream",
          uploadedBy,
          uploadedAt,
          dataUrl,
        };
        setDocuments(current => [newDoc, ...current]);
        appendActivity("Document Uploaded", `Uploaded "${file.name}" (${formatFileSize(file.size)}).`);
      };
      reader.readAsDataURL(file);
    });
    toast.success(`Uploaded ${files.length} document${files.length > 1 ? "s" : ""}.`);
    event.target.value = "";
  };

  const handleDeleteDocument = (docItem: AMCDocument) => {
    setDocuments(current => current.filter(item => item.id !== docItem.id));
    appendActivity("Document Removed", `Removed document "${docItem.name}".`);
    toast.success(`Removed "${docItem.name}".`);
  };

  const handleDownloadDocument = (docItem: AMCDocument) => {
    if (!docItem.dataUrl) {
      toast.info(`"${docItem.name}" has no downloadable file content stored.`);
      return;
    }
    const link = document.createElement("a");
    link.href = docItem.dataUrl;
    link.download = docItem.name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const TABS = ["Visit Schedule", "Documents", "Activity Log"] as const;

  return (
    <div className="min-h-screen bg-gray-50">
      {/* ── Header ── */}
      <div className="bg-white border-b border-gray-200">
        <div className="px-4 py-3 flex items-center justify-between gap-4 flex-wrap">
          {/* Left */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate(isPortalRoute ? "/portal/my-services" : "/my-services")}
              className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold text-gray-900">{d.id}</h1>
                <Badge className={d.status === "Active" ? "bg-emerald-100 text-emerald-700" : d.status === "Completed" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}>
                  {d.status}
                </Badge>
              </div>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-gray-500">
                <span>{d.assetName}</span>
                <span className="text-gray-300">|</span>
                <span>{d.location}</span>
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={handleEditContract}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg bg-white hover:bg-gray-50 text-gray-700 transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" /> Edit Contract
            </button>
            <button
              type="button"
              onClick={handleDownloadContract}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg bg-white hover:bg-gray-50 text-gray-700 transition-colors"
            >
              <Download className="w-3.5 h-3.5" /> Download Contract
            </button>
          </div>
        </div>
      </div>

      {/* ── Stat bar ── */}
      <div className="bg-white border-b border-gray-200">
        <div className="px-4 py-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-x divide-gray-100 gap-0">
          {[
            { icon: <Calendar className="w-8 h-8 text-blue-400" />,      label: "AMC Period",             value: d.amcPeriod,                sub: d.periodRange },
            { icon: <RefreshCw className="w-8 h-8 text-emerald-400" />,  label: "Visit Frequency",        value: d.visitFrequency,           sub: d.visitFrequencyNote },
            { icon: <CalendarDays className="w-8 h-8 text-orange-400" />, label: "Total Scheduled Visits", value: String(visits.length),      sub: d.visitType },
            { icon: <CheckCircle2 className="w-8 h-8 text-green-500" />, label: "Completed Visits",       value: String(completedVisitsCount), sub: lastCompletedVisit ? `Last on ${lastCompletedVisit.completedOn !== "-" ? lastCompletedVisit.completedOn : lastCompletedVisit.plannedDate}` : "No visits yet" },
            { icon: <Clock3 className="w-8 h-8 text-amber-400" />,       label: "Remaining Visits",       value: String(remainingVisitsCount), sub: nextVisitSubText },
          ].map((s, i) => (
            <div key={i} className="flex items-start gap-3 px-4 first:pl-0 last:pr-0 py-1">
              <div className="flex-shrink-0 mt-0.5">{s.icon}</div>
              <div>
                <p className="text-[11px] text-gray-400 font-medium mb-0.5">{s.label}</p>
                <p className="text-lg font-bold text-gray-900 leading-none">{s.value}</p>
                <p className="text-[11px] text-gray-400 mt-0.5">{s.sub}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Body ── */}
      <div className="px-4 py-4 space-y-4">

        {/* ── Next Scheduled Visit (Landscape above Contract Details) ── */}
        <Card>
          <CardContent className="p-4">
            {nextVisitDisplayDay !== "-" ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-4">
                  <div className="flex h-16 w-20 flex-col items-center justify-center rounded-xl bg-blue-50 border border-blue-100 px-2 flex-shrink-0">
                    <p className="text-2xl font-bold text-gray-900 leading-none">{nextVisitDisplayDay}</p>
                    <p className="text-[10px] font-semibold text-blue-700 uppercase mt-1">{nextVisitDisplayMonth}</p>
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CalendarDays className="w-4 h-4 text-blue-500" />
                      <h3 className="text-sm font-bold text-gray-800">Next Scheduled Visit</h3>
                      <span className="inline-block text-[11px] font-semibold text-blue-600 bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-full">
                        {nextVisitDisplayCountdown}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-xs text-gray-600">
                      <span className="flex items-center gap-1">
                        <Clock3 className="w-3.5 h-3.5 text-gray-400" /> {d.nextVisitTime}
                      </span>
                      <span className="flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-gray-400" /> {d.nextVisitLocation}
                      </span>
                      {nextScheduledRow && (
                        <span className="text-gray-500">
                          Visit #{nextScheduledRow.visitNo} · Engineer: <span className="font-medium text-gray-700">{nextScheduledRow.engineer !== "-" ? nextScheduledRow.engineer : d.assignedEngineer}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleViewFullSchedule}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-600 hover:bg-blue-100 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> View Full Schedule
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 text-gray-500">
                  <Calendar className="w-5 h-5 text-blue-400" />
                  <div>
                    <h3 className="text-sm font-bold text-gray-800">Next Scheduled Visit</h3>
                    <p className="text-xs text-gray-400">No upcoming visit scheduled</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleViewFullSchedule}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-600 hover:bg-blue-100 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> View Full Schedule
                </button>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── Contract Details (includes Contract Summary) ── */}
        <Card>
          <CardContent className="p-4">
            <h2 className="text-sm font-bold text-gray-800 mb-3">Contract Details</h2>
            <div className="grid grid-cols-1 gap-x-8 gap-y-4 lg:grid-cols-3">
              {/* Column 1 */}
              <div>
                <DetailRow label="Client"               value={d.client} bold />
                <DetailRow label="Location"             value={d.location} />
                <DetailRow label="Request Type"         value={d.requestType} />
                <DetailRow label="Category"             value={d.category} />
                <DetailRow label="Brand"                value={d.brand} />
                <DetailRow label="Model"                value={d.model} />
                <DetailRow label="Serial Number / IMEI" value={d.serialNumber} />
                <DetailRow label="Asset Tag"            value={d.assetTag} />
              </div>
              {/* Column 2 */}
              <div>
                <DetailRow label="Contract Start Date"   value={d.contractStartDate} bold />
                <DetailRow label="Contract End Date"     value={d.contractEndDate} bold />
                <DetailRow label="AMC Type"              value={d.amcType} />
                <DetailRow label="SLA"                   value={d.sla} />
                <DetailRow label="Working Days"          value={d.workingDays} />
                <DetailRow label="Assigned Vendor"       value={d.assignedVendor} bold />
                <DetailRow label="Assigned Engineer"     value={d.assignedEngineer} bold />
                <DetailRow label="Reminder Before Visit" value={d.reminderBeforeVisit} />
              </div>
              {/* Column 3: Contract Summary */}
              <div className="rounded-xl border border-gray-100 bg-gray-50/70 p-3">
                <h3 className="text-xs font-bold uppercase tracking-wide text-gray-700 mb-2">Contract Summary</h3>
                <SummaryRow label="Total Visits"        value={String(visits.length)} />
                <SummaryRow label="Completed Visits"    value={String(completedVisitsCount)} />
                <SummaryRow label="Remaining Visits"    value={String(remainingVisitsCount)} highlight />
                <SummaryRow label="Contract Start Date" value={d.contractStartDate} />
                <SummaryRow label="Contract End Date"   value={d.contractEndDate} />
                <div className="flex items-center justify-between py-2 border-b border-gray-100">
                  <span className="text-xs text-gray-500">Auto Ticket Creation</span>
                  <span className={`text-xs font-semibold ${d.autoTicketCreation === "Enabled" ? "text-emerald-600" : "text-gray-500"}`}>
                    {d.autoTicketCreation}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-xs text-gray-500">Status</span>
                  <span className={`flex items-center gap-1 text-xs font-semibold ${d.status === "Active" ? "text-emerald-600" : "text-gray-500"}`}>
                    <span className={`w-1.5 h-1.5 rounded-full inline-block ${d.status === "Active" ? "bg-emerald-500" : "bg-gray-400"}`} />
                    {d.status}
                  </span>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Tabs + Table ── */}
        <Card id="amc-tabs-section">
          <CardContent className="p-0">
            {/* Tab bar */}
            <div className="flex border-b border-gray-100">
              {TABS.map(tab => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`px-4 py-3 text-xs font-semibold whitespace-nowrap transition-colors ${
                    activeTab === tab
                      ? "text-blue-600 border-b-2 border-blue-600 -mb-px"
                      : "text-gray-500 hover:text-gray-700"
                  }`}
                >
                  {tab}
                  {tab === "Visit Schedule" ? ` (${visits.length})` : tab === "Documents" ? ` (${documents.length})` : ` (${activityLog.length})`}
                </button>
              ))}
            </div>

            {activeTab === "Visit Schedule" && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100">
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold w-16">Visit #</th>
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold">Planned Date</th>
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold">Status</th>
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold">Service Ticket</th>
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold">Completed On</th>
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold">Engineer</th>
                      <th className="px-4 py-3 text-left text-gray-500 font-semibold">Notes</th>
                      <th className="px-4 py-3 text-right text-gray-500 font-semibold w-20">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visits.map(v => (
                      <tr key={v.visitNo} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3 font-medium text-gray-700">{v.visitNo}</td>
                        <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{v.plannedDate}</td>
                        <td className="px-4 py-3">
                          <Badge className={visitStatusColors[v.status]}>{v.status}</Badge>
                        </td>
                        <td className="px-4 py-3">
                          {v.serviceTicket !== "-" ? (
                            <span className="text-blue-600 font-semibold">{v.serviceTicket}</span>
                          ) : (
                            <span className="text-gray-300">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                          {v.completedOn === "-" ? <span className="text-gray-300">-</span> : v.completedOn}
                        </td>
                        <td className="px-4 py-3 text-gray-700">
                          {v.engineer === "-" ? <span className="text-gray-300">-</span> : v.engineer}
                        </td>
                        <td className="px-4 py-3 text-gray-500 max-w-[220px] truncate" title={v.notes !== "-" ? v.notes : undefined}>
                          {v.notes === "-" ? <span className="text-gray-300">-</span> : v.notes}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => setEditingVisit(v)}
                            className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                          >
                            <Pencil className="h-3 w-3" /> Edit
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeTab === "Documents" && (
              <div className="p-4 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold text-gray-800">Service Documents</h3>
                    <p className="text-[11px] text-gray-500">Upload contracts, inspection reports, or service checklists.</p>
                  </div>
                  <div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      onChange={handleUploadDocuments}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
                    >
                      <Upload className="h-3.5 w-3.5" /> Upload Document
                    </button>
                  </div>
                </div>

                {documents.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-gray-200 py-12 text-gray-400">
                    <FileText className="w-8 h-8 mb-2 opacity-30" />
                    <p className="text-xs font-medium text-gray-500">No documents uploaded yet</p>
                    <p className="text-[11px] text-gray-400 mt-0.5">Click "Upload Document" to attach files to this service.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-gray-100">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="bg-gray-50 border-b border-gray-100">
                          <th className="px-4 py-2.5 text-left font-semibold text-gray-500">File Name</th>
                          <th className="px-4 py-2.5 text-left font-semibold text-gray-500">Size</th>
                          <th className="px-4 py-2.5 text-left font-semibold text-gray-500">Uploaded By</th>
                          <th className="px-4 py-2.5 text-left font-semibold text-gray-500">Uploaded On</th>
                          <th className="px-4 py-2.5 text-right font-semibold text-gray-500">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {documents.map(docItem => (
                          <tr key={docItem.id} className="border-b border-gray-50 last:border-0 hover:bg-gray-50">
                            <td className="px-4 py-2.5 font-medium text-gray-800">
                              <span className="inline-flex items-center gap-2">
                                <FileText className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                                {docItem.name}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-gray-500">{formatFileSize(docItem.size)}</td>
                            <td className="px-4 py-2.5 text-gray-600">{docItem.uploadedBy}</td>
                            <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap">{docItem.uploadedAt}</td>
                            <td className="px-4 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleDownloadDocument(docItem)}
                                  className="rounded border border-gray-200 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                                >
                                  Download
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteDocument(docItem)}
                                  className="rounded p-1 text-gray-400 hover:bg-rose-50 hover:text-rose-600"
                                  aria-label={`Delete ${docItem.name}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeTab === "Activity Log" && (
              <div className="p-4">
                {activityLog.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 text-gray-400">
                    <Activity className="w-8 h-8 mb-2 opacity-30" />
                    <p className="text-xs">No activity recorded yet</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {activityLog.map(entry => (
                      <div key={entry.id} className="flex items-start gap-3 rounded-lg border border-gray-100 bg-gray-50/50 p-3">
                        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-blue-500" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-gray-900">{entry.title}</p>
                            <span className="text-[11px] text-gray-400">{entry.timestamp}</span>
                          </div>
                          <p className="mt-0.5 text-xs text-gray-600">{entry.detail}</p>
                          <p className="mt-1 text-[11px] text-gray-400">
                            By {entry.author}{entry.role ? ` (${entry.role})` : ""}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {editingVisit && (
        <EditVisitModal
          visit={editingVisit}
          onClose={() => setEditingVisit(null)}
          onSave={handleSaveVisitEdit}
        />
      )}
    </div>
  );
}
