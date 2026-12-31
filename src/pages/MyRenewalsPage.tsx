import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  CalendarDays,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Grid2X2,
  MoreVertical,
  Plus,
  Search,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Repeat2,
  X,
  Pencil,
  Check,
  Trash2,
  List,
  FileText,
  Activity,
  StickyNote,
  Receipt,
  ShieldCheck,
  Info,
  Bell,
  Mail,
  Eye,
  Archive,
  RotateCcw,
} from "lucide-react";
import { getClients, hydrateClientsFromSupabase, isClientsHydrated, isSharedClient, type StoredClient } from "@/lib/clientStore";
import { getCatalogProducts, isCatalogHydrated, normalizeCatalogProductName, type CatalogProduct } from "@/lib/catalogStore";
import { hydrateMasterCatalogueFromSupabase } from "@/lib/masterCatalogueApi";
import { useMyOrders, type MyOrder } from "@/contexts/MyOrdersContext";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { getUsers, NIDO_USERS_EVENT, type NidoUser } from "@/lib/nidoUsersStore";
import { getPortalUsers, type PortalUser } from "@/lib/portalUserStore";
import { getInvoices, type StoredInvoice } from "@/lib/invoiceStore";
import { downloadInvoicePdf } from "@/lib/invoicePdf";
import { getAllPOs } from "@/lib/purchaseOrderStore";
import { hasAuthenticatedSupabaseSession } from "@/lib/financeApi";
import { isValidUuid, runBackgroundSupabaseSync } from "@/lib/stage6bModulesApi";
import { isDigitalDocumentProduct } from "@/lib/productDocumentRules";
import {
  addDaysToIsoDate,
  addTenureToIsoDate,
  extractTenureFromConfiguration,
  fetchClientRenewalsFromSupabase,
  processRenewalRemindersInSupabase,
  tenureDurationYears,
  upsertClientRenewalInSupabase,
} from "@/lib/stage6hOperationalApi";

type RenewalStatus = "Draft" | "Activated" | "Overdue" | "Upcoming" | "Due Soon" | "Renewed";
type AutoRenew = "Enabled" | "Disabled";

interface Renewal {
  id: string;
  supabaseId?: string;
  product: string;
  brand: "microsoft" | "adobe" | "vmware" | "fortinet" | "other";
  client: string;
  clientId?: string;
  licenseType: string;
  seats: string;
  dueDate: string;
  dueIn: string;
  amount: string;
  renewalStatus: RenewalStatus;
  autoRenew: AutoRenew;
  orderId?: string;
  subOrderId?: string;
  orderDate?: string;
  deliveryDate?: string;
  currentExpiryDate?: string;
  renewalStartDate?: string;
  renewalTerm?: string;
  quantity?: string;
  unitPrice?: string;
  contractNo?: string;
  purchaseOrderNo?: string;
  createdAt?: string;
  createdBy?: string;
  reminders?: string[];
  notifyTo?: string[];
  notificationMessage?: string;
  notes?: string;
  archived?: boolean;
  archivedAt?: string;
  assignedToName?: string;
  assignedToEmail?: string;
}

interface RenewalNote {
  id: string;
  author: string;
  date: string;
  text: string;
  visibility: "Internal Note" | "External Note";
}

type RenewalFormValues = Pick<
  Renewal,
  "product" | "brand" | "client" | "licenseType" | "seats" | "dueDate" | "amount" | "autoRenew"
>;

type RenewalWizardValues = {
  client: string;
  order: string;
  subOrders: string[];
  product: string;
  productImage: string;
  brand: Renewal["brand"];
  licenseType: string;
  orderDate: string;
  deliveryDate: string;
  currentExpiryDate: string;
  renewalStartDate: string;
  renewalTerm: string;
  quantity: string;
  unitPrice: string;
  contractNo: string;
  purchaseOrderNo: string;
  autoRenew: boolean;
  reminders: string[];
  notifyTo: string[];
  notificationMessage: string;
  notes: string;
};

type RenewalWizardProduct = {
  name: string;
  image: string;
  productType: string;
  brand: Renewal["brand"];
  licenseType: string;
  quantity: string;
  unitPrice: string;
  currentExpiryDate: string;
  renewalStartDate: string;
  renewalTerm: string;
  contractNo: string;
  purchaseOrderNo: string;
  notes: string;
  reminders: string[];
  notifyTo: string[];
  notificationMessage: string;
};

type RenewalWizardSubOrder = {
  id: string;
  products: RenewalWizardProduct[];
  orderDate: string;
  deliveryDate: string;
};

type RenewalWizardSelectedProduct = {
  subOrderId: string;
  product: RenewalWizardProduct;
};

type RenewalWizardOrder = {
  id: string;
  clientId?: string;
  client: string;
  orderDate: string;
  deliveryDate: string;
  products: RenewalWizardProduct[];
  subOrders: RenewalWizardSubOrder[];
};

type RenewalNotificationRecipient = {
  email: string;
  label: string;
};

const TABS = [
  "Overview",
  "Calendar View",
  "Upcoming Renewals",
  "Renewal History",
  "Expiring Soon",
] as const;

const LEGACY_SAMPLE_RENEWAL_SIGNATURES = new Set([
  "REN-000041|Microsoft 365 Business Standard|Nido Tech CorpEssentials",
  "REN-000042|Adobe Acrobat Pro|Cloud Systems India",
  "REN-000043|VMware vSphere Standard|InfoTech Pvt. Ltd.",
  "REN-000044|FortiGate 100F (UTM Firewall)|Apex Tech Solutions",
  "REN-000045|Microsoft Windows Server 2022 Std|Nido Tech CorpEssentials",
  "REN-000039|Microsoft 365 Business Basic|Cloud Systems India",
  "REN-000040|Adobe Creative Cloud|Apex Tech Solutions",
]);

const STATUS_STYLES: Record<RenewalStatus, string> = {
  Draft: "bg-slate-100 text-slate-700",
  Activated: "bg-emerald-50 text-emerald-700",
  Overdue: "bg-rose-50 text-rose-600",
  Upcoming: "bg-blue-50 text-blue-600",
  "Due Soon": "bg-amber-50 text-amber-700",
  Renewed: "bg-emerald-50 text-emerald-700",
};

function BrandMark({ brand, image }: { brand: Renewal["brand"]; image?: string }) {
  if (image) {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-gray-100 bg-white">
        <img src={image} alt="" className="h-full w-full object-contain p-1" />
      </div>
    );
  }

  if (brand === "adobe") {
    return (
      <div className="flex h-5 w-5 items-center justify-center text-[#e21b2d]">
        <span className="text-[21px] font-bold leading-none">A</span>
      </div>
    );
  }

  if (brand === "fortinet") {
    return (
      <div className="grid h-5 w-5 grid-cols-2 grid-rows-2 gap-px overflow-hidden">
        <span className="bg-[#e1261c]" />
        <span className="bg-[#b6ce39]" />
        <span className="bg-[#e1261c]" />
        <span className="bg-[#b6ce39]" />
      </div>
    );
  }

  if (brand === "vmware") {
    return (
      <div className="grid h-5 w-5 grid-cols-2 grid-rows-2 gap-px overflow-hidden">
        <span className="bg-[#f25022]" />
        <span className="bg-[#7fba00]" />
        <span className="bg-[#00a4ef]" />
        <span className="bg-[#ffb900]" />
      </div>
    );
  }

  return (
    <div className="grid h-5 w-5 grid-cols-2 grid-rows-2 gap-px overflow-hidden">
      <span className="bg-[#f25022]" />
      <span className="bg-[#7fba00]" />
      <span className="bg-[#00a4ef]" />
      <span className="bg-[#ffb900]" />
    </div>
  );
}

function SelectField({
  label,
  value,
  options,
  onChange,
  wide = false,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
  wide?: boolean;
}) {
  return (
    <label className={`min-w-0 ${wide ? "sm:col-span-1" : ""}`}>
      <span className="mb-1 block text-[9px] font-semibold text-gray-600">{label}</span>
      <span className="relative block">
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 w-full appearance-none rounded-lg border border-gray-200 bg-white px-2.5 pr-7 text-[11px] text-gray-700 outline-none transition-colors hover:border-gray-300 focus:border-blue-400 focus:ring-1 focus:ring-blue-100"
        >
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
      </span>
    </label>
  );
}

function exportRenewals(rows: Renewal[]) {
  const headings = [
    "Renewal ID",
    "Product / License",
    "Client",
    "License Type",
    "Due Date",
    "Amount",
    "Renewal Status",
  ];
  const values = rows.map((row) => [
    row.id,
    row.product,
    row.client,
    `${row.licenseType} ${row.seats}`,
    row.dueDate,
    row.amount,
    row.renewalStatus,
  ]);
  const csv = [headings, ...values]
    .map((line) => line.map((value) => `"${value.replaceAll('"', '""')}"`).join(","))
    .join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "renewals.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function inputDateFromDisplayDate(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

function displayDateFromInputDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
}

function getDueDays(row: Renewal): number {
  const iso = formatSourceDate(row.dueDate);
  if (iso) {
    const dueMs = new Date(`${iso}T00:00:00`).getTime();
    const now = new Date();
    const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return Math.ceil((dueMs - todayMs) / (24 * 60 * 60 * 1000));
  }
  const match = row.dueIn.match(/(\d+)\s*days?/i);
  if (match) return row.dueIn.toLowerCase().includes("overdue") ? -Number(match[1]) : Number(match[1]);
  const dueDate = new Date(row.dueDate);
  return Number.isNaN(dueDate.getTime())
    ? Number.POSITIVE_INFINITY
    : Math.ceil((dueDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

function formatRenewalDueIn(row: Renewal): string {
  const dueDays = getDueDays(row);
  if (!Number.isFinite(dueDays)) return row.dueIn || "—";
  if (dueDays < 0) return `Overdue by ${Math.abs(dueDays)} day${Math.abs(dueDays) === 1 ? "" : "s"}`;
  if (dueDays === 0) return "Due today";
  return `Due in ${dueDays} day${dueDays === 1 ? "" : "s"}`;
}

function getRenewalStatus(dueDate: string, reminders?: Array<string | number>): RenewalStatus {
  const dueIso = formatSourceDate(dueDate) || dueDate;
  const dueDays = Math.ceil((new Date(`${dueIso}T00:00:00`).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
  if (!Number.isFinite(dueDays)) return "Activated";
  if (dueDays < 0) return "Overdue";
  const reminderDays = (reminders || [])
    .map(v => Number.parseInt(String(v), 10))
    .filter(n => Number.isFinite(n) && n >= 0);
  const threshold = reminderDays.length > 0 ? Math.max(...reminderDays) : 10;
  if (dueDays <= threshold) return "Due Soon";
  return "Activated";
}

function resolveLiveRenewalStatus(status: string, dueDate: string, reminders?: Array<string | number>): RenewalStatus {
  if (status === "Draft") return "Draft";
  if (status === "Renewed") return "Renewed";
  return getRenewalStatus(dueDate, reminders);
}

const RENEWALS_STORAGE_KEY = "nidoRenewals";
const RENEWAL_HISTORY_STORAGE_KEY = "nidoRenewalHistory";
const ARCHIVED_RENEWALS_STORAGE_KEY = "nidoArchivedRenewals";

function readStoredRenewals(key: string): Renewal[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = window.localStorage.getItem(key);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    const liveRenewals = parsed
      .filter((renewal: Renewal) =>
        !LEGACY_SAMPLE_RENEWAL_SIGNATURES.has(`${renewal.id}|${renewal.product}|${renewal.client}`),
      )
      .map((renewal: Renewal) => ({
        ...renewal,
        id: formatRenewalCode(renewal.id),
      }));
    if (liveRenewals.length !== parsed.length) {
      window.localStorage.setItem(key, JSON.stringify(liveRenewals));
    }
    return liveRenewals;
  } catch {
    return [];
  }
}

function formatRenewalCode(rawId: string): string {
  const match = String(rawId || "").trim().match(/^REN-(\d+)$/i);
  if (!match) return rawId;
  const num = Number.parseInt(match[1], 10);
  if (!Number.isFinite(num) || num <= 0) return rawId;
  return `REN-${String(num).padStart(5, "0")}`;
}

function parseRenewalNumericId(rawId: string): number {
  const match = String(rawId || "").trim().match(/^REN-(\d+)$/i);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) ? num : Number.MAX_SAFE_INTEGER;
}

function nextRenewalId(records: Renewal[]): string {
  const highestId = records.reduce((highest, record) => {
    const match = String(record.id || "").trim().match(/^REN-(\d+)$/i);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  return `REN-${String(highestId + 1).padStart(5, "0")}`;
}

function RenewalFormModal({
  initial,
  onClose,
  onSave,
}: {
  initial?: Renewal;
  onClose: () => void;
  onSave: (values: RenewalFormValues) => void;
}) {
  const [form, setForm] = useState<RenewalFormValues>(() => ({
    product: initial?.product ?? "",
    brand: initial?.brand ?? "microsoft",
    client: initial?.client ?? "",
    licenseType: initial?.licenseType ?? "Subscription (License)",
    seats: initial?.seats ?? "1 User",
    dueDate: initial ? inputDateFromDisplayDate(initial.dueDate) : "",
    amount: initial?.amount ?? "",
    autoRenew: initial?.autoRenew ?? "Enabled",
  }));

  const update = <K extends keyof RenewalFormValues>(key: K, value: RenewalFormValues[K]) => {
    setForm(current => ({ ...current, [key]: value }));
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSave(form);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4">
      <form onSubmit={submit} className="w-full max-w-xl rounded-xl bg-white p-5 shadow-2xl">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-base font-semibold text-gray-900">{initial ? "Edit Renewal" : "New Renewal"}</h2>
            <p className="mt-0.5 text-xs text-gray-500">Keep license and subscription renewal details up to date.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2">
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">Product / License</span>
            <input required value={form.product} onChange={event => update("product", event.target.value)} className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100" />
          </label>
          <label>
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">Client</span>
            <input required value={form.client} onChange={event => update("client", event.target.value)} className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100" />
          </label>
          <label>
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">Brand</span>
            <select value={form.brand} onChange={event => update("brand", event.target.value as Renewal["brand"])} className="h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100">
              <option value="microsoft">Microsoft</option>
              <option value="adobe">Adobe</option>
              <option value="vmware">VMware</option>
              <option value="fortinet">Fortinet</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">License Type</span>
            <select value={form.licenseType} onChange={event => update("licenseType", event.target.value)} className="h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100">
              <option>Subscription (License)</option>
              <option>Perpetual + SA (License)</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">Seats / Quantity</span>
            <input required value={form.seats} onChange={event => update("seats", event.target.value)} className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100" />
          </label>
          <label>
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">Due Date</span>
            <input required type="date" value={form.dueDate} onChange={event => update("dueDate", event.target.value)} className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100" />
          </label>
          <label>
            <span className="mb-1 block text-[10px] font-semibold text-gray-600">Amount</span>
            <input required value={form.amount} onChange={event => update("amount", event.target.value)} placeholder="₹0.00" className="h-9 w-full rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-100" />
          </label>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-9 rounded-lg border border-gray-200 px-3 text-xs font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
          <button type="submit" className="h-9 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700">Save Renewal</button>
        </div>
      </form>
    </div>
  );
}

function createEmptyRenewalWizardValues(): RenewalWizardValues {
  return {
  client: "",
  order: "",
  subOrders: [],
  product: "",
  productImage: "",
  brand: "other",
  licenseType: "",
  orderDate: "",
  deliveryDate: "",
  currentExpiryDate: "",
  renewalStartDate: "",
  renewalTerm: "",
  quantity: "",
  unitPrice: "",
  contractNo: "",
  purchaseOrderNo: "",
  autoRenew: false,
  reminders: [],
  notifyTo: [],
  notificationMessage: "",
  notes: "",
  };
}

function normalizeRenewalBrand(value: string | undefined): Renewal["brand"] {
  const normalized = String(value || "").toLowerCase();
  if (normalized.includes("microsoft")) return "microsoft";
  if (normalized.includes("adobe")) return "adobe";
  if (normalized.includes("vmware")) return "vmware";
  if (normalized.includes("fortinet")) return "fortinet";
  return "other";
}

function formatSourceDate(value: string | undefined): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString().slice(0, 10);
}

function addDaysToWizardDate(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return "";
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return "";
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function sourceValue(source: unknown, keys: string[]): string {
  if (!source || typeof source !== "object") return "";
  const record = source as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }
  return "";
}

function sourceArray(source: unknown, keys: string[]): string[] {
  const value = source && typeof source === "object"
    ? (source as Record<string, unknown>)[keys.find(key => (source as Record<string, unknown>)[key] !== undefined) || ""]
    : undefined;
  if (Array.isArray(value)) return value.map(String).map(item => item.trim()).filter(Boolean);
  if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean);
  return [];
}

function getSavedSubOrderState(orderId: string): Record<string, Record<string, unknown>> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(`nido_subitems_${orderId}`) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function isDeliveredOrderItem(
  order: MyOrder,
  item: NonNullable<MyOrder["cartItems"]>[number],
  subOrderId: string,
  savedSubOrderState: Record<string, Record<string, unknown>>,
): boolean {
  const itemSource = item as unknown as Record<string, unknown>;
  const savedState = savedSubOrderState[subOrderId];
  const liveItemStatus = String(itemSource.itemStatus || itemSource.status || "").trim().toLowerCase();
  const localItemStatus = String(savedState?.itemStatus || savedState?.status || "").trim().toLowerCase();
  const storedStatus = liveItemStatus || localItemStatus;

  // Per-sub-order state is authoritative for partially delivered/provisioned orders and
  // for an item that was changed after the master order was created.
  const isFulfilledStatus = (s: string) =>
    s === "delivered" || s === "provisioned" || s === "activated & completed";
  if (storedStatus) return isFulfilledStatus(storedStatus);
  return isFulfilledStatus(String(order.status || "").trim().toLowerCase());
}

function isRenewableOrderItem(
  item: NonNullable<MyOrder["cartItems"]>[number],
  catalogProduct?: CatalogProduct,
): boolean {
  return isDigitalDocumentProduct({
    ...item,
    productType: item.productType || catalogProduct?.productType,
    physicalType: item.physicalType || catalogProduct?.physicalType,
    category: item.category || catalogProduct?.category,
  });
}

function resolveOrderItemUnitPriceInclusive(item: any, fallbackCatalogPrice?: number): number {
  const inclusive = Number(item?.checkoutUnitPriceInclusive);
  if (Number.isFinite(inclusive) && inclusive > 0) return inclusive;
  const gstRate = Number.isFinite(Number(item?.checkoutGstRate))
    ? Number(item.checkoutGstRate)
    : Number.isFinite(Number(item?.gstSnapshot))
      ? Number(item.gstSnapshot)
      : 18;
  const excl = Number(item?.checkoutUnitPriceExclGst ?? item?.clientSellingPriceExclGst);
  if (Number.isFinite(excl) && excl > 0) {
    return excl * (1 + gstRate / 100);
  }
  const priceNum = Number(item?.priceNum ?? item?.unitPrice ?? fallbackCatalogPrice ?? 0);
  return Number.isFinite(priceNum) && priceNum > 0 ? priceNum : 0;
}

function createRenewalWizardProduct(
  item: NonNullable<MyOrder["cartItems"]>[number],
  order: MyOrder,
  catalogProduct?: CatalogProduct,
): RenewalWizardProduct {
  const itemSource = item as unknown as Record<string, unknown>;
  const orderSource = order as unknown as Record<string, unknown>;
  const valueFromItemOrOrder = (keys: string[]) =>
    sourceValue(itemSource, keys) || sourceValue(orderSource, keys);
  const reminders = sourceArray(itemSource, ["reminders", "renewalReminders"])
    .concat(sourceArray(orderSource, ["reminders", "renewalReminders"]));
  const notifyTo = sourceArray(itemSource, ["notifyTo", "renewalNotifyTo"])
    .concat(sourceArray(orderSource, ["notifyTo", "renewalNotifyTo"]));

  const resolvedRenewalTerm = extractTenureFromConfiguration(
    itemSource.configuration as Record<string, unknown> | undefined,
    valueFromItemOrOrder(["renewalTerm", "licenseTerm", "subscriptionTerm", "term"]),
  ) || "1 Year";
  const subStateForDate = order.id && item.subOrderId ? getSavedSubOrderState(order.id)[item.subOrderId] : undefined;
  const activatedBaseIso =
    formatSourceDate(valueFromItemOrOrder(["deliveredAt", "provisionedAt", "deliveryDate"])) ||
    formatSourceDate(subStateForDate?.updatedOn) ||
    formatSourceDate(order.orderDate);
  const savedExpiryIso = formatSourceDate(valueFromItemOrOrder(["currentExpiryDate", "expiryDate", "licenseExpiryDate", "expiresOn"]));
  const computedExpiryIso = savedExpiryIso || (activatedBaseIso ? addTenureToIsoDate(activatedBaseIso, resolvedRenewalTerm) : "");
  const savedStartIso = formatSourceDate(valueFromItemOrOrder(["renewalStartDate", "licenseStartDate", "subscriptionStartDate"]));
  const computedStartIso = savedStartIso || (computedExpiryIso ? addDaysToIsoDate(computedExpiryIso, 1) : "");

  return {
    name: item.name,
    image: item.image || catalogProduct?.images?.[0] || "",
    productType: item.productType || catalogProduct?.productType || "",
    brand: normalizeRenewalBrand(sourceValue(itemSource, ["brand"]) || catalogProduct?.brand),
    licenseType: item.productType || catalogProduct?.productType || "",
    quantity: String(item.quantity || ""),
    unitPrice: String(resolveOrderItemUnitPriceInclusive(item, catalogProduct?.price) || ""),
    currentExpiryDate: computedExpiryIso,
    renewalStartDate: computedStartIso,
    renewalTerm: resolvedRenewalTerm,
    contractNo: valueFromItemOrOrder(["contractNo", "contractNumber"]),
    purchaseOrderNo: order.poNumber || valueFromItemOrOrder(["purchaseOrderNo", "purchaseOrderNumber"]),
    notes: valueFromItemOrOrder(["notes", "renewalNotes"]),
    reminders: [...new Set(reminders)],
    notifyTo: [...new Set(notifyTo)],
    notificationMessage: valueFromItemOrOrder(["notificationMessage", "renewalNotificationMessage"]),
  };
}

function createRenewalWizardOrders(orders: MyOrder[], products: CatalogProduct[]): RenewalWizardOrder[] {
  return orders.map(order => {
    const orderDate = formatSourceDate(order.orderDate);
    const orderDeliveryDate = formatSourceDate(sourceValue(order, ["deliveryDate", "deliveredAt", "provisionedAt"])) || orderDate;
    const savedSubOrderState = getSavedSubOrderState(order.id);
    const grouped = new Map<string, RenewalWizardProduct[]>();

    (order.cartItems || []).forEach((item, index) => {
      const itemSource = item as unknown as Record<string, unknown>;
      const productCode = String(itemSource.productCode || itemSource.skuCode || itemSource.masterProductCode || "").trim().toLowerCase();
      const catalogProduct = products.find(product =>
        productCode && [product.masterProductCode, product.skuCode]
          .some(code => String(code || "").trim().toLowerCase() === productCode)
      ) || products.find(product =>
        normalizeCatalogProductName(product.productName) === normalizeCatalogProductName(item.name)
      );
      const subOrderId = item.subOrderId || `SO-${order.id}-${String(index + 1).padStart(3, "0")}`;
      if (!isDeliveredOrderItem(order, item, subOrderId, savedSubOrderState)) return;
      if (!isRenewableOrderItem(item, catalogProduct)) return;
      const product = createRenewalWizardProduct(item, order, catalogProduct);
      grouped.set(subOrderId, [...(grouped.get(subOrderId) || []), product]);
    });

    const subOrders: RenewalWizardSubOrder[] = Array.from(grouped.entries()).map(([id, subOrderProducts]) => ({
      id,
      products: subOrderProducts,
      orderDate,
      deliveryDate: orderDeliveryDate,
    }));

    return {
      id: order.id,
      clientId: order.clientId,
      client: order.client,
      orderDate,
      deliveryDate: orderDeliveryDate,
      products: subOrders.flatMap(subOrder => subOrder.products),
      subOrders,
    };
  }).filter(order => order.subOrders.length > 0);
}

function createInitialRenewalWizardValues(): RenewalWizardValues {
  return createEmptyRenewalWizardValues();
}

function commonProductValue(
  products: RenewalWizardProduct[],
  readValue: (product: RenewalWizardProduct) => string,
): string {
  const values = [...new Set(products.map(readValue).filter(Boolean))];
  return values.length === 1 ? values[0] : "";
}

function renewalProductQuantity(
  product: RenewalWizardProduct,
  values: RenewalWizardValues,
  selectedProductCount: number,
): string {
  return selectedProductCount === 1 && values.quantity
    ? values.quantity
    : product.quantity || values.quantity;
}

function renewalProductUnitPrice(
  product: RenewalWizardProduct,
  values: RenewalWizardValues,
  selectedProductCount: number,
): string {
  return selectedProductCount === 1 && values.unitPrice
    ? values.unitPrice
    : product.unitPrice || values.unitPrice;
}

function wizardDateLabel(value: string): string {
  if (!value) return "—";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, (month || 1) - 1, day || 1);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return "";
  const date = new Date(year, month - 1, day + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function wizardNextExpiryDate(startDate: string, term: string): string {
  if (!startDate || !String(term || "").trim()) return "";
  return addTenureToIsoDate(startDate, term);
}

function renewalTermYears(term: string): number {
  return tenureDurationYears(term);
}

function WizardCard({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-xl border border-gray-200 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-5 ${className}`}>
      <h2 className="mb-4 text-sm font-bold text-gray-900">{title}</h2>
      {children}
    </section>
  );
}

function WizardField({
  label,
  required = false,
  children,
  className = "",
}: {
  label: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1.5 block text-xs font-medium text-gray-600">
        {label} {required && <span className="text-rose-600">*</span>}
      </span>
      {children}
    </label>
  );
}

function WizardInput({
  value,
  onChange,
  placeholder,
  type = "text",
  readOnly = false,
  min,
}: {
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  type?: string;
  readOnly?: boolean;
  min?: string;
}) {
  return (
    <input
      type={type}
      value={value}
      min={min}
      readOnly={readOnly}
      onChange={event => onChange?.(event.target.value)}
      placeholder={placeholder}
      className="h-10 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 outline-none transition-colors placeholder:text-gray-400 focus:border-blue-400 focus:ring-2 focus:ring-blue-100 read-only:bg-gray-50"
    />
  );
}

function WizardSelect({
  value,
  onChange,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <span className="relative block">
      <select
        value={value}
        onChange={event => onChange(event.target.value)}
        className="h-10 w-full appearance-none rounded-lg border border-gray-200 bg-white px-3 pr-9 text-sm text-gray-800 outline-none transition-colors focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
    </span>
  );
}

function SubOrderMultiSelect({
  options,
  selectedIds,
  onChange,
}: {
  options: RenewalWizardSubOrder[];
  selectedIds: string[];
  onChange: (selectedIds: string[]) => void;
}) {
  const toggle = (subOrderId: string) => {
    onChange(selectedIds.includes(subOrderId)
      ? selectedIds.filter(id => id !== subOrderId)
      : [...selectedIds, subOrderId]);
  };

  if (!options.length) {
    return (
      <button type="button" disabled className="h-10 w-full rounded-lg border border-gray-200 bg-gray-50 px-3 text-left text-sm text-gray-400">
        Select an order first
      </button>
    );
  }

  return (
    <details className="group relative">
      <summary className="flex h-10 cursor-pointer list-none items-center justify-between rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-800 outline-none hover:border-gray-300 focus-visible:ring-2 focus-visible:ring-blue-100">
        <span>{selectedIds.length ? `${selectedIds.length} sub-order${selectedIds.length === 1 ? "" : "s"} selected` : "Select sub-orders"}</span>
        <ChevronDown className="h-4 w-4 text-gray-400 transition-transform group-open:rotate-180" />
      </summary>
      <div role="group" aria-label="Available digital sub-orders" className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-gray-200 bg-white p-1.5 shadow-lg">
        {options.map(subOrder => (
          <label key={subOrder.id} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-2 hover:bg-blue-50">
            <input
              type="checkbox"
              checked={selectedIds.includes(subOrder.id)}
              onChange={() => toggle(subOrder.id)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-gray-800">{subOrder.id}</span>
              <span className="block truncate text-xs text-gray-500">{subOrder.products.map(product => product.name).join(", ")}</span>
            </span>
          </label>
        ))}
      </div>
    </details>
  );
}

function RenewalWizardStepper({ step }: { step: 1 | 2 | 3 | 4 }) {
  const steps = ["Select Order & Product", "Renewal Details", "Notifications", "Review & Create"];
  return (
    <div className="mb-5 grid grid-cols-4 gap-2">
      {steps.map((label, index) => {
        const number = index + 1;
        const complete = number < step;
        const active = number === step;
        return (
          <div key={label} className="flex min-w-0 items-center gap-2">
            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
              complete || active ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-500"
            }`}>
              {complete ? <Check className="h-4 w-4" /> : number}
            </span>
            <span className={`hidden truncate text-xs sm:block ${active ? "font-semibold text-blue-700" : "text-gray-500"}`}>{label}</span>
            {number < 4 && <span className={`hidden h-px flex-1 sm:block ${complete ? "bg-blue-300" : "bg-gray-200"}`} />}
          </div>
        );
      })}
    </div>
  );
}

