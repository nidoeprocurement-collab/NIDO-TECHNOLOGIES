import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  BriefcaseBusiness,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  FileText,
  Globe2,
  Headphones,
  Mail,
  MapPin,
  Package,
  Phone,
  Receipt,
  RefreshCw,
  ShoppingCart,
  TicketCheck,
  Wrench,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { hydrateClientCatalogFromSupabase } from "@/lib/clientCatalogApi";
import { hydrateInvoicesFromSupabase, isInvoicesHydrated } from "@/lib/invoiceStore";
import { getClientForPortal, getClients, type StoredClient } from "@/lib/clientStore";
import { getClientDisplayCode, loadClientOrganizationByIdFromSupabase } from "@/lib/clientOrganizationsApi";
import { loadClientAccessDataFromSupabase } from "@/lib/clientAccessApi";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import {
  getClientActivities,
  getClientContracts,
  getClientDocuments,
  getClientOrders,
  getClientServices,
  hydrateContractsFromSupabase,
  loadClientOrdersFromSupabase,
  type ClientActivityRecord,
  type ClientDocumentRecord,
  type ClientOrderRecord,
  type ClientServiceRecord,
} from "@/lib/clientDataStore";
import { getClientCatalog, type ClientCatalogEntry } from "@/lib/clientCatalogStore";
import { getInvoices, type StoredInvoice } from "@/lib/invoiceStore";
import { getSupportTickets, hydrateSupportTicketsFromSupabase, type SupportTicket } from "@/lib/supportTicketStore";
import { getPortalUsersByClient } from "@/lib/portalUserStore";
import { belongsToPortalUser, invoiceBelongsToPortalUser } from "@/lib/clientDashboardScoping";
import RolesPage from "./ClientRolesPage";
import UsersPage from "./ClientUsersPage";
import OrdersPage from "./ClientOrdersPage";
import ServicesPage from "./ClientServicesPage";
import CatalogPage from "./ClientCatalogPage";
import ActivityPage from "./ClientActivityPage";
import ConfigurationPage from "./ClientConfigurationPage";
import ContractsPage from "./ClientContractsPage";
import DocumentsPage from "./ClientDocumentsPage";
import ClientInventoryPage from "./ClientInventoryPage";
import { usePermissions } from "@/contexts/PermissionsContext";
import { getPlatformModuleForPath } from "@/lib/platformModuleCatalog";
import { StoredDocumentList } from "@/components/shared/LabeledDocumentUploader";
import { toast } from "sonner";

const ADMIN_TABS = [
  "Overview",
  "Roles",
  "Users",
  "Orders",
  "Services",
  "Contracts",
  "Catalog",
  "Activity",
  "Configuration",
  "Documents",
  "Inventory",
];

const PERIODS = ["Year", "Month", "Week", "Day"] as const;
type Period = (typeof PERIODS)[number] | "Custom";

function initialsFor(client: StoredClient): string {
  return client.name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function dateValue(value?: string): number {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

type ClientDateRange = { start: string; end: string };

function toDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function normalizeDate(value?: string): string {
  const raw = value?.trim() || "";
  const isoDate = raw.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (isoDate) return isoDate;
  if (!raw) return "";
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return "";
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
}

function isDateInRange(value: string | undefined, range: ClientDateRange): boolean {
  const date = normalizeDate(value);
  return Boolean(range.start && range.end && range.start <= range.end && date >= range.start && date <= range.end);
}

function overlapsDateRange(startValue: string | undefined, endValue: string | undefined, range: ClientDateRange): boolean {
  const start = normalizeDate(startValue);
  const end = normalizeDate(endValue || startValue);
  return Boolean(range.start && range.end && range.start <= range.end && start && end && start <= range.end && end >= range.start);
}

function getPeriodRange(period: Period, customStart: string, customEnd: string): ClientDateRange {
  if (period === "Custom") return { start: customStart, end: customEnd };

  const end = new Date();
  const start = new Date(end);
  if (period === "Year") start.setMonth(0, 1);
  if (period === "Month") start.setMonth(end.getMonth() - 1);
  if (period === "Week") start.setDate(end.getDate() - 7);
  if (period === "Day") start.setDate(end.getDate() - 1);
  return { start: toDateInputValue(start), end: toDateInputValue(end) };
}

function formatDateRange(range: ClientDateRange): string {
  if (!range.start || !range.end) return "Choose start and end dates";
  const format = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${format(range.start)} – ${format(range.end)}`;
}

function formatMoney(value: number, currency?: string): string {
  const symbol = currency === "USD" ? "$" : currency === "EUR" ? "€" : "₹";
  return `${symbol}${Math.round(value).toLocaleString("en-IN")}`;
}

interface DashboardProduct {
  productCode: string;
  name: string;
  category: string;
  price: string;
  availability: string;
  quantity: number;
}

function getProductsFromOrders(orders: ClientOrderRecord[], currency?: string): DashboardProduct[] {
  const products = new Map<string, DashboardProduct>();
  for (const order of orders) {
    for (const item of order.productDetails || []) {
      const name = item.name.trim();
      if (!name) continue;
      const key = (item.productCode || item.id || name).trim().toLowerCase();
      const quantity = Math.max(0, Number(item.quantity) || 0);
      const existing = products.get(key);
      if (existing) {
        existing.quantity += quantity;
        existing.availability = String(existing.quantity);
        continue;
      }
      const priceNum = Number(item.priceNum) || 0;
      products.set(key, {
        productCode: item.productCode || item.id || key,
        name,
        category: item.category || "",
        price: priceNum > 0 ? formatMoney(priceNum, currency) : "—",
        availability: String(quantity),
        quantity,
      });
    }
  }
  return Array.from(products.values()).sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
}

function orderStatusGroup(status: string): "Completed" | "Processing" | "Awaiting Payment" | "Cancelled" {
  const normalized = status.toLowerCase();
  if (normalized.includes("cancel")) return "Cancelled";
  if (normalized.includes("complete") || normalized.includes("deliver")) return "Completed";
  if (normalized.includes("payment") || normalized.includes("pending") || normalized.includes("overdue")) return "Awaiting Payment";
  return "Processing";
}

function Sparkline({ values, color }: { values: number[]; color: string }) {
  const points = values.length > 1 ? values : [0, 0];
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const range = Math.max(max - min, 1);
  const polyline = points
    .map((value, index) => {
      const x = (index / (points.length - 1)) * 100;
      const y = 30 - ((value - min) / range) * 24;
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg viewBox="0 0 100 34" className="h-9 w-full overflow-visible" aria-hidden="true">
      <polyline points={polyline} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MetricCard({
  label,
  value,
  change,
  positive = true,
  icon,
  color,
  values,
  onClick,
  portalMode = false,
}: {
  label: string;
  value: string | number;
  change: string;
  positive?: boolean;
  icon: React.ReactNode;
  color: string;
  values: number[];
  onClick?: () => void;
  portalMode?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        portalMode
          ? "group min-w-0 rounded-2xl border border-indigo-100/80 bg-white/95 p-4 text-left shadow-sm shadow-indigo-100/40 transition-all duration-200 hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md hover:shadow-indigo-100/70"
          : "group min-w-0 rounded-xl border border-gray-200 bg-white p-3 text-left shadow-[0_1px_2px_rgba(16,24,40,0.02)] transition hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-md"
      }
    >
      <div className="flex items-start gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center ${portalMode ? "rounded-xl ring-1 ring-inset ring-black/5" : "rounded-full"} ${color}`}>{icon}</span>
        <span className="min-w-0">
          <span className={`block truncate text-[10px] font-semibold ${portalMode ? "uppercase tracking-wider text-slate-500" : "text-gray-500"}`}>{label}</span>
          <span className={`mt-0.5 block text-xl font-bold leading-6 ${portalMode ? "text-slate-900" : "text-gray-900"}`}>{value}</span>
          <span className={`mt-1 block text-[10px] font-medium ${positive ? "text-emerald-600" : "text-red-500"}`}>
            {positive ? "↑" : "↓"} {change} <span className="font-normal text-gray-400">vs last 30 days</span>
          </span>
        </span>
      </div>
      <div className="mt-2">
        <Sparkline values={values} color={portalMode ? (positive ? "#4f46e5" : "#f59e0b") : (positive ? "#7c3aed" : "#f59e0b")} />
      </div>
    </button>
  );
}