function RenewalProductSummary({
  values,
  nextExpiryDate,
  selectedProducts,
  showOrderDetails = true,
}: {
  values: RenewalWizardValues;
  nextExpiryDate: string;
  selectedProducts: RenewalWizardSelectedProduct[];
  showOrderDetails?: boolean;
}) {
  const commonTerm = values.renewalTerm || commonProductValue(
    selectedProducts.map(item => item.product),
    product => product.renewalTerm,
  );
  const estimatedAmount = selectedProducts.reduce((total, item) => {
    const quantity = Number(renewalProductQuantity(item.product, values, selectedProducts.length)) || 0;
    const unitPrice = Number(renewalProductUnitPrice(item.product, values, selectedProducts.length)) || 0;
    const term = values.renewalTerm || item.product.renewalTerm;
    return total + quantity * unitPrice * renewalTermYears(term);
  }, 0);
  return (
    <aside className="min-w-0 w-full rounded-xl border border-gray-200 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] sm:p-5">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-bold text-gray-900">Selected Digital Products</h2>
        <span className="rounded-full bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">{selectedProducts.length}</span>
      </div>
      {selectedProducts.length ? (
        <div className="max-h-72 divide-y divide-gray-100 overflow-y-auto border-b border-gray-100">
          {selectedProducts.map(({ subOrderId, product }) => (
            <div key={`${subOrderId}-${product.name}`} className="flex min-w-0 items-start gap-2 py-3">
              <BrandMark brand={product.brand} image={product.image} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-gray-900">{product.name}</p>
                <p className="text-xs text-gray-500">{subOrderId} · {product.licenseType || "Digital Product"}</p>
                <p className="mt-1 text-xs text-gray-600">{product.quantity || "—"} units · {product.unitPrice ? formatCurrencyAmount(product.unitPrice) : "—"} each</p>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="border-b border-gray-100 pb-4 text-xs text-gray-500">Select digital sub-orders to load their products.</p>
      )}
      {showOrderDetails && (
        <div className="space-y-3 border-b border-gray-100 py-4 text-xs">
          <div className="flex justify-between gap-4"><span className="text-gray-500">Client</span><span className="text-right font-medium text-gray-800">{values.client}</span></div>
          <div className="flex justify-between gap-4"><span className="text-gray-500">Order ID</span><span className="font-medium text-gray-800">{values.order}</span></div>
          <div className="flex justify-between gap-4"><span className="text-gray-500">Order Date</span><span className="font-medium text-gray-800">{wizardDateLabel(values.orderDate)}</span></div>
          <div className="flex justify-between gap-4"><span className="text-gray-500">Delivery Date</span><span className="font-medium text-gray-800">{wizardDateLabel(values.deliveryDate)}</span></div>
          <div className="flex justify-between gap-4"><span className="text-gray-500">Sub-orders</span><span className="text-right font-medium text-gray-800">{values.subOrders.length || "—"}</span></div>
          {selectedProducts.length === 1 && <div className="flex justify-between gap-4"><span className="text-gray-500">Current Expiry</span><span className="font-medium text-gray-800">{wizardDateLabel(selectedProducts[0].product.currentExpiryDate || values.currentExpiryDate)}</span></div>}
        </div>
      )}
      <div className="space-y-3 border-b border-gray-100 py-4 text-xs">
        <div className="flex justify-between gap-4"><span className="text-gray-500">Renewal Term</span><span className="font-medium text-gray-800">{commonTerm || "Set for each selected product"}</span></div>
        <div className="flex justify-between gap-4"><span className="text-gray-500">Quantity / Users</span><span className="font-medium text-gray-800">Loaded per product</span></div>
        <div className="flex justify-between gap-4"><span className="text-gray-500">Unit Price</span><span className="font-semibold text-gray-800">Loaded per product</span></div>
        {nextExpiryDate && <div className="flex justify-between gap-4"><span className="text-gray-500">Next Expiry Date</span><span className="font-medium text-gray-800">{wizardDateLabel(nextExpiryDate)}</span></div>}
      </div>
      <div className="pt-4">
        <p className="text-xs font-medium text-gray-600">Estimated Total Renewal Amount</p>
        <p className="mt-1 text-2xl font-bold text-blue-600">{selectedProducts.length ? formatCurrencyAmount(String(estimatedAmount)) : "—"}</p>
        <p className="text-xs text-gray-500">(Inclusive of applicable taxes)</p>
      </div>
      <div className="mt-5 rounded-lg bg-blue-50 p-3 text-xs text-blue-900">
        <div className="flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" /><div><p className="font-semibold">Reminder Settings</p><p className="mt-1 text-blue-800">Reminder preferences are saved with this renewal. Automatic messages are not sent from this screen.</p></div></div>
      </div>
    </aside>
  );
}

function NewRenewalWizard({
  onCancel,
  onCreate,
  onSaveEdit,
  editingRenewal,
  onView,
  initialValues,
  clients,
  orders,
  internalUsers,
  portalUsers,
  onStepViewChange,
  forceFormView,
}: {
  onCancel: () => void;
  onCreate: (values: RenewalWizardValues, selectedProducts: RenewalWizardSelectedProduct[]) => Renewal[];
  onSaveEdit?: (editing: Renewal, values: RenewalWizardValues, selectedProducts: RenewalWizardSelectedProduct[]) => void;
  editingRenewal?: Renewal;
  onView: (renewal: Renewal) => void;
  initialValues: RenewalWizardValues;
  clients: StoredClient[];
  orders: RenewalWizardOrder[];
  internalUsers: NidoUser[];
  portalUsers: PortalUser[];
  onStepViewChange?: (view: "new" | "success") => void;
  forceFormView?: boolean;
}) {
  const draftStorageKey = `nido_renewal_form_draft_${editingRenewal?.id || "new"}`;
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [values, setValues] = useState<RenewalWizardValues>(() => {
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(draftStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<RenewalWizardValues>;
          if (parsed && typeof parsed === "object") {
            return { ...initialValues, ...parsed };
          }
        }
      } catch {
        // Fallback to initialValues
      }
    }
    return initialValues;
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(draftStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RenewalWizardValues>;
        if (parsed && typeof parsed === "object") {
          setValues({ ...initialValues, ...parsed });
          return;
        }
      }
    } catch {
      // Fallback to initialValues
    }
    setValues(initialValues);
    // Only re-initialize when switching between New vs a different Edit renewal ID
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorageKey]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(draftStorageKey, JSON.stringify(values));
    } catch {
      // Ignore storage quota errors
    }
  }, [draftStorageKey, values]);
  const [createdRenewals, setCreatedRenewals] = useState<Renewal[]>([]);
  const [extraEmailInput, setExtraEmailInput] = useState("");
  const selectedClientRecord = clients.find(client => client.name === values.client);
  const selectedOrder = orders.find(order => order.id === values.order);
  const notificationRecipients = useMemo(() => {
    const recipients: RenewalNotificationRecipient[] = [];
    const addRecipient = (emailValue: string | undefined, name: string) => {
      const email = String(emailValue || "").trim();
      if (!email.includes("@")) return;
      recipients.push({ email, label: `${name || email} · ${email}` });
    };

    if (selectedClientRecord) {
      addRecipient(
        selectedClientRecord.email,
        selectedClientRecord.contactName || `${selectedClientRecord.name} (Client Admin)`,
      );
      addRecipient(
        selectedClientRecord.contactEmail,
        selectedClientRecord.contactName || `${selectedClientRecord.name} Contact`,
      );
      addRecipient(
        selectedClientRecord.billingEmail,
        `${selectedClientRecord.name} Billing`,
      );
      portalUsers
        .filter(pu =>
          pu.clientId === selectedClientRecord.id &&
          String(pu.status || "").toLowerCase() === "active",
        )
        .forEach(pu => addRecipient(pu.email, pu.name));
    }

    if (selectedOrder) {
      addRecipient(
        selectedOrder.requesterEmail,
        selectedOrder.requester ? `${selectedOrder.requester} (Order Creator)` : "Order Creator",
      );
      if (!selectedOrder.requesterEmail && (selectedOrder.requesterId || selectedOrder.requester)) {
        const matchedCreator =
          internalUsers.find(
            u =>
              String(u.status || "").toLowerCase() === "active" &&
              ((selectedOrder.requesterId && u.id === selectedOrder.requesterId) ||
                (selectedOrder.requester &&
                  u.name.trim().toLowerCase() === selectedOrder.requester.trim().toLowerCase())),
          ) ||
          portalUsers.find(
            pu =>
              String(pu.status || "").toLowerCase() === "active" &&
              ((selectedOrder.requesterId && pu.id === selectedOrder.requesterId) ||
                (selectedOrder.requester &&
                  pu.name.trim().toLowerCase() === selectedOrder.requester.trim().toLowerCase())),
          );
        if (matchedCreator) {
          addRecipient(matchedCreator.email, `${matchedCreator.name} (Order Creator)`);
        }
      }
    }

    // Include any manually added extra email addresses already in values.notifyTo
    values.notifyTo.forEach(extra => {
      const trimmed = String(extra || "").trim();
      if (trimmed.includes("@")) {
        addRecipient(trimmed, "Extra Recipient");
      }
    });

    const uniqueRecipients = new Map<string, RenewalNotificationRecipient>();
    recipients.forEach(recipient => {
      const key = recipient.email.toLowerCase();
      if (!uniqueRecipients.has(key)) uniqueRecipients.set(key, recipient);
    });
    return Array.from(uniqueRecipients.values());
  }, [internalUsers, portalUsers, selectedClientRecord, selectedOrder, values.notifyTo]);
  const selectedSubOrders = selectedOrder?.subOrders.filter(subOrder => values.subOrders.includes(subOrder.id)) || [];
  const selectedRenewalItems = selectedSubOrders.flatMap(subOrder =>
    subOrder.products.map(product => ({ subOrderId: subOrder.id, product })),
  );
  const selectedProducts = selectedRenewalItems.map(item => item.product);
  const commonSourceStartDate = commonProductValue(selectedProducts, product => product.renewalStartDate);
  const commonSourceTerm = commonProductValue(selectedProducts, product => product.renewalTerm);
  const nextExpiryDate = wizardNextExpiryDate(
    values.renewalStartDate || commonSourceStartDate,
    values.renewalTerm || commonSourceTerm,
  );
  const clientOrders = orders.filter(order => {
    const selectedClient = clients.find(client => client.name === values.client);
    if (!selectedClient) return false;
    if (selectedClient.id && order.clientId) return order.clientId === selectedClient.id;
    return order.client === selectedClient.name;
  });
  const hasLiveProduct = Boolean(
    selectedOrder &&
    values.subOrders.length > 0 &&
    selectedSubOrders.length === values.subOrders.length &&
    selectedRenewalItems.length > 0,
  );
  const hasCompleteProductData = selectedRenewalItems.length > 0 && selectedRenewalItems.every(({ product }) =>
    Boolean(
      (values.renewalStartDate || product.renewalStartDate) &&
      (values.renewalTerm || product.renewalTerm) &&
      renewalProductQuantity(product, values, selectedRenewalItems.length) &&
      renewalProductUnitPrice(product, values, selectedRenewalItems.length),
    ),
  );
  const hasLiveRecipients = values.notifyTo.length > 0 && values.notifyTo.every(email =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim()),
  );

  const handleAddExtraEmail = () => {
    const cleaned = extraEmailInput.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      toast.error("Please enter a valid email address.");
      return;
    }
    const alreadySelected = values.notifyTo.some(e => e.toLowerCase() === cleaned.toLowerCase());
    if (!alreadySelected) {
      update("notifyTo", [...values.notifyTo, cleaned]);
    }
    setExtraEmailInput("");
  };
  const estimatedAmount = selectedRenewalItems.reduce((total, { product }) => {
    const quantity = Number(renewalProductQuantity(product, values, selectedRenewalItems.length)) || 0;
    const unitPrice = Number(renewalProductUnitPrice(product, values, selectedRenewalItems.length)) || 0;
    const term = values.renewalTerm || product.renewalTerm;
    return total + quantity * unitPrice * renewalTermYears(term);
  }, 0);
  const canContinue = step === 1
    ? Boolean(
        hasLiveProduct &&
        values.client &&
        values.order &&
        values.subOrders.length,
      )
    : step === 2
      ? Boolean(hasLiveProduct && hasCompleteProductData)
      : step === 3
        ? Boolean(
            hasLiveProduct &&
            hasCompleteProductData &&
            values.reminders.length > 0 &&
            values.reminders.every(reminder => reminder.trim()) &&
            hasLiveRecipients,
          )
        : false;
  const canCreate = Boolean(
    hasLiveProduct &&
    hasCompleteProductData &&
    values.client &&
    values.order &&
    values.subOrders.length &&
    values.reminders.length > 0 &&
    values.reminders.every(reminder => reminder.trim()) &&
    hasLiveRecipients,
  );

  const update = <K extends keyof RenewalWizardValues>(key: K, value: RenewalWizardValues[K]) => {
    setValues(current => ({ ...current, [key]: value }));
  };

  const provisionedBaseDate = values.deliveryDate || values.orderDate;
  const minExpiryDate = provisionedBaseDate ? addDaysToIsoDate(provisionedBaseDate, 1) : "";
  const activeExpiryDate = values.currentExpiryDate || commonProductValue(selectedRenewalItems.map(item => item.product), product => product.currentExpiryDate);
  const minRenewalStartDate = activeExpiryDate ? addDaysToIsoDate(activeExpiryDate, 1) : "";

  const handleCurrentExpiryChange = (rawValue: string) => {
    const resolvedExpiry = minExpiryDate && rawValue && rawValue < minExpiryDate ? minExpiryDate : rawValue;
    setValues(current => {
      const nextMinStart = resolvedExpiry ? addDaysToIsoDate(resolvedExpiry, 1) : "";
      const nextStart = nextMinStart && (!current.renewalStartDate || current.renewalStartDate <= resolvedExpiry)
        ? nextMinStart
        : current.renewalStartDate;
      return { ...current, currentExpiryDate: resolvedExpiry, renewalStartDate: nextStart };
    });
  };

  const handleRenewalStartChange = (rawValue: string) => {
    const resolvedStart = minRenewalStartDate && rawValue && rawValue < minRenewalStartDate ? minRenewalStartDate : rawValue;
    update("renewalStartDate", resolvedStart);
  };

  const selectOrder = (orderId: string) => {
    const order = orders.find(item => item.id === orderId);
    const baseDate = order?.deliveryDate || order?.orderDate || "";
    const defaultExpiry = baseDate ? addDaysToIsoDate(baseDate, 1) : "";
    const defaultStart = defaultExpiry ? addDaysToIsoDate(defaultExpiry, 1) : "";
    setValues(current => ({
      ...createEmptyRenewalWizardValues(),
      order: orderId,
      client: order?.client || current.client,
      orderDate: order?.orderDate || "",
      deliveryDate: order?.deliveryDate || "",
      currentExpiryDate: defaultExpiry,
      renewalStartDate: defaultStart,
    }));
  };

  const selectSubOrders = (subOrderIds: string[]) => {
    const selectedIds = [...new Set(subOrderIds)];
    const selectedSubOrders = selectedOrder?.subOrders.filter(subOrder => selectedIds.includes(subOrder.id)) || [];
    const selectedProducts = selectedSubOrders.flatMap(subOrder => subOrder.products);
    const firstProduct = selectedProducts[0];
    const isSingleProduct = selectedProducts.length === 1;
    const sourceReminders = commonProductValue(selectedProducts, product => JSON.stringify(product.reminders));
    let sourceReminderValues: string[] = [];
    try {
      sourceReminderValues = sourceReminders ? JSON.parse(sourceReminders) : [];
    } catch {
      sourceReminderValues = [];
    }

    setValues(current => {
      const baseDate = selectedOrder?.deliveryDate || selectedOrder?.orderDate || current.deliveryDate || current.orderDate || "";
      const minExpiry = baseDate ? addDaysToIsoDate(baseDate, 1) : "";
      const candidateExpiry = (isSingleProduct ? firstProduct?.currentExpiryDate || "" : "") || current.currentExpiryDate || minExpiry;
      const resolvedExpiry = minExpiry && (!candidateExpiry || (baseDate && candidateExpiry <= baseDate))
        ? minExpiry
        : candidateExpiry;
      const minStart = resolvedExpiry ? addDaysToIsoDate(resolvedExpiry, 1) : "";
      const candidateStart = commonProductValue(selectedProducts, product => product.renewalStartDate)
        || (selectedIds.length ? current.renewalStartDate : "");
      const resolvedStart = minStart && (!candidateStart || (resolvedExpiry && candidateStart <= resolvedExpiry))
        ? minStart
        : candidateStart;

      return {
        ...current,
        subOrders: selectedIds,
        product: [...new Set(selectedProducts.map(product => product.name))].join(", "),
        productImage: firstProduct?.image || "",
        brand: firstProduct?.brand || "other",
        licenseType: [...new Set(selectedProducts.map(product => product.licenseType).filter(Boolean))].join(", "),
        currentExpiryDate: resolvedExpiry,
        renewalStartDate: resolvedStart,
        renewalTerm: commonProductValue(selectedProducts, product => product.renewalTerm)
          || (selectedIds.length ? current.renewalTerm : ""),
        quantity: isSingleProduct ? firstProduct?.quantity || "" : "",
        unitPrice: isSingleProduct ? firstProduct?.unitPrice || "" : "",
        contractNo: isSingleProduct
          ? firstProduct?.contractNo || ""
          : commonProductValue(selectedProducts, product => product.contractNo),
        purchaseOrderNo: isSingleProduct
          ? firstProduct?.purchaseOrderNo || ""
          : commonProductValue(selectedProducts, product => product.purchaseOrderNo),
        reminders: current.reminders.length
          ? current.reminders
          : sourceReminderValues,
        notes: isSingleProduct ? firstProduct?.notes || current.notes : current.notes,
      };
    });
  };

  const selectClient = (clientName: string) => {
    setValues(current => ({
      ...createEmptyRenewalWizardValues(),
      client: clientName,
    }));
  };

  const toggleNotifyTo = (name: string) => {
    update("notifyTo", values.notifyTo.includes(name)
      ? values.notifyTo.filter(item => item !== name)
      : [...values.notifyTo, name]);
  };

  const addReminder = () => update("reminders", [...(values.reminders.length ? values.reminders : [""]), ""]);
  const updateReminder = (index: number, value: string) => {
    const base = values.reminders.length ? values.reminders : [""];
    update("reminders", base.map((item, itemIndex) => itemIndex === index ? value : item));
  };

  const goNext = () => setStep(current => Math.min(4, current + 1) as 1 | 2 | 3 | 4);
  const goBack = () => setStep(current => Math.max(1, current - 1) as 1 | 2 | 3 | 4);
  const clearDraftStorage = () => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(draftStorageKey);
    } catch {
      // Ignore storage errors
    }
  };
  const handleCancelForm = () => {
    clearDraftStorage();
    onCancel();
  };
  const create = () => {
    if (!canCreate) return;
    clearDraftStorage();
    if (editingRenewal && onSaveEdit) {
      onSaveEdit(editingRenewal, values, selectedRenewalItems);
      return;
    }
    const created = onCreate(values, selectedRenewalItems);
    if (created.length > 0) {
      toast.success(`Renewal ${created.map(r => r.id).join(", ")} created successfully.`);
    }
    onCancel();
  };

  useEffect(() => {
    if (forceFormView && createdRenewals.length > 0) {
      setCreatedRenewals([]);
    }
  }, [forceFormView, createdRenewals.length]);

  if (createdRenewals.length) {
    const firstCreatedRenewal = createdRenewals[0];
    return (
      <div className="renewals-page min-h-screen w-full max-w-full min-w-0 bg-[#fbfcfe] px-3 pb-10 pt-5 text-gray-900 sm:px-7 sm:pt-7">
        <RenewalTypography />
        <div className="mx-auto max-w-[1280px]">
          <section className="rounded-xl border border-emerald-100 bg-emerald-50 p-5 sm:p-7">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-center gap-4"><div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg"><Check className="h-9 w-9" /></div><div><h1 className="text-2xl font-bold text-gray-900">{createdRenewals.length === 1 ? "Renewal Created Successfully!" : `${createdRenewals.length} Renewals Created Successfully!`}</h1><p className="mt-1 text-sm text-gray-600">Renewals were saved for the selected digital order items.</p></div></div>
              <div className="rounded-lg bg-emerald-100 px-5 py-3"><p className="text-xs text-gray-600">Renewal IDs</p><p className="text-2xl font-bold text-gray-900">{firstCreatedRenewal.id}{createdRenewals.length > 1 ? ` +${createdRenewals.length - 1}` : ""}</p><p className="text-xs text-gray-600">Created on {wizardDateLabel(firstCreatedRenewal.createdAt?.slice(0, 10) || "")}</p></div>
              <div className="flex flex-col gap-2 sm:min-w-[190px]"><button type="button" onClick={() => onView(firstCreatedRenewal)} className="h-10 rounded-lg bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700">View Renewal</button><button type="button" onClick={() => { setCreatedRenewals([]); setStep(1); setValues(initialValues); }} className="h-10 rounded-lg border border-gray-300 bg-white px-5 text-sm font-semibold text-blue-700 hover:bg-blue-50">Create Another Renewal</button></div>
            </div>
          </section>
          <WizardCard title="Renewal Summary" className="mt-4">
            <div className="grid gap-5 md:grid-cols-4">
              <div className="flex items-start gap-3 md:col-span-2"><BrandMark brand={selectedRenewalItems[0]?.product.brand} image={selectedRenewalItems[0]?.product.image} /><div><p className="font-semibold text-gray-900">{createdRenewals.length} digital product renewal{createdRenewals.length === 1 ? "" : "s"}</p><p className="mt-1 text-xs text-gray-500">{values.subOrders.join(", ")}</p></div></div>
              <div className="space-y-2 text-sm"><p><span className="text-gray-500">Status</span> <span className={`ml-4 rounded-full px-2 py-1 ${STATUS_STYLES[firstCreatedRenewal.renewalStatus]}`}>{firstCreatedRenewal.renewalStatus}</span></p><p><span className="text-gray-500">Next Expiry Date</span> <strong className="ml-3">{wizardDateLabel(firstCreatedRenewal.dueDate)}</strong></p><p><span className="text-gray-500">Renewal Term</span> <strong className="ml-8">{firstCreatedRenewal.renewalTerm || "—"}</strong></p></div>
              <div className="space-y-2 text-sm"><p><span className="text-gray-500">Client</span> <strong className="float-right">{values.client}</strong></p><p><span className="text-gray-500">Order ID</span> <strong className="float-right">{values.order}</strong></p><p><span className="text-gray-500">Contract No.</span> <strong className="float-right">{firstCreatedRenewal.contractNo || "—"}</strong></p></div>
            </div>
          </WizardCard>
          <WizardCard title="Created Renewals" className="mt-4">
            <div className="divide-y divide-gray-100">
              {createdRenewals.map(renewal => (
                <div key={renewal.id} className="grid gap-1 py-3 text-sm sm:grid-cols-[1fr_1fr_auto] sm:items-center">
                  <div><p className="font-semibold text-gray-900">{renewal.product}</p><p className="text-xs text-gray-500">{renewal.subOrderId} · {renewal.id}</p></div>
                  <p className="text-gray-600">{renewal.quantity || renewal.seats || "—"} units · {renewal.amount || "—"}</p>
                  <span className={`w-fit rounded-full px-2 py-1 text-xs ${STATUS_STYLES[renewal.renewalStatus]}`}>{renewal.renewalStatus}</span>
                </div>
              ))}
            </div>
          </WizardCard>
          <div className="mt-4 grid min-w-0 gap-y-4 gap-x-1.5 xl:grid-cols-[minmax(0,2fr)_minmax(0,300px)]">
              <WizardCard title="Reminder Schedule">
                <div className="overflow-hidden rounded-lg border border-gray-200"><table className="w-full text-sm"><thead className="bg-gray-50 text-left text-xs uppercase text-gray-500"><tr><th className="px-3 py-2">Renewal / #</th><th className="px-3 py-2">Reminder Date</th><th className="px-3 py-2">Days Before Expiry</th><th className="px-3 py-2">Notify To</th><th className="px-3 py-2">Status</th></tr></thead><tbody>{createdRenewals.flatMap(renewal => values.reminders.map((days, index) => { const date = renewal.dueDate ? new Date(renewal.dueDate) : undefined; if (date && days) date.setDate(date.getDate() - Number(days)); const isConfigured = Boolean(date && days && !Number.isNaN(date.getTime())); return <tr key={`${renewal.id}-${days}-${index}`} className="border-t border-gray-100"><td className="px-3 py-3">{renewal.id} · {index + 1}</td><td className="px-3 py-3">{isConfigured ? date?.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—"}</td><td className="px-3 py-3">{days ? `${days} days` : "—"}</td><td className="px-3 py-3">{values.notifyTo.join(", ") || "—"}</td><td className="px-3 py-3"><span className={`rounded-full px-2 py-1 ${isConfigured ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>{isConfigured ? "Configured" : "Incomplete"}</span></td></tr>; }))}</tbody></table></div>
            </WizardCard>
            <WizardCard title="Quick Actions"><div className="divide-y divide-gray-100 text-sm"><button type="button" onClick={() => onView(firstCreatedRenewal)} className="flex w-full items-center justify-between py-3 text-left text-gray-700 hover:text-blue-700"><span className="flex items-center gap-2"><Eye className="h-4 w-4 text-blue-600" /> View Renewal Details</span><ChevronRight className="h-4 w-4" /></button><button type="button" onClick={() => setCreatedRenewals([])} className="flex w-full items-center justify-between py-3 text-left text-gray-700 hover:text-blue-700"><span className="flex items-center gap-2"><Pencil className="h-4 w-4 text-blue-600" /> Edit Renewal</span><ChevronRight className="h-4 w-4" /></button><button type="button" onClick={onCancel} className="flex w-full items-center justify-between py-3 text-left text-gray-700 hover:text-blue-700"><span className="flex items-center gap-2"><ArrowLeft className="h-4 w-4 text-blue-600" /> Back to Renewals</span><ChevronRight className="h-4 w-4" /></button></div></WizardCard>
          </div>
        </div>
      </div>
    );
  }

  const sidebar = <RenewalProductSummary values={values} nextExpiryDate={nextExpiryDate} selectedProducts={selectedRenewalItems} />;

  return (
    <div className="renewals-page min-h-screen w-full max-w-full min-w-0 bg-[#fbfcfe] px-3 pb-10 pt-5 text-gray-900 sm:px-7 sm:pt-7">
      <RenewalTypography />
      <div className="mx-auto max-w-[1280px]">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">
          {editingRenewal ? `Edit Renewal (${editingRenewal.id})` : "Create New Renewal"}
        </h1>
        <p className="mt-1 text-sm text-gray-500">
          {editingRenewal
            ? "Review or update renewal details and notification settings on this page"
            : "Fill out order selection, renewal details, and notification settings on one page"}
        </p>

        {!clients.length && (
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            No saved client records are available for renewals. Add a client before creating a renewal.
          </p>
        )}
        {clients.length > 0 && !orders.length && (
          <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            No provisioned, renewal-eligible order items were found in the saved order records. Only provisioned subscriptions or licenses can be selected.
          </p>
        )}

        <div className="mt-5 grid min-w-0 gap-y-4 gap-x-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <div className="min-w-0 space-y-4">
            <WizardCard title="1. Select Order & Product">
              <div className="grid gap-y-4 gap-x-1.5 sm:grid-cols-2">
                <WizardField label="Client" required><WizardSelect value={values.client} onChange={selectClient}><option value="" disabled>Select a client</option>{clients.map(client => <option key={client.id} value={client.name}>{client.name}</option>)}</WizardSelect></WizardField>
                 <WizardField label="Order" required><WizardSelect value={values.order} onChange={selectOrder}><option value="" disabled>{values.client ? clientOrders.length ? "Select an order" : "No eligible provisioned orders for this client" : "Select a client first"}</option>{clientOrders.map(order => <option key={order.id} value={order.id}>{order.id}</option>)}</WizardSelect><span className="mt-1 block text-xs text-gray-500">{values.orderDate ? `Ordered on ${wizardDateLabel(values.orderDate)}${values.deliveryDate ? ` | Provisioned on ${wizardDateLabel(values.deliveryDate)}` : ""}` : "Orders and provisioning dates are loaded from saved order records."}</span></WizardField>
                  <WizardField label="Sub-order" required>
                    <WizardSelect
                      value={values.subOrders[0] || ""}
                      onChange={subOrderId => selectSubOrders(subOrderId ? [subOrderId] : [])}
                    >
                      <option value="" disabled>
                        {selectedOrder
                          ? selectedOrder.subOrders.length
                            ? "Select a sub-order"
                            : "No eligible sub-orders left for this order"
                          : "Select an order first"}
                      </option>
                      {(selectedOrder?.subOrders || []).map(subOrder => (
                        <option key={subOrder.id} value={subOrder.id}>
                          {subOrder.id} — {subOrder.products.map(p => p.name).join(", ")}
                        </option>
                      ))}
                    </WizardSelect>
                    <span className="mt-1 block text-xs text-gray-500">Select one provisioned digital sub-order for this renewal.</span>
                  </WizardField>
                 <WizardField label="Product / License" required className="sm:col-span-2">
                   {selectedRenewalItems.length ? (
                     <div className="max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200 bg-white px-3">
                       {selectedRenewalItems.map(({ subOrderId, product }, index) => (
                         <div key={`${subOrderId}-${product.name}-${index}`} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,120px))] sm:items-center">
                           <div className="min-w-0"><p className="truncate text-sm font-semibold text-gray-800">{product.name}</p><p className="text-xs text-gray-500">{subOrderId} · {product.licenseType || "Digital Product"}</p></div>
                           <p className="text-xs text-gray-600">Expiry: {wizardDateLabel(product.currentExpiryDate || values.currentExpiryDate)}</p>
                           <p className="text-xs text-gray-600">Qty: {product.quantity || "—"}</p>
                           <p className="text-xs font-medium text-gray-700">{product.unitPrice ? formatCurrencyAmount(product.unitPrice) : "Price not saved"}</p>
                         </div>
                       ))}
                     </div>
                   ) : (
                     <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 p-3 text-sm text-gray-500">Select a sub-order to load its saved digital product and license details automatically.</div>
                   )}
                </WizardField>
              </div>
            </WizardCard>

            <WizardCard title="2. Renewal Details">
              <div className="grid gap-y-4 gap-x-1.5 sm:grid-cols-2">
                <WizardField label={selectedRenewalItems.length > 1 ? "Current Expiry Date (fallback)" : "Current Expiry Date"}><WizardInput type="date" min={minExpiryDate || undefined} value={values.currentExpiryDate} onChange={handleCurrentExpiryChange} /></WizardField>
                  <WizardField label="Renewal Start Date"><WizardInput type="date" min={minRenewalStartDate || undefined} value={values.renewalStartDate} onChange={handleRenewalStartChange} /></WizardField>
                  <WizardField label="Renewal Term">
                    <WizardSelect value={values.renewalTerm} onChange={value => update("renewalTerm", value)}>
                      <option value="" disabled>Use saved term or select one</option>
                      {Array.from(new Set([
                        "1 Month",
                        "3 Months",
                        "6 Months",
                        "1 Year",
                        "2 Years",
                        "3 Years",
                        ...(commonSourceTerm ? [commonSourceTerm] : []),
                        ...(values.renewalTerm ? [values.renewalTerm] : []),
                      ])).map(termOption => (
                        <option key={termOption} value={termOption}>{termOption}</option>
                      ))}
                    </WizardSelect>
                  </WizardField>
                {selectedRenewalItems.length <= 1 ? (
                  <>
                    <WizardField label="Quantity / Users"><div className="flex"><WizardInput value={values.quantity} onChange={value => update("quantity", value)} /><span className="flex h-10 items-center rounded-r-lg border border-l-0 border-gray-200 bg-gray-50 px-3 text-xs text-gray-500">Users</span></div></WizardField>
                    <WizardField label="Unit Price"><WizardInput type="number" value={values.unitPrice} onChange={value => update("unitPrice", value)} placeholder="Enter unit price" /></WizardField>
                  </>
                ) : (
                  <>
                    <WizardField label="Fallback Quantity (if missing from order)"><WizardInput value={values.quantity} onChange={value => update("quantity", value)} placeholder="Uses each order item's saved quantity" /></WizardField>
                    <WizardField label="Fallback Unit Price (if missing from order)"><WizardInput type="number" value={values.unitPrice} onChange={value => update("unitPrice", value)} placeholder="Uses each order item's saved price" /></WizardField>
                  </>
                )}
                <WizardField label="Expected Renewal Amount"><WizardInput value={formatCurrencyAmount(String(estimatedAmount))} readOnly /></WizardField>
                <WizardField label="Contract No."><WizardInput value={values.contractNo} onChange={value => update("contractNo", value)} /></WizardField>
                <WizardField label="Purchase Order No. (Optional)"><WizardInput value={values.purchaseOrderNo} onChange={value => update("purchaseOrderNo", value)} placeholder="Enter PO number" /></WizardField>
              </div>
              <div className="mt-4">
                <label className="mb-1.5 block text-xs font-semibold text-gray-700">Renewal Summary Note (Optional)</label>
                <textarea value={values.notes} onChange={event => update("notes", event.target.value)} maxLength={200} placeholder="Add any additional notes, special terms or instructions..." className="min-h-[76px] w-full resize-none rounded-lg border border-gray-200 p-3 text-sm outline-none placeholder:text-gray-400 focus:border-blue-400 focus:ring-2 focus:ring-blue-100" />
                <p className="mt-1 text-right text-xs text-gray-500">{values.notes.length} / 200</p>
              </div>
            </WizardCard>

            <WizardCard title="3. Notifications & Reminders">
              <div className="space-y-4">
                <div>
                  <div className="mb-3 rounded-lg bg-blue-50 p-3 text-xs text-blue-800"><Info className="mr-2 inline h-4 w-4" />Set when you want to be notified before the renewal expiry date. You can add multiple reminders.</div>
                  <div className="grid gap-y-3 gap-x-1.5 sm:grid-cols-3">{(values.reminders.length ? values.reminders : [""]).map((reminder, index) => <WizardField key={index} label={`Reminder ${index + 1}`} required><div className="flex"><WizardInput value={reminder} onChange={value => updateReminder(index, value)} placeholder="e.g. 30" /><span className="flex h-10 items-center rounded-r-lg border border-l-0 border-gray-200 bg-gray-50 px-3 text-xs text-gray-600">Days before expiry</span></div></WizardField>)}</div>
                  <button type="button" onClick={addReminder} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"><Plus className="h-3.5 w-3.5" /> Add Another Reminder</button>
                </div>
                <div className="border-t border-gray-100 pt-4">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-gray-600">Notification Recipients</h3>
                  {notificationRecipients.length ? (
                    <div className="grid gap-y-3 gap-x-1.5 sm:grid-cols-2">
                      {notificationRecipients.map(recipient => (
                        <label key={recipient.email} className="flex min-w-0 items-center gap-2 text-sm text-gray-800">
                          <input type="checkbox" checked={values.notifyTo.includes(recipient.email)} onChange={() => toggleNotifyTo(recipient.email)} className="h-4 w-4 shrink-0 rounded border-gray-300 accent-blue-600" />
                          <span className="truncate">{recipient.label}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-gray-300 p-4 text-sm text-gray-500">No active user or contact email is available for the selected client.</p>
                  )}
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      type="email"
                      value={extraEmailInput}
                      onChange={e => setExtraEmailInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddExtraEmail();
                        }
                      }}
                      placeholder="Add extra email address (e.g. finance@client.com)"
                      className="h-9 flex-1 rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    />
                    <button
                      type="button"
                      onClick={handleAddExtraEmail}
                      className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Email
                    </button>
                  </div>
                </div>
                <div className="border-t border-gray-100 pt-4">
                  <label className="mb-1.5 block text-xs font-semibold text-gray-700">Notification Message (Optional)</label>
                  <textarea value={values.notificationMessage} onChange={event => update("notificationMessage", event.target.value)} maxLength={500} className="min-h-[84px] w-full resize-none rounded-lg border border-gray-200 p-3 text-sm leading-6 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100" />
                  <p className="mt-1 text-right text-xs text-gray-500">{values.notificationMessage.length} / 500</p>
                </div>
              </div>
            </WizardCard>
          </div>
          <div className="xl:sticky xl:top-6 xl:self-start">
            {sidebar}
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between gap-3">
          <button type="button" onClick={handleCancelForm} className="inline-flex h-10 items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50"><ArrowLeft className="h-4 w-4" /> Cancel</button>
          <button type="button" onClick={create} disabled={!canCreate} className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"><Check className="h-4 w-4" /> {editingRenewal ? (editingRenewal.renewalStatus === "Draft" ? "Confirm & Save Renewal" : "Save Renewal") : "Create Renewal"}</button>
        </div>
      </div>
    </div>
  );
}

interface RenewalActivityEntry {
  id: string;
  author: string;
  role?: string;
  date: string;
  text: string;
  eventType: "created" | "confirmed" | "edited" | "renewed" | "archived" | "restored" | "note";
}

const RENEWAL_ACTIVITY_EVENT = "nidoRenewalActivityUpdated";

function readRenewalActivity(renewalId: string): RenewalActivityEntry[] {
  if (typeof window === "undefined" || !renewalId) return [];
  try {
    const raw = window.localStorage.getItem(`nido_renewal_activity_${renewalId}`);
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mergeRenewalActivityFromSupabase(renewalId: string, remoteHistory: unknown): void {
  if (typeof window === "undefined" || !renewalId || !Array.isArray(remoteHistory)) return;
  const remoteEntries = remoteHistory.filter(
    (item): item is RenewalActivityEntry =>
      Boolean(item && typeof item === "object" && "id" in item && "text" in item),
  );
  try {
    // Supabase is the shared source of truth across users; replace stale browser-local entries.
    window.localStorage.setItem(`nido_renewal_activity_${renewalId}`, JSON.stringify(remoteEntries));
    window.dispatchEvent(new CustomEvent(RENEWAL_ACTIVITY_EVENT, { detail: { renewalId } }));
  } catch {
    // Ignore storage quota errors
  }
}

function syncRenewalNotesFromSupabase(renewalId: string, remoteNotes: unknown): void {
  if (typeof window === "undefined" || !renewalId || typeof remoteNotes !== "string") return;
  const trimmed = remoteNotes.trim();
  if (!trimmed.startsWith("[")) return;
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      window.localStorage.setItem(`nido_renewal_notes_${renewalId}`, JSON.stringify(parsed));
    }
  } catch {
    // Ignore non-JSON notes
  }
}

function appendRenewalActivity(
  renewalId: string,
  text: string,
  options: { author?: string; role?: string; eventType?: RenewalActivityEntry["eventType"] } = {},
): void {
  if (typeof window === "undefined" || !renewalId || !text.trim()) return;
  const now = new Date();
  const date =
    now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
    " " +
    now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  const entry: RenewalActivityEntry = {
    id: `ra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    author: options.author || "System",
    role: options.role,
    date,
    text: text.trim(),
    eventType: options.eventType || "edited",
  };
  const next = [entry, ...readRenewalActivity(renewalId)];
  try {
    window.localStorage.setItem(`nido_renewal_activity_${renewalId}`, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(RENEWAL_ACTIVITY_EVENT, { detail: { renewalId } }));
  } catch {
    // Ignore storage quota errors
  }
}

type DetailTab = "Order Items" | "License Details" | "Renewals" | "Notifications & Reminders" | "Notes";

const DETAIL_TABS: DetailTab[] = [
  "Order Items",
  "License Details",
  "Renewals",
  "Notifications & Reminders",
  "Notes",
];

function formatCurrencyAmount(value: string): string {
  const amount = Number(value.replace(/[^\d.-]/g, "").replace(/,/g, ""));
  if (!Number.isFinite(amount)) return value;
  return `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function downloadRenewalFile(row: Renewal, type: "license" | "renewal") {
  const contents = type === "license"
    ? `Renewal License Details\n\nRenewal ID: ${row.id}\nProduct: ${row.product}\nClient: ${row.client}\nLicense type: ${row.licenseType || "Not recorded"}\nQuantity: ${row.quantity || row.seats || "Not recorded"}\nOrder ID: ${row.orderId || "Not recorded"}\nSub-order ID: ${row.subOrderId || "Not recorded"}\nCurrent expiry: ${row.currentExpiryDate || "Not recorded"}\nRenewal start: ${row.renewalStartDate || "Not recorded"}\n`
    : `Renewal Summary\n\nRenewal ID: ${row.id}\nProduct: ${row.product}\nClient: ${row.client}\nNext renewal: ${row.dueDate || "Not recorded"}\nRenewal amount: ${row.amount || "Not recorded"}\nStatus: ${row.renewalStatus}\n`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([contents], { type: "text/plain;charset=utf-8" }));
  link.download = `${row.id}-${type}-details.txt`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function DetailCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[10px] border border-gray-200 bg-white p-3 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
      <h2 className="mb-3 text-[10px] font-bold text-gray-800">{title}</h2>
      {children}
    </section>
  );
}

function DetailField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-[8px] text-gray-400">{label}</p>
      <p className="mt-0.5 text-[9px] font-medium leading-3.5 text-gray-700">{value}</p>
    </div>
  );
}

function RenewalTypography() {
  return (
    <style>{`
      .renewals-page {
        font-family: 'Inter', 'Segoe UI', sans-serif;
        font-size: 13.5px;
      }
      .renewals-page [class~="text-[8px]"] {
        font-size: 12px !important;
      }
      .renewals-page [class~="text-[9px]"] {
        font-size: 13px !important;
      }
      .renewals-page [class~="text-[10px]"] {
        font-size: 13.5px !important;
      }
      .renewals-page [class~="text-[11px]"] {
        font-size: 14px !important;
      }
      .renewals-page [class~="text-[17px]"] {
        font-size: 22px !important;
      }
      .renewals-page [class~="text-[19px]"] {
        font-size: 24px !important;
      }
      .renewals-page [class~="leading-3.5"] {
        line-height: 1.5rem !important;
      }
      .renewals-page .renewal-list-table {
        width: 100%;
        table-layout: fixed;
      }
      .renewals-page .renewal-list-table th,
      .renewals-page .renewal-list-table td {
        overflow-wrap: anywhere;
        padding-left: 0.375rem !important;
        padding-right: 0.375rem !important;
      }
      .renewals-page textarea,
      .renewals-page input,
      .renewals-page select,
      .renewals-page button {
        font-family: inherit;
      }
    `}</style>
  );
}