function Panel({
  title,
  action,
  children,
  className = "",
  portalMode = false,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  portalMode?: boolean;
}) {
  return (
    <section
      className={
        portalMode
          ? `flex flex-col rounded-2xl border border-slate-200/80 bg-white/95 p-4 shadow-sm shadow-slate-200/40 transition-shadow hover:shadow-md ${className}`
          : `rounded-xl border border-gray-200 bg-white p-3.5 ${className}`
      }
    >
      <div className={`mb-3 flex shrink-0 items-center justify-between gap-3 ${portalMode ? "border-b border-slate-100 pb-2.5" : ""}`}>
        <h2 className={`text-xs font-bold ${portalMode ? "tracking-tight text-slate-900" : "text-gray-900"}`}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const DONUT_COLORS = [
  { stroke: "#10b981", dot: "bg-emerald-500", bar: "bg-emerald-500", text: "text-emerald-600" },
  { stroke: "#4f46e5", dot: "bg-indigo-600", bar: "bg-indigo-600", text: "text-indigo-600" },
  { stroke: "#f59e0b", dot: "bg-amber-500", bar: "bg-amber-500", text: "text-amber-600" },
  { stroke: "#7c3aed", dot: "bg-violet-600", bar: "bg-violet-600", text: "text-violet-600" },
] as const;

function OrdersDonutChart({
  statusCounts,
  totalOrders,
  totalStatusCount,
  onSelect,
}: {
  statusCounts: Array<{ status: string; count: number }>;
  totalOrders: number;
  totalStatusCount: number;
  onSelect: () => void;
}) {
  const [hoveredStatus, setHoveredStatus] = useState<string | null>(null);
  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  let cumulativePercent = 0;
  const segments = statusCounts.map((item, index) => {
    const percent = totalOrders > 0 ? (item.count / totalStatusCount) * 100 : 0;
    const dashLength = (percent / 100) * circumference;
    const dashOffset = -(cumulativePercent / 100) * circumference;
    cumulativePercent += percent;
    return {
      ...item,
      index,
      percent,
      roundedPercent: Math.round(percent),
      dashLength,
      dashOffset,
      color: DONUT_COLORS[index % DONUT_COLORS.length],
    };
  });

  const activeSegment = segments.find((seg) => seg.status === hoveredStatus) || null;

  return (
    <div className="flex flex-1 flex-col justify-between gap-3">
      <div className="flex items-center justify-center py-1">
        <div className="relative flex h-36 w-36 items-center justify-center">
          <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90 overflow-visible">
            <circle
              cx="80"
              cy="80"
              r={radius}
              fill="none"
              stroke="#eef2ff"
              strokeWidth="16"
            />
            {totalOrders > 0 &&
              segments.map((seg) => {
                if (seg.count <= 0) return null;
                const isHovered = hoveredStatus === seg.status;
                const isDimmed = hoveredStatus !== null && !isHovered;
                return (
                  <circle
                    key={seg.status}
                    cx="80"
                    cy="80"
                    r={radius}
                    fill="none"
                    stroke={seg.color.stroke}
                    strokeWidth={isHovered ? 21 : 16}
                    strokeDasharray={`${seg.dashLength} ${circumference}`}
                    strokeDashoffset={seg.dashOffset}
                    strokeLinecap="butt"
                    onMouseEnter={() => setHoveredStatus(seg.status)}
                    onMouseLeave={() => setHoveredStatus(null)}
                    onClick={onSelect}
                    className="cursor-pointer transition-all duration-200"
                    style={{
                      opacity: isDimmed ? 0.35 : 1,
                      filter: isHovered ? "drop-shadow(0 2px 6px rgba(79, 70, 229, 0.28))" : "none",
                    }}
                  />
                );
              })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
            {activeSegment ? (
              <>
                <span className={`text-2xl font-bold leading-none ${activeSegment.color.text}`}>
                  {activeSegment.count}
                </span>
                <span className="mt-1 text-[10px] font-semibold text-slate-800">
                  {activeSegment.status}
                </span>
                <span className="text-[9px] font-semibold text-slate-400">
                  {activeSegment.roundedPercent}% of orders
                </span>
              </>
            ) : (
              <>
                <span className="text-2xl font-bold leading-none text-slate-900">{totalOrders}</span>
                <span className="mt-1 text-[10px] font-medium text-slate-500">Total Orders</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-end gap-1.5">
        {segments.map((item) => {
          const isHovered = hoveredStatus === item.status;
          return (
            <button
              key={item.status}
              type="button"
              onMouseEnter={() => setHoveredStatus(item.status)}
              onMouseLeave={() => setHoveredStatus(null)}
              onClick={onSelect}
              className={`w-full rounded-xl border px-3 py-2 text-left transition-all ${
                isHovered
                  ? "border-indigo-300 bg-indigo-50/70 shadow-sm"
                  : "border-slate-100 bg-slate-50/70 hover:border-indigo-200 hover:bg-indigo-50/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="flex items-center gap-2 font-medium text-slate-700">
                  <span className={`h-2.5 w-2.5 rounded-full ${item.color.dot}`} />
                  {item.status}
                </span>
                <span className="font-bold text-slate-900">
                  {item.count}{" "}
                  <span className="font-medium text-slate-400">({item.roundedPercent}%)</span>
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${item.color.bar}`}
                  style={{ width: `${item.percent}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-gray-50 py-1.5 last:border-b-0">
      <span className="shrink-0 text-[10px] font-medium text-gray-500">{label}</span>
      <span className="min-w-0 text-right text-[10px] font-semibold text-gray-800 break-words">{value || "—"}</span>
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return <div className="py-8 text-center text-xs text-gray-400">{message}</div>;
}

function NotFound({ id }: { id: string }) {
  const navigate = useNavigate();
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-white text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-red-50 text-red-500">
        <BriefcaseBusiness size={25} />
      </div>
      <h2 className="text-lg font-semibold text-gray-900">Client not found</h2>
      <p className="text-sm text-gray-400">No client with ID {id} exists.</p>
      <button type="button" onClick={() => navigate("/clients")} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
        Back to Clients
      </button>
    </div>
  );
}

function adaptiveGridCols(count: number, maxCols: 2 | 3 | 4 | 5): string {
  const cols = Math.max(1, Math.min(count, maxCols));
  if (cols === 1) return "grid-cols-1";
  if (cols === 2) return "grid-cols-1 sm:grid-cols-2";
  if (cols === 3) return "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";
  if (cols === 4) return "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4";
  return "grid-cols-1 sm:grid-cols-2 xl:grid-cols-5";
}

interface ClientDetailProps {
  portalMode?: boolean;
}

export default function ClientDetailPageRedesigned({ portalMode = false }: ClientDetailProps) {
  const params = useParams<{ id: string }>();
  const { user, hasClientPortalPermission } = useAuth();
  const { hasRoutePermission } = usePermissions();
  const navigate = useNavigate();
  const clientId = portalMode ? user?.clientId?.trim() ?? "" : params.id ?? "";
  const canViewOverviewModule = (moduleName: string) => {
    if (!portalMode) return true;
    if (!user?.clientId) return false;
    return hasClientPortalPermission(moduleName, "view");
  };
  const visibleKpiCount = [
    "Overview - Total Orders",
    "Overview - Total Spent",
    "Overview - Products",
    "Overview - Invoices",
    "Overview - Open Support Tickets",
  ].filter(canViewOverviewModule).length;
  const visibleSummaryRowCount = [
    "Company Information",
    "Orders Overview",
    "Account Summary",
  ].filter(canViewOverviewModule).length;
  const visibleDetailsRowCount = [
    "Business & Tax Details",
    "Financial & Bank Details",
    "Billing Address",
    "Shipping Address",
  ].filter(canViewOverviewModule).length;
  const visibleTablesRowCount = [
    "Top Products",
    "Recent Orders",
  ].filter(canViewOverviewModule).length;
  const [activeTab, setActiveTab] = useState("Overview");
  const [period, setPeriod] = useState<Period>("Year");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [showCustomPicker, setShowCustomPicker] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const isRemoteClient = isSupabaseUuid(clientId);
  const [remoteClient, setRemoteClient] = useState<StoredClient | null>(null);
  const [loadingClient, setLoadingClient] = useState<boolean>(() => isSupabaseUuid(clientId));
  const [clientLoadError, setClientLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const clientFetchInFlightRef = useRef(false);
  const clientRequestIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchRemoteClientContext = useCallback(async () => {
    if (!isSupabaseUuid(clientId) || clientFetchInFlightRef.current) return;
    clientFetchInFlightRef.current = true;
    const requestId = ++clientRequestIdRef.current;
    setLoadingClient(true);
    setClientLoadError(null);
    try {
      const org = await loadClientOrganizationByIdFromSupabase(clientId);
      if (!mountedRef.current || requestId !== clientRequestIdRef.current) return;
      setRemoteClient(org);

      if (org) {
        const [
          accessRes,
          ordersRes,
          invoicesRes,
          catalogRes,
          contractsRes,
          ticketsRes,
        ] = await Promise.allSettled([
          loadClientAccessDataFromSupabase(clientId),
          loadClientOrdersFromSupabase(clientId, org.name),
          hydrateInvoicesFromSupabase(true),
          hydrateClientCatalogFromSupabase(clientId),
          hydrateContractsFromSupabase(),
          hydrateSupportTicketsFromSupabase(),
        ]);
        if (!mountedRef.current || requestId !== clientRequestIdRef.current) return;

        if (accessRes.status === "fulfilled") {
          setPortalUsers(
            accessRes.value.users.map((u) => ({
              id: u.id,
              clientId: u.client_id,
              clientName: org.name,
              email: u.email,
              password: "",
              name: u.name,
              role: u.role_name,
              userType: u.user_type,
              status: u.status === "Inactive" ? "inactive" : "active",
              phone: u.phone,
              createdAt: u.created_at || new Date().toISOString(),
            })),
          );
        } else {
          setPortalUsers([]);
        }

        if (ordersRes.status === "fulfilled") {
          setOrders(
            ordersRes.value.map((ord) => ({
              ...ord,
              amount: Number.isFinite(Number(ord.amountNum))
                ? formatMoney(Number(ord.amountNum), org.currency)
                : ord.amount,
            })),
          );
        } else {
          setOrders(getClientOrders(clientId, org.name));
        }

        setInvoices(invoicesRes.status === "fulfilled" ? invoicesRes.value : getInvoices());
        setCatalog(catalogRes.status === "fulfilled" ? catalogRes.value : getClientCatalog(clientId));
        setContracts(
          contractsRes.status === "fulfilled"
            ? contractsRes.value.filter((item) => item.clientId === clientId)
            : getClientContracts(clientId),
        );
        setTickets(ticketsRes.status === "fulfilled" ? ticketsRes.value : getSupportTickets());
        setServices(getClientServices(clientId));
        setActivities(getClientActivities(clientId));
        setDocuments(getClientDocuments(clientId));
      } else {
        setPortalUsers([]);
        setOrders([]);
        setInvoices([]);
        setCatalog([]);
        setContracts([]);
        setTickets([]);
        setServices([]);
        setActivities([]);
        setDocuments([]);
      }
    } catch (err) {
      if (!mountedRef.current || requestId !== clientRequestIdRef.current) return;
      setRemoteClient(null);
      setClientLoadError(
        err instanceof Error ? err.message : "Unable to load client organization from Supabase.",
      );
    } finally {
      clientFetchInFlightRef.current = false;
      if (mountedRef.current && requestId === clientRequestIdRef.current) {
        setLoadingClient(false);
      }
    }
  }, [clientId]);

  const localClient = isRemoteClient
    ? undefined
    : portalMode
      ? getClientForPortal(clientId)
      : getClients().find((item) => item.id === clientId);
  const client: StoredClient | undefined = isRemoteClient
    ? remoteClient ?? undefined
    : localClient;

  const [orders, setOrders] = useState<ClientOrderRecord[]>(() =>
    isRemoteClient ? [] : getClientOrders(clientId, localClient?.name),
  );
  const [services, setServices] = useState<ClientServiceRecord[]>(() =>
    isRemoteClient ? [] : getClientServices(clientId),
  );
  const [activities, setActivities] = useState<ClientActivityRecord[]>(() =>
    isRemoteClient ? [] : getClientActivities(clientId),
  );
  const [documents, setDocuments] = useState<ClientDocumentRecord[]>(() =>
    isRemoteClient ? [] : getClientDocuments(clientId),
  );
  const [catalog, setCatalog] = useState<ClientCatalogEntry[]>(() =>
    isRemoteClient ? [] : getClientCatalog(clientId),
  );
  const [contracts, setContracts] = useState(() =>
    isRemoteClient ? [] : getClientContracts(clientId),
  );
  const [invoices, setInvoices] = useState<StoredInvoice[]>(() =>
    isRemoteClient ? [] : getInvoices(),
  );
  const [tickets, setTickets] = useState<SupportTicket[]>(() =>
    isRemoteClient ? [] : getSupportTickets(),
  );
  const [portalUsers, setPortalUsers] = useState(() =>
    isRemoteClient ? [] : getPortalUsersByClient(clientId),
  );

  useEffect(() => {
    const syncRemoteStores = () => {
      setServices(getClientServices(clientId));
      setActivities(getClientActivities(clientId));
      setDocuments(getClientDocuments(clientId));
      setCatalog(getClientCatalog(clientId));
      setContracts(getClientContracts(clientId));
      setInvoices(getInvoices());
      setTickets(getSupportTickets());
      setRefreshKey((value) => value + 1);
    };

    if (isRemoteClient) {
      clientFetchInFlightRef.current = false;
      setRemoteClient(null);
      setOrders([]);
      setServices([]);
      setActivities([]);
      setDocuments([]);
      setCatalog([]);
      setContracts([]);
      setInvoices([]);
      setTickets([]);
      setPortalUsers([]);
      void fetchRemoteClientContext();

      const remoteEvents = [
        "nidoClientDataUpdated",
        "clientCatalogUpdated",
        "catalogUpdated",
        "nidoInvoicesUpdated",
        "supportTicketsUpdated",
      ] as const;
      remoteEvents.forEach((event) => window.addEventListener(event, syncRemoteStores));
      return () => {
        remoteEvents.forEach((event) => window.removeEventListener(event, syncRemoteStores));
      };
    }

    setLoadingClient(false);
    setClientLoadError(null);
    const reload = () => {
      setOrders(getClientOrders(clientId, localClient?.name));
      setServices(getClientServices(clientId));
      setActivities(getClientActivities(clientId));
      setDocuments(getClientDocuments(clientId));
      setCatalog(getClientCatalog(clientId));
      setContracts(getClientContracts(clientId));
      setInvoices(getInvoices());
      setTickets(getSupportTickets());
      setPortalUsers(getPortalUsersByClient(clientId));
      setRefreshKey((value) => value + 1);
    };
    reload();
    if (!isInvoicesHydrated()) {
      void hydrateInvoicesFromSupabase().catch(() => {});
    }
    const events = [
      "nidoClientDataUpdated",
      "nidoClientsUpdated",
      "clientCatalogUpdated",
      "catalogUpdated",
      "nidoInvoicesUpdated",
      "supportTicketsUpdated",
      "nidoPortalUsersUpdated",
      "nidoPortalRolesUpdated",
    ] as const;
    events.forEach((event) => window.addEventListener(event, reload));
    const onStorage = (event: StorageEvent) => {
      // Custom events keep same-tab screens in sync. The storage listener
      // covers the owner platform and portal when they are open in separate
      // tabs or windows.
      if (
        event.key === null ||
        event.key === "nido_my_orders" ||
        event.key === "nido_client_orders_v1" ||
        event.key === "nido_client_services_v1" ||
        event.key === "nido_client_activities_v1" ||
        event.key === "nido_client_documents_v1" ||
        event.key === "nido_client_contracts_v1" ||
        event.key === "nido_client_catalogs" ||
        event.key === "nido_sales_invoices" ||
        event.key === "nido_support_tickets" ||
        event.key === "nido_portal_users" ||
        event.key.startsWith("nido_portal_roles_")
      ) {
        reload();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      events.forEach((event) => window.removeEventListener(event, reload));
      window.removeEventListener("storage", onStorage);
    };
  }, [clientId, isRemoteClient, localClient?.name, fetchRemoteClientContext]);

  const selectedDateRange = useMemo(
    () => getPeriodRange(period, customStartDate, customEndDate),
    [customEndDate, customStartDate, period],
  );
  const validDateRange = Boolean(
    selectedDateRange.start &&
    selectedDateRange.end &&
    selectedDateRange.start <= selectedDateRange.end,
  );
  const dashboardOrders = orders;
  const periodOrders = useMemo(
    () => validDateRange ? dashboardOrders.filter((order) => isDateInRange(order.date, selectedDateRange)) : [],
    [dashboardOrders, selectedDateRange, validDateRange],
  );

  if (loadingClient) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="flex items-center gap-2 text-sm text-gray-500">
          <RefreshCw size={16} className="animate-spin text-blue-600" />
          <span>Loading client dashboard...</span>
        </div>
      </div>
    );
  }
  if (clientLoadError) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-red-200 bg-red-50 p-5 text-center">
          <p className="text-sm font-semibold text-red-800">Unable to load client dashboard</p>
          <p className="mt-1 text-xs text-red-700">{clientLoadError}</p>
          <button
            type="button"
            onClick={() => void fetchRemoteClientContext()}
            className="mt-3 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!client) return <NotFound id={clientId} />;

  const currency = client.currency;
  const clientInvoices = invoices.filter((invoice) => {
    return invoice.clientId
      ? invoice.clientId === clientId
      : invoice.clientName.trim().toLowerCase() === client.name.trim().toLowerCase();
  });
  const periodInvoices = validDateRange
    ? clientInvoices.filter((invoice) => isDateInRange(invoice.invoiceDate, selectedDateRange))
    : [];
  const clientTickets = tickets.filter((ticket) => {
    const record = ticket as SupportTicket & { clientId?: string; clientName?: string };
    return record.clientId
      ? record.clientId === clientId
      : record.clientName
        ? record.clientName.trim().toLowerCase() === client.name.trim().toLowerCase()
        : !portalMode;
  });
  const periodTickets = validDateRange
    ? clientTickets.filter((ticket) => isDateInRange(ticket.created, selectedDateRange))
    : [];
  const totalSpend = periodOrders.reduce((sum, order) => sum + Number(order.amountNum || 0), 0);
  const dashboardServices = services;
  const activeServices = dashboardServices.filter((service) => service.status.toLowerCase() === "active" && overlapsDateRange(service.startDate, service.endDate, selectedDateRange));
  const pendingInvoices = periodInvoices.filter((invoice) => !["Paid", "Cancelled"].includes(invoice.status));
  const unpaidAmount = pendingInvoices.reduce((sum, invoice) => sum + Number(invoice.grandTotal || 0), 0);
  const statusCounts = (["Completed", "Processing", "Awaiting Payment", "Cancelled"] as const).map((status) => ({
    status,
    count: periodOrders.filter((order) => orderStatusGroup(order.status) === status).length,
  }));
  const totalStatusCount = Math.max(periodOrders.length, 1);
  const recentOrders = [...periodOrders].sort((a, b) => dateValue(b.date) - dateValue(a.date)).slice(0, 5);
  const topProducts = catalog.slice(0, 5).map((product) => ({
    productCode: product.productCode,
    name: product.name,
    category: product.category,
    price: product.price,
    availability: product.availability,
    quantity: 0,
  }));
  const startDate = client.contractStartDate || client.contract_start_date || "";
  const endDate = client.contractEndDate || client.contract_end_date || "";
  const initials = initialsFor(client);
  const currentPortalUser = portalUsers.find((portalUser) => portalUser.id === user?.id);
  const profileEmail = portalMode
    ? currentPortalUser?.email || user?.email || ""
    : client.email || "";
  const detailsPhone = currentPortalUser?.details?.phone;
  const profilePhone = portalMode
    ? currentPortalUser?.phone || (typeof detailsPhone === "string" ? detailsPhone : "")
    : client.phone || "";
  const profileMobile = client.mobile || "";
  const formatDate = (value?: string) => {
    if (!value) return "—";
    const parsed = new Date(value.includes("T") ? value : `${value}T00:00:00`);
    return Number.isNaN(parsed.getTime())
      ? value
      : parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  };

  const rawOpeningBalance = client.opening_balance ?? client.openingBalance;
  const openingBalanceDisplay =
    rawOpeningBalance !== undefined && rawOpeningBalance !== null && String(rawOpeningBalance).trim() !== ""
      ? formatMoney(Number(rawOpeningBalance) || 0, currency)
      : "—";

  const rawTdsRate = client.tds_rate ?? client.tdsRate;
  const tdsRateDisplay =
    rawTdsRate !== undefined && rawTdsRate !== null && String(rawTdsRate).trim() !== ""
      ? `${rawTdsRate}%`
      : "—";

  const stripDuplicateLine2 = (line1: string, line2: string) => {
    const trimmed1 = line1.trim();
    const trimmed2 = line2.trim();
    if (trimmed1 && trimmed2 && trimmed1.endsWith(`, ${trimmed2}`)) {
      return trimmed1.slice(0, trimmed1.length - `, ${trimmed2}`.length).trim();
    }
    return trimmed1;
  };

  const billingLine2 = String(client.billing_address_line2 || client.billingAddressLine2 || "").trim();
  const billingLine1 = stripDuplicateLine2(
    String(client.billing_address || client.billingAddress || ""),
    billingLine2,
  );
  const billingAttention = String(client.billing_attention || client.billingAttention || "").trim();
  const billingCity = String(client.billing_city || client.billingCity || "").trim();
  const billingState = String(client.billing_state || client.billingState || "").trim();
  const billingPincode = String(client.billing_pincode || client.billingPincode || "").trim();
  const billingCountry = String(client.billing_country || client.billingCountry || "").trim();
  const billingPhoneCode = String(client.billing_phone_country_code || client.billingPhoneCountryCode || "+91").trim();
  const billingPhoneRaw = String(client.billing_phone || client.billingPhone || "").trim();
  const billingPhoneDisplay = billingPhoneRaw ? `${billingPhoneCode} ${billingPhoneRaw}`.trim() : "";
  const billingFax = String(client.billing_fax_number || client.billingFaxNumber || "").trim();

  const sameAddress = Boolean(client.same_address);
  const shippingLine2Raw = String(client.shipping_address_line2 || client.shippingAddressLine2 || "").trim();
  const shippingLine2 = shippingLine2Raw || (sameAddress ? billingLine2 : "");
  const shippingLine1Raw = stripDuplicateLine2(
    String(client.shipping_address || client.shippingAddress || ""),
    shippingLine2,
  );
  const shippingLine1 = shippingLine1Raw || (sameAddress ? billingLine1 : "");
  const shippingAttention = String(client.shipping_attention || client.shippingAttention || "").trim() || (sameAddress ? billingAttention : "");
  const shippingCity = String(client.shipping_city || client.shippingCity || "").trim() || (sameAddress ? billingCity : "");
  const shippingState = String(client.shipping_state || client.shippingState || "").trim() || (sameAddress ? billingState : "");
  const shippingPincode = String(client.shipping_pincode || client.shippingPincode || "").trim() || (sameAddress ? billingPincode : "");
  const shippingCountry = String(client.shipping_country || client.shippingCountry || "").trim() || (sameAddress ? billingCountry : "");
  const shippingPhoneCode = String(client.shipping_phone_country_code || client.shippingPhoneCountryCode || "+91").trim();
  const shippingPhoneRaw = String(client.shipping_phone || client.shippingPhone || "").trim();
  const shippingPhoneDisplay = shippingPhoneRaw
    ? `${shippingPhoneCode} ${shippingPhoneRaw}`.trim()
    : (sameAddress ? billingPhoneDisplay : "");
  const shippingFax = String(client.shipping_fax_number || client.shippingFaxNumber || "").trim() || (sameAddress ? billingFax : "");
  const activeDocuments = documents.filter((doc) => !doc.archived);
  const visibleAdminTabs = ADMIN_TABS.filter(tab => {
    if (tab === "Overview") return true;
    const module = getPlatformModuleForPath(
      tab === "Contracts" ? `/clients/${clientId}/contracts` : `/clients/${tab.toLowerCase()}`,
    );
    return module
      ? hasRoutePermission(module.key, module.legacyKey, "view")
      : hasRoutePermission("clients", "clients", "view");
  });
  const goTo = (tab: string) => {
    if (portalMode) {
      const portalPaths: Record<string, string> = {
        Catalog: "/portal/catalog",
        Orders: "/portal/orders",
        Services: "/portal/services",
        Contracts: "/portal/contracts",
        Documents: "/portal/invoices",
        Users: "/portal/users",
      };
      const path = portalPaths[tab];
      if (path) navigate(path);
      return;
    }
    if (visibleAdminTabs.includes(tab) || tab === "Overview") setActiveTab(tab);
  };
  const openOverviewLink = (path: string, tab: string) => {
    if (portalMode) navigate(path);
    else goTo(tab);
  };

  const renderTab = () => {
    if (activeTab === "Roles") return <RolesPage key={`${clientId}-roles`} />;
    if (activeTab === "Users") return <UsersPage key={`${clientId}-users`} clientId={clientId} clientName={client.name} />;
    if (activeTab === "Orders") return <OrdersPage key={`${clientId}-orders`} clientId={clientId} clientName={client.name} dateRange={selectedDateRange} />;
    if (activeTab === "Services") return <ServicesPage key={`${clientId}-services`} clientId={clientId} dateRange={selectedDateRange} />;
    if (activeTab === "Contracts") {
      return (
        <ContractsPage
          key={`${clientId}-contracts`}
        />
      );
    }
    // ClientCatalogPage persists its own edits and emits clientCatalogUpdated.
    // Do not key it by refreshKey: the parent listens to that same event, and
    // remounting the catalog here would save on mount, emit again, and create
    // an update loop that prevents the row action menu from responding.
    if (activeTab === "Catalog") return <CatalogPage key={`${clientId}-catalog`} clientId={clientId} />;
    if (activeTab === "Activity") return <ActivityPage key={`${clientId}-activity`} clientId={clientId} />;
    // Configuration owns nested tabs and editable form state. Do not key it by
    // refreshKey: saving a pricing field can refresh the client catalog, which
    // updates refreshKey and would otherwise remount Configuration back on
    // its default General tab.
    if (activeTab === "Configuration") return <ConfigurationPage clientId={clientId} />;
    if (activeTab === "Documents") return <DocumentsPage key={`${clientId}-documents`} clientId={clientId} />;
    if (activeTab === "Inventory") return <ClientInventoryPage key={`${clientId}-inventory`} client={client} />;
    return null;
  };

  return (
    <div className={portalMode ? "min-h-screen bg-gradient-to-br from-slate-50 via-indigo-50/35 to-violet-50/30 text-slate-900" : "min-h-screen bg-[#fcfcfd] text-gray-900"}>
      <div className={portalMode ? "border-b border-indigo-100/80 bg-white/90 px-3 backdrop-blur-sm sm:px-5" : "border-b border-gray-200 bg-white px-3 sm:px-5"}>
        <div className={`flex ${activeTab === "Contracts" ? "w-full flex-wrap items-center gap-x-1" : "items-center gap-1 overflow-x-auto"}`}>
          {(portalMode ? ["Overview"] : visibleAdminTabs).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`relative whitespace-nowrap font-semibold transition-colors ${activeTab === tab ? (portalMode ? "text-indigo-700" : "text-blue-600") : "text-gray-600 hover:text-gray-900"} ${activeTab === "Contracts" ? "flex min-w-[84px] flex-1 items-center justify-center px-2 py-2.5 text-center text-[10px]" : "px-3 py-3 text-[11px]"}`}
            >
              {tab}
              {activeTab === tab && <span className={`absolute inset-x-1 bottom-0 h-0.5 rounded-t-full ${portalMode ? "bg-indigo-600" : "bg-blue-600"}`} />}
            </button>
          ))}
        </div>
      </div>

      {activeTab !== "Overview" ? (
        <div className="p-3 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-blue-600">{getClientDisplayCode(client)}</p>
              <h1 className="text-xl font-bold">{client.name}</h1>
            </div>
            <button type="button" onClick={() => setActiveTab("Overview")} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-800">
              <ArrowRight size={13} className="rotate-180" /> Overview
            </button>
          </div>
          <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">{renderTab()}</div>
        </div>
      ) : (
        <main className="mx-auto max-w-[1400px] px-3 py-4 sm:px-5 lg:px-7">
          <div className={portalMode ? "rounded-2xl bg-gradient-to-r from-slate-900 via-indigo-950 to-violet-950 p-5 text-white shadow-lg shadow-indigo-950/10 sm:p-6" : ""}>
            <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
              <div>
                <h1 className={`text-xl font-bold tracking-tight sm:text-2xl ${portalMode ? "text-white" : ""}`}>Welcome back, {portalMode ? user?.name || "there" : client.name}! <span aria-hidden="true">👋</span></h1>
                <p className={`mt-1 text-xs ${portalMode ? "text-indigo-200" : "text-gray-500"}`}>Here's what's happening with your account today.</p>
              </div>
            </header>

            <div className="mt-5 flex flex-wrap items-center gap-1.5">
              <span className={`mr-2 text-[10px] font-semibold ${portalMode ? "text-indigo-200" : "text-gray-500"}`}>Time Period</span>
              {PERIODS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => { setPeriod(item); setShowCustomPicker(false); }}
                  className={`rounded-lg border px-4 py-2 text-[10px] font-semibold transition ${
                    portalMode
                      ? period === item
                        ? "border-white/30 bg-white text-indigo-950 shadow-sm"
                        : "border-white/15 bg-white/10 text-indigo-100 hover:bg-white/20"
                      : period === item
                        ? "border-blue-200 bg-blue-50 text-blue-700"
                        : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  {item}
                </button>
              ))}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => { setPeriod("Custom"); setShowCustomPicker((visible) => !visible); }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[10px] font-semibold transition ${
                    portalMode
                      ? period === "Custom"
                        ? "border-white/30 bg-white text-indigo-950 shadow-sm"
                        : "border-white/15 bg-white/10 text-indigo-100 hover:bg-white/20"
                      : period === "Custom"
                        ? "border-blue-200 bg-blue-50 text-blue-700"
                        : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  Custom <CalendarDays size={12} />
                </button>
                {showCustomPicker && (
                  <div className="absolute left-0 top-10 z-30 w-72 rounded-xl border border-gray-200 bg-white p-3 text-gray-900 shadow-xl">
                    <p className="mb-2 text-[10px] font-semibold text-gray-700">Choose a date range</p>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[10px] text-gray-500">
                        Start date
                        <input
                          type="date"
                          value={customStartDate}
                          onChange={(event) => { setCustomStartDate(event.target.value); setPeriod("Custom"); }}
                          className="mt-1 w-full rounded-lg border border-gray-200 px-2 py-1.5 text-xs text-gray-700"
                        />
                      </label>
                      <label className="text-[10px] text-gray-500">
                        End date
                        <input
                          type="date"
                          value={customEndDate}
                          min={customStartDate || undefined}
                          onChange={(event) => { setCustomEndDate(event.target.value); setPeriod("Custom"); }}
                          className="mt-1 w-full rounded-lg border border-gray-200 px-2 py-1.5 text-xs text-gray-700"
                        />
                      </label>
                    </div>
                    {!validDateRange && <p className="mt-2 text-[10px] text-red-500">Choose a valid start and end date.</p>}
                    <button
                      type="button"
                      onClick={() => setShowCustomPicker(false)}
                      disabled={!validDateRange}
                      className="mt-3 w-full rounded-lg bg-blue-600 px-2 py-1.5 text-[10px] font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Apply Date Range
                    </button>
                  </div>
                )}
              </div>
              {period !== "Year" && (
                <button
                  type="button"
                  onClick={() => { setPeriod("Year"); setCustomStartDate(""); setCustomEndDate(""); setShowCustomPicker(false); }}
                  className={`ml-1 rounded-md p-2 transition ${portalMode ? "text-indigo-200 hover:bg-white/10 hover:text-white" : "text-gray-400 hover:bg-gray-100 hover:text-gray-700"}`}
                  title="Reset period"
                >
                  <RefreshCw size={13} />
                </button>
              )}
            </div>
            <p className={`mt-2 text-[10px] ${validDateRange ? (portalMode ? "text-indigo-200/90" : "text-gray-500") : "text-red-400"}`}>
              Data shown below: <span className={`font-semibold ${portalMode ? "text-white" : ""}`}>{formatDateRange(selectedDateRange)}</span>
            </p>
          </div>

          {visibleKpiCount > 0 && (
            <div className={`${portalMode ? "mt-4" : "mt-3"} grid gap-3 ${adaptiveGridCols(visibleKpiCount, 5)}`}>
              {canViewOverviewModule("Overview - Total Orders") && (
                <MetricCard portalMode={portalMode} label="Total Orders" value={periodOrders.length} change={`${periodOrders.length ? 100 : 0}%`} icon={<ShoppingCart size={18} className="text-violet-600" />} color="bg-violet-50" values={periodOrders.map((_, i) => i + 1)} onClick={() => openOverviewLink("/portal/orders", "Orders")} />
              )}
              {canViewOverviewModule("Overview - Total Spent") && (
                <MetricCard portalMode={portalMode} label="Total Spent" value={formatMoney(totalSpend, currency)} change={`${totalSpend ? 100 : 0}%`} icon={<CircleDollarSign size={19} className="text-emerald-600" />} color="bg-emerald-50" values={periodOrders.map((order) => order.amountNum)} positive={true} onClick={() => openOverviewLink("/portal/reports", "Orders")} />
              )}
              {canViewOverviewModule("Overview - Products") && (
                <MetricCard portalMode={portalMode} label="Products" value={catalog.length} change={`${catalog.length ? 100 : 0}%`} icon={<Package size={18} className="text-blue-600" />} color="bg-blue-50" values={catalog.map((_, i) => i + 1)} onClick={() => openOverviewLink("/portal/catalog", "Catalog")} />
              )}
              {canViewOverviewModule("Overview - Invoices") && (
                <MetricCard portalMode={portalMode} label="Invoices" value={periodInvoices.length} change={`${periodInvoices.length ? 100 : 0}%`} icon={<Receipt size={18} className="text-orange-600" />} color="bg-orange-50" values={periodInvoices.map((invoice) => invoice.grandTotal)} positive={false} onClick={() => openOverviewLink("/portal/invoices", "Documents")} />
              )}
              {canViewOverviewModule("Overview - Open Support Tickets") && (
                <MetricCard portalMode={portalMode} label="Open Support Tickets" value={periodTickets.filter((ticket) => !["resolved", "closed"].includes(ticket.status.toLowerCase())).length} change={`${periodTickets.length ? 100 : 0}%`} icon={<Headphones size={18} className="text-violet-600" />} color="bg-violet-50" values={periodTickets.map((_, i) => i + 1)} onClick={() => navigate(portalMode ? "/portal/support" : "/support/tickets")} />
              )}
            </div>
          )}

          {visibleSummaryRowCount > 0 && (
            <div className={`mt-3 grid gap-3 ${adaptiveGridCols(visibleSummaryRowCount, 3)}`}>
              {canViewOverviewModule("Company Information") && (
                <Panel portalMode={portalMode} title="Company Information" action={<span className="rounded bg-emerald-50 px-2 py-1 text-[9px] font-semibold capitalize text-emerald-600">{client.status || "Active"}</span>}>
                  <div className="flex items-start gap-3 pb-3 border-b border-gray-100">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-violet-50 text-sm font-semibold text-violet-700">{client.client_logo_url ? <img src={client.client_logo_url} alt="" className="h-full w-full rounded-full object-cover" /> : initials}</div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-gray-900">{client.company_name || client.name}</p>
                      <p className="mt-0.5 text-[10px] font-medium text-blue-600">Client ID: {getClientDisplayCode(client)}</p>
                    </div>
                  </div>
                  <div className="mt-2 divide-y divide-gray-50">
                    <DetailRow label="Category" value={client.category || "—"} />
                    <DetailRow label="Client Tier" value={client.client_tier || client.tier || "—"} />
                    <DetailRow label="Contact Person" value={client.contact_person || client.rep || "—"} />
                    <DetailRow
                      label="Email"
                      value={
                        profileEmail ? (
                          <a href={`mailto:${profileEmail}`} className="text-blue-600 hover:underline">
                            {profileEmail}
                          </a>
                        ) : "—"
                      }
                    />
                    <DetailRow
                      label="Phone"
                      value={
                        profilePhone ? (
                          <a href={`tel:${profilePhone}`} className="hover:text-blue-600">
                            {profilePhone}
                          </a>
                        ) : "—"
                      }
                    />
                    <DetailRow
                      label="Mobile"
                      value={
                        profileMobile ? (
                          <a href={`tel:${profileMobile}`} className="hover:text-blue-600">
                            {profileMobile}
                          </a>
                        ) : "—"
                      }
                    />
                    <DetailRow
                      label="Website"
                      value={
                        client.website ? (
                          <a
                            href={client.website.startsWith("http") ? client.website : `https://${client.website}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-600 hover:underline"
                          >
                            {client.website}
                          </a>
                        ) : "—"
                      }
                    />
                    <DetailRow label="Contract Start Date" value={formatDate(startDate)} />
                    <DetailRow label="Contract End Date" value={formatDate(endDate)} />
                  </div>
                  <div className={`${portalMode ? "mt-auto pt-3" : "mt-3"} flex gap-2`}>
                    <button type="button" onClick={() => goTo("Contracts")} className={portalMode ? "flex-1 rounded-xl bg-indigo-600 py-2.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-indigo-700" : "flex-1 rounded border border-violet-200 bg-violet-50 py-1.5 text-[10px] font-semibold text-violet-700 hover:bg-violet-100"}>
                      View Contracts
                    </button>
                    {!portalMode && (
                      <button type="button" onClick={() => navigate(`/clients/${client.id}/edit`)} className="flex-1 rounded border border-gray-200 bg-white py-1.5 text-[10px] font-semibold text-gray-700 hover:bg-gray-50">
                        Edit Client
                      </button>
                    )}
                  </div>
                </Panel>
              )}

              {canViewOverviewModule("Orders Overview") && (
                <Panel portalMode={portalMode} title="Orders Overview" action={<button type="button" onClick={() => goTo("Orders")} className={portalMode ? "rounded-full bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100" : "text-[10px] font-semibold text-violet-700 hover:underline"}>View All Orders</button>}>
                  {portalMode ? (
                    <OrdersDonutChart
                      statusCounts={statusCounts}
                      totalOrders={periodOrders.length}
                      totalStatusCount={totalStatusCount}
                      onSelect={() => goTo("Orders")}
                    />
                  ) : (
                    <div className="flex min-h-[138px] items-center gap-4">
                      <div className="relative flex h-32 w-32 shrink-0 items-center justify-center rounded-full" style={{ background: `conic-gradient(#10b981 0 ${((statusCounts[0].count / totalStatusCount) * 100)}%, #2563eb ${((statusCounts[0].count / totalStatusCount) * 100)}% ${((statusCounts[0].count + statusCounts[1].count) / totalStatusCount) * 100}%, #f59e0b ${((statusCounts[0].count + statusCounts[1].count) / totalStatusCount) * 100}% ${((statusCounts[0].count + statusCounts[1].count + statusCounts[2].count) / totalStatusCount) * 100}%, #7c3aed ${((statusCounts[0].count + statusCounts[1].count + statusCounts[2].count) / totalStatusCount) * 100}% 100%)` }}>
                        <div className="flex h-20 w-20 flex-col items-center justify-center rounded-full bg-white"><span className="text-xl font-bold">{periodOrders.length}</span><span className="text-[9px] text-gray-500">Total Orders</span></div>
                      </div>
                      <div className="min-w-0 flex-1 space-y-2 text-[10px]">
                        {statusCounts.map((item, index) => {
                          const colors = ["bg-emerald-500", "bg-blue-600", "bg-orange-500", "bg-violet-600"];
                          return <div key={item.status} className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-gray-600"><i className={`h-2 w-2 rounded-full ${colors[index]}`} />{item.status}</span><strong>{item.count} <span className="font-normal text-gray-400">({Math.round((item.count / totalStatusCount) * 100)}%)</span></strong></div>;
                        })}
                      </div>
                    </div>
                  )}
                </Panel>
              )}

              {canViewOverviewModule("Account Summary") && (
                <Panel portalMode={portalMode} title="Account Summary" action={<button type="button" onClick={() => goTo("Documents")} className={portalMode ? "rounded-full bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100" : "text-[10px] font-semibold text-violet-700 hover:underline"}>View All Invoices</button>}>
                  {portalMode ? (
                    <div className="flex flex-1 flex-col justify-between gap-2 text-[11px]">
                      <button type="button" onClick={() => goTo("Contracts")} className="flex w-full flex-1 items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-left transition hover:border-indigo-200 hover:bg-indigo-50/50">
                        <span className="flex items-center gap-2.5 font-medium text-slate-700"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-100/80 text-violet-600"><BriefcaseBusiness size={15} /></span>Contracts</span>
                        <strong className="text-sm font-bold text-slate-900">{contracts.length}</strong>
                      </button>
                      <button type="button" onClick={() => goTo("Services")} className="flex w-full flex-1 items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-left transition hover:border-indigo-200 hover:bg-indigo-50/50">
                        <span className="flex items-center gap-2.5 font-medium text-slate-700"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-100/80 text-indigo-600"><Wrench size={15} /></span>Active Services</span>
                        <strong className="text-sm font-bold text-slate-900">{activeServices.length}</strong>
                      </button>
                      <button type="button" onClick={() => goTo("Documents")} className="flex w-full flex-1 items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-left transition hover:border-indigo-200 hover:bg-indigo-50/50">
                        <span className="flex items-center gap-2.5 font-medium text-slate-700"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-100/80 text-blue-600"><FileText size={15} /></span>Uploaded Documents</span>
                        <strong className="text-sm font-bold text-slate-900">{documents.length}</strong>
                      </button>
                      <button type="button" onClick={() => goTo("Documents")} className="flex w-full flex-1 items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-left transition hover:border-indigo-200 hover:bg-indigo-50/50">
                        <span className="flex items-center gap-2.5 font-medium text-slate-700"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100/80 text-amber-600"><FileText size={15} /></span>Pending Invoices</span>
                        <strong className="text-sm font-bold text-slate-900">{pendingInvoices.length}</strong>
                      </button>
                      <button type="button" onClick={() => goTo("Documents")} className="flex w-full flex-1 items-center justify-between rounded-xl border border-red-100 bg-red-50/50 px-3.5 py-2.5 text-left transition hover:border-red-200 hover:bg-red-50">
                        <span className="flex items-center gap-2.5 font-medium text-slate-700"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-100 text-red-600"><CircleDollarSign size={15} /></span>Unpaid Amount</span>
                        <strong className="text-sm font-bold text-red-600">{formatMoney(unpaidAmount, currency)}</strong>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5 text-[10px]">
                      <button type="button" onClick={() => goTo("Contracts")} className="flex w-full items-center justify-between border-b border-gray-100 pb-2 text-left hover:text-blue-600"><span className="flex items-center gap-2"><BriefcaseBusiness size={14} className="text-violet-600" />Contracts</span><strong>{contracts.length}</strong></button>
                      <button type="button" onClick={() => goTo("Services")} className="flex w-full items-center justify-between border-b border-gray-100 pb-2 text-left hover:text-blue-600"><span className="flex items-center gap-2"><Wrench size={14} className="text-violet-600" />Active Services</span><strong>{activeServices.length}</strong></button>
                      <button type="button" onClick={() => goTo("Documents")} className="flex w-full items-center justify-between border-b border-gray-100 pb-2 text-left hover:text-blue-600"><span className="flex items-center gap-2"><FileText size={14} className="text-blue-500" />Uploaded Documents</span><strong>{documents.length}</strong></button>
                      <button type="button" onClick={() => goTo("Documents")} className="flex w-full items-center justify-between border-b border-gray-100 pb-2 text-left hover:text-blue-600"><span className="flex items-center gap-2"><FileText size={14} className="text-orange-500" />Pending Invoices</span><strong>{pendingInvoices.length}</strong></button>
                      <button type="button" onClick={() => goTo("Documents")} className="flex w-full items-center justify-between text-left hover:text-blue-600"><span className="flex items-center gap-2"><CircleDollarSign size={14} className="text-red-500" />Unpaid Amount</span><strong className="text-red-500">{formatMoney(unpaidAmount, currency)}</strong></button>
                    </div>
                  )}
                </Panel>
              )}
            </div>
          )}

          {visibleDetailsRowCount > 0 && (
            <div className={`mt-3 grid gap-3 ${adaptiveGridCols(visibleDetailsRowCount, 4)}`}>
              {canViewOverviewModule("Business & Tax Details") && (
                <Panel portalMode={portalMode} title="Business & Tax Details">
                  <div className="divide-y divide-gray-50">
                    <DetailRow label="GST Treatment" value={client.gst_treatment || "—"} />
                    <DetailRow label="GSTIN" value={client.gstin || "—"} />
                    <DetailRow label="PAN Number" value={client.pan_number || "—"} />
                    <DetailRow label="ID / Reference No." value={client.id_reference_number || "—"} />
                    <DetailRow label="Source of Supply" value={client.source_of_supply || "—"} />
                    <DetailRow label="Currency" value={client.currency || "INR"} />
                    <DetailRow label="Opening Balance" value={openingBalanceDisplay} />
                  </div>
                </Panel>
              )}

              {canViewOverviewModule("Financial & Bank Details") && (
                <Panel portalMode={portalMode} title="Financial & Bank Details">
                  <div className="divide-y divide-gray-50">
                    <DetailRow label="Payment Terms" value={client.payment_terms || client.paymentTerms || "—"} />
                    <DetailRow label="TDS Rate" value={tdsRateDisplay} />
                    <DetailRow label="Bank Name" value={client.bank_name || client.bankName || "—"} />
                    <DetailRow label="Account Number" value={client.account_number || client.accountNumber || "—"} />
                    <DetailRow label="IFSC Code" value={client.ifsc_code || client.ifscCode || "—"} />
                    <DetailRow label="Branch" value={client.branch || "—"} />
                  </div>
                </Panel>
              )}

              {canViewOverviewModule("Billing Address") && (
                <Panel portalMode={portalMode} title="Billing Address">
                  <div className="divide-y divide-gray-50">
                    <DetailRow label="Attention" value={billingAttention || "—"} />
                    <DetailRow label="Address Line 1" value={billingLine1 || "—"} />
                    <DetailRow label="Address Line 2" value={billingLine2 || "—"} />
                    <DetailRow label="City" value={billingCity || "—"} />
                    <DetailRow label="State" value={billingState || "—"} />
                    <DetailRow label="Pin Code" value={billingPincode || "—"} />
                    <DetailRow label="Country / Region" value={billingCountry || "—"} />
                    <DetailRow label="Phone" value={billingPhoneDisplay || "—"} />
                    <DetailRow label="Fax Number" value={billingFax || "—"} />
                  </div>
                </Panel>
              )}

              {canViewOverviewModule("Shipping Address") && (
                <Panel
                  portalMode={portalMode}
                  title="Shipping Address"
                  action={
                    sameAddress ? (
                      <span className="rounded bg-blue-50 px-2 py-0.5 text-[9px] font-semibold text-blue-600">
                        Same as Billing
                      </span>
                    ) : undefined
                  }
                >
                  <div className="divide-y divide-gray-50">
                    <DetailRow label="Attention" value={shippingAttention || "—"} />
                    <DetailRow label="Address Line 1" value={shippingLine1 || "—"} />
                    <DetailRow label="Address Line 2" value={shippingLine2 || "—"} />
                    <DetailRow label="City" value={shippingCity || "—"} />
                    <DetailRow label="State" value={shippingState || "—"} />
                    <DetailRow label="Pin Code" value={shippingPincode || "—"} />
                    <DetailRow label="Country / Region" value={shippingCountry || "—"} />
                    <DetailRow label="Phone" value={shippingPhoneDisplay || "—"} />
                    <DetailRow label="Fax Number" value={shippingFax || "—"} />
                  </div>
                </Panel>
              )}
            </div>
          )}

          {canViewOverviewModule("Documents") && (
            <div className="mt-3">
              <Panel
                portalMode={portalMode}
                title={`Documents (${activeDocuments.length})`}
                action={<button type="button" onClick={() => goTo("Documents")} className={portalMode ? "rounded-full bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100" : "text-[10px] font-semibold text-violet-700 hover:underline"}>{portalMode ? "View Invoices" : "Manage Documents"}</button>}
              >
                <StoredDocumentList
                  documents={activeDocuments.map((doc) => ({
                    id: doc.id,
                    label: doc.label || doc.name,
                    name: doc.fileName || doc.name,
                    size: doc.size,
                    fileData: doc.fileData,
                  }))}
                  emptyMessage="No documents have been uploaded for this client."
                  onMissingFile={() => toast.error("The file for this document is not available to download.")}
                />
              </Panel>
            </div>
          )}

          {visibleTablesRowCount > 0 && (
            <div className={`mt-3 grid gap-3 ${adaptiveGridCols(visibleTablesRowCount, 2)}`}>
              {canViewOverviewModule("Top Products") && (
                <Panel portalMode={portalMode} title="Top Products" action={<button type="button" onClick={() => goTo("Catalog")} className={portalMode ? "rounded-full bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100" : "text-[10px] font-semibold text-violet-700 hover:underline"}>View All Products</button>} className="overflow-hidden">
                  {topProducts.length === 0 ? <EmptyState message="No products have been assigned to this client yet." /> : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[460px] text-left text-[10px]">
                        <thead className="border-b border-gray-100 text-[9px] text-gray-500"><tr><th className="pb-2 font-semibold">Product</th><th className="pb-2 font-semibold">Category</th><th className="pb-2 font-semibold">Price</th><th className="pb-2 text-right font-semibold">Stock</th></tr></thead>
                        <tbody>{topProducts.map((product) => <tr key={product.productCode} onClick={() => goTo("Catalog")} className={`cursor-pointer border-b border-gray-50 last:border-0 ${portalMode ? "hover:bg-indigo-50/40" : "hover:bg-gray-50"}`}><td className="py-2 font-semibold text-gray-800">{product.name}</td><td className="py-2 text-gray-500">{product.category || "—"}</td><td className="py-2 font-semibold text-gray-800">{product.price || "—"}</td><td className="py-2 text-right font-semibold text-emerald-600">{product.availability || "—"}</td></tr>)}</tbody>
                      </table>
                    </div>
                  )}
                </Panel>
              )}

              {canViewOverviewModule("Recent Orders") && (
                <Panel portalMode={portalMode} title="Recent Orders" action={<button type="button" onClick={() => goTo("Orders")} className={portalMode ? "rounded-full bg-indigo-50 px-2.5 py-1 text-[10px] font-semibold text-indigo-700 transition hover:bg-indigo-100" : "text-[10px] font-semibold text-violet-700 hover:underline"}>View All Orders</button>} className="overflow-hidden">
                  {recentOrders.length === 0 ? <EmptyState message="No orders found for this client in the selected period." /> : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[470px] text-left text-[10px]">
                        <thead className="border-b border-gray-100 text-[9px] text-gray-500"><tr><th className="pb-2 font-semibold">Order ID</th><th className="pb-2 font-semibold">Date</th><th className="pb-2 font-semibold">Status</th><th className="pb-2 text-right font-semibold">Total</th><th /></tr></thead>
                        <tbody>{recentOrders.map((order) => <tr key={order.id} onClick={() => portalMode ? navigate(`/portal/orders/${encodeURIComponent(order.id)}`) : goTo("Orders")} className={`cursor-pointer border-b border-gray-50 last:border-0 ${portalMode ? "hover:bg-indigo-50/40" : "hover:bg-gray-50"}`}><td className="py-2 font-semibold text-gray-800">{order.id}</td><td className="py-2 text-gray-500">{formatDate(order.date)}</td><td className="py-2"><span className={`rounded px-1.5 py-1 text-[9px] font-semibold ${orderStatusGroup(order.status) === "Completed" ? "bg-emerald-50 text-emerald-600" : orderStatusGroup(order.status) === "Cancelled" ? "bg-red-50 text-red-500" : "bg-blue-50 text-blue-600"}`}>{order.status}</span></td><td className="py-2 text-right font-semibold">{order.amount || formatMoney(order.amountNum, currency)}</td><td className="py-2 text-right text-gray-400"><ChevronRight size={13} className="inline" /></td></tr>)}</tbody>
                      </table>
                    </div>
                  )}
                </Panel>
              )}
            </div>
          )}

          {canViewOverviewModule("Quick Links") && (
            <div className="mt-3">
              <h2 className="mb-2 text-xs font-bold text-gray-900">Quick Links</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <button type="button" onClick={() => openOverviewLink("/portal/catalog", "Catalog")} className={portalMode ? "flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3.5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md" : "flex items-center gap-3 rounded-xl border border-gray-200 bg-white p-3 text-left hover:border-blue-200 hover:shadow-sm"}><span className={`flex h-9 w-9 items-center justify-center ${portalMode ? "rounded-xl" : "rounded-full"} bg-violet-50 text-violet-600`}><ShoppingCart size={17} /></span><span className="flex-1"><strong className="block text-[11px]">Shop Products</strong><small className="block text-[9px] text-gray-500">Browse and purchase products easily.</small></span><ChevronRight size={14} className="text-gray-400" /></button>
                <button type="button" onClick={() => openOverviewLink("/portal/services", "Services")} className={portalMode ? "flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3.5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md" : "flex items-center gap-3 rounded-xl border border-gray-200 bg-white p-3 text-left hover:border-blue-200 hover:shadow-sm"}><span className={`flex h-9 w-9 items-center justify-center ${portalMode ? "rounded-xl" : "rounded-full"} bg-blue-50 text-blue-600`}><Package size={17} /></span><span className="flex-1"><strong className="block text-[11px]">Quick Services</strong><small className="block text-[9px] text-gray-500">Explore and order services.</small></span><ChevronRight size={14} className="text-gray-400" /></button>
                <button type="button" onClick={() => navigate(portalMode ? "/portal/support" : "/support/create")} className={portalMode ? "flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3.5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md" : "flex items-center gap-3 rounded-xl border border-gray-200 bg-white p-3 text-left hover:border-blue-200 hover:shadow-sm"}><span className={`flex h-9 w-9 items-center justify-center ${portalMode ? "rounded-xl" : "rounded-full"} bg-violet-50 text-violet-600`}><TicketCheck size={17} /></span><span className="flex-1"><strong className="block text-[11px]">Request Support</strong><small className="block text-[9px] text-gray-500">Raise a ticket and get assistance.</small></span><ChevronRight size={14} className="text-gray-400" /></button>
                <button type="button" onClick={() => openOverviewLink("/portal/reports", "Documents")} className={portalMode ? "flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3.5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md" : "flex items-center gap-3 rounded-xl border border-gray-200 bg-white p-3 text-left hover:border-blue-200 hover:shadow-sm"}><span className={`flex h-9 w-9 items-center justify-center ${portalMode ? "rounded-xl" : "rounded-full"} bg-emerald-50 text-emerald-600`}><FileText size={17} /></span><span className="flex-1"><strong className="block text-[11px]">Download Report</strong><small className="block text-[9px] text-gray-500">Review documents and invoices.</small></span><ChevronRight size={14} className="text-gray-400" /></button>
              </div>
            </div>
          )}
        </main>
      )}
    </div>
  );
}