function ApproveRenewalModal({
  row,
  recipients,
  onClose,
  onApprove,
}: {
  row: Renewal;
  recipients: RenewalNotificationRecipient[];
  onClose: () => void;
  onApprove: (payload: { reminders: string[]; notifyTo: string[]; notificationMessage: string }) => void;
}) {
  const [reminders, setReminders] = useState<string[]>(() =>
    row.reminders && row.reminders.length > 0 ? row.reminders : [""],
  );
  const [notifyTo, setNotifyTo] = useState<string[]>(() => row.notifyTo || []);
  const [extraEmailInput, setExtraEmailInput] = useState("");
  const [notificationMessage, setNotificationMessage] = useState<string>(() => row.notificationMessage || "");
  const [error, setError] = useState("");

  const mergedRecipients = useMemo(() => {
    const map = new Map<string, RenewalNotificationRecipient>();
    recipients.forEach(r => map.set(r.email.toLowerCase(), r));
    notifyTo.forEach(email => {
      const trimmed = String(email || "").trim();
      if (trimmed.includes("@") && !map.has(trimmed.toLowerCase())) {
        map.set(trimmed.toLowerCase(), { email: trimmed, label: `Extra Recipient · ${trimmed}` });
      }
    });
    return Array.from(map.values());
  }, [recipients, notifyTo]);

  const handleAddExtraEmail = () => {
    const cleaned = extraEmailInput.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      const msg = "Please enter a valid email address.";
      setError(msg);
      toast.error(msg);
      return;
    }
    if (!notifyTo.some(e => e.toLowerCase() === cleaned.toLowerCase())) {
      setNotifyTo(current => [...current, cleaned]);
    }
    setExtraEmailInput("");
    setError("");
  };

  const cleanReminders = reminders
    .map(r => r.trim())
    .filter(r => /^\d+$/.test(r) && Number.parseInt(r, 10) > 0);
  const canSave = cleanReminders.length > 0 && notifyTo.length > 0;

  const toggleRecipient = (email: string) => {
    setNotifyTo(current =>
      current.includes(email) ? current.filter(item => item !== email) : [...current, email],
    );
    setError("");
  };

  const handleSave = (event: FormEvent) => {
    event.preventDefault();
    if (cleanReminders.length === 0) {
      const msg = "Please enter at least one valid Reminder (days before expiry).";
      setError(msg);
      toast.error(msg);
      return;
    }
    if (notifyTo.length === 0) {
      const msg = "Please select at least one Notification Recipient (Notify To).";
      setError(msg);
      toast.error(msg);
      return;
    }
    onApprove({
      reminders: cleanReminders,
      notifyTo,
      notificationMessage: notificationMessage.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSave}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-bold text-gray-900">Approve Renewal — {row.id}</h2>
            <p className="mt-0.5 text-xs text-gray-500">
              {row.product} · {row.client}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wide text-gray-700">
                Reminder Settings <span className="text-rose-500">*</span>
              </h3>
              <button
                type="button"
                onClick={() => setReminders(current => [...current, ""])}
                className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
              >
                <Plus className="h-3 w-3" /> Add Another Reminder
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {reminders.map((val, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <div className="flex flex-1">
                    <input
                      type="number"
                      min={1}
                      value={val}
                      onChange={e => {
                        const v = e.target.value;
                        setReminders(current => current.map((item, i) => (i === idx ? v : item)));
                        setError("");
                      }}
                      placeholder="e.g. 30"
                      className="h-9 w-full rounded-l-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    />
                    <span className="flex h-9 items-center rounded-r-lg border border-l-0 border-gray-200 bg-gray-50 px-2.5 text-[11px] text-gray-600">
                      Days before expiry
                    </span>
                  </div>
                  {reminders.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setReminders(current => current.filter((_, i) => i !== idx))}
                      className="rounded-lg p-2 text-gray-400 hover:bg-rose-50 hover:text-rose-600"
                      aria-label="Remove reminder"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-gray-100 pt-4">
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-gray-700">
              Notification Recipients (Notify To) <span className="text-rose-500">*</span>
            </h3>
            {mergedRecipients.length > 0 ? (
              <div className="grid max-h-44 gap-2 overflow-y-auto rounded-lg border border-gray-100 p-3 sm:grid-cols-2">
                {mergedRecipients.map(recipient => (
                  <label key={recipient.email} className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-gray-800">
                    <input
                      type="checkbox"
                      checked={notifyTo.includes(recipient.email)}
                      onChange={() => toggleRecipient(recipient.email)}
                      className="h-4 w-4 shrink-0 rounded border-gray-300 accent-blue-600"
                    />
                    <span className="truncate">{recipient.label}</span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-gray-300 p-3 text-xs text-gray-500">
                No active user or contact email is available for this client. Add an extra email below.
              </p>
            )}
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="email"
                value={extraEmailInput}
                onChange={e => setExtraEmailInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddExtraEmail();
                  }
                }}
                placeholder="Add extra email address (e.g. finance@client.com)"
                className="h-9 flex-1 rounded-lg border border-gray-200 px-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              />
              <button
                type="button"
                onClick={handleAddExtraEmail}
                className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100"
              >
                <Plus className="h-3.5 w-3.5" /> Add Email
              </button>
            </div>
          </div>

          <div className="border-t border-gray-100 pt-4">
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-gray-700">
              Notification Message (Optional)
            </label>
            <textarea
              value={notificationMessage}
              onChange={e => setNotificationMessage(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Enter custom reminder message..."
              className="w-full resize-none rounded-lg border border-gray-200 p-3 text-xs outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
            <p className="mt-1 text-right text-[11px] text-gray-400">{notificationMessage.length} / 500</p>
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
            disabled={!canSave}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" /> Save Details
          </button>
        </div>
      </form>
    </div>
  );
}

function CancelRenewalConfirmModal({
  row,
  onClose,
  onConfirm,
}: {
  row: Renewal;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-bold text-gray-900">Cancel Draft Renewal — {row.id}</h2>
            <p className="mt-0.5 text-xs text-gray-500">
              {row.product} · {row.client}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-4 text-xs text-gray-600">
          Are you sure you want to cancel this draft renewal? It will be removed from active renewals and moved to Archived Renewals.
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-gray-100 bg-gray-50/70 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-gray-200 bg-white px-4 text-xs font-medium text-gray-700 hover:bg-gray-50"
          >
            Keep Draft
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700"
          >
            <X className="h-3.5 w-3.5" /> Cancel Renewal
          </button>
        </div>
      </div>
    </div>
  );
}

function MarkRenewedConfirmModal({
  row,
  onClose,
  onConfirm,
}: {
  row: Renewal;
  onClose: () => void;
  onConfirm: (notes: string) => void;
}) {
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const trimmedNotes = notes.trim();
  const canConfirm = trimmedNotes.length > 0;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canConfirm) {
      const msg = "Please enter notes before marking this renewal as renewed.";
      setError(msg);
      toast.error(msg);
      return;
    }
    onConfirm(trimmedNotes);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <div>
            <h2 className="text-sm font-bold text-gray-900">Mark as Renewed — {row.id}</h2>
            <p className="mt-0.5 text-xs text-gray-500">
              {row.product} · {row.client}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4">
          <p className="text-xs text-gray-600">
            Confirm that this subscription/license has been renewed. Please enter renewal notes below to proceed.
          </p>
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-gray-700">
              Renewal Notes <span className="text-rose-500">*</span>
            </label>
            <textarea
              value={notes}
              onChange={e => {
                setNotes(e.target.value);
                if (error) setError("");
              }}
              maxLength={500}
              rows={4}
              placeholder="Enter confirmation details, invoice/reference number, or renewal remarks..."
              className="w-full resize-none rounded-lg border border-gray-200 p-3 text-xs outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100"
            />
            <p className="mt-1 text-right text-[11px] text-gray-400">{notes.length} / 500</p>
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
            disabled={!canConfirm}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" /> Mark as Renewed
          </button>
        </div>
      </form>
    </div>
  );
}

function RenewalDetailsPage({
  row,
  onBack,
  onEdit,
  onRenew,
  onConfirmDraft,
  onCancelDraft,
  onRemove,
  onManageRenewal,
  sourceOrder,
  sourceClient,
  history,
  invoices,
  isClientPortalUser = false,
  onSyncNotes,
}: {
  row: Renewal;
  onBack: () => void;
  onEdit: () => void;
  onRenew: () => void;
  onConfirmDraft: () => void;
  onCancelDraft: () => void;
  onRemove: () => void;
  onManageRenewal: () => void;
  sourceOrder?: MyOrder;
  sourceClient?: StoredClient;
  history: Renewal[];
  invoices: StoredInvoice[];
  isClientPortalUser?: boolean;
  onSyncNotes?: (nextNotes: RenewalNote[]) => void;
}) {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<DetailTab>("Order Items");
  const [menuOpen, setMenuOpen] = useState(false);
  const notesKey = `nido_renewal_notes_${row.id}`;
  const [noteText, setNoteText] = useState("");
  const [visibility, setVisibility] = useState<RenewalNote["visibility"]>("Internal Note");
  const [notes, setNotes] = useState<RenewalNote[]>([]);
  const [activityEntries, setActivityEntries] = useState<RenewalActivityEntry[]>(() => readRenewalActivity(row.id));
  const sourceItem = sourceOrder?.cartItems?.find(item =>
    (row.subOrderId && item.subOrderId === row.subOrderId) ||
    normalizeCatalogProductName(item.name) === normalizeCatalogProductName(row.product),
  ) || sourceOrder?.cartItems?.find(item => normalizeCatalogProductName(item.name) === normalizeCatalogProductName(row.product));
  const savedSubOrderState = sourceOrder && row.subOrderId
    ? getSavedSubOrderState(sourceOrder.id)[row.subOrderId] || {}
    : {};
  const linkedPOs = useMemo(
    () =>
      getAllPOs().filter(
        po =>
          Boolean(row.orderId) &&
          po.orderId === row.orderId &&
          String(po.status || "").toLowerCase() !== "cancelled" &&
          (!row.subOrderId ||
            po.subOrderId === row.subOrderId ||
            (Array.isArray(po.subOrderIds) && po.subOrderIds.includes(row.subOrderId)) ||
            (po.items || []).some(
              li =>
                li.subOrderId === row.subOrderId ||
                normalizeCatalogProductName(li.item) === normalizeCatalogProductName(row.product),
            )),
      ),
    [row.orderId, row.subOrderId, row.product],
  );
  const linkedPO = linkedPOs[0];
  const linkedPOLine = linkedPO?.items?.find(
    li =>
      (row.subOrderId && li.subOrderId === row.subOrderId) ||
      normalizeCatalogProductName(li.item) === normalizeCatalogProductName(row.product),
  ) || linkedPO?.items?.[0];
  const provisioningDetails =
    (sourceItem as unknown as { provisioningDetails?: { method?: string; howActivated?: string; activatedAt?: string; notes?: string; documentName?: string; secureDeliveryUrl?: string } } | undefined)?.provisioningDetails ||
    linkedPOLine?.provisioningDetails;
  const itemStatus = String(
    savedSubOrderState.itemStatus ||
    savedSubOrderState.status ||
    (sourceItem as unknown as Record<string, unknown> | undefined)?.itemStatus ||
    (sourceItem as unknown as Record<string, unknown> | undefined)?.status ||
    sourceOrder?.status ||
    (row.renewalStatus === "Draft" ? "Activated & Completed" : "Active"),
  );
  const deliverySnapshot = sourceOrder?.deliveryDetails;
  const deliveryAddress = [
    deliverySnapshot?.line1,
    deliverySnapshot?.line2,
    deliverySnapshot?.city,
    deliverySnapshot?.state,
    deliverySnapshot?.country,
    deliverySnapshot?.zip,
  ].filter(Boolean).join(", ") ||
    sourceOrder?.deliveryAddress ||
    sourceValue(sourceItem, ["deliveryEmail"]) ||
    [
      sourceValue(sourceClient, ["address", "shippingAddress", "billingAddress"]),
      sourceValue(sourceClient, ["city", "billingCity"]),
      sourceValue(sourceClient, ["state", "billingState"]),
      sourceValue(sourceClient, ["pincode", "billingPincode"]),
    ].filter(Boolean).join(", ") ||
    "—";
  const billingAddress = [
    sourceValue(sourceClient, ["billingAddress", "billing_address", "address"]),
    sourceValue(sourceClient, ["billingAddressLine2", "billing_address_line2"]),
    sourceValue(sourceClient, ["billingCity", "billing_city", "city"]),
    sourceValue(sourceClient, ["billingState", "billing_state", "state"]),
    sourceValue(sourceClient, ["billingPincode", "billing_pincode", "pincode"]),
  ].filter(Boolean).join(", ") || deliveryAddress;
  const relatedHistory = history.filter(item =>
    item.id !== row.id &&
    item.product === row.product &&
    (row.clientId ? item.clientId === row.clientId : item.client === row.client),
  );
  const linkedInvoices = invoices.filter(invoice =>
    Boolean(row.orderId) &&
    invoice.originatingOrderId === row.orderId &&
    (!row.subOrderId ||
      invoice.lineItems.some(
        item =>
          item.subOrderId === row.subOrderId ||
          normalizeCatalogProductName(item.description || "") === normalizeCatalogProductName(row.product),
      )),
  );
  const allOrderItems = sourceOrder?.cartItems || [];
  const matchedSubOrderItems = row.subOrderId
    ? allOrderItems.filter(item => item.subOrderId === row.subOrderId)
    : [];
  const matchedProductItems = allOrderItems.filter(
    item => normalizeCatalogProductName(item.name) === normalizeCatalogProductName(row.product),
  );
  const sourceOrderItems =
    matchedSubOrderItems.length > 0
      ? matchedSubOrderItems
      : matchedProductItems;
  const sourceOrderItemCount = sourceOrderItems.length || (row.product ? 1 : 0);
  const sourceSubOrderCount = new Set(
    sourceOrderItems.map(item => item.subOrderId).filter(Boolean),
  ).size || (row.subOrderId ? 1 : 0);

  useEffect(() => {
    const syncActivity = () => setActivityEntries(readRenewalActivity(row.id));
    syncActivity();
    window.addEventListener(RENEWAL_ACTIVITY_EVENT, syncActivity);
    window.addEventListener("storage", syncActivity);
    return () => {
      window.removeEventListener(RENEWAL_ACTIVITY_EVENT, syncActivity);
      window.removeEventListener("storage", syncActivity);
    };
  }, [row.id]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(notesKey) || "null");
      setNotes(Array.isArray(stored) ? stored : []);
    } catch {
      setNotes([]);
    }
    setNoteText("");
    setVisibility("Internal Note");
  }, [notesKey]);

  useEffect(() => {
    try {
      localStorage.setItem(notesKey, JSON.stringify(notes));
    } catch {
      // Notes remain available in the current view if browser storage is unavailable.
    }
  }, [notes, notesKey]);

  const visibleNotes = isClientPortalUser
    ? notes.filter(n => n.visibility !== "Internal Note")
    : notes;

  const handleAddNote = () => {
    if (!noteText.trim()) return;
    const now = new Date();
    const date = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      + " " + now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const author = user?.name || user?.email || "System Owner";
    const trimmed = noteText.trim();
    const nextNotes: RenewalNote[] = [{
      id: `n${Date.now()}`,
      author,
      date,
      text: trimmed,
      visibility,
    }, ...notes];
    setNotes(nextNotes);
    onSyncNotes?.(nextNotes);
    setNoteText("");
  };
  const scrollToTab = (tab: DetailTab) => {
    setActiveTab(tab);
    document.getElementById(`renewal-detail-${tab.toLowerCase().replaceAll(" ", "-")}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="renewals-page min-h-screen bg-[#fbfcfe] px-3 pb-10 pt-5 text-gray-900 sm:px-7 sm:pt-7">
      <RenewalTypography />
      <header className="px-1.5 pb-3 pt-2 sm:px-2">
        <button type="button" onClick={onBack} className="mb-2 inline-flex items-center gap-1 text-[9px] text-gray-500 hover:text-blue-600">
          <ArrowLeft className="h-3 w-3" /> Back to Renewals
        </button>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[17px] font-bold leading-6 tracking-[-0.25px] text-gray-900">{row.id}</h1>
              <span className={`rounded-full px-2 py-0.5 text-[8px] font-semibold ${STATUS_STYLES[row.renewalStatus]}`}>{row.renewalStatus}</span>
            </div>
            <p className="mt-0.5 text-[9px] text-gray-500">Source Order {row.orderId || "Not recorded"} · Created on {(row.createdAt ? wizardDateLabel(row.createdAt.slice(0, 10)) : (sourceOrder?.orderDate ? wizardDateLabel(formatSourceDate(sourceOrder.orderDate)) : "—"))}</p>
          </div>
          <div className="relative flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => downloadRenewalFile(row, "renewal")} className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 text-[9px] font-medium text-gray-700 shadow-sm hover:bg-gray-50">
              <Download className="h-3 w-3" /> Download Renewal Summary
            </button>
            <button type="button" aria-label="Order actions" onClick={() => setMenuOpen(open => !open)} className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-500 hover:bg-gray-50">
              <MoreVertical className="h-3.5 w-3.5" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 top-8 z-30 w-36 rounded-lg border border-gray-200 bg-white p-1 shadow-xl">
                <button type="button" onClick={() => { window.print(); setMenuOpen(false); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[9px] text-gray-700 hover:bg-gray-50">Print details</button>
                <button type="button" onClick={() => { navigator.clipboard?.writeText(row.orderId || ""); setMenuOpen(false); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[9px] text-gray-700 hover:bg-gray-50">Copy order ID</button>
                {!isClientPortalUser && (
                  <button type="button" onClick={() => { onRemove(); setMenuOpen(false); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[9px] text-rose-600 hover:bg-rose-50">Archive renewal</button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="mb-3 grid gap-px overflow-hidden rounded-[10px] border border-gray-200 bg-gray-100 md:grid-cols-3">
        <div className="bg-white px-3 py-2.5">
          <p className="text-[8px] font-semibold uppercase text-gray-500">Renewal Status</p>
          <p className="mt-1 text-[9px] font-bold text-gray-700">{row.renewalStatus}</p>
        </div>
        <div className="bg-white px-3 py-2.5">
          <p className="text-[8px] font-semibold uppercase text-gray-500">Current Expiry</p>
          <p className="mt-1 text-[9px] text-gray-700">{row.currentExpiryDate ? wizardDateLabel(row.currentExpiryDate) : "Not recorded"}</p>
        </div>
        <div className="bg-white px-3 py-2.5">
          <p className="text-[8px] font-semibold uppercase text-gray-500">Renewal Start</p>
          <p className="mt-1 text-[9px] text-gray-700">{row.renewalStartDate ? wizardDateLabel(row.renewalStartDate) : "Not recorded"}</p>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-4">
        <DetailCard title="Billing Information">
          <div className="space-y-2.5">
            <DetailField label="Client" value={row.client} />
            <DetailField label="Payment Method" value={sourceValue(sourceOrder, ["paymentMethod"]) || sourceValue(sourceClient, ["paymentMethod"]) || "Standard"} />
            <DetailField label="Payment Term" value={sourceValue(sourceOrder, ["paymentTerms", "paymentTerm"]) || sourceValue(sourceClient, ["paymentTerms"]) || "Net 30"} />
            <DetailField label="Billing Address" value={billingAddress} />
          </div>
        </DetailCard>
        <DetailCard title="Delivery Information">
          <div className="space-y-2.5">
            <DetailField label="Ship To" value={deliveryAddress} />
            <DetailField label="Delivery Type" value={deliverySnapshot?.label || sourceValue(sourceItem, ["deliveryMode"]) || "Digital Delivery"} />
            <DetailField label="Delivery Status" value={itemStatus} />
            <DetailField label="Delivered On" value={row.deliveryDate ? wizardDateLabel(row.deliveryDate) : (row.createdAt ? wizardDateLabel(row.createdAt.slice(0, 10)) : "—")} />
          </div>
        </DetailCard>
        <DetailCard title="Requester / Client Information">
          <div className="space-y-2.5">
            <DetailField label="Name" value={sourceOrder?.requester || sourceOrder?.orderedFor || sourceValue(sourceClient, ["contactName", "primaryContact"]) || row.client} />
            <DetailField label="Role" value={sourceOrder?.requesterRole || "Client"} />
            <DetailField label="Organization" value={row.client} />
            <DetailField label="Contact Email" value={sourceOrder?.requesterEmail || sourceClient?.email || sourceValue(sourceClient, ["contactEmail", "billingEmail"]) || "—"} />
          </div>
        </DetailCard>
        <DetailCard title="Order Summary">
          <div className="space-y-2.5">
            <DetailField label="Master Order ID" value={sourceOrder?.id || row.orderId || "Not recorded"} />
            <DetailField label="Sub Orders" value={sourceOrder ? (sourceSubOrderCount || "Not recorded") : (row.subOrderId ? "1" : "Not recorded")} />
            <DetailField label="Total Items" value={sourceOrder ? (sourceOrderItemCount || "Not recorded") : "Not recorded"} />
            <DetailField label={row.amount && Number(String(row.amount).replace(/[^0-9.]/g, "")) > 0 ? "Renewal Amount" : (sourceOrder ? "Source Order Amount" : "Renewal Estimate")} value={<span className="font-bold">{(Number(String(row.amount || "0").replace(/[^0-9.]/g, "")) > 0 ? row.amount : sourceOrder?.totalAmount) || row.amount || "Not recorded"}</span>} />
            <DetailField label="Created On" value={row.createdAt ? wizardDateLabel(row.createdAt.slice(0, 10)) : (sourceOrder?.orderDate ? wizardDateLabel(formatSourceDate(sourceOrder.orderDate)) : "—")} />
          </div>
        </DetailCard>
      </div>

      <nav className="mt-4 flex min-w-max items-end gap-1 overflow-x-auto border-b border-gray-200">
        {DETAIL_TABS.map(tab => (
          <button
            type="button"
            key={tab}
            onClick={() => scrollToTab(tab)}
            className={`relative inline-flex h-9 items-center gap-1.5 px-2.5 text-[9px] font-medium ${activeTab === tab ? "text-blue-700" : "text-gray-500 hover:text-gray-800"}`}
          >
            {tab === "Order Items" && <FileText className="h-3 w-3" />}
            {tab === "License Details" && <ShieldCheck className="h-3 w-3" />}
            {tab === "Renewals" && <RefreshCw className="h-3 w-3" />}
            {tab === "Notifications & Reminders" && <Bell className="h-3 w-3" />}
            {tab === "Notes" && <StickyNote className="h-3 w-3" />}
            {tab}
            {tab === "Order Items" && <span className="rounded-full bg-blue-100 px-1 text-[7px] text-blue-700">{sourceOrderItemCount}</span>}
            {activeTab === tab && <span className="absolute inset-x-0 bottom-[-1px] h-0.5 bg-blue-600" />}
          </button>
        ))}
      </nav>

      <main className="mt-3 space-y-3">
        <DetailCard title={`Order Items (${sourceOrderItemCount})`}>
          <div id="renewal-detail-order-items" className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-[9px]">
              <thead><tr className="border-b border-gray-100 text-left text-[8px] uppercase text-gray-400"><th className="pb-2">#</th><th className="pb-2">Item Details</th><th className="pb-2">Type</th><th className="pb-2">Qty</th><th className="pb-2">Unit Price</th><th className="pb-2">Total</th><th className="pb-2">Status</th><th className="pb-2">Vendor</th></tr></thead>
              <tbody>
                {sourceOrderItems.length ? sourceOrderItems.map((item, index) => {
                  const unitPrice = resolveOrderItemUnitPriceInclusive(item);
                  const quantity = Number(item.quantity) || 0;
                  const itemSubOrderState = item.subOrderId ? getSavedSubOrderState(sourceOrder!.id)[item.subOrderId] : undefined;
                  const status = String(item.itemStatus || itemSubOrderState?.itemStatus || itemSubOrderState?.status || sourceOrder?.status || "Not recorded");
                  return (
                    <tr key={`${item.subOrderId || item.id}-${index}`} className="border-b border-gray-100">
                      <td className="py-3">{index + 1}</td>
                      <td className="py-3">
                        <div className="flex items-start gap-2">
                          <BrandMark brand={normalizeRenewalBrand(item.name)} image={item.image} />
                          <div className="min-w-0">
                            <span className="font-semibold text-gray-700">
                              {item.name || "Not recorded"}
                              <span className="mt-1 block w-fit rounded bg-purple-50 px-1 text-[7px] font-semibold uppercase text-purple-700">{item.productType || item.fulfillmentType || "Not recorded"}</span>
                            </span>
                            {item.configuration && Object.keys(item.configuration).length > 0 && (
                              <div className="mt-1.5 space-y-0.5 text-[8px] text-gray-500">
                                <span className="block font-semibold uppercase tracking-wide text-gray-400">Configuration</span>
                                {Object.entries(item.configuration)
                                  .filter(([k, v]) => String(k || "").trim() && String(v || "").trim())
                                  .map(([k, v]) => (
                                    <span key={k} className="block">
                                      <span className="font-medium text-gray-600">{k}:</span> {v}
                                    </span>
                                  ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>{item.productType || item.fulfillmentType || "Not recorded"}</td>
                      <td>{quantity || "Not recorded"}</td>
                      <td>{Number.isFinite(unitPrice) ? formatCurrencyAmount(String(unitPrice)) : "Not recorded"}</td>
                      <td>{Number.isFinite(unitPrice) ? formatCurrencyAmount(String(unitPrice * quantity)) : "Not recorded"}</td>
                      <td>
                        <span className={`rounded-full px-1.5 py-1 text-[8px] font-semibold ${status.toLowerCase() === "delivered" ? "bg-emerald-50 text-emerald-600" : "bg-gray-100 text-gray-600"}`}>{status}</span>
                        {row.deliveryDate && status.toLowerCase() === "delivered" && <span className="mt-1 block text-[7px] text-gray-400">{wizardDateLabel(row.deliveryDate)}</span>}
                      </td>
                      <td className="text-blue-600">{item.selectedVendorName || "Not recorded"}</td>
                    </tr>
                  );
                }) : (
                  <tr className="border-b border-gray-100">
                    <td className="py-3">1</td>
                    <td className="py-3">
                      <div className="flex items-center gap-2">
                        <BrandMark brand={row.brand} image={row.productImage} />
                        <span className="font-semibold text-gray-700">
                          {row.product}
                          <span className="mt-1 block w-fit rounded bg-purple-50 px-1 text-[7px] font-semibold uppercase text-purple-700">{row.licenseType || "Digital License"}</span>
                        </span>
                      </div>
                    </td>
                    <td>{row.licenseType || "Digital License"}</td>
                    <td>{row.quantity || row.seats || "1"}</td>
                    <td>{row.unitPrice ? formatCurrencyAmount(row.unitPrice) : row.amount}</td>
                    <td>{row.amount}</td>
                    <td>
                      <span className="rounded-full bg-emerald-50 px-1.5 py-1 text-[8px] font-semibold text-emerald-600">{itemStatus}</span>
                      {row.deliveryDate && <span className="mt-1 block text-[7px] text-gray-400">{wizardDateLabel(row.deliveryDate)}</span>}
                    </td>
                    <td className="text-blue-600">{linkedPO?.vendorName || "—"}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {sourceOrder && <div className="mt-3 ml-auto w-56 border-t border-gray-200 pt-2 text-right text-[9px] font-bold">Source Order Amount <span className="float-right">{sourceOrder.totalAmount || "Not recorded"}</span></div>}
        </DetailCard>

        <section id="renewal-detail-license-details">
          <DetailCard title="License Details">
            <div className="grid gap-4 md:grid-cols-3">
               <div className="flex items-start gap-3"><div className="flex h-10 w-10 items-center justify-center rounded bg-purple-50 text-purple-500"><ShieldCheck className="h-5 w-5" /></div><div className="space-y-2"><DetailField label="License Type" value={row.licenseType || "Digital License"} /><DetailField label="License Model" value={sourceItem?.commercialTerms?.licenseModel || row.renewalTerm || "Subscription"} /><DetailField label="Quantity Licensed" value={row.quantity || row.seats || "1"} /><DetailField label="Vendor" value={sourceItem?.selectedVendorName || linkedPO?.vendorName || "—"} /></div></div>
               <div className="space-y-2"><DetailField label="Activation / Tenant Domain" value={sourceValue(sourceItem, ["activationDomain", "tenantDomain", "domain", "deliveryEmail"]) || provisioningDetails?.howActivated || "—"} /><DetailField label="Assigned To" value={row.assignedToName ? `${row.assignedToName} (${row.client})` : row.client} /><DetailField label="Assigned Users" value={row.quantity || row.seats || "1"} /><DetailField label="License Notes" value={row.notes || row.notificationMessage || provisioningDetails?.notes || "—"} /></div>
               <div className="space-y-2"><DetailField label="Renewal Start Date" value={row.renewalStartDate ? wizardDateLabel(row.renewalStartDate) : "Not recorded"} /><DetailField label="Current Expiry Date" value={row.currentExpiryDate ? wizardDateLabel(row.currentExpiryDate) : "Not recorded"} /></div>
            </div>
            <div className="mt-3 flex justify-end"><button type="button" onClick={() => downloadRenewalFile(row, "license")} className="inline-flex items-center gap-1 text-[9px] font-medium text-blue-600 hover:underline"><Download className="h-3 w-3" /> Export license record</button></div>
          </DetailCard>
        </section>

        <section id="renewal-detail-renewals">
          <DetailCard title="Renewal Summary">
            <div className="mb-3 flex justify-end"><button type="button" onClick={onManageRenewal} className="rounded border border-blue-200 px-2 py-1 text-[8px] font-semibold text-blue-600 hover:bg-blue-50">Manage Renewal</button></div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded border border-gray-100 p-2"><DetailField label="Renewal Amount (Est.)" value={<span className="font-bold">{formatCurrencyAmount(row.amount)}</span>} /><p className="mt-1 text-[8px] text-gray-400">Incl. GST</p></div>
              <div className="rounded border border-gray-100 p-2"><DetailField label="Renewal Status" value={<span className={`rounded-full px-1.5 py-1 text-[8px] font-semibold ${STATUS_STYLES[row.renewalStatus]}`}>{row.renewalStatus}</span>} /></div>
            </div>
          </DetailCard>
        </section>

        <section id="renewal-detail-notifications-&-reminders">
          <DetailCard title="Notifications & Reminders">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <p className="text-[8px] font-semibold uppercase text-gray-400">Reminder Schedule</p>
                {row.reminders && row.reminders.length > 0 ? (
                  <div className="overflow-hidden rounded-lg border border-gray-100">
                    <table className="w-full text-[9px]">
                      <thead className="bg-gray-50 text-left text-[8px] uppercase text-gray-400">
                        <tr>
                          <th className="px-2.5 py-1.5">#</th>
                          <th className="px-2.5 py-1.5">Days Before Expiry</th>
                          <th className="px-2.5 py-1.5">Reminder Date</th>
                          <th className="px-2.5 py-1.5">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {row.reminders.map((days, idx) => {
                          const baseIso = formatSourceDate(row.currentExpiryDate) || formatSourceDate(row.dueDate);
                          const daysNum = Number.parseInt(String(days), 10);
                          const reminderIso = baseIso && Number.isFinite(daysNum)
                            ? addDaysToIsoDate(baseIso, -daysNum)
                            : "";
                          return (
                            <tr key={`${days}-${idx}`} className="border-t border-gray-100">
                              <td className="px-2.5 py-2 text-gray-500">{idx + 1}</td>
                              <td className="px-2.5 py-2 font-medium text-gray-700">{days} day{daysNum === 1 ? "" : "s"} before expiry</td>
                              <td className="px-2.5 py-2 text-gray-600">{reminderIso ? wizardDateLabel(reminderIso) : "—"}</td>
                              <td className="px-2.5 py-2">
                                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[8px] font-semibold text-emerald-700">
                                  Configured
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-[9px] text-gray-500">No reminder schedule configured.</p>
                )}
              </div>
              <div className="space-y-3">
                <DetailField
                  label="Notify To (Recipients)"
                  value={
                    row.notifyTo && row.notifyTo.length > 0 ? (
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {row.notifyTo.map((email) => (
                          <span key={email} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[8px] font-medium text-blue-700">
                            <Mail className="h-2.5 w-2.5" /> {email}
                          </span>
                        ))}
                      </div>
                    ) : "No recipients configured"
                  }
                />
                <DetailField
                  label="Notification Message"
                  value={row.notificationMessage?.trim() || "No custom notification message saved."}
                />
              </div>
            </div>
          </DetailCard>
        </section>

        <section id="renewal-detail-notes">
          <DetailCard title="Notes">
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 14.5, color: "#111827", marginBottom: 1 }}>Notes</div>
              <div style={{ fontSize: 12.5, color: "#6b7280", marginBottom: 14 }}>
                {visibleNotes.length + activityEntries.length + (row.createdAt ? 1 : 0)} note{(visibleNotes.length + activityEntries.length + (row.createdAt ? 1 : 0)) !== 1 ? "s" : ""}
              </div>
              {!isClientPortalUser && (
                <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginTop: 8, marginBottom: 18 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 220px" }}>
                    <div style={{ padding: "14px 16px", borderRight: "1px solid #e5e7eb" }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 8, color: "#111827" }}>Add Note</div>
                      <textarea
                        value={noteText}
                        onChange={event => { if (event.target.value.length <= 500) setNoteText(event.target.value); }}
                        placeholder="Write your note here..."
                        rows={4}
                        style={{ width: "100%", border: "none", outline: "none", resize: "none", fontSize: 13.5, fontFamily: "inherit", color: "#374151", boxSizing: "border-box", background: "transparent" }}
                      />
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
                        <div style={{ fontSize: 12, color: "#9ca3af" }}>{noteText.length} / 500</div>
                      </div>
                    </div>
                    <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13, color: "#374151", marginBottom: 12 }}>Visibility</div>
                        {[
                          ["Internal Note", "🔒", "Only visible to internal users"],
                          ["External Note", "🌐", "Visible to the client on the portal"],
                        ].map(([label, icon, sub]) => (
                          <div key={label} onClick={() => setVisibility(label as RenewalNote["visibility"])} style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 14, cursor: "pointer" }}>
                            <div style={{ width: 16, height: 16, borderRadius: "50%", border: `2px solid ${visibility === label ? "#2563eb" : "#d1d5db"}`, background: visibility === label ? "#2563eb" : "#fff", display: "flex", alignItems: "center", justifyContent: "center", marginTop: 2, flexShrink: 0 }}>
                              {visibility === label && <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#fff" }} />}
                            </div>
                            <div>
                              <div style={{ fontSize: 13, fontWeight: 500, color: "#111827", display: "flex", alignItems: "center", gap: 5 }}>{icon} {label}</div>
                              <div style={{ fontSize: 11.5, color: "#9ca3af", marginTop: 1 }}>{sub}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          onClick={handleAddNote}
                          disabled={!noteText.trim()}
                          style={{ padding: "8px 22px", border: "none", borderRadius: 8, background: noteText.trim() ? "#2563eb" : "#93c5fd", color: "#fff", cursor: noteText.trim() ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13.5, fontFamily: "inherit" }}
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {visibleNotes.map((item, index) => (
                <div key={item.id} style={{ display: "flex", gap: 12, marginBottom: 12, padding: "8px 12px 12px", borderLeft: "3px solid #2563eb", borderBottom: "1px solid #f3f4f6", borderRadius: 7 }}>
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: "#2563eb", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 14, flexShrink: 0 }}>
                    {(item.author?.[0] || "S").toUpperCase()}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4, flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>{item.author}</span>
                      <span style={{ fontSize: 12, color: "#9ca3af" }}>{item.date}</span>
                      <span style={{ fontSize: 11, background: item.visibility === "Internal Note" ? "#eff6ff" : "#faf5ff", color: item.visibility === "Internal Note" ? "#1d4ed8" : "#7c3aed", padding: "2px 8px", borderRadius: 10, fontWeight: 500 }}>
                        {item.visibility === "Internal Note" ? "🔒 Internal" : "🌐 Visible to client"}
                      </span>
                    </div>
                    <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.6 }}>{item.text}</div>
                  </div>
                </div>
              ))}
              {activityEntries.filter(e => e.eventType !== "note").map(entry => (
                <div
                  key={entry.id}
                  style={{
                    display: "flex",
                    gap: 12,
                    marginBottom: 12,
                    padding: "10px 12px",
                    borderLeft: "3px solid #0ea5e9",
                    background: "#f8fafc",
                    borderRadius: 7,
                  }}
                >
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: "#0284c7", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 13, flexShrink: 0 }}>
                    {(entry.author?.[0] || "R").toUpperCase()}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                      <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>
                        {entry.author}{entry.role ? ` (${entry.role})` : ""}
                      </span>
                      <span style={{ fontSize: 11, background: "#e0f2fe", color: "#0369a1", padding: "2px 8px", borderRadius: 10, fontWeight: 600, textTransform: "uppercase" }}>
                        {entry.eventType}
                      </span>
                      <span style={{ fontSize: 12, color: "#9ca3af" }}>{entry.date}</span>
                    </div>
                    <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.5 }}>{entry.text}</div>
                  </div>
                </div>
              ))}
              {(row.reminders?.length || row.notifyTo?.length) ? (
                <div style={{ display: "flex", gap: 12, marginBottom: 12, padding: "10px 12px", borderLeft: "3px solid #f59e0b", background: "#fffbeb", borderRadius: 7 }}>
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: "#d97706", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <Bell className="h-4 w-4" />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                      <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>System (System Generated)</span>
                      <span style={{ fontSize: 11, background: "#fef3c7", color: "#b45309", padding: "2px 8px", borderRadius: 10, fontWeight: 600 }}>REMINDER</span>
                    </div>
                    <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.5 }}>
                      Reminder schedule: {row.reminders?.length ? `${row.reminders.join(", ")} day(s) before expiry` : "Default reminder"}
                      {row.notifyTo?.length ? ` · Notify: ${row.notifyTo.join(", ")}` : ""}
                    </div>
                  </div>
                </div>
              ) : null}
              {row.createdAt && (
                <div style={{ display: "flex", gap: 12, padding: "10px 12px", borderLeft: "3px solid #94a3b8", background: "#f8fafc", borderRadius: 7 }}>
                  <div style={{ width: 32, height: 32, borderRadius: "50%", background: "#64748b", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 13, flexShrink: 0 }}>
                    {(row.createdBy?.[0] || "S").toUpperCase()}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                      <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>{row.createdBy || "System"}</span>
                      <span style={{ fontSize: 11, background: "#f1f5f9", color: "#475569", padding: "2px 8px", borderRadius: 10, fontWeight: 600 }}>CREATED</span>
                      <span style={{ fontSize: 12, color: "#9ca3af" }}>{wizardDateLabel(row.createdAt.slice(0, 10))}</span>
                    </div>
                    <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.5 }}>
                      Renewal {row.id} created for {row.product} ({row.renewalStatus}).
                    </div>
                  </div>
                </div>
              )}
            </div>
          </DetailCard>
        </section>

        <div className="flex items-center gap-2 rounded bg-blue-50 px-3 py-2 text-[8px] text-blue-700"><ShieldCheck className="h-3 w-3" /> License keys are encrypted and visible only to authorized users. For security, sharing license keys externally is restricted.</div>
        {!isClientPortalUser && (
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 rounded border border-gray-200 px-3 py-1.5 text-[9px] font-medium text-gray-700 hover:bg-gray-50"><Pencil className="h-3 w-3" /> Edit Renewal</button>
            {row.renewalStatus === "Draft" ? (
              <>
                <button type="button" onClick={onCancelDraft} className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-3 py-1.5 text-[9px] font-semibold text-rose-700 hover:bg-rose-100"><X className="h-3 w-3" /> Cancel Renewal</button>
                <button type="button" onClick={onConfirmDraft} className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 text-[9px] font-semibold text-white hover:bg-blue-700"><Check className="h-3 w-3" /> Approve Renewal</button>
              </>
            ) : (
              <button type="button" onClick={onRenew} className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-[9px] font-semibold text-white hover:bg-emerald-700"><Check className="h-3 w-3" /> Mark as Renewed</button>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function RenewalActionMenu({
  row,
  open,
  onToggle,
  onEdit,
  onRenew,
  onConfirmDraft,
  onRemove,
}: {
  row: Renewal;
  open: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onRenew: () => void;
  onConfirmDraft?: () => void;
  onRemove: () => void;
}) {
  return (
    <div data-renewal-action-menu className={`relative inline-block ${open ? "z-50" : ""}`}>
      <button
        type="button"
        aria-label={`Actions for ${row.id}`}
        onClick={event => {
          event.stopPropagation();
          onToggle();
        }}
        className="rounded p-1 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800"
      >
        <MoreVertical className="h-3.5 w-3.5" />
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-50 w-48 rounded-lg border border-gray-200 bg-white p-1 text-left shadow-xl">
          <button type="button" onClick={event => { event.stopPropagation(); onEdit(); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[10px] text-gray-700 hover:bg-gray-50">
            <Pencil className="h-3 w-3" /> Edit renewal
          </button>
          {row.renewalStatus === "Draft" && onConfirmDraft ? (
            <button type="button" onClick={event => { event.stopPropagation(); onConfirmDraft(); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[10px] font-medium text-blue-700 hover:bg-blue-50">
              <Check className="h-3 w-3 text-blue-600" /> Approve renewal
            </button>
          ) : (
            <button type="button" onClick={event => { event.stopPropagation(); onRenew(); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[10px] text-gray-700 hover:bg-gray-50">
              <Check className="h-3 w-3 text-emerald-600" /> Mark as renewed
            </button>
          )}
          <button type="button" onClick={event => { event.stopPropagation(); onRemove(); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[10px] text-rose-600 hover:bg-rose-50">
            <Archive className="h-3 w-3" /> Archive renewal
          </button>
        </div>
      )}
    </div>
  );
}

export default function MyRenewalsPage() {
  const { user, isClientPortalUser } = useAuth();
  const { isSuperAdmin } = usePermissions();
  const portalClientId = isClientPortalUser ? user?.clientId : undefined;
  const { orders: liveOrders } = useMyOrders();
  const [activeTab, setActiveTab] = useState<(typeof TABS)[number]>("Overview");
  const [renewals, setRenewals] = useState<Renewal[]>(() => readStoredRenewals(RENEWALS_STORAGE_KEY));
  const [renewalHistory, setRenewalHistory] = useState<Renewal[]>(() => readStoredRenewals(RENEWAL_HISTORY_STORAGE_KEY));
  const [archivedRenewals, setArchivedRenewals] = useState<Renewal[]>(() => readStoredRenewals(ARCHIVED_RENEWALS_STORAGE_KEY));
  const [liveClients, setLiveClients] = useState<StoredClient[]>(() => getClients().filter(item => !isSharedClient(item.id)));
  const [liveCatalog, setLiveCatalog] = useState<CatalogProduct[]>(() => getCatalogProducts());
  const [liveUsers, setLiveUsers] = useState<NidoUser[]>(() => getUsers());
  const [livePortalUsers, setLivePortalUsers] = useState<PortalUser[]>(() => getPortalUsers());
  const [liveInvoices, setLiveInvoices] = useState<StoredInvoice[]>(() => getInvoices());
  const [client, setClient] = useState("All Clients");
  const [status, setStatus] = useState("All Statuses");
  const [renewalStatus, setRenewalStatus] = useState("All");
  const [licenseType, setLicenseType] = useState("All");
  const [dateRange, setDateRange] = useState("Select Range");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [autoRenewOnly, setAutoRenewOnly] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [sortField, setSortField] = useState<"id" | "dueDate">("id");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [searchParams, setSearchParams] = useSearchParams();
  const [showNewRenewal, setShowNewRenewal] = useState(() => {
    if (isClientPortalUser) return false;
    const v = searchParams.get("view");
    return v === "new" || v === "success" || v === "edit";
  });
  const [showArchivedRenewals, setShowArchivedRenewals] = useState(() => {
    if (isClientPortalUser) return false;
    return searchParams.get("view") === "archived";
  });
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [editingRenewal, setEditingRenewal] = useState<Renewal | undefined>();
  const [selectedRenewal, setSelectedRenewal] = useState<Renewal | undefined>();
  const [actionMenuId, setActionMenuId] = useState<string | null>(null);
  const [orderStatusVersion, setOrderStatusVersion] = useState(0);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const visibleClients = useMemo(
    () => (portalClientId ? liveClients.filter(item => item.id === portalClientId) : liveClients),
    [liveClients, portalClientId],
  );
  const liveWizardOrders = useMemo(() => {
    const editingSubOrderId = String(editingRenewal?.subOrderId || "").trim();
    const renewedSubOrderIds = new Set(
      renewals
        .map(r => String(r.subOrderId || "").trim())
        .filter(id => Boolean(id) && id !== editingSubOrderId),
    );
    return createRenewalWizardOrders(liveOrders, liveCatalog)
      .filter(order =>
        visibleClients.some(clientRecord =>
          (clientRecord.id && order.clientId && clientRecord.id === order.clientId) ||
          (clientRecord.name && order.client && clientRecord.name.trim().toLowerCase() === order.client.trim().toLowerCase()),
        ),
      )
      .map(order => {
        const remainingSubOrders = order.subOrders.filter(subOrder => !renewedSubOrderIds.has(subOrder.id));
        return {
          ...order,
          subOrders: remainingSubOrders,
          products: remainingSubOrders.flatMap(subOrder => subOrder.products),
        };
      })
      .filter(order => order.subOrders.length > 0);
  }, [liveCatalog, visibleClients, liveOrders, renewals, editingRenewal?.subOrderId, orderStatusVersion]);
  const liveWizardInitialValues = useMemo(() => {
    if (editingRenewal) {
      const parsedUnitPrice = editingRenewal.unitPrice ||
        (() => {
          const amt = Number(String(editingRenewal.amount || "0").replace(/[^0-9.]/g, "")) || 0;
          const qty = Number(editingRenewal.quantity || editingRenewal.seats || 1) || 1;
          const yrs = renewalTermYears(editingRenewal.renewalTerm || "1 Year") || 1;
          return amt > 0 ? String(Math.round((amt / (qty * yrs)) * 100) / 100) : "";
        })();
      return {
        ...createInitialRenewalWizardValues(),
        client: editingRenewal.client,
        order: editingRenewal.orderId || "",
        subOrders: editingRenewal.subOrderId ? [editingRenewal.subOrderId] : [],
        product: editingRenewal.product,
        brand: editingRenewal.brand,
        licenseType: editingRenewal.licenseType,
        orderDate: formatSourceDate(editingRenewal.orderDate),
        deliveryDate: formatSourceDate(editingRenewal.deliveryDate),
        currentExpiryDate: formatSourceDate(editingRenewal.currentExpiryDate),
        renewalStartDate: formatSourceDate(editingRenewal.renewalStartDate),
        renewalTerm: editingRenewal.renewalTerm || "1 Year",
        quantity: editingRenewal.quantity || editingRenewal.seats || "1",
        unitPrice: parsedUnitPrice,
        contractNo: editingRenewal.contractNo || "",
        purchaseOrderNo: editingRenewal.purchaseOrderNo || "",
        autoRenew: editingRenewal.autoRenew === "Enabled",
        reminders: editingRenewal.reminders?.length ? editingRenewal.reminders : ["30"],
        notifyTo: editingRenewal.notifyTo || [],
        notificationMessage: editingRenewal.notificationMessage || "",
        notes: editingRenewal.notes || "",
      };
    }
    return {
      ...createInitialRenewalWizardValues(),
      ...(isClientPortalUser && visibleClients.length === 1 ? { client: visibleClients[0].name } : {}),
    };
  }, [isClientPortalUser, visibleClients, editingRenewal]);

  useEffect(() => {
    const reloadLiveSources = () => {
      setLiveClients(getClients().filter(item => !isSharedClient(item.id)));
      setLiveCatalog(getCatalogProducts());
    };
    const reloadLiveRecipients = () => {
      setLiveUsers(getUsers());
      setLivePortalUsers(getPortalUsers());
    };
    const reloadInvoices = () => setLiveInvoices(getInvoices());
    const reloadStoredRenewals = (event?: StorageEvent) => {
      if (!event || event.key === RENEWALS_STORAGE_KEY || event.key === null) {
        setRenewals(readStoredRenewals(RENEWALS_STORAGE_KEY));
      }
      if (!event || event.key === RENEWAL_HISTORY_STORAGE_KEY || event.key === null) {
        setRenewalHistory(readStoredRenewals(RENEWAL_HISTORY_STORAGE_KEY));
      }
    };
    const refreshAllLiveData = () => {
      reloadLiveSources();
      reloadLiveRecipients();
      reloadInvoices();
      reloadStoredRenewals();
      setOrderStatusVersion(current => current + 1);
    };
    if (!isClientsHydrated()) {
      void hydrateClientsFromSupabase().catch(() => {});
    }
    if (!isCatalogHydrated()) {
      void hydrateMasterCatalogueFromSupabase().catch(() => {});
    }
    window.dispatchEvent(new Event("nidoOrdersRefreshRequested"));
    const onStorage = (event: StorageEvent) => {
      const key = event.key;
      if (key === null || key === "nido_config_users" || key === "nido_portal_users") reloadLiveRecipients();
      if (key === null || key === "nido_sales_invoices") reloadInvoices();
      reloadStoredRenewals(event);
      if (key === null || key?.startsWith("nido_subitems_")) {
        setOrderStatusVersion(current => current + 1);
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshAllLiveData();
    };
    window.addEventListener("nidoClientsUpdated", reloadLiveSources);
    window.addEventListener("catalogUpdated", reloadLiveSources);
    window.addEventListener(NIDO_USERS_EVENT, reloadLiveRecipients);
    window.addEventListener("nidoPortalUsersUpdated", reloadLiveRecipients);
    window.addEventListener("nidoInvoicesUpdated", reloadInvoices);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refreshAllLiveData);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const reloadOrderStatuses = () => setOrderStatusVersion(current => current + 1);
    window.addEventListener("orderSubItemsUpdated", reloadOrderStatuses);
    return () => {
      window.removeEventListener("nidoClientsUpdated", reloadLiveSources);
      window.removeEventListener("catalogUpdated", reloadLiveSources);
      window.removeEventListener(NIDO_USERS_EVENT, reloadLiveRecipients);
      window.removeEventListener("nidoPortalUsersUpdated", reloadLiveRecipients);
      window.removeEventListener("nidoInvoicesUpdated", reloadInvoices);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refreshAllLiveData);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("orderSubItemsUpdated", reloadOrderStatuses);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void hasAuthenticatedSupabaseSession().then(async (authed) => {
      if (!authed) return;
      try {
        const rows = await fetchClientRenewalsFromSupabase(portalClientId);
        if (!active) return;
        if (rows.length === 0) {
          if (isClientPortalUser) {
            setRenewals([]);
            setRenewalHistory([]);
            setArchivedRenewals([]);
          }
          return;
        }
        const mapped: Renewal[] = rows.map((r, index) => {
          const displayId = r.license_ref && /^REN-\d+$/i.test(r.license_ref.trim())
            ? formatRenewalCode(r.license_ref.trim())
            : `REN-${String(index + 1).padStart(5, "0")}`;
          mergeRenewalActivityFromSupabase(displayId, r.history);
          syncRenewalNotesFromSupabase(displayId, r.notes);
          const mappedReminders = Array.isArray(r.reminder_days_list) && r.reminder_days_list.length > 0
            ? r.reminder_days_list.filter(d => Number(d) > 0).map(d => String(d))
            : r.reminder_days && Number(r.reminder_days) > 0
              ? [String(r.reminder_days)]
              : r.status === "Draft"
                ? []
                : undefined;
          return {
            id: displayId,
            supabaseId: r.id,
            product: r.product_name,
            brand: (r.brand || "other") as Renewal["brand"],
            client: r.client_name,
            clientId: r.client_id,
            licenseType: r.license_type,
            seats: r.seats,
            dueDate: r.renewal_date || "",
            dueIn: "",
            amount: `₹${Number(r.amount || 0).toLocaleString("en-IN")}`,
            renewalStatus: resolveLiveRenewalStatus(r.status, r.renewal_date || "", mappedReminders),
            autoRenew: r.auto_renew,
            orderId: r.order_id ?? undefined,
            subOrderId: r.sub_order_id ?? undefined,
            currentExpiryDate: r.current_expiry_date ?? undefined,
            renewalStartDate: r.renewal_start_date ?? undefined,
            renewalTerm: r.renewal_term,
            createdAt: r.created_at || undefined,
            deliveryDate: r.created_at ? r.created_at.slice(0, 10) : undefined,
            reminders: mappedReminders,
            notifyTo: Array.isArray(r.notify_to) ? r.notify_to : undefined,
            notificationMessage: r.notification_message ?? undefined,
            archived: Boolean(r.archived),
            archivedAt: r.archived_at ?? undefined,
            assignedToName: r.assigned_to_name ?? undefined,
            assignedToEmail: r.assigned_to_email ?? undefined,
          };
        });
        setRenewals(mapped.filter(item => !item.archived && item.renewalStatus !== "Renewed"));
        setRenewalHistory(
          mapped
            .filter(item => !item.archived && item.renewalStatus === "Renewed")
            .map(item => ({ ...item, dueIn: item.dueIn || "Renewed" })),
        );
        setArchivedRenewals(mapped.filter(item => item.archived));
        if (!isClientPortalUser) {
          void processRenewalRemindersInSupabase();
        }
      } catch {
        // Keep local fallback
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const syncLiveFromSupabase = () => {
      void hasAuthenticatedSupabaseSession().then(async (authed) => {
        if (!authed || !active) return;
        try {
          const rows = await fetchClientRenewalsFromSupabase(portalClientId);
          if (!active) return;
          if (rows.length === 0) {
            if (isClientPortalUser) {
              setRenewals([]);
              setRenewalHistory([]);
              setArchivedRenewals([]);
            }
            return;
          }
          const mapped: Renewal[] = rows.map((r, index) => {
            const displayId = r.license_ref && /^REN-\d+$/i.test(r.license_ref.trim())
              ? formatRenewalCode(r.license_ref.trim())
              : `REN-${String(index + 1).padStart(5, "0")}`;
            mergeRenewalActivityFromSupabase(displayId, r.history);
            syncRenewalNotesFromSupabase(displayId, r.notes);
            const liveMappedReminders = Array.isArray(r.reminder_days_list) && r.reminder_days_list.length > 0
              ? r.reminder_days_list.filter(d => Number(d) > 0).map(d => String(d))
              : r.reminder_days && Number(r.reminder_days) > 0
                ? [String(r.reminder_days)]
                : r.status === "Draft"
                  ? []
                  : undefined;
            return {
              id: displayId,
              supabaseId: r.id,
              product: r.product_name,
              brand: (r.brand || "other") as Renewal["brand"],
              client: r.client_name,
              clientId: r.client_id,
              licenseType: r.license_type,
              seats: r.seats,
              dueDate: r.renewal_date || "",
              dueIn: "",
              amount: `₹${Number(r.amount || 0).toLocaleString("en-IN")}`,
              renewalStatus: resolveLiveRenewalStatus(r.status, r.renewal_date || "", liveMappedReminders),
              autoRenew: r.auto_renew,
              orderId: r.order_id ?? undefined,
              subOrderId: r.sub_order_id ?? undefined,
              currentExpiryDate: r.current_expiry_date ?? undefined,
              renewalStartDate: r.renewal_start_date ?? undefined,
              renewalTerm: r.renewal_term,
              createdAt: r.created_at || undefined,
              deliveryDate: r.created_at ? r.created_at.slice(0, 10) : undefined,
              reminders: liveMappedReminders,
              notifyTo: Array.isArray(r.notify_to) ? r.notify_to : undefined,
              notificationMessage: r.notification_message ?? undefined,
              archived: Boolean(r.archived),
              archivedAt: r.archived_at ?? undefined,
              assignedToName: r.assigned_to_name ?? undefined,
              assignedToEmail: r.assigned_to_email ?? undefined,
            };
          });
          setRenewals(mapped.filter(item => !item.archived && item.renewalStatus !== "Renewed"));
          setRenewalHistory(
            mapped
              .filter(item => !item.archived && item.renewalStatus === "Renewed")
              .map(item => ({ ...item, dueIn: item.dueIn || "Renewed" })),
          );
          setArchivedRenewals(mapped.filter(item => item.archived));
        } catch {
          // Keep cached state if offline
        }
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") syncLiveFromSupabase();
    };
    window.addEventListener("nidoRenewalsUpdated", syncLiveFromSupabase);
    window.addEventListener("focus", syncLiveFromSupabase);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.removeEventListener("nidoRenewalsUpdated", syncLiveFromSupabase);
      window.removeEventListener("focus", syncLiveFromSupabase);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [portalClientId]);

  useEffect(() => {
    if (isClientPortalUser || liveOrders.length === 0) return;
    const existingSubOrderIds = new Set(
      [...renewals, ...renewalHistory, ...archivedRenewals]
        .map(r => String(r.subOrderId || "").trim())
        .filter(Boolean),
    );
    const missingDrafts: Renewal[] = [];
    const baseRecords = [...renewals, ...renewalHistory, ...archivedRenewals];

    for (const order of liveOrders) {
      const savedSubState = getSavedSubOrderState(order.id);
      const items = order.cartItems || [];
      items.forEach((item, index) => {
        const subOrderId = item.subOrderId || `SO-${order.id}-${String(index + 1).padStart(3, "0")}`;
        if (existingSubOrderIds.has(subOrderId)) return;

        const itemObj = item as unknown as Record<string, unknown>;
        const localState = savedSubState[subOrderId];
        const statusStr = String(
          itemObj.itemStatus || itemObj.status || localState?.itemStatus || localState?.status || order.status || "",
        ).trim().toLowerCase();
        if (statusStr !== "activated & completed") return;

        const productCode = String(itemObj.productCode || itemObj.skuCode || itemObj.masterProductCode || "").trim().toLowerCase();
        const catalogProduct = liveCatalog.find(product =>
          productCode && [product.masterProductCode, product.skuCode]
            .some(code => String(code || "").trim().toLowerCase() === productCode),
        );
        if (!isDigitalDocumentProduct({
          ...item,
          productType: item.productType || catalogProduct?.productType,
          physicalType: item.physicalType || catalogProduct?.physicalType,
          category: item.category || catalogProduct?.category,
        })) return;

        existingSubOrderIds.add(subOrderId);
        const today = new Date();
        const toIso = (d: Date) =>
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const itemTenure = extractTenureFromConfiguration(
          (item as { configuration?: Record<string, unknown> }).configuration,
          (item as { renewalTerm?: string }).renewalTerm,
        ) || "1 Year";
        const activatedBaseIso =
          formatSourceDate((item as { deliveredAt?: string }).deliveredAt) ||
          formatSourceDate(savedSubOrderState[subOrderId]?.updatedOn) ||
          toIso(today);
        const currentExpiryIso = addTenureToIsoDate(activatedBaseIso, itemTenure) || toIso(today);
        const renewalStartIso = addDaysToIsoDate(currentExpiryIso, 1) || toIso(today);
        const nextExpiryIso = addTenureToIsoDate(renewalStartIso, itemTenure) || currentExpiryIso;
        const qtyNum = Number(item.quantity) || 1;
        const unitPriceNum = resolveOrderItemUnitPriceInclusive(item, catalogProduct?.price);
        const total = qtyNum * unitPriceNum;
        const assignedName =
          order.assigned && order.assigned !== "Unassigned" && order.assigned !== "Assignment pending"
            ? order.assigned
            : user?.name;

        missingDrafts.push({
          id: nextRenewalId([...baseRecords, ...missingDrafts]),
          product: item.name,
          brand: normalizeRenewalBrand(item.name || catalogProduct?.brand),
          client: order.client,
          clientId: order.clientId,
          licenseType: item.productType || catalogProduct?.productType || "Digital License",
          seats: String(qtyNum),
          dueDate: wizardDateLabel(nextExpiryIso),
          dueIn: "Draft — awaiting confirmation",
          amount: formatCurrencyAmount(String(total)),
          renewalStatus: "Draft",
          autoRenew: "Disabled",
          orderId: order.id,
          subOrderId,
          orderDate: formatSourceDate(order.orderDate) || toIso(today),
          deliveryDate: toIso(today),
          currentExpiryDate: currentExpiryIso,
          renewalStartDate: renewalStartIso,
          renewalTerm: itemTenure,
          quantity: String(qtyNum),
          unitPrice: String(unitPriceNum),
          reminders: [],
          notifyTo: [],
          createdAt: today.toISOString(),
          createdBy: assignedName || "NIDO Staff",
          assignedToName: assignedName || undefined,
        });
      });
    }

    if (missingDrafts.length > 0) {
      setRenewals(current => [...missingDrafts, ...current]);
    }

    // Backfill any existing ₹0 renewal rows from their source order item's Order Details price
    const zeroAmountUpdates = new Map<string, { amount: string; unitPrice: string }>();
    for (const r of renewals) {
      const parsedAmt = Number(String(r.amount || "0").replace(/[^0-9.]/g, "")) || 0;
      if (parsedAmt > 0 || !r.orderId) continue;
      const srcOrder = liveOrders.find(o => o.id === r.orderId);
      if (!srcOrder) continue;
      const items = srcOrder.cartItems || [];
      const matchedItem = items.find((it, idx) => {
        const subId = it.subOrderId || `SO-${srcOrder.id}-${String(idx + 1).padStart(3, "0")}`;
        return (r.subOrderId && subId === r.subOrderId) ||
          normalizeCatalogProductName(it.name) === normalizeCatalogProductName(r.product);
      });
      if (!matchedItem) continue;
      const unitPriceNum = resolveOrderItemUnitPriceInclusive(matchedItem);
      if (unitPriceNum <= 0) continue;
      const qtyNum = Number(r.quantity || r.seats || matchedItem.quantity || 1) || 1;
      const total = qtyNum * unitPriceNum;
      zeroAmountUpdates.set(r.id, {
        amount: formatCurrencyAmount(String(total)),
        unitPrice: String(unitPriceNum),
      });
    }
    if (zeroAmountUpdates.size > 0) {
      setRenewals(current =>
        current.map(r => {
          const patch = zeroAmountUpdates.get(r.id);
          return patch ? { ...r, ...patch } : r;
        }),
      );
    }

    // Backfill legacy renewals that were created with the old (today + 1 day) placeholder expiry
    const legacyDateUpdates = new Map<string, Partial<Renewal>>();
    for (const r of renewals) {
      if (!r.orderId) continue;
      const srcOrder = liveOrders.find(o => o.id === r.orderId);
      if (!srcOrder) continue;
      const items = srcOrder.cartItems || [];
      const matchedItem = items.find((it, idx) => {
        const subId = it.subOrderId || `SO-${srcOrder.id}-${String(idx + 1).padStart(3, "0")}`;
        return (r.subOrderId && subId === r.subOrderId) ||
          normalizeCatalogProductName(it.name) === normalizeCatalogProductName(r.product);
      });
      const subState = r.subOrderId ? getSavedSubOrderState(srcOrder.id)[r.subOrderId] : undefined;
      const activatedBaseIso =
        formatSourceDate((matchedItem as { deliveredAt?: string } | undefined)?.deliveredAt) ||
        formatSourceDate(subState?.updatedOn) ||
        formatSourceDate(r.deliveryDate) ||
        formatSourceDate(r.createdAt?.slice(0, 10)) ||
        formatSourceDate(srcOrder.orderDate);
      if (!activatedBaseIso) continue;
      const tenure =
        extractTenureFromConfiguration(
          (matchedItem as { configuration?: Record<string, unknown> } | undefined)?.configuration,
          r.renewalTerm,
        ) || "1 Year";
      const existingExpIso = formatSourceDate(r.currentExpiryDate);
      const baseMs = Date.parse(`${activatedBaseIso}T00:00:00Z`);
      const expMs = existingExpIso ? Date.parse(`${existingExpIso}T00:00:00Z`) : NaN;
      const diffDays = Number.isFinite(expMs) ? Math.round((expMs - baseMs) / 86_400_000) : 0;
      // Only repair if currentExpiryDate is missing or within 2 days of activation (old placeholder) while tenure > 2 days
      if (!existingExpIso || (diffDays >= 0 && diffDays <= 2 && tenureDurationYears(tenure) > 0.01)) {
        const newExpiryIso = addTenureToIsoDate(activatedBaseIso, tenure);
        const newStartIso = newExpiryIso ? addDaysToIsoDate(newExpiryIso, 1) : "";
        const newDueIso = newStartIso ? addTenureToIsoDate(newStartIso, tenure) : "";
        if (newExpiryIso && newStartIso && newDueIso) {
          legacyDateUpdates.set(r.id, {
            currentExpiryDate: newExpiryIso,
            renewalStartDate: newStartIso,
            dueDate: wizardDateLabel(newDueIso),
            renewalTerm: tenure,
            renewalStatus: r.renewalStatus === "Draft" ? "Draft" : getRenewalStatus(newDueIso, r.reminders),
          });
        }
      }
    }
    if (legacyDateUpdates.size > 0) {
      setRenewals(current =>
        current.map(r => {
          const patch = legacyDateUpdates.get(r.id);
          return patch ? { ...r, ...patch } : r;
        }),
      );
    }
  }, [isClientPortalUser, liveOrders, liveCatalog, renewals, renewalHistory, archivedRenewals, user?.name]);

  useEffect(() => {
    window.localStorage.setItem(RENEWALS_STORAGE_KEY, JSON.stringify(renewals));
    window.localStorage.setItem(ARCHIVED_RENEWALS_STORAGE_KEY, JSON.stringify(archivedRenewals));
    if (isClientPortalUser) return;
    runBackgroundSupabaseSync("client renewals", async () => {
      if (!(await hasAuthenticatedSupabaseSession())) return;
      const allToSync = [
        ...renewals.map(r => ({ ...r, archived: false, archivedAt: undefined })),
        ...renewalHistory.map(r => ({ ...r, renewalStatus: "Renewed" as RenewalStatus, archived: false, archivedAt: undefined })),
        ...archivedRenewals.map(r => ({ ...r, archived: true })),
      ];
      await Promise.all(
        allToSync
          .filter((r) => r.clientId && isValidUuid(r.clientId))
          .map((r) => {
            const reminderDaysList = (r.reminders || [])
              .map(v => Number.parseInt(String(v), 10))
              .filter(n => Number.isFinite(n) && n > 0);
            const isDraft = r.renewalStatus === "Draft";
            const notifyToEmails = (r.notifyTo || [])
              .map(e => String(e || "").trim().toLowerCase())
              .filter(e => e.includes("@"));
            return upsertClientRenewalInSupabase({
              id: r.supabaseId || r.id,
              license_ref: formatRenewalCode(r.id),
              client_id: r.clientId!,
              client_name: r.client,
              order_id: r.orderId ?? null,
              sub_order_id: r.subOrderId ?? null,
              product_name: r.product,
              brand: r.brand,
              license_type: r.licenseType || "",
              seats: r.seats || "",
              renewal_date: r.dueDate || null,
              current_expiry_date: r.currentExpiryDate || null,
              renewal_start_date: r.renewalStartDate || null,
              renewal_term: r.renewalTerm || "",
              amount: Number(String(r.amount || "0").replace(/[^0-9.]/g, "")) || 0,
              auto_renew: r.autoRenew,
              status: r.renewalStatus,
              reminder_days: reminderDaysList[0] ?? (isDraft ? 0 : 30),
              reminder_days_list: reminderDaysList.length > 0 ? reminderDaysList : (isDraft ? [] : [30]),
              notify_to: notifyToEmails,
              notification_message: r.notificationMessage || "",
              archived: Boolean(r.archived),
              archived_at: r.archived ? (r.archivedAt || new Date().toISOString()) : null,
              assigned_to_name: r.assignedToName || null,
              assigned_to_email: r.assignedToEmail || null,
            });
          }),
      );
      void processRenewalRemindersInSupabase();
    });
  }, [renewals, renewalHistory, archivedRenewals]);

  useEffect(() => {
    window.localStorage.setItem(RENEWAL_HISTORY_STORAGE_KEY, JSON.stringify(renewalHistory));
  }, [renewalHistory]);

  useEffect(() => {
    if (!actionMenuId && !headerMenuOpen) return;

    const closeMenuOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element) {
        if (!target.closest("[data-renewal-action-menu]")) setActionMenuId(null);
        if (!target.closest("[data-renewal-header-menu]")) setHeaderMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", closeMenuOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeMenuOnOutsidePointer);
  }, [actionMenuId, headerMenuOpen]);

  const portalClientName = useMemo(
    () => (portalClientId ? liveClients.find(item => item.id === portalClientId)?.name || "" : ""),
    [portalClientId, liveClients],
  );

  const canViewRenewalRow = (row: Renewal) => {
    if (isClientPortalUser) {
      if (row.renewalStatus === "Draft") return false;
      if (!portalClientId) return false;
      if (row.clientId) return row.clientId === portalClientId;
      return Boolean(
        portalClientName &&
          row.client.trim().toLowerCase() === portalClientName.trim().toLowerCase(),
      );
    }
    return true;
  };

  const activeRows = (
    activeTab === "Renewal History"
      ? renewalHistory
      : renewals.filter(item => item.renewalStatus !== "Renewed")
  ).filter(canViewRenewalRow);

  const filteredRenewals = useMemo(() => {
    return activeRows.filter((row) => {
      const search = query.trim().toLowerCase();
      const matchesQuery =
        !search ||
        row.id.toLowerCase().includes(search) ||
        row.product.toLowerCase().includes(search) ||
        row.client.toLowerCase().includes(search) ||
        row.licenseType.toLowerCase().includes(search) ||
        row.amount.toLowerCase().includes(search);
      const matchesClient = client === "All Clients" || row.client.includes(client);
      const matchesStatus = status === "All Statuses" || row.autoRenew === status;
      const matchesRenewalStatus =
        renewalStatus === "All" || row.renewalStatus === renewalStatus;
      const matchesLicenseType =
        licenseType === "All" || row.licenseType.includes(licenseType);
      const dueDays = getDueDays(row);
      const matchesDateRange =
        dateRange === "Select Range" ||
        (dateRange === "Next 30 Days" && dueDays >= 0 && dueDays <= 30) ||
        (dateRange === "Next 60 Days" && dueDays >= 0 && dueDays <= 60) ||
        (dateRange === "This Year" && dueDays >= 0);
      const matchesTab =
        activeTab === "Overview" ||
        activeTab === "Calendar View" ||
        activeTab === "Renewal History" ||
        (activeTab === "Upcoming Renewals" && dueDays >= 0 && dueDays <= 30) ||
        (activeTab === "Expiring Soon" && dueDays >= 0 && dueDays <= 60) ||
        (activeTab === "Auto Renewals" && row.autoRenew === "Enabled");
      return (
        matchesQuery &&
        matchesClient &&
        matchesStatus &&
        matchesRenewalStatus &&
        matchesLicenseType &&
        matchesDateRange &&
        matchesTab &&
        (!autoRenewOnly || row.autoRenew === "Enabled")
      );
    });
  }, [activeRows, activeTab, autoRenewOnly, client, dateRange, licenseType, query, renewalStatus, status]);

  const sortedRenewals = useMemo(
    () => [...filteredRenewals].sort((first, second) => {
      if (sortField === "id") {
        const numDiff = parseRenewalNumericId(first.id) - parseRenewalNumericId(second.id);
        const cmp = numDiff !== 0 ? numDiff : first.id.localeCompare(second.id);
        return sortDirection === "asc" ? cmp : -cmp;
      }
      const firstTime = new Date(first.dueDate).getTime();
      const secondTime = new Date(second.dueDate).getTime();
      const validFirst = Number.isFinite(firstTime);
      const validSecond = Number.isFinite(secondTime);
      let difference = 0;
      if (validFirst && validSecond) {
        difference = firstTime - secondTime;
      } else if (validFirst !== validSecond) {
        difference = validFirst ? -1 : 1;
      }
      if (difference === 0) {
        difference = parseRenewalNumericId(first.id) - parseRenewalNumericId(second.id);
      }
      return sortDirection === "asc" ? difference : -difference;
    }),
    [filteredRenewals, sortField, sortDirection],
  );
  const totalPages = Math.max(1, Math.ceil(sortedRenewals.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleRows = sortedRenewals.slice((safePage - 1) * pageSize, safePage * pageSize);
  const calendarCells = useMemo(() => {
    const firstDay = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1).getDay();
    return Array.from({ length: 42 }, (_, index) => new Date(
      calendarMonth.getFullYear(),
      calendarMonth.getMonth(),
      index - firstDay + 1,
    ));
  }, [calendarMonth]);

  const scopedRenewals = useMemo(() => renewals.filter(canViewRenewalRow), [renewals, isClientPortalUser, portalClientId, portalClientName]);
  const scopedHistory = useMemo(() => renewalHistory.filter(canViewRenewalRow), [renewalHistory, isClientPortalUser, portalClientId, portalClientName]);

  const metrics = [
    {
      label: "Total Renewals",
      value: scopedRenewals.length + scopedHistory.length,
      note: "All time",
      icon: CalendarDays,
      iconClass: "bg-blue-50 text-blue-600",
      onClick: () => {
        setActiveTab("Overview");
        setRenewalStatus("All");
        setPage(1);
      },
    },
    {
      label: "Upcoming Renewals",
      value: scopedRenewals.filter(row => row.renewalStatus === "Activated" || row.renewalStatus === "Upcoming").length,
      note: "Active & upcoming",
      icon: Clock3,
      iconClass: "bg-emerald-50 text-emerald-600",
      onClick: () => {
        setActiveTab("Overview");
        setRenewalStatus("Activated");
        setPage(1);
      },
    },
    {
      label: "Due Soon",
      value: scopedRenewals.filter(row => row.renewalStatus === "Due Soon").length,
      note: "In reminder window",
      icon: CalendarDays,
      iconClass: "bg-amber-50 text-amber-600",
      onClick: () => {
        setActiveTab("Overview");
        setRenewalStatus("Due Soon");
        setPage(1);
      },
    },
    {
      label: "Overdue",
      value: scopedRenewals.filter(row => row.renewalStatus === "Overdue").length,
      note: "Past due",
      icon: AlertTriangle,
      iconClass: "bg-rose-50 text-rose-600",
      onClick: () => {
        setActiveTab("Overview");
        setRenewalStatus("Overdue");
        setPage(1);
      },
    },
    {
      label: "Renewal Completed",
      value: scopedHistory.length,
      note: "Marked as renewed",
      icon: CheckCircle2,
      iconClass: "bg-teal-50 text-teal-600",
      onClick: () => {
        setActiveTab("Renewal History");
        setRenewalStatus("All");
        setPage(1);
      },
    },
  ];

  const saveRenewal = (values: RenewalFormValues) => {
    const dueDays = Math.ceil((new Date(`${values.dueDate}T00:00:00`).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    const renewal: Renewal = {
      ...values,
      id: editingRenewal?.id ?? nextRenewalId([...renewals, ...renewalHistory, ...archivedRenewals]),
      clientId: editingRenewal?.clientId ?? liveClients.find(item => item.name === values.client)?.id,
      createdAt: editingRenewal?.createdAt ?? new Date().toISOString(),
      dueDate: displayDateFromInputDate(values.dueDate),
      dueIn: dueDays < 0 ? `Overdue by ${Math.abs(dueDays)} days` : `Due in ${dueDays} days`,
      renewalStatus: getRenewalStatus(values.dueDate),
    };
    if (editingRenewal) {
      setRenewals(current => current.map(row => row.id === renewal.id ? renewal : row));
    } else {
      setRenewals(current => [renewal, ...current]);
    }
    setShowNewRenewal(false);
    setEditingRenewal(undefined);
  };

  const createRenewalFromWizard = (
    values: RenewalWizardValues,
    selectedItems: RenewalWizardSelectedProduct[],
  ): Renewal[] => {
    const createdAt = new Date().toISOString();
    const baseRecords = [...renewals, ...renewalHistory, ...archivedRenewals];
    const generatedRenewals: Renewal[] = [];
    selectedItems.forEach(({ subOrderId, product }) => {
      const renewalStartDate = values.renewalStartDate || product.renewalStartDate;
      const renewalTerm = values.renewalTerm || product.renewalTerm;
      const dueDateInput = wizardNextExpiryDate(renewalStartDate, renewalTerm);
      const dueDays = Math.ceil((new Date(`${dueDateInput}T00:00:00`).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
      const quantity = renewalProductQuantity(product, values, selectedItems.length);
      const unitPrice = renewalProductUnitPrice(product, values, selectedItems.length);
      const total = (Number(quantity) || 0) * (Number(unitPrice) || 0) * renewalTermYears(renewalTerm);

      const effectiveReminders = values.reminders.length ? values.reminders : product.reminders;
      generatedRenewals.push({
        id: nextRenewalId([...baseRecords, ...generatedRenewals]),
        product: product.name,
        brand: product.brand,
        client: values.client,
        clientId: liveWizardOrders.find(order => order.id === values.order)?.clientId
          ?? liveClients.find(item => item.name === values.client)?.id,
        licenseType: product.licenseType,
        seats: quantity,
        dueDate: wizardDateLabel(dueDateInput),
        dueIn: dueDays < 0 ? `Overdue by ${Math.abs(dueDays)} days` : `Due in ${dueDays} days`,
        amount: formatCurrencyAmount(String(total)),
        renewalStatus: getRenewalStatus(dueDateInput, effectiveReminders),
        autoRenew: values.autoRenew ? "Enabled" : "Disabled",
        orderId: values.order,
        subOrderId,
        orderDate: values.orderDate,
        deliveryDate: values.deliveryDate,
        currentExpiryDate: product.currentExpiryDate || values.currentExpiryDate,
        renewalStartDate,
        renewalTerm,
        quantity,
        unitPrice,
        contractNo: values.contractNo || product.contractNo,
        purchaseOrderNo: values.purchaseOrderNo || product.purchaseOrderNo,
        reminders: values.reminders.length ? values.reminders : product.reminders,
        notifyTo: values.notifyTo,
        notificationMessage: values.notificationMessage || product.notificationMessage,
        notes: values.notes || product.notes,
        createdAt,
      });
    });
    setRenewals(current => [...generatedRenewals, ...current]);
    generatedRenewals.forEach(item => {
      appendRenewalActivity(item.id, `Renewal ${item.id} created for ${item.product} (${item.renewalTerm || "1 Year"}).`, {
        author: user?.name || user?.email || "System",
        role: user?.role,
        eventType: "created",
      });
    });
    return generatedRenewals;
  };

  const [approvingDraftRenewal, setApprovingDraftRenewal] = useState<Renewal | null>(null);
  const [cancellingDraftRenewal, setCancellingDraftRenewal] = useState<Renewal | null>(null);
  const [markingRenewedRow, setMarkingRenewedRow] = useState<Renewal | null>(null);

  const markRenewed = (row: Renewal, noteText: string) => {
    const trimmedNote = noteText.trim();
    if (!trimmedNote) return;
    const now = new Date();
    const dateStr =
      now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
      " " +
      now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const author = user?.name || user?.email || "System";
    try {
      const notesKey = `nido_renewal_notes_${row.id}`;
      const existingRaw = window.localStorage.getItem(notesKey);
      const existing = Array.isArray(JSON.parse(existingRaw || "[]")) ? JSON.parse(existingRaw || "[]") : [];
      window.localStorage.setItem(
        notesKey,
        JSON.stringify([
          {
            id: `n${Date.now()}`,
            author,
            date: dateStr,
            text: trimmedNote,
            visibility: "Internal Note",
          },
          ...existing,
        ]),
      );
    } catch {
      // Ignore storage errors
    }
    const renewedRow: Renewal = {
      ...row,
      renewalStatus: "Renewed",
      dueIn: `Renewed ${now.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" })}`,
    };
    setRenewals(current => current.filter(item => item.id !== row.id));
    setRenewalHistory(current => [
      renewedRow,
      ...current.filter(item => item.id !== row.id),
    ]);
    appendRenewalActivity(row.id, `Renewal ${row.id} marked as renewed. Note: ${trimmedNote}`, {
      author,
      role: user?.role,
      eventType: "renewed",
    });
    void persistSingleRenewalToSupabase(renewedRow);
    setMarkingRenewedRow(null);
    setActionMenuId(null);
    setSelectedRenewal(undefined);
    toast.success(`Renewal ${row.id} marked as renewed.`);
  };

  const buildRecipientsForRenewal = (target: Renewal): RenewalNotificationRecipient[] => {
    const recipients: RenewalNotificationRecipient[] = [];
    const addRec = (emailValue: string | undefined, name: string) => {
      const email = String(emailValue || "").trim();
      if (!email.includes("@")) return;
      recipients.push({ email, label: `${name || email} · ${email}` });
    };
    const matchedClient = liveClients.find(c =>
      (target.clientId && c.id === target.clientId) || c.name === target.client,
    );
    if (matchedClient) {
      addRec(matchedClient.email, matchedClient.contactName || `${matchedClient.name} (Client Admin)`);
      addRec(matchedClient.contactEmail, matchedClient.contactName || `${matchedClient.name} Contact`);
      addRec(matchedClient.billingEmail, `${matchedClient.name} Billing`);
      livePortalUsers
        .filter(pu => pu.status === "Active" && pu.clientId === matchedClient.id)
        .forEach(pu => addRec(pu.email, pu.name));
    }
    const relatedOrder = liveOrders.find(o => o.id === target.orderId);
    if (relatedOrder) {
      addRec(
        relatedOrder.requesterEmail,
        relatedOrder.requester ? `${relatedOrder.requester} (Order Creator)` : "Order Creator",
      );
      if (!relatedOrder.requesterEmail && (relatedOrder.requesterId || relatedOrder.requester)) {
        const matchedCreator =
          liveUsers.find(
            u =>
              u.status === "Active" &&
              ((relatedOrder.requesterId && u.id === relatedOrder.requesterId) ||
                (relatedOrder.requester &&
                  u.name.trim().toLowerCase() === relatedOrder.requester.trim().toLowerCase())),
          ) ||
          livePortalUsers.find(
            pu =>
              pu.status === "Active" &&
              ((relatedOrder.requesterId && pu.id === relatedOrder.requesterId) ||
                (relatedOrder.requester &&
                  pu.name.trim().toLowerCase() === relatedOrder.requester.trim().toLowerCase())),
          );
        if (matchedCreator) {
          addRec(matchedCreator.email, `${matchedCreator.name} (Order Creator)`);
        }
      }
    }
    return Array.from(new Map(recipients.map(r => [r.email.toLowerCase(), r])).values());
  };

  const persistSingleRenewalToSupabase = async (updatedRow: Renewal) => {
    const resolvedClientId =
      updatedRow.clientId ||
      liveClients.find(c => c.name === updatedRow.client)?.id;
    if (!resolvedClientId || !isValidUuid(resolvedClientId)) return;
    if (!(await hasAuthenticatedSupabaseSession())) return;
    const reminderDaysList = (updatedRow.reminders || [])
      .map(v => Number.parseInt(String(v), 10))
      .filter(n => Number.isFinite(n) && n > 0);
    const isDraft = updatedRow.renewalStatus === "Draft";
    const notifyToEmails = (updatedRow.notifyTo || [])
      .map(e => String(e || "").trim().toLowerCase())
      .filter(e => e.includes("@"));
    let notesPayload = updatedRow.notes || "";
    try {
      const rawNotes = window.localStorage.getItem(`nido_renewal_notes_${updatedRow.id}`);
      if (rawNotes) {
        const parsed = JSON.parse(rawNotes);
        if (Array.isArray(parsed) && parsed.length > 0) {
          notesPayload = JSON.stringify(parsed);
        }
      }
    } catch {
      // keep existing notesPayload
    }
    try {
      const saved = await upsertClientRenewalInSupabase({
        id: updatedRow.supabaseId || updatedRow.id,
        license_ref: formatRenewalCode(updatedRow.id),
        client_id: resolvedClientId,
        client_name: updatedRow.client,
        order_id: updatedRow.orderId ?? null,
        sub_order_id: updatedRow.subOrderId ?? null,
        product_name: updatedRow.product,
        brand: updatedRow.brand,
        license_type: updatedRow.licenseType || "",
        seats: updatedRow.seats || "",
        renewal_date: updatedRow.dueDate || null,
        current_expiry_date: updatedRow.currentExpiryDate || null,
        renewal_start_date: updatedRow.renewalStartDate || null,
        renewal_term: updatedRow.renewalTerm || "",
        amount: Number(String(updatedRow.amount || "0").replace(/[^0-9.]/g, "")) || 0,
        auto_renew: updatedRow.autoRenew,
        status: updatedRow.renewalStatus,
        reminder_days: reminderDaysList[0] ?? (isDraft ? 0 : 30),
        reminder_days_list: reminderDaysList.length > 0 ? reminderDaysList : (isDraft ? [] : [30]),
        notify_to: notifyToEmails,
        notification_message: updatedRow.notificationMessage || "",
        archived: Boolean(updatedRow.archived),
        archived_at: updatedRow.archived ? (updatedRow.archivedAt || new Date().toISOString()) : null,
        assigned_to_name: updatedRow.assignedToName || null,
        assigned_to_email: updatedRow.assignedToEmail || null,
        notes: notesPayload,
        history: readRenewalActivity(updatedRow.id),
      });
      if (saved?.id && saved.id !== updatedRow.supabaseId) {
        setRenewals(current => current.map(item => (item.id === updatedRow.id ? { ...item, supabaseId: saved.id } : item)));
        setSelectedRenewal(current => (current && current.id === updatedRow.id ? { ...current, supabaseId: saved.id } : current));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to sync ${updatedRow.id} to Supabase.`);
    }
  };

  const approveDraftWithSettings = (
    row: Renewal,
    payload: { reminders: string[]; notifyTo: string[]; notificationMessage: string },
  ) => {
    const dueDateIso = formatSourceDate(row.dueDate) || row.dueDate;
    const dueDays = Math.ceil((new Date(`${dueDateIso}T00:00:00`).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    const nextStatus: RenewalStatus = Number.isFinite(dueDays) ? getRenewalStatus(dueDateIso, payload.reminders) : "Activated";
    const dueInText = Number.isFinite(dueDays)
      ? (dueDays < 0 ? `Overdue by ${Math.abs(dueDays)} days` : `Due in ${dueDays} days`)
      : "Approved";
    const patch: Partial<Renewal> = {
      reminders: payload.reminders,
      notifyTo: payload.notifyTo,
      notificationMessage: payload.notificationMessage,
      renewalStatus: nextStatus,
      dueIn: dueInText,
    };
    const updatedRow: Renewal = { ...row, ...patch };
    setRenewals(current => current.map(item => (item.id === row.id ? updatedRow : item)));
    setSelectedRenewal(current => (current && current.id === row.id ? updatedRow : current));
    appendRenewalActivity(
      row.id,
      `Draft renewal ${row.id} approved. Status updated to ${nextStatus}. Reminders: ${payload.reminders.join(", ")} day(s) before expiry · Notify: ${payload.notifyTo.join(", ")}.`,
      {
        author: user?.name || user?.email || "System",
        role: user?.role,
        eventType: "confirmed",
      },
    );
    void persistSingleRenewalToSupabase(updatedRow);
    setApprovingDraftRenewal(null);
    setActionMenuId(null);
    toast.success(`Renewal ${row.id} approved.`);
  };

  const cancelDraftRenewal = (row: Renewal) => {
    const cancelledRow: Renewal = { ...row, archived: true, archivedAt: new Date().toISOString() };
    setRenewals(current => current.filter(item => item.id !== row.id));
    setRenewalHistory(current => current.filter(item => item.id !== row.id));
    setArchivedRenewals(current => [
      cancelledRow,
      ...current.filter(item => item.id !== row.id),
    ]);
    appendRenewalActivity(row.id, `Draft renewal ${row.id} cancelled.`, {
      author: user?.name || user?.email || "System",
      role: user?.role,
      eventType: "archived",
    });
    void persistSingleRenewalToSupabase(cancelledRow);
    setCancellingDraftRenewal(null);
    setActionMenuId(null);
    setSelectedRenewal(undefined);
    if (searchParams.get("view") === "detail") {
      setSearchParams({});
    }
    toast.success(`Draft renewal ${row.id} cancelled.`);
  };

  const confirmDraftRenewal = (row: Renewal) => {
    setActionMenuId(null);
    setApprovingDraftRenewal(row);
  };

  const removeRenewal = (row: Renewal) => {
    setRenewals(current => current.filter(item => item.id !== row.id));
    setRenewalHistory(current => current.filter(item => item.id !== row.id));
    setArchivedRenewals(current => [
      { ...row, archived: true, archivedAt: new Date().toISOString() },
      ...current.filter(item => item.id !== row.id),
    ]);
    appendRenewalActivity(row.id, `Renewal ${row.id} archived.`, {
      author: user?.name || user?.email || "System",
      role: user?.role,
      eventType: "archived",
    });
    setActionMenuId(null);
    setSelectedRenewal(undefined);
    if (searchParams.get("view") === "detail") {
      setSearchParams({});
    }
  };

  const restoreRenewal = (row: Renewal) => {
    setArchivedRenewals(current => current.filter(item => item.id !== row.id));
    setRenewals(current => [{ ...row, archived: false, archivedAt: undefined }, ...current]);
    appendRenewalActivity(row.id, `Renewal ${row.id} restored from archive.`, {
      author: user?.name || user?.email || "System",
      role: user?.role,
      eventType: "restored",
    });
  };

  useEffect(() => {
    const view = searchParams.get("view");
    const id = searchParams.get("id");
    if (!view) {
      setShowNewRenewal(false);
      setShowArchivedRenewals(false);
      setEditingRenewal(undefined);
      setSelectedRenewal(undefined);
      return;
    }
    if (view === "archived") {
      if (isClientPortalUser) {
        setShowArchivedRenewals(false);
        setSearchParams({}, { replace: true });
        return;
      }
      setShowArchivedRenewals(true);
      setShowNewRenewal(false);
      setEditingRenewal(undefined);
      setSelectedRenewal(undefined);
      return;
    }
    setShowArchivedRenewals(false);
    if (view === "new" || view === "success") {
      if (isClientPortalUser) {
        setShowNewRenewal(false);
        setEditingRenewal(undefined);
        setSelectedRenewal(undefined);
        setSearchParams({}, { replace: true });
        return;
      }
      setShowNewRenewal(true);
      setEditingRenewal(undefined);
      setSelectedRenewal(undefined);
      return;
    }
    if (view === "detail" && id) {
      const found = renewals.find(r => r.id === id);
      if (found) {
        setShowNewRenewal(false);
        setEditingRenewal(undefined);
        setSelectedRenewal(found);
      }
      return;
    }
    if (view === "edit" && id) {
      if (isClientPortalUser) {
        setShowNewRenewal(false);
        setEditingRenewal(undefined);
        setSearchParams({}, { replace: true });
        return;
      }
      const found = renewals.find(r => r.id === id);
      if (found) {
        setSelectedRenewal(undefined);
        setEditingRenewal(found);
        setShowNewRenewal(true);
      }
    }
  }, [searchParams, renewals]);

  const editRenewal = (row: Renewal) => {
    setEditingRenewal(row);
    setShowNewRenewal(true);
    setActionMenuId(null);
    setSearchParams({ view: "edit", id: row.id });
  };

  const handleTabChange = (tab: (typeof TABS)[number]) => {
    setActiveTab(tab);
    setPage(1);
    setActionMenuId(null);
  };

  if (!isClientPortalUser && showArchivedRenewals) {
    return (
      <div className="renewals-page min-h-screen bg-white px-3 pb-10 pt-5 text-gray-900 sm:px-6 sm:pt-7">
        <RenewalTypography />
        <header className="flex items-start justify-between gap-4 pb-4 pt-1.5">
          <div>
            <button
              type="button"
              onClick={() => {
                setShowArchivedRenewals(false);
                setSearchParams({});
              }}
              className="mb-2 inline-flex items-center gap-1 text-[10px] text-gray-500 hover:text-blue-600"
            >
              <ArrowLeft className="h-3 w-3" /> Back to Renewals
            </button>
            <h1 className="text-[19px] font-bold leading-6 tracking-[-0.35px] text-gray-900">
              Archived Renewals
            </h1>
            <p className="mt-0.5 text-[10px] leading-4 text-gray-500">
              View archived license and subscription renewals or restore them to the active list
            </p>
          </div>
        </header>

        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="renewal-list-table w-full text-[10px]">
            <thead>
              <tr className="h-9 border-b border-gray-100 bg-gray-50/80 text-[8px] font-semibold uppercase text-gray-500">
                <th className="px-3 text-left">Renewal ID</th>
                <th className="px-3 text-left">Product / License</th>
                <th className="px-3 text-left">Client</th>
                <th className="px-3 text-left">Due Date</th>
                <th className="px-3 text-left">Amount</th>
                <th className="px-3 text-left">Archived On</th>
                <th className="px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {archivedRenewals.map((row) => (
                <tr key={row.id} className="h-14 border-b border-gray-100 last:border-0 hover:bg-gray-50/60">
                  <td className="px-3 align-middle font-semibold text-blue-600">
                    <span className="block">{row.id}</span>
                    {row.subOrderId && (
                      <span className="mt-0.5 block text-[9px] font-normal text-gray-500">({row.subOrderId})</span>
                    )}
                  </td>
                  <td className="px-3 align-middle font-medium text-gray-800">{row.product}</td>
                  <td className="px-3 align-middle text-gray-700">{row.client}</td>
                  <td className="px-3 align-middle text-gray-700">{row.dueDate || "—"}</td>
                  <td className="px-3 align-middle font-semibold text-gray-800">{row.amount}</td>
                  <td className="px-3 align-middle text-gray-500">
                    {row.archivedAt ? wizardDateLabel(row.archivedAt.slice(0, 10)) : "—"}
                  </td>
                  <td className="px-3 text-right align-middle">
                    <button
                      type="button"
                      onClick={() => restoreRenewal(row)}
                      className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[10px] font-medium text-gray-700 hover:bg-gray-50"
                    >
                      <RotateCcw className="h-3 w-3" /> Restore
                    </button>
                  </td>
                </tr>
              ))}
              {archivedRenewals.length === 0 && (
                <tr>
                  <td colSpan={7} className="h-40 text-center text-xs text-gray-400">
                    No archived renewals found
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const saveEditedRenewalFromWizard = (
    editing: Renewal,
    values: RenewalWizardValues,
    selectedItems: RenewalWizardSelectedProduct[],
  ) => {
    const firstItem = selectedItems[0];
    const renewalStartDate = values.renewalStartDate || firstItem?.product.renewalStartDate || "";
    const renewalTerm = values.renewalTerm || firstItem?.product.renewalTerm || "1 Year";
    const dueDateInput = wizardNextExpiryDate(renewalStartDate, renewalTerm) || formatSourceDate(editing.dueDate);
    const dueDays = Math.ceil((new Date(`${dueDateInput}T00:00:00`).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    const quantity = firstItem ? renewalProductQuantity(firstItem.product, values, 1) : values.quantity;
    const unitPrice = firstItem ? renewalProductUnitPrice(firstItem.product, values, 1) : values.unitPrice;
    const total = (Number(quantity) || 0) * (Number(unitPrice) || 0) * renewalTermYears(renewalTerm);
    const updatedRow: Renewal = {
      ...editing,
      product: firstItem?.product.name || editing.product,
      brand: firstItem?.product.brand || editing.brand,
      client: values.client || editing.client,
      clientId: liveWizardOrders.find(order => order.id === values.order)?.clientId ?? editing.clientId,
      licenseType: firstItem?.product.licenseType || editing.licenseType,
      seats: quantity || editing.seats,
      dueDate: wizardDateLabel(dueDateInput),
      dueIn: Number.isFinite(dueDays)
        ? (dueDays < 0 ? `Overdue by ${Math.abs(dueDays)} days` : `Due in ${dueDays} days`)
        : editing.dueIn,
      amount: formatCurrencyAmount(String(total)),
      renewalStatus: getRenewalStatus(dueDateInput, values.reminders.length ? values.reminders : editing.reminders),
      autoRenew: values.autoRenew ? "Enabled" : "Disabled",
      orderId: values.order || editing.orderId,
      subOrderId: firstItem?.subOrderId || values.subOrders[0] || editing.subOrderId,
      orderDate: values.orderDate || editing.orderDate,
      deliveryDate: values.deliveryDate || editing.deliveryDate,
      currentExpiryDate: values.currentExpiryDate || editing.currentExpiryDate,
      renewalStartDate,
      renewalTerm,
      quantity,
      unitPrice,
      contractNo: values.contractNo,
      purchaseOrderNo: values.purchaseOrderNo,
      reminders: values.reminders,
      notifyTo: values.notifyTo,
      notificationMessage: values.notificationMessage,
      notes: values.notes,
    };
    setRenewals(current => current.map(item => (item.id === editing.id ? updatedRow : item)));
    appendRenewalActivity(
      editing.id,
      editing.renewalStatus === "Draft"
        ? `Draft renewal ${editing.id} confirmed & updated (${updatedRow.renewalStatus}).`
        : `Renewal ${editing.id} details updated (${updatedRow.renewalTerm || "1 Year"}, due ${updatedRow.dueDate}).`,
      {
        author: user?.name || user?.email || "System",
        role: user?.role,
        eventType: editing.renewalStatus === "Draft" ? "confirmed" : "edited",
      },
    );
    setShowNewRenewal(false);
    setEditingRenewal(undefined);
    setSearchParams({});
    toast.success(`Renewal ${editing.id} updated.`);
  };

  if (!isClientPortalUser && showNewRenewal) {
    return (
      <NewRenewalWizard
        onCancel={() => {
          setShowNewRenewal(false);
          setEditingRenewal(undefined);
          setSearchParams({});
        }}
        onCreate={createRenewalFromWizard}
        onSaveEdit={saveEditedRenewalFromWizard}
        editingRenewal={editingRenewal}
        initialValues={liveWizardInitialValues}
        clients={visibleClients}
        orders={liveWizardOrders}
        internalUsers={isClientPortalUser ? [] : liveUsers}
        portalUsers={portalClientId ? livePortalUsers.filter(pu => pu.clientId === portalClientId) : livePortalUsers}
        onStepViewChange={view => setSearchParams({ view })}
        forceFormView={searchParams.get("view") === "new"}
        onView={renewal => {
          setShowNewRenewal(false);
          setEditingRenewal(undefined);
          setSelectedRenewal(renewal);
          setSearchParams({ view: "detail", id: renewal.id });
        }}
      />
    );
  }

  if (selectedRenewal) {
    return (
      <>
      <RenewalDetailsPage
        row={selectedRenewal}
        sourceOrder={liveOrders.find(order => order.id === selectedRenewal.orderId)}
        sourceClient={liveClients.find(clientRecord =>
          selectedRenewal.clientId
            ? clientRecord.id === selectedRenewal.clientId
            : clientRecord.name === selectedRenewal.client,
        )}
        history={renewalHistory}
        invoices={liveInvoices}
        isClientPortalUser={isClientPortalUser}
        onSyncNotes={(nextNotes) => {
          const updatedWithNotes: Renewal = { ...selectedRenewal, notes: JSON.stringify(nextNotes) };
          setRenewals(current => current.map(item => (item.id === selectedRenewal.id ? updatedWithNotes : item)));
          setSelectedRenewal(updatedWithNotes);
          void persistSingleRenewalToSupabase(updatedWithNotes);
        }}
        onBack={() => {
          setSelectedRenewal(undefined);
          setSearchParams({});
        }}
        onEdit={() => {
          setSelectedRenewal(undefined);
          editRenewal(selectedRenewal);
        }}
        onRenew={() => {
          setActionMenuId(null);
          setMarkingRenewedRow(selectedRenewal);
        }}
        onConfirmDraft={() => confirmDraftRenewal(selectedRenewal)}
        onCancelDraft={() => {
          setActionMenuId(null);
          setCancellingDraftRenewal(selectedRenewal);
        }}
        onRemove={() => removeRenewal(selectedRenewal)}
        onManageRenewal={() => {
          setSelectedRenewal(undefined);
          editRenewal(selectedRenewal);
        }}
      />
      {approvingDraftRenewal && (
        <ApproveRenewalModal
          row={approvingDraftRenewal}
          recipients={buildRecipientsForRenewal(approvingDraftRenewal)}
          onClose={() => setApprovingDraftRenewal(null)}
          onApprove={(payload) => approveDraftWithSettings(approvingDraftRenewal, payload)}
        />
      )}
      {cancellingDraftRenewal && (
        <CancelRenewalConfirmModal
          row={cancellingDraftRenewal}
          onClose={() => setCancellingDraftRenewal(null)}
          onConfirm={() => cancelDraftRenewal(cancellingDraftRenewal)}
        />
      )}
      {markingRenewedRow && (
        <MarkRenewedConfirmModal
          row={markingRenewedRow}
          onClose={() => setMarkingRenewedRow(null)}
          onConfirm={(notes) => markRenewed(markingRenewedRow, notes)}
        />
      )}
      </>
    );
  }

  return (
    <div className="renewals-page min-h-screen bg-white px-1.5 pb-10 pt-5 text-gray-900 sm:pt-7">
      <RenewalTypography />
      <header className="flex items-start justify-between gap-4 px-1.5 pb-2 pt-1.5 sm:px-2">
        <div>
          <h1 className="text-[19px] font-bold leading-6 tracking-[-0.35px] text-gray-900">
            Renewals
          </h1>
          <p className="mt-0.5 text-[10px] leading-4 text-gray-500">
            Monitor and manage all license and subscription renewals
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {isClientPortalUser ? (
            <button
              type="button"
              onClick={() => exportRenewals(sortedRenewals)}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-[10px] font-medium text-gray-700 shadow-sm transition-colors hover:bg-gray-50 active:scale-[0.98]"
            >
              <Download className="h-3 w-3" />
              Export
            </button>
          ) : (
            <div data-renewal-header-menu className="relative">
              <button
                type="button"
                aria-label="Renewal actions"
                onClick={() => setHeaderMenuOpen(open => !open)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 shadow-sm transition-colors hover:bg-gray-50"
              >
                <MoreVertical className="h-4 w-4" />
              </button>
              {headerMenuOpen && (
                <div className="absolute right-0 top-9 z-50 w-48 rounded-lg border border-gray-200 bg-white p-1 text-left shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      setEditingRenewal(undefined);
                      setShowNewRenewal(true);
                      setSearchParams({ view: "new" });
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <Plus className="h-3.5 w-3.5 text-blue-600" /> New Renewal
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      exportRenewals(sortedRenewals);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <Download className="h-3.5 w-3.5 text-gray-600" /> Export
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderMenuOpen(false);
                      setShowArchivedRenewals(true);
                      setSearchParams({ view: "archived" });
                    }}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <span className="flex items-center gap-2">
                      <Archive className="h-3.5 w-3.5 text-gray-600" /> Archived Renewals
                    </span>
                    {archivedRenewals.length > 0 && (
                      <span className="rounded-full bg-gray-100 px-1.5 py-0.5 text-[9px] font-semibold text-gray-600">
                        {archivedRenewals.length}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      <nav className="flex min-w-max items-end border-b border-gray-200 px-1.5 sm:px-2">
        {TABS.map((tab) => (
          <button
            type="button"
            key={tab}
            onClick={() => handleTabChange(tab)}
            className={`relative h-9 px-3.5 text-[10px] font-medium transition-colors ${
              activeTab === tab ? "text-blue-700" : "text-gray-600 hover:text-gray-900"
            }`}
          >
            {tab}
            {activeTab === tab && (
              <span className="absolute inset-x-0 bottom-[-1px] h-0.5 bg-blue-600" />
            )}
          </button>
        ))}
      </nav>

      <main className="space-y-4 px-1.5 pt-3 sm:px-2">
        <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {metrics.map((metric) => {
            const Icon = metric.icon;
            return (
              <button
                type="button"
                key={metric.label}
                onClick={metric.onClick}
                className="flex min-h-[78px] items-center gap-3 rounded-[10px] border border-gray-200 bg-white px-3 text-left shadow-[0_1px_3px_rgba(15,23,42,0.04)] transition-all hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-100"
              >
                <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${metric.iconClass}`}>
                  <Icon className="h-[22px] w-[22px]" strokeWidth={1.8} />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-[9px] text-gray-500">{metric.label}</p>
                  <p className="mt-0.5 text-[21px] font-bold leading-6 text-gray-900">{metric.value}</p>
                  <p className="mt-0.5 text-[9px] text-gray-500">{metric.note}</p>
                </div>
              </button>
            );
          })}
        </section>

        <section className="rounded-[10px] border border-gray-200 bg-white px-3 py-3 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-6">
            <SelectField
              label="Client"
              value={client}
              options={["All Clients", "Nido Tech", "Cloud Systems", "InfoTech", "Apex Tech"]}
              onChange={(value) => {
                setClient(value);
                setPage(1);
              }}
            />
            <SelectField
              label="Renewal Status"
              value={renewalStatus}
              options={["All", "Draft", "Activated", "Due Soon", "Overdue"]}
              onChange={(value) => {
                setRenewalStatus(value);
                setPage(1);
              }}
            />
            <SelectField
              label="License Type"
              value={licenseType}
              options={["All", "Subscription", "Perpetual"]}
              onChange={(value) => {
                setLicenseType(value);
                setPage(1);
              }}
            />
            <SelectField
              label="Due Date"
              value={dateRange}
              options={["Select Range", "Next 30 Days", "Next 60 Days", "This Year"]}
             onChange={value => {
               setDateRange(value);
               setPage(1);
             }}
            />
            <div className="relative self-end">
              <button
                type="button"
                onClick={() => setFiltersOpen((open) => !open)}
                className={`flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border px-2 text-[10px] font-medium transition-colors ${
                  filtersOpen
                    ? "border-blue-300 bg-blue-50 text-blue-700"
                    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                <Filter className="h-3 w-3" />
                More Filters
                <ChevronDown className="h-3 w-3 text-gray-400" />
              </button>
              {filtersOpen && (
                <div className="absolute right-0 top-9 z-20 w-56 rounded-lg border border-gray-200 bg-white p-3 text-[10px] text-gray-600 shadow-xl">
                  <p className="font-semibold text-gray-800">Additional filters</p>
                  <button
                    type="button"
                    onClick={() => {
                      setClient("All Clients");
                      setStatus("All Statuses");
                      setRenewalStatus("All");
                      setLicenseType("All");
                      setDateRange("Select Range");
                      setAutoRenewOnly(false);
                      setQuery("");
                      setPage(1);
                    }}
                    className="mt-3 text-[10px] font-semibold text-blue-600 hover:text-blue-700"
                  >
                    Reset all filters
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {activeTab === "Calendar View" ? (
          <section className="overflow-hidden rounded-[10px] border border-gray-200 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
            <div className="flex h-12 items-center justify-between border-b border-gray-100 px-3.5">
              <div>
                <h2 className="text-[11px] font-semibold text-gray-800">
                  {calendarMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
                </h2>
                <p className="text-[9px] text-gray-500">Select a renewal to view its details</p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Previous month"
                  onClick={() => setCalendarMonth(current => new Date(current.getFullYear(), current.getMonth() - 1, 1))}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    setCalendarMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                  }}
                  className="h-7 rounded-lg border border-gray-200 px-2.5 text-[10px] font-medium text-gray-700 hover:bg-gray-50"
                >
                  Today
                </button>
                <button
                  type="button"
                  aria-label="Next month"
                  onClick={() => setCalendarMonth(current => new Date(current.getFullYear(), current.getMonth() + 1, 1))}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-7 border-b border-gray-100 bg-gray-50/80 text-center text-[9px] font-semibold uppercase text-gray-500">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(day => <div key={day} className="py-2">{day}</div>)}
            </div>
            <div className="grid grid-cols-7">
              {calendarCells.map(day => {
                const dayRows = filteredRenewals.filter(row => {
                  const dueDate = new Date(row.dueDate);
                  return dueDate.getFullYear() === day.getFullYear() &&
                    dueDate.getMonth() === day.getMonth() &&
                    dueDate.getDate() === day.getDate();
                });
                const inMonth = day.getMonth() === calendarMonth.getMonth();
                return (
                  <div key={day.toISOString()} className={`min-h-[86px] border-b border-r border-gray-100 p-1.5 ${inMonth ? "bg-white" : "bg-gray-50/60"}`}>
                    <span className={`text-[10px] ${inMonth ? "text-gray-700" : "text-gray-300"}`}>{day.getDate()}</span>
                    <div className="mt-1 space-y-1">
                      {dayRows.map(row => (
                        <button
                          type="button"
                          key={row.id}
                          onClick={() => {
                            setSelectedRenewal(row);
                            setSearchParams({ view: "detail", id: row.id });
                          }}
                          className={`block w-full truncate rounded px-1 py-1 text-left text-[8px] font-medium ${STATUS_STYLES[row.renewalStatus]} hover:opacity-80`}
                        >
                          {row.id} · {row.product}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : (
        <section className="overflow-visible rounded-[10px] border border-gray-200 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
          <div className="flex h-11 items-center justify-between gap-3 border-b border-gray-100 px-3.5">
            <h2 className="text-[11px] font-semibold text-gray-800">
              {activeTab === "Overview" ? "Renewal List" : activeTab} ({filteredRenewals.length})
            </h2>
            <div className="flex items-center gap-3">
              <label className="flex h-7 w-[205px] items-center gap-2 rounded-lg border border-gray-200 px-2.5 text-gray-400 focus-within:border-blue-400">
                <Search className="h-3.5 w-3.5 shrink-0" />
                <input
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(1);
                  }}
                  placeholder="Search renewals..."
                  className="min-w-0 flex-1 bg-transparent text-[10px] text-gray-700 outline-none placeholder:text-gray-400"
                />
              </label>
              <button
                type="button"
                title={viewMode === "table" ? "Switch to cards" : "Switch to table"}
                aria-label={viewMode === "table" ? "Switch to cards" : "Switch to table"}
                onClick={() => setViewMode(mode => mode === "table" ? "cards" : "table")}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-gray-600 transition-colors hover:bg-gray-50"
              >
                {viewMode === "table" ? <Grid2X2 className="h-3.5 w-3.5" /> : <List className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          {viewMode === "table" ? (
          <div className="w-full overflow-visible">
            <table className="renewal-list-table text-[10px]">
              <colgroup>
                <col style={{ width: "10%" }} />
                <col style={{ width: "21%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "13%" }} />
                <col style={{ width: "12%" }} />
                <col style={{ width: "10%" }} />
                <col style={{ width: "11%" }} />
                {!isClientPortalUser && <col style={{ width: "7%" }} />}
              </colgroup>
              <thead>
                <tr className="h-8 border-b border-gray-100 bg-gray-50/80 text-[8px] font-semibold uppercase text-gray-500">
                  <th className="px-3 text-left">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortField === "id") {
                          setSortDirection(direction => direction === "asc" ? "desc" : "asc");
                        } else {
                          setSortField("id");
                          setSortDirection("asc");
                        }
                        setPage(1);
                      }}
                      className="inline-flex items-center gap-1 hover:text-gray-800"
                    >
                      Renewal ID <span className="text-gray-400">{sortField === "id" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                    </button>
                  </th>
                  <th className="px-3 text-left">Product / License</th>
                  <th className="px-3 text-left">Client</th>
                  <th className="px-3 text-left">License Type</th>
                  <th className="px-3 text-left">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortField === "dueDate") {
                          setSortDirection(direction => direction === "asc" ? "desc" : "asc");
                        } else {
                          setSortField("dueDate");
                          setSortDirection("asc");
                        }
                        setPage(1);
                      }}
                      className="inline-flex items-center gap-1 hover:text-gray-800"
                    >
                      Due Date <span className="text-gray-400">{sortField === "dueDate" ? (sortDirection === "asc" ? "↑" : "↓") : ""}</span>
                    </button>
                  </th>
                  <th className="px-3 text-left">Amount</th>
                  <th className="px-3 text-left">Renewal Status</th>
                  {!isClientPortalUser && <th className="px-2 text-center">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setSelectedRenewal(row)}
                    className="h-[64px] cursor-pointer border-b border-gray-100 last:border-0 hover:bg-gray-50/60"
                  >
                    <td className="px-3 align-middle">
                      <button
                        type="button"
                        onClick={event => {
                          event.stopPropagation();
                          setSelectedRenewal(row);
                          setSearchParams({ view: "detail", id: row.id });
                        }}
                        className="text-left font-semibold text-blue-600 hover:underline"
                      >
                        <span className="block">{row.id}</span>
                        {row.subOrderId && (
                          <span className="mt-0.5 block text-[9px] font-normal text-gray-500">({row.subOrderId})</span>
                        )}
                      </button>
                    </td>
                    <td className="px-3 align-middle">
                      <div className="flex items-start gap-2">
                        <BrandMark brand={row.brand} />
                        <div className="min-w-0">
                          <p className="font-semibold leading-[14px] text-gray-800">{row.product}</p>
                          <span className="mt-1 inline-flex rounded bg-purple-50 px-1.5 py-0.5 text-[8px] font-semibold uppercase text-purple-700">
                            Digital License
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 align-middle">
                      <p className="leading-[14px] text-gray-700">{row.client.split(" ").slice(0, 2).join(" ")}</p>
                      <p className="leading-[14px] text-gray-700">{row.client.split(" ").slice(2).join(" ")}</p>
                    </td>
                    <td className="px-3 align-middle">
                      <p className="leading-[14px] text-gray-700">{row.licenseType}</p>
                      <p className="leading-[14px] text-gray-700">{row.seats}</p>
                    </td>
                    <td className="px-3 align-middle">
                      <p className="text-gray-700">
                        {formatSourceDate(row.dueDate) ? wizardDateLabel(formatSourceDate(row.dueDate)) : (row.dueDate || "—")}
                      </p>
                      <p className={`mt-0.5 text-[9px] font-medium ${row.renewalStatus === "Overdue" ? "text-rose-600" : "text-amber-600"}`}>
                        {formatRenewalDueIn(row)}
                      </p>
                    </td>
                    <td className="px-3 align-middle font-semibold text-gray-800">{row.amount}</td>
                    <td className="px-3 align-middle">
                      <span className={`inline-flex rounded-full px-2 py-1 text-[9px] font-semibold ${STATUS_STYLES[row.renewalStatus]}`}>
                        {row.renewalStatus}
                      </span>
                    </td>
                    {!isClientPortalUser && (
                      <td className="px-2 text-center align-middle">
                        <RenewalActionMenu
                          row={row}
                          open={actionMenuId === row.id}
                          onToggle={() => setActionMenuId(actionMenuId === row.id ? null : row.id)}
                          onEdit={() => editRenewal(row)}
                          onRenew={() => {
                            setActionMenuId(null);
                            setMarkingRenewedRow(row);
                          }}
                          onConfirmDraft={() => confirmDraftRenewal(row)}
                          onRemove={() => removeRenewal(row)}
                        />
                      </td>
                    )}
                  </tr>
                ))}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={isClientPortalUser ? 7 : 8} className="h-40 text-center text-xs text-gray-400">
                      No renewals match the selected filters
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          ) : (
            <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3">
              {visibleRows.map(row => (
                <article
                  key={row.id}
                  onClick={() => setSelectedRenewal(row)}
                  className="cursor-pointer rounded-lg border border-gray-200 p-3 transition-colors hover:border-blue-200 hover:bg-blue-50/20"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        setSelectedRenewal(row);
                        setSearchParams({ view: "detail", id: row.id });
                      }}
                      className="text-left font-semibold text-blue-600 hover:underline"
                    >
                      <span className="block">{row.id}</span>
                      {row.subOrderId && (
                        <span className="mt-0.5 block text-[9px] font-normal text-gray-500">({row.subOrderId})</span>
                      )}
                    </button>
                    {!isClientPortalUser && (
                      <RenewalActionMenu
                        row={row}
                        open={actionMenuId === row.id}
                        onToggle={() => setActionMenuId(actionMenuId === row.id ? null : row.id)}
                        onEdit={() => editRenewal(row)}
                        onRenew={() => {
                          setActionMenuId(null);
                          setMarkingRenewedRow(row);
                        }}
                        onConfirmDraft={() => confirmDraftRenewal(row)}
                        onRemove={() => removeRenewal(row)}
                      />
                    )}
                  </div>
                  <div className="mt-3 flex items-start gap-2">
                    <BrandMark brand={row.brand} />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-gray-800">{row.product}</p>
                      <p className="mt-1 truncate text-[10px] text-gray-500">{row.client}</p>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-[10px]">
                    <div><span className="block text-gray-400">Due date</span><span className="font-medium text-gray-700">{row.dueDate}</span></div>
                    <div><span className="block text-gray-400">Amount</span><span className="font-semibold text-gray-800">{row.amount}</span></div>
                    <div><span className="block text-gray-400">Renewal</span><span className={`font-medium ${row.renewalStatus === "Overdue" ? "text-rose-600" : "text-amber-600"}`}>{row.dueIn}</span></div>
                  </div>
                </article>
              ))}
              {visibleRows.length === 0 && (
                <p className="col-span-full py-12 text-center text-xs text-gray-400">No renewals match the selected filters</p>
              )}
            </div>
          )}

          <footer className="flex h-10 items-center justify-between border-t border-gray-100 px-3.5">
            <span className="text-[10px] text-gray-500">
              {filteredRenewals.length > 0
                ? `Showing ${(safePage - 1) * pageSize + 1} to ${Math.min(safePage * pageSize, filteredRenewals.length)} of ${filteredRenewals.length} renewals`
                : "Showing 0 renewals"}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={safePage === 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-gray-500 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              {Array.from({ length: totalPages }, (_, index) => index + 1).map((number) => (
                <button
                  type="button"
                  key={number}
                  onClick={() => setPage(number)}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg border text-[10px] font-medium transition-colors ${
                    safePage === number
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-gray-200 text-gray-700 hover:bg-gray-50"
                  }`}
                >
                  {number}
                </button>
              ))}
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-gray-200 text-gray-500 transition-colors hover:bg-gray-50"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setPageSize(current => current === 10 ? 20 : current === 20 ? 50 : 10)}
                className="ml-2 flex h-7 items-center gap-3 rounded-lg border border-gray-200 px-2.5 text-[10px] text-gray-700 transition-colors hover:bg-gray-50"
              >
                {pageSize} / page
                <ChevronDown className="h-3 w-3 text-gray-500" />
              </button>
            </div>
          </footer>
        </section>
        )}
      </main>
      {approvingDraftRenewal && (
        <ApproveRenewalModal
          row={approvingDraftRenewal}
          recipients={buildRecipientsForRenewal(approvingDraftRenewal)}
          onClose={() => setApprovingDraftRenewal(null)}
          onApprove={(payload) => approveDraftWithSettings(approvingDraftRenewal, payload)}
        />
      )}
      {cancellingDraftRenewal && (
        <CancelRenewalConfirmModal
          row={cancellingDraftRenewal}
          onClose={() => setCancellingDraftRenewal(null)}
          onConfirm={() => cancelDraftRenewal(cancellingDraftRenewal)}
        />
      )}
      {markingRenewedRow && (
        <MarkRenewedConfirmModal
          row={markingRenewedRow}
          onClose={() => setMarkingRenewedRow(null)}
          onConfirm={(notes) => markRenewed(markingRenewedRow, notes)}
        />
      )}
    </div>
  );
}