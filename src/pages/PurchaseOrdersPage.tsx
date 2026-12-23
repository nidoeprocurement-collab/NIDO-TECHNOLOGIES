import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { usePageMeta } from "@/contexts/PageMetaContext";
import { toast } from "@/hooks/use-toast";
import { validateRequiredDocumentFields } from "@/lib/documentValidation";
import { getPaginationItems } from "@/lib/pagination";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getPODisplayStatus, type StoredPO, type POStatus } from "@/lib/purchaseOrderStore";
import {
  cancelPOInSupabase,
  deleteDraftPOInSupabase,
  loadPurchaseOrderByNumberFromSupabase,
  loadPurchaseOrdersPageFromSupabase,
  savePOToSupabase,
  type HydratedStoredPO,
} from "@/lib/purchaseOrdersApi";
import { ServerPaginationBar } from "@/components/shared/ServerPaginationBar";
import {
  hasAuthenticatedSupabaseSession,
  loadVendorBillsFromSupabase,
  resolveAuthoritativeDocumentNumber,
  saveVendorBillInSupabase,
} from "@/lib/financeApi";
import { GrnInspectionModal } from "@/components/procurement/GrnInspectionModal";
import type { StoredVendor } from "@/lib/vendorDataStore";
import { loadVendorsFromSupabase } from "@/lib/vendorsApi";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import { getVendorProducts, type VendorProduct } from "@/lib/vendorStore";
import { getClients } from "@/lib/clientStore";
import { dispatchPlatformEmail } from "@/lib/emailDispatchApi";
import { loadConfig } from "@/lib/configService";
import { useI18n } from "@/i18n/I18nProvider";
import { formatCurrency } from "@/lib/formatters";
import { getEffectiveVendorTaxPct, getHsnCodes, getProductCategoryTaxMap } from "@/lib/taxEngine";
import { DIGITAL_PRODUCT_HEADERS, getDocumentProductPresentation, isDigitalDocumentProduct } from "@/lib/productDocumentRules";
import { generateManualPOPdf, generatePOPdfBase64, downloadPOPdf, PO_INSTRUCTIONS } from "@/lib/generatePO";
import { numberToWords } from "@/lib/quotePdfGenerator";
import { createApprovalRequest, getApprovalRequest } from "@/lib/approvalEngine";
import { getUsers } from "@/lib/nidoUsersStore";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  Ellipsis,
  FileText,
  Link2,
  Mail,
  MessageSquare,
  MoreVertical,
  Paperclip,
  Pencil,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  Truck,
  X,
} from "lucide-react";

// ── Types ─────────────────────────────────────────────────────────────────────
type PurchaseOrderStatus = "DRAFT" | "ISSUED" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "CANCELLED";
type BilledStatus = "YET TO BE BILLED" | "BILLED";
type ReceiveStatus = "YET TO BE RECEIVED" | "RECEIVED";
const ORDERS_PER_PAGE = 10;

export interface PurchaseOrderItem {
  id: string;
  itemName: string;
  description: string;
  account: string;
  hsnSac: string;
  quantity: number;
  rate: number;
  taxPercent: number;
  productType?: string;
  physicalType?: string;
  fulfillmentType?: string;
}

export interface POAttachment {
  name: string;
  size: number;
  type: string;
}

export interface PurchaseOrderEntry {
  id: string;
  poNumber: string;
  sourceOrderNumber?: string;
  referenceNumber: string;
  vendorId?: string;
  vendorName: string;
  vendorAddress: string;
  vendorGstin?: string;
  deliveryAddressType: "Organization" | "Customer";
  deliveryCustomerId?: string;
  deliveryAddress: string;
  deliveryGstin?: string;
  deliveryLegalName?: string;
  date: string;
  deliveryDate: string;
  paymentTerms: string;
  shipmentPreference: string;
  includeInterStateGst: boolean;
  reverseCharge?: boolean;
  status: PurchaseOrderStatus;
  approvalRequestId?: string;
  billedStatus: BilledStatus;
  receiveStatus: ReceiveStatus;
  discountPercent: number;
  tdsType?: "TDS" | "TCS";
  tdsPercent?: number;
  shippingCharges: number;
  adjustment: number;
  notes: string;
  termsAndConditions: string;
  attachmentType: string;
  attachedFiles?: POAttachment[];
  emailSentAt?: string;
  items: PurchaseOrderItem[];
}

interface PurchaseOrderForm {
  vendorName: string;
  vendorAddress: string;
  vendorGstin: string;
  deliveryAddressType: "Organization" | "Customer";
  deliveryCustomerId: string;
  deliveryAddress: string;
  deliveryGstin: string;
  deliveryLegalName: string;
  sourcePoNumber?: string;
  referenceNumber: string;
  date: string;
  deliveryDate: string;
  paymentTerms: string;
  shipmentPreference: string;
  includeInterStateGst: boolean;
  reverseCharge: boolean;
  discountPercent: number;
  tdsType: "TDS" | "TCS";
  tdsPercent: number;
  shippingCharges: number;
  adjustment: number;
  notes: string;
  termsAndConditions: string;
  attachmentType: string;
  attachedFiles: POAttachment[];
  items: PurchaseOrderItem[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const PO_ACCOUNTS = [
  "Cost of Goods Sold",
  "Purchases",
  "Materials",
  "Subcontractor",
  "Office Supplies",
  "IT & Software",
  "Freight & Shipping",
];

const PO_SHIPMENT_PREFERENCES = [
  "Any",
  "Standard Delivery",
  "Express Courier",
  "Self Pickup",
  "Vendor Managed",
  "FedEx",
  "BlueDart",
  "DTDC",
];

const getOrgDeliveryDefaults = () => {
  try {
    const org = loadConfig().organization;
    const ship = org.shippingAddressDetails || org.billingAddressDetails;
    const addr = ship
      ? [
        org.displayName || org.companyName,
        ship.street1,
        ship.street2,
        [ship.city, ship.state, ship.pincode].filter(Boolean).join(", "),
        ship.country,
        org.phone,
      ]
        .filter(Boolean)
        .join("\n")
      : org.registeredAddress || org.billingAddress || "No. 41/1, 2nd Floor, 10th Cross, 11th Main, Wilson Garden, Bangalore 560027";
    return {
      deliveryAddress: addr,
      deliveryGstin: org.gstNumber || "",
      deliveryLegalName: org.companyName || org.displayName || "Nido Technologies",
    };
  } catch {
    return {
      deliveryAddress: "No. 41/1, 2nd Floor, 10th Cross, 11th Main, Wilson Garden, Bangalore 560027",
      deliveryGstin: "",
      deliveryLegalName: "Nido Technologies",
    };
  }
};

const toNumber = (v: unknown, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };

const money = (v: number) => formatCurrency(v);

const isoToIndian = (v: string) => {
  if (!v) return "";
  const [y, m, d] = v.split("-");
  return y && m && d ? `${d}/${m}/${y}` : v;
};
const indianToIso = (v: string) => {
  const [dd, mm, yyyy] = v.split("/");
  return dd && mm && yyyy ? `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}` : "";
};
const todayIso = () => new Date().toISOString().slice(0, 10);

const fmtDate = (iso: string) => {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  } catch { return iso; }
};

const getTotals = (entry: Pick<PurchaseOrderEntry, "items" | "discountPercent" | "shippingCharges" | "adjustment">) => {
  const subtotal = entry.items.reduce((s, i) => s + i.quantity * i.rate, 0);
  const discountAmount = (subtotal * entry.discountPercent) / 100;
  const taxableBase = subtotal - discountAmount;

  // GST slab breakdown grouped by rate
  const slabMap: Record<number, { taxable: number; cgst: number; sgst: number }> = {};
  entry.items.forEach((i) => {
    const itemTaxable = (i.quantity * i.rate) * (1 - entry.discountPercent / 100);
    const rate = i.taxPercent;
    if (!slabMap[rate]) slabMap[rate] = { taxable: 0, cgst: 0, sgst: 0 };
    slabMap[rate].taxable += itemTaxable;
    slabMap[rate].cgst += itemTaxable * (rate / 2) / 100;
    slabMap[rate].sgst += itemTaxable * (rate / 2) / 100;
  });
  const gstSlabs = Object.entries(slabMap)
    .filter(([, v]) => v.taxable > 0)
    .map(([rate, v]) => ({ rate: Number(rate), ...v }))
    .sort((a, b) => a.rate - b.rate);

  const taxAmount = gstSlabs.reduce((s, sl) => s + sl.cgst + sl.sgst, 0);
  const shipping = entry.shippingCharges ?? 0;
  const tdsPercent = Number(entry.tdsPercent) || 0;
  const tdsSigned =
    tdsPercent > 0
      ? ((taxableBase * tdsPercent) / 100) * (entry.tdsType === "TCS" ? 1 : -1)
      : 0;
  const total = taxableBase + taxAmount + shipping + tdsSigned + entry.adjustment;
  return { subtotal, taxAmount, discountAmount, taxableBase, gstSlabs, cgst: taxAmount / 2, sgst: taxAmount / 2, tdsAmount: Math.abs(tdsSigned), tdsSigned, total };
};

const getOverdueDays = (deliveryDate: string) => {
  const [dd, mm, yyyy] = deliveryDate.split("/").map(Number);
  if (!dd || !mm || !yyyy) return 0;
  const diff = Date.now() - new Date(yyyy, mm - 1, dd).getTime();
  const days = Math.floor(diff / 86400000);
  return days > 0 ? days : 0;
};

const getVendorAddressFromList = (vendors: StoredVendor[], vendorName: string) => {
  const vendor = vendors.find((v) => v.name === vendorName);
  const parts = [vendor?.addressLine1, vendor?.addressLine2, vendor?.city, vendor?.state].filter(Boolean);
  return parts.length ? parts.join(", ") : "";
};

const newItem = (id: string): PurchaseOrderItem => ({ id, itemName: "", description: "", account: "", hsnSac: "", quantity: 1, rate: 0, taxPercent: 18 });

const MANUAL_STATUS_VALUES: PurchaseOrderStatus[] = [
  "DRAFT",
  "ISSUED",
  "PENDING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
];

function isManualPurchaseOrder(po: HydratedStoredPO): boolean {
  const meta = po.metadata as Record<string, unknown> | undefined;
  return meta?.source === "manual";
}

function storedPOToManualEntry(po: HydratedStoredPO): PurchaseOrderEntry {
  const meta = (po.metadata && typeof po.metadata === "object" ? po.metadata : {}) as Record<string, any>;
  const itemMetaMap = (meta.itemMeta && typeof meta.itemMeta === "object" ? meta.itemMeta : {}) as Record<string, any>;

  let status: PurchaseOrderStatus;
  if (po.status === "Cancelled") {
    status = "CANCELLED";
  } else if (MANUAL_STATUS_VALUES.includes(meta.manualStatus)) {
    status = meta.manualStatus;
  } else if (po.status === "Draft") {
    status = "DRAFT";
  } else {
    status = "ISSUED";
  }

  const dateStr = po.createdOnDisplay || isoToIndian((po.createdOn || "").slice(0, 10));
  const items: PurchaseOrderItem[] = (po.items || []).map((li, idx) => {
    const itemMeta = itemMetaMap[li.subOrderId] || {};
    return {
      id: li.subOrderId || `${po.poNumber}-${idx + 1}`,
      itemName: li.item || "",
      description: String(itemMeta.description ?? li.category ?? ""),
      account: String(itemMeta.account ?? ""),
      hsnSac: li.hsnCode || "",
      quantity: Number(li.qty) || 1,
      rate: Number(li.unitPrice) || 0,
      taxPercent: Number(li.gstPct) || 0,
      productType: li.productType || itemMeta.productType || undefined,
      physicalType: itemMeta.physicalType || undefined,
      fulfillmentType: itemMeta.fulfillmentType || undefined,
    };
  });

  return {
    id: po.dbPoId || po.poNumber,
    poNumber: po.poNumber,
    sourceOrderNumber: po.orderId && po.orderId !== po.poNumber ? po.orderId : undefined,
    referenceNumber: po.referenceNumber || "",
    vendorId: po.vendorId,
    vendorName: po.vendorName,
    vendorAddress: po.vendorAddress || "",
    vendorGstin: po.vendorGstin || (meta.vendorGstin ? String(meta.vendorGstin) : undefined),
    deliveryAddressType: meta.deliveryAddressType === "Customer" ? "Customer" : "Organization",
    deliveryCustomerId: meta.deliveryCustomerId ? String(meta.deliveryCustomerId) : undefined,
    deliveryAddress: String(meta.deliveryAddress ?? getOrgDeliveryDefaults().deliveryAddress),
    deliveryGstin: meta.deliveryGstin ? String(meta.deliveryGstin) : getOrgDeliveryDefaults().deliveryGstin,
    deliveryLegalName: meta.deliveryLegalName ? String(meta.deliveryLegalName) : getOrgDeliveryDefaults().deliveryLegalName,
    date: dateStr,
    deliveryDate: po.requestedDelivery || "",
    paymentTerms: po.paymentTerms || "Due on Receipt",
    shipmentPreference: String(meta.shipmentPreference ?? "Any"),
    includeInterStateGst: Boolean(meta.includeInterStateGst),
    reverseCharge: Boolean(meta.reverseCharge),
    status,
    approvalRequestId: typeof meta.approvalRequestId === "string" ? meta.approvalRequestId : undefined,
    billedStatus: meta.billedStatus === "BILLED" ? "BILLED" : "YET TO BE BILLED",
    receiveStatus: meta.receiveStatus === "RECEIVED" ? "RECEIVED" : "YET TO BE RECEIVED",
    discountPercent: toNumber(meta.discountPercent, 0),
    tdsType: meta.tdsType === "TCS" ? "TCS" : "TDS",
    tdsPercent: toNumber(meta.tdsPercent, 0),
    shippingCharges: toNumber(meta.shippingCharges, 0),
    adjustment: toNumber(meta.adjustment, 0),
    notes: String(meta.notes ?? ""),
    termsAndConditions: String(meta.termsAndConditions ?? ""),
    attachmentType: String(meta.attachmentType ?? "Upload File"),
    attachedFiles: Array.isArray(meta.attachedFiles) ? (meta.attachedFiles as POAttachment[]) : [],
    emailSentAt: typeof meta.emailSentAt === "string" ? meta.emailSentAt : undefined,
    items: items.length > 0 ? items : [newItem(`${po.poNumber}-1`)],
  };
}

function manualEntryToStoredPO(order: PurchaseOrderEntry, vendorId: string): StoredPO {
  const totals = getTotals(order);
  const mappedStatus: POStatus =
    order.status === "CANCELLED"
      ? "Cancelled"
      : order.status === "ISSUED" || order.status === "APPROVED"
        ? "Confirmed"
        : "Draft";

  const itemMeta: Record<string, Record<string, unknown>> = {};
  const mappedItems = order.items.map((it, idx) => {
    const subOrderId = `${order.poNumber}-${idx + 1}`;
    const qty = Math.max(1, Number(it.quantity) || 1);
    const unitPrice = Math.max(0, Number(it.rate) || 0);
    itemMeta[subOrderId] = {
      description: it.description || "",
      account: it.account || "",
      productType: it.productType || undefined,
      physicalType: it.physicalType || undefined,
      fulfillmentType: it.fulfillmentType || undefined,
    };
    return {
      subOrderId,
      item: it.itemName,
      sku: "",
      category: it.description || "",
      hsnCode: it.hsnSac || "",
      specs: [],
      referenceNumber: order.referenceNumber || "",
      qty,
      unitPrice,
      lineSubtotal: Math.round(qty * unitPrice * 100) / 100,
      gstPct: Number(it.taxPercent) || 0,
      productType: it.productType,
      status: mappedStatus === "Cancelled" ? "Cancelled" : "Pending",
    };
  });

  const isoDate = indianToIso(order.date) || todayIso();

  return {
    poNumber: order.poNumber,
    orderId: order.sourceOrderNumber || "",
    subOrderId: mappedItems[0]?.subOrderId || `${order.poNumber}-1`,
    subOrderIds: mappedItems.map((it) => it.subOrderId),
    items: mappedItems,
    vendorId,
    vendorName: order.vendorName,
    vendorContact: "",
    vendorEmail: "",
    vendorPhone: "",
    vendorGstin: "",
    vendorAddress: order.vendorAddress,
    vendorAddressLine1: "",
    vendorAddressLine2: "",
    vendorCity: "",
    vendorState: "",
    vendorPincode: "",
    item: mappedItems[0]?.item || "Manual PO Item",
    sku: "",
    category: mappedItems[0]?.category || "",
    hsnCode: mappedItems[0]?.hsnCode || "",
    specs: [],
    referenceNumber: order.referenceNumber || "",
    qty: mappedItems.reduce((s, it) => s + it.qty, 0),
    unitPrice: mappedItems[0]?.unitPrice || 0,
    subtotal: Math.round(totals.subtotal * 100) / 100,
    sgstPct: order.includeInterStateGst ? 0 : 9,
    cgstPct: order.includeInterStateGst ? 0 : 9,
    sgstAmt: order.includeInterStateGst ? 0 : Math.round((totals.taxAmount / 2) * 100) / 100,
    cgstAmt: order.includeInterStateGst ? 0 : Math.round((totals.taxAmount / 2) * 100) / 100,
    grandTotal: Math.round(totals.total * 100) / 100,
    paymentTerms: order.paymentTerms || "Due on Receipt",
    status: mappedStatus,
    createdOn: `${isoDate}T00:00:00Z`,
    createdOnDisplay: order.date || isoToIndian(isoDate),
    requestedDelivery: order.deliveryDate || "",
    documents: [],
    notes: [],
    metadata: {
      source: "manual",
      manualStatus: order.status,
      vendorGstin: order.vendorGstin || "",
      deliveryAddressType: order.deliveryAddressType,
      deliveryCustomerId: order.deliveryCustomerId || "",
      deliveryAddress: order.deliveryAddress,
      deliveryGstin: order.deliveryGstin || "",
      deliveryLegalName: order.deliveryLegalName || "",
      shipmentPreference: order.shipmentPreference,
      includeInterStateGst: order.includeInterStateGst,
      reverseCharge: Boolean(order.reverseCharge),
      discountPercent: order.discountPercent,
      tdsType: order.tdsType || "TDS",
      tdsPercent: order.tdsPercent || 0,
      shippingCharges: order.shippingCharges,
      adjustment: order.adjustment,
      notes: order.notes,
      termsAndConditions: order.termsAndConditions,
      attachmentType: order.attachmentType,
      attachedFiles: order.attachedFiles || [],
      emailSentAt: order.emailSentAt || null,
      billedStatus: order.billedStatus,
      receiveStatus: order.receiveStatus,
      approvalRequestId: order.approvalRequestId || null,
      itemMeta,
    },
  };
}

const nextPoNumber = (entries: Array<{ poNumber: string }>) => {
  const prefix = loadConfig().prefixes.find((p) => p.key === "purchaseOrder")?.value ?? "PO-";
  const max = entries.reduce((c, e) => {
    const n = Number(e.poNumber.replace(/\D/g, ""));
    return Number.isFinite(n) ? Math.max(c, n) : c;
  }, 0);
  return `${prefix}${String(max + 1).padStart(5, "0")}`;
};

const nextBillNumberFromList = (entries: Array<{ bill_number?: string }>) => {
  const prefix = loadConfig().prefixes.find((p) => p.key === "bill")?.value ?? "BL-";
  const max = entries.reduce((c, e) => {
    const raw = String(e.bill_number ?? "").replace(/\D/g, "");
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.max(c, n) : c;
  }, 0);
  return `${prefix}${String(max + 1).padStart(5, "0")}`;
};

const emptyForm = (): PurchaseOrderForm => {
  const orgDefaults = getOrgDeliveryDefaults();
  return {
    vendorName: "",
    vendorAddress: "",
    vendorGstin: "",
    deliveryAddressType: "Organization",
    deliveryCustomerId: "",
    deliveryAddress: orgDefaults.deliveryAddress,
    deliveryGstin: orgDefaults.deliveryGstin,
    deliveryLegalName: orgDefaults.deliveryLegalName,
    sourcePoNumber: "",
    referenceNumber: "",
    date: todayIso(),
    deliveryDate: "",
    paymentTerms: "Due on Receipt",
    shipmentPreference: "Any",
    includeInterStateGst: false,
    reverseCharge: false,
    discountPercent: 0,
    tdsType: "TDS",
    tdsPercent: 0,
    shippingCharges: 0,
    adjustment: 0,
    notes: "",
    termsAndConditions: "1. Payment terms will be released post approval at this PO.\n2. Packaging and Shipping are managed as actual cost.",
    attachmentType: "Upload File",
    attachedFiles: [],
    items: [newItem(`tmp-${Date.now()}`)],
  };
};

// ── Status styles ─────────────────────────────────────────────────────────────
const MANUAL_STATUS_STYLE: Record<PurchaseOrderStatus, string> = {
  DRAFT: "bg-gray-100 text-gray-600 border-gray-200",
  ISSUED: "bg-blue-100 text-blue-700 border-blue-200",
  PENDING_APPROVAL: "bg-amber-100 text-amber-700 border-amber-200",
  APPROVED: "bg-emerald-100 text-emerald-700 border-emerald-200",
  REJECTED: "bg-red-100 text-red-700 border-red-200",
  CANCELLED: "bg-red-100 text-red-700 border-red-200",
};

const SYS_STATUS_STYLE: Record<string, string> = {
  Draft: "bg-gray-100 text-gray-600 border-gray-200",
  Pending: "bg-gray-100 text-gray-600 border-gray-200",
  Processing: "bg-purple-100 text-purple-700 border-purple-200",
  Confirmed: "bg-amber-100 text-amber-700 border-amber-200",
  Shipped: "bg-blue-100 text-blue-700 border-blue-200",
  Delivered: "bg-emerald-100 text-emerald-700 border-emerald-200",
  Closed: "bg-gray-100 text-gray-600 border-gray-200",
  Cancelled: "bg-red-100 text-red-700 border-red-200",
};

// ── Style tokens ──────────────────────────────────────────────────────────────
const inp = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white placeholder-gray-400 transition-colors";
const sel = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white transition-colors";
const textareaClass = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white placeholder-gray-400 transition-colors resize-none";

function Section({ title, icon: Icon, children }: { title: string; icon?: React.ElementType; children: React.ReactNode }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl mb-5 overflow-hidden">
      <div className="flex items-center gap-2.5 px-6 py-3.5 border-b border-gray-100 bg-gray-50/70">
        <div className="w-1 h-4 bg-blue-600 rounded-full shrink-0" />
        {Icon && <Icon size={14} className="text-blue-600 shrink-0" />}
        <h3 className="text-xs font-bold uppercase tracking-widest text-gray-700">{title}</h3>
      </div>
      <div className="px-6 py-5">{children}</div>
    </div>
  );
}

function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <label className="block text-xs font-semibold text-gray-500 mb-1.5 uppercase tracking-wide">
      {children}{required && <span className="text-red-400 ml-0.5 normal-case">*</span>}
    </label>
  );
}

function DetailField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <p className="text-xs font-medium text-gray-400 uppercase tracking-wide">{label}</p>
      <p className="text-sm font-medium text-gray-800">{value ?? "—"}</p>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function PurchaseOrdersPage() {
  const { user } = useAuth();
  const { currencySymbol } = useI18n();
  const { setMeta } = usePageMeta();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id?: string }>();

  const createMode = location.pathname.endsWith("/create");
  const editMode = location.pathname.endsWith("/edit") && !!params.id;
  const isFormMode = createMode || editMode;
  const detailId = !isFormMode ? params.id : null;

  const [manualOrders, setManualOrders] = useState<PurchaseOrderEntry[]>([]);
  const [systemOrders, setSystemOrders] = useState<HydratedStoredPO[]>([]);
  const [liveVendors, setLiveVendors] = useState<StoredVendor[]>([]);
  const [loadingPOs, setLoadingPOs] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<PurchaseOrderForm>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalCount, setTotalCount] = useState(0);
  const [showPdfView, setShowPdfView] = useState(true);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [grnModalOpen, setGrnModalOpen] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCurrentPage(1);
  }, [search]);

  // Load paginated Purchase Orders exclusively from Supabase
  const syncPOsFromSupabase = async (force = false): Promise<HydratedStoredPO[]> => {
    setLoadingPOs(true);
    setLoadError(null);
    try {
      const res = await loadPurchaseOrdersPageFromSupabase({
        page: currentPage,
        pageSize,
        search,
        force,
      });
      const manual: PurchaseOrderEntry[] = [];
      const system: HydratedStoredPO[] = [];
      for (const po of res.rows) {
        if (isManualPurchaseOrder(po)) {
          manual.push(storedPOToManualEntry(po));
        } else {
          system.push(po);
        }
      }
      setManualOrders(manual);
      setSystemOrders(system);
      setTotalCount(res.totalCount);
      return res.rows;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to load purchase orders from Supabase.";
      setLoadError(message);
      return [];
    } finally {
      setLoadingPOs(false);
    }
  };

  useEffect(() => {
    void syncPOsFromSupabase(false);
  }, [currentPage, pageSize, search]);

  useEffect(() => {
    void loadVendorsFromSupabase()
      .then((vendorsList) => setLiveVendors(vendorsList))
      .catch((err) => {
        console.error("[PurchaseOrdersPage] Failed to load vendors from Supabase:", err);
      });
  }, []);

  const clients = useMemo(() => getClients() ?? [], []);
  const [hydratedDetailOrder, setHydratedDetailOrder] = useState<PurchaseOrderEntry | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [sentPoNumbers, setSentPoNumbers] = useState<Set<string>>(() => new Set());
  const [billedPoNumbers, setBilledPoNumbers] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const refreshBilledPOs = () => {
      void loadVendorBillsFromSupabase()
        .then((billsList) => {
          const nextSet = new Set<string>();
          for (const b of billsList) {
            if (b.archived || String(b.status || "").toLowerCase() === "void") continue;
            const meta = (b.metadata || {}) as Record<string, any>;
            const candidates = [
              b.po_number,
              meta.sourcePurchaseOrderId,
              meta.orderNumber,
            ];
            for (const c of candidates) {
              const norm = String(c || "").trim().toUpperCase();
              if (norm) nextSet.add(norm);
            }
          }
          setBilledPoNumbers(nextSet);
        })
        .catch(() => undefined);
    };
    refreshBilledPOs();
    window.addEventListener("nidoBillsUpdated", refreshBilledPOs);
    return () => window.removeEventListener("nidoBillsUpdated", refreshBilledPOs);
  }, []);

  // Set page meta
  const selectedManual = useMemo(
    () => manualOrders.find((o) => o.id === detailId || o.poNumber === detailId) || null,
    [manualOrders, detailId],
  );
  const selectedSystem = useMemo(
    () => systemOrders.find((o) => o.dbPoId === detailId || o.poNumber === detailId) || null,
    [systemOrders, detailId],
  );
  const activeOrder = useMemo<PurchaseOrderEntry | null>(() => {
    if (selectedManual) return selectedManual;
    if (selectedSystem) return storedPOToManualEntry(selectedSystem);
    if (hydratedDetailOrder && (hydratedDetailOrder.id === detailId || hydratedDetailOrder.poNumber === detailId)) {
      return hydratedDetailOrder;
    }
    return null;
  }, [selectedManual, selectedSystem, hydratedDetailOrder, detailId]);

  useEffect(() => {
    if (!detailId || selectedManual || selectedSystem) return;
    let active = true;
    void loadPurchaseOrderByNumberFromSupabase(detailId)
      .then((po) => {
        if (active && po) setHydratedDetailOrder(storedPOToManualEntry(po));
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [detailId, selectedManual, selectedSystem]);

  useEffect(() => {
    setMeta({ title: activeOrder?.poNumber || "Purchase Orders" });
    return () => setMeta({});
  }, [activeOrder]);

  // Populate form on create/edit
  useEffect(() => {
    if (createMode) {
      const cloneFrom = (location.state as { cloneFrom?: PurchaseOrderEntry } | null)?.cloneFrom;
      setEditingId(null);
      if (cloneFrom) {
        setForm({
          vendorName: cloneFrom.vendorName,
          vendorAddress: cloneFrom.vendorAddress,
          vendorGstin: cloneFrom.vendorGstin || "",
          deliveryAddressType: cloneFrom.deliveryAddressType,
          deliveryCustomerId: cloneFrom.deliveryCustomerId || "",
          deliveryAddress: cloneFrom.deliveryAddress,
          deliveryGstin: cloneFrom.deliveryGstin || "",
          deliveryLegalName: cloneFrom.deliveryLegalName || "",
          referenceNumber: cloneFrom.referenceNumber,
          date: todayIso(),
          deliveryDate: indianToIso(cloneFrom.deliveryDate),
          paymentTerms: cloneFrom.paymentTerms,
          shipmentPreference: cloneFrom.shipmentPreference,
          includeInterStateGst: cloneFrom.includeInterStateGst,
          reverseCharge: Boolean(cloneFrom.reverseCharge),
          discountPercent: cloneFrom.discountPercent,
          tdsType: cloneFrom.tdsType || "TDS",
          tdsPercent: cloneFrom.tdsPercent || 0,
          shippingCharges: cloneFrom.shippingCharges,
          adjustment: cloneFrom.adjustment,
          notes: cloneFrom.notes,
          termsAndConditions: cloneFrom.termsAndConditions,
          attachmentType: cloneFrom.attachmentType,
          attachedFiles: cloneFrom.attachedFiles || [],
          items: cloneFrom.items.map((i, idx) => ({ ...i, id: `clone-${Date.now()}-${idx}` })),
        });
      } else {
        setForm(emptyForm());
      }
      return;
    }
    if (editMode && params.id) {
      const target =
        manualOrders.find((o) => o.id === params.id || o.poNumber === params.id) ||
        (selectedSystem && (selectedSystem.dbPoId === params.id || selectedSystem.poNumber === params.id)
          ? storedPOToManualEntry(selectedSystem)
          : null) ||
        (hydratedDetailOrder && (hydratedDetailOrder.id === params.id || hydratedDetailOrder.poNumber === params.id)
          ? hydratedDetailOrder
          : null);
      if (!target) {
        void loadPurchaseOrderByNumberFromSupabase(params.id)
          .then((po) => {
            if (po) setHydratedDetailOrder(storedPOToManualEntry(po));
          })
          .catch(() => undefined);
        return;
      }
      setEditingId(target.id);
      setForm({
        vendorName: target.vendorName,
        vendorAddress: target.vendorAddress,
        vendorGstin: target.vendorGstin || "",
        deliveryAddressType: target.deliveryAddressType,
        deliveryCustomerId: target.deliveryCustomerId || "",
        deliveryAddress: target.deliveryAddress,
        deliveryGstin: target.deliveryGstin || "",
        deliveryLegalName: target.deliveryLegalName || "",
        sourcePoNumber: target.poNumber,
        referenceNumber: target.referenceNumber,
        date: indianToIso(target.date),
        deliveryDate: indianToIso(target.deliveryDate),
        paymentTerms: target.paymentTerms,
        shipmentPreference: target.shipmentPreference,
        includeInterStateGst: target.includeInterStateGst,
        reverseCharge: Boolean(target.reverseCharge),
        discountPercent: target.discountPercent,
        tdsType: target.tdsType || "TDS",
        tdsPercent: target.tdsPercent || 0,
        shippingCharges: target.shippingCharges,
        adjustment: target.adjustment,
        notes: target.notes,
        termsAndConditions: target.termsAndConditions,
        attachmentType: target.attachmentType,
        attachedFiles: target.attachedFiles || [],
        items: target.items.map((i) => ({ ...i })),
      });
    }
  }, [createMode, editMode, params.id, manualOrders, selectedSystem, hydratedDetailOrder, location.state]);

  // Reset confirm states when navigating away
  useEffect(() => { setConfirmCancel(false); setConfirmDeleteDraft(false); setConfirmConvert(false); }, [params.id]);

  const resolveVendorIdForManualOrder = (order: Pick<PurchaseOrderEntry, "vendorId" | "vendorName">): string | null => {
    if (order.vendorId && isSupabaseUuid(order.vendorId)) return order.vendorId;
    const matched = liveVendors.find(
      (v) => v.name.trim().toLowerCase() === order.vendorName.trim().toLowerCase(),
    );
    return matched?.id && isSupabaseUuid(matched.id) ? matched.id : null;
  };

  useEffect(() => {
    if (!selectedManual?.approvalRequestId) return;
    let active = true;
    getApprovalRequest(selectedManual.approvalRequestId).then(async (request) => {
      if (!active || !["Approved", "Rejected"].includes(request.status)) return;
      const nextStatus: PurchaseOrderStatus = request.status === "Approved" ? "APPROVED" : "REJECTED";
      if (selectedManual.status === nextStatus) return;
      const vendorId = resolveVendorIdForManualOrder(selectedManual);
      if (!vendorId) return;
      await savePOToSupabase(manualEntryToStoredPO({ ...selectedManual, status: nextStatus }, vendorId));
      if (active) await syncPOsFromSupabase();
    }).catch((err) => {
      console.error("[PurchaseOrdersPage] Approval status sync failed:", err);
    });
    return () => { active = false; };
  }, [selectedManual?.id, selectedManual?.approvalRequestId, selectedManual?.status, liveVendors]);

  const setF = <K extends keyof PurchaseOrderForm>(key: K, value: PurchaseOrderForm[K]) =>
    setForm((c) => ({ ...c, [key]: value }));

  const backToList = () => navigate("/transactions/purchase/purchase-orders", { replace: true });

  const handleAddRow = () => setF("items", [...form.items, newItem(`tmp-${Date.now()}`)]);

  const handleItemChange = (id: string, key: keyof PurchaseOrderItem, value: string) =>
    setF("items", form.items.map((item) => {
      if (item.id !== id) return item;
      if (["quantity", "rate", "taxPercent"].includes(key)) return { ...item, [key]: toNumber(value) };
      return { ...item, [key]: value };
    }));

  const handleRemoveRow = (id: string) => {
    const next = form.items.filter((i) => i.id !== id);
    setF("items", next.length ? next : [newItem(`tmp-${Date.now()}`)]);
  };

  const requestApprovalIfNeeded = async (order: PurchaseOrderEntry, trigger: string) => {
    const approverEmails = getUsers()
      .filter((candidate) => candidate.status === "Active" && candidate.email)
      .map((candidate) => candidate.email);
    const requests = await createApprovalRequest({
      module: "Purchase Order",
      trigger,
      reference: order.poNumber,
      amount: getTotals(order).total,
      context: {
        amount: getTotals(order).total,
        vendor: order.vendorName,
        quantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
      },
      requestedBy: user?.id || "system",
      requestedByName: user?.name || "System",
      requestedByRole: user?.role || "System Admin",
      approverEmails,
      portalUrl: "/configuration/workflows",
    });
    return requests[0] || null;
  };

  const saveOrder = async (send: boolean) => {
    if (
      !validateRequiredDocumentFields(
        [
          { label: "Vendor Name", valid: Boolean(form.vendorName.trim()) },
          { label: "Order Date", valid: Boolean(form.date) },
          { label: "Delivery Date", valid: Boolean(form.deliveryDate) },
          { label: "At least one Line Item", valid: form.items.some((i) => i.itemName.trim()) },
        ],
        "purchase order",
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      const authenticated = await hasAuthenticatedSupabaseSession();
      if (!authenticated) {
        throw new Error("You must be signed in to save Purchase Orders to Supabase.");
      }

      const vendorList = liveVendors.length > 0 ? liveVendors : await loadVendorsFromSupabase();
      if (liveVendors.length === 0 && vendorList.length > 0) {
        setLiveVendors(vendorList);
      }

      const matchedVendor = vendorList.find(
        (v) => v.name.trim().toLowerCase() === form.vendorName.trim().toLowerCase(),
      );
      if (!matchedVendor?.id || !isSupabaseUuid(matchedVendor.id)) {
        throw new Error("Please select a valid vendor stored in Supabase before saving this Purchase Order.");
      }

      const cleanedItems = form.items.filter((i) => i.itemName.trim());

      if (editingId) {
        const systemAsManual = systemOrders.map(storedPOToManualEntry);
        const existing =
          manualOrders.find((o) => o.id === editingId || o.poNumber === editingId) ||
          systemAsManual.find((o) => o.id === editingId || o.poNumber === editingId) ||
          (hydratedDetailOrder && (hydratedDetailOrder.id === editingId || hydratedDetailOrder.poNumber === editingId)
            ? hydratedDetailOrder
            : undefined);
        if (!existing) {
          throw new Error("Purchase Order could not be found in Supabase.");
        }
        const updatedOrder: PurchaseOrderEntry = {
          ...existing,
          vendorId: matchedVendor.id,
          vendorName: form.vendorName,
          vendorAddress: form.vendorAddress,
          vendorGstin: form.vendorGstin || matchedVendor.taxId || "",
          deliveryAddressType: form.deliveryAddressType,
          deliveryCustomerId: form.deliveryCustomerId,
          deliveryAddress: form.deliveryAddress,
          deliveryGstin: form.deliveryGstin,
          deliveryLegalName: form.deliveryLegalName,
          referenceNumber: form.referenceNumber,
          date: isoToIndian(form.date),
          deliveryDate: isoToIndian(form.deliveryDate),
          paymentTerms: form.paymentTerms,
          shipmentPreference: form.shipmentPreference,
          includeInterStateGst: form.includeInterStateGst,
          reverseCharge: form.reverseCharge,
          discountPercent: form.discountPercent,
          tdsType: form.tdsType,
          tdsPercent: form.tdsPercent,
          shippingCharges: form.shippingCharges,
          adjustment: form.adjustment,
          notes: form.notes,
          termsAndConditions: form.termsAndConditions,
          attachmentType: form.attachmentType,
          attachedFiles: form.attachedFiles,
          items: cleanedItems,
          status: send ? "ISSUED" : existing.status,
        };
        if (send && existing.status === "DRAFT") {
          const approval = await requestApprovalIfNeeded(updatedOrder, "PO modification");
          if (approval) {
            updatedOrder.status = "PENDING_APPROVAL";
            updatedOrder.approvalRequestId = approval.id;
          }
        }
        await savePOToSupabase(manualEntryToStoredPO(updatedOrder, matchedVendor.id));
        const reloaded = await syncPOsFromSupabase(true);
        const savedRecord = reloaded.find((po) => po.poNumber === updatedOrder.poNumber);
        setHydratedDetailOrder(savedRecord ? storedPOToManualEntry(savedRecord) : updatedOrder);
        toast({
          title: send
            ? (updatedOrder.status === "PENDING_APPROVAL" ? "Purchase order submitted for approval" : "Purchase order saved")
            : "Purchase order saved",
        });
        navigate(`/transactions/purchase/purchase-orders/${updatedOrder.poNumber}`, { replace: true });
      } else {
        const poNumber = await resolveAuthoritativeDocumentNumber(
          "PO",
          () => nextPoNumber([...manualOrders, ...systemOrders]),
        );
        const created: PurchaseOrderEntry = {
          id: poNumber,
          poNumber,
          referenceNumber: form.referenceNumber,
          vendorId: matchedVendor.id,
          vendorName: form.vendorName,
          vendorAddress: form.vendorAddress,
          vendorGstin: form.vendorGstin || matchedVendor.taxId || "",
          deliveryAddressType: form.deliveryAddressType,
          deliveryCustomerId: form.deliveryCustomerId,
          deliveryAddress: form.deliveryAddress,
          deliveryGstin: form.deliveryGstin,
          deliveryLegalName: form.deliveryLegalName,
          date: isoToIndian(form.date),
          deliveryDate: isoToIndian(form.deliveryDate),
          paymentTerms: form.paymentTerms,
          shipmentPreference: form.shipmentPreference,
          includeInterStateGst: form.includeInterStateGst,
          reverseCharge: form.reverseCharge,
          status: send ? "ISSUED" : "DRAFT",
          billedStatus: "YET TO BE BILLED",
          receiveStatus: "YET TO BE RECEIVED",
          discountPercent: form.discountPercent,
          tdsType: form.tdsType,
          tdsPercent: form.tdsPercent,
          shippingCharges: form.shippingCharges,
          adjustment: form.adjustment,
          notes: form.notes,
          termsAndConditions: form.termsAndConditions,
          attachmentType: form.attachmentType,
          attachedFiles: form.attachedFiles,
          items: cleanedItems,
        };
        if (send) {
          const approval = await requestApprovalIfNeeded(created, "PO created");
          if (approval) {
            created.status = "PENDING_APPROVAL";
            created.approvalRequestId = approval.id;
          }
        }
        await savePOToSupabase(manualEntryToStoredPO(created, matchedVendor.id));
        const reloaded = await syncPOsFromSupabase();
        const savedRecord = reloaded.find((po) => po.poNumber === created.poNumber);
        toast({
          title: send
            ? (created.status === "PENDING_APPROVAL" ? "Purchase order submitted for approval" : "Purchase order issued")
            : "Draft saved",
        });
        navigate(`/transactions/purchase/purchase-orders/${savedRecord?.dbPoId || created.poNumber}`, { replace: true });
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Purchase order was not saved",
        description: error?.message || "Unable to persist Purchase Order in Supabase.",
      });
    } finally {
      setSaving(false);
    }
  };

  const convertToBill = async (overridePo?: PurchaseOrderEntry) => {
    const targetPo = overridePo || activeOrder;
    if (!targetPo) return;
    if (targetPo.status === "CANCELLED") {
      toast({ title: "Cannot convert", description: "Cancelled POs cannot be converted to bills." });
      return;
    }
    if (targetPo.status === "PENDING_APPROVAL") {
      toast({ title: "Approval required", description: "This purchase order must be approved before it can be converted to a bill." });
      return;
    }

    const toIso = (d?: string) => {
      if (!d) return new Date().toISOString().slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
      const m = d.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      return m ? `${m[3]}-${m[2]}-${m[1]}` : new Date().toISOString().slice(0, 10);
    };

    setSaving(true);
    try {
      const authenticated = await hasAuthenticatedSupabaseSession();
      if (!authenticated) {
        throw new Error("You must be signed in to convert a Purchase Order to a Vendor Bill.");
      }

      const existingBills = await loadVendorBillsFromSupabase();
      const already = existingBills.find(
        (b) => b.po_number === targetPo.poNumber || b.purchase_order_id === targetPo.id,
      );
      if (already) {
        const vendorId = resolveVendorIdForManualOrder(targetPo);
        if (vendorId && targetPo.billedStatus !== "BILLED") {
          await savePOToSupabase(manualEntryToStoredPO({ ...targetPo, billedStatus: "BILLED" }, vendorId));
          await syncPOsFromSupabase();
        }
        toast({ title: "Bill already exists. Opening linked bill." });
        navigate(`/transactions/purchase/bills/${already.id}`);
        return;
      }

      const billNo = await resolveAuthoritativeDocumentNumber("BILL", () => nextBillNumberFromList(existingBills));

      const subtotal = targetPo.items.reduce(
        (sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.rate) || 0),
        0,
      );
      const totalDiscount = (subtotal * (Number(targetPo.discountPercent) || 0)) / 100;
      const taxableAmount = Math.max(0, subtotal - totalDiscount);
      const totalTax = targetPo.items.reduce((sum, item) => {
        const lineSub = (Number(item.quantity) || 0) * (Number(item.rate) || 0);
        const lineAfterDisc = lineSub * (1 - (Number(targetPo.discountPercent) || 0) / 100);
        return sum + (lineAfterDisc * (Number(item.taxPercent) || 0)) / 100;
      }, 0);
      const grandTotal = Math.round((taxableAmount + totalTax + (Number(targetPo.adjustment) || 0)) * 100) / 100;

      const cgstTotal = Math.round((totalTax / 2) * 100) / 100;
      const sgstTotal = Math.round((totalTax / 2) * 100) / 100;
      const resolvedVendorId = resolveVendorIdForManualOrder(targetPo);
      const saved = await saveVendorBillInSupabase(
        {
          bill_number: billNo,
          vendor_id: resolvedVendorId || undefined,
          vendor_name: targetPo.vendorName,
          vendor_invoice_number: targetPo.referenceNumber || undefined,
          po_number: targetPo.poNumber,
          purchase_order_id: isSupabaseUuid(targetPo.id) ? targetPo.id : undefined,
          bill_date: toIso(targetPo.date),
          due_date: toIso(targetPo.deliveryDate || targetPo.date),
          payment_terms: targetPo.paymentTerms,
          notes: targetPo.notes,
          status: "Pending Approval",
          subtotal: Math.round(subtotal * 100) / 100,
          total_discount: Math.round(totalDiscount * 100) / 100,
          taxable_amount: Math.round(taxableAmount * 100) / 100,
          cgst_amount: cgstTotal,
          sgst_amount: sgstTotal,
          total_tax: Math.round(totalTax * 100) / 100,
          additional_charges: Number(targetPo.adjustment) || 0,
          grand_total: grandTotal,
          metadata: {
            vendor_address: targetPo.vendorAddress || "",
            vendor_billing_address: targetPo.vendorAddress || "",
            vendor_gstin: targetPo.vendorGstin || "",
            delivery_address: targetPo.deliveryAddress || "",
            delivery_gstin: targetPo.deliveryGstin || "",
            delivery_legal_name: targetPo.deliveryLegalName || "",
            adjustment: Number(targetPo.adjustment) || 0,
          },
        },
        targetPo.items.map((item) => {
          const lineSub = (Number(item.quantity) || 0) * (Number(item.rate) || 0);
          const lineDisc = Math.round(((lineSub * (Number(targetPo.discountPercent) || 0)) / 100) * 100) / 100;
          const lineTaxable = Math.max(0, lineSub - lineDisc);
          const lineTax = Math.round(((lineTaxable * (Number(item.taxPercent) || 0)) / 100) * 100) / 100;
          return {
            description: `${item.itemName}${item.description ? ` — ${item.description}` : ""}`,
            hsn_sac: item.hsnSac || null,
            quantity: Number(item.quantity) || 0,
            unit_price: Number(item.rate) || 0,
            discount: lineDisc,
            gst_rate: Number(item.taxPercent) || 0,
            cgst_amount: Math.round((lineTax / 2) * 100) / 100,
            sgst_amount: Math.round((lineTax / 2) * 100) / 100,
            line_total: Math.round((lineTaxable + lineTax) * 100) / 100,
            metadata: {
              account: item.account || "",
            },
          };
        }),
      );

      if (resolvedVendorId) {
        await savePOToSupabase(manualEntryToStoredPO({ ...targetPo, billedStatus: "BILLED" }, resolvedVendorId));
        await syncPOsFromSupabase();
      }
      toast({ title: "Converted to bill", description: `Bill ${billNo} created with status Pending Approval.` });
      navigate(`/transactions/purchase/bills/${saved.id}`);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Failed to convert to bill",
        description: error?.message || "Could not create vendor bill.",
      });
    } finally {
      setSaving(false);
    }
  };

  const cancelOrder = async (overridePo?: PurchaseOrderEntry) => {
    const targetPo = overridePo || activeOrder;
    if (!targetPo) return;
    if (
      targetPo.billedStatus === "BILLED" ||
      billedPoNumbers.has(targetPo.poNumber.toUpperCase())
    ) {
      toast({
        variant: "destructive",
        title: "Cannot cancel billed PO",
        description: "A bill has already been generated for this Purchase Order.",
      });
      return;
    }
    setSaving(true);
    try {
      const authenticated = await hasAuthenticatedSupabaseSession();
      if (!authenticated) {
        throw new Error("You must be signed in to cancel a Purchase Order.");
      }
      await cancelPOInSupabase(targetPo.poNumber, "Cancelled by user");
      const refreshed = await syncPOsFromSupabase();
      const updated = refreshed.find((p) => p.poNumber === targetPo.poNumber);
      if (updated) setHydratedDetailOrder(storedPOToManualEntry(updated));
      toast({ title: "Purchase order cancelled" });
      setConfirmCancel(false);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Failed to cancel purchase order",
        description: error?.message || "Unable to cancel Purchase Order in Supabase.",
      });
    } finally {
      setSaving(false);
    }
  };

  const deleteDraftOrder = async () => {
    const targetPo = activeOrder;
    if (!targetPo || targetPo.status !== "DRAFT") return;
    setSaving(true);
    try {
      const authenticated = await hasAuthenticatedSupabaseSession();
      if (!authenticated) {
        throw new Error("You must be signed in to delete a Draft Purchase Order.");
      }
      await deleteDraftPOInSupabase(targetPo.poNumber);
      await syncPOsFromSupabase();
      toast({ title: "Draft purchase order deleted" });
      setConfirmDeleteDraft(false);
      backToList();
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Failed to delete draft",
        description: error?.message || "Unable to delete Draft Purchase Order in Supabase.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadPdf = async () => {
    const targetPo = activeOrder;
    if (!targetPo) return;
    setPdfLoading(true);
    try {
      await generateManualPOPdf(targetPo);
    } catch (err) {
      console.error(err);
      toast({ title: "PDF generation failed", description: String(err) });
    } finally {
      setPdfLoading(false);
    }
  };

  const markAsIssued = async () => {
    const targetPo = activeOrder;
    if (!targetPo || targetPo.status === "ISSUED" || targetPo.status === "CANCELLED") return;
    const vendorId = resolveVendorIdForManualOrder(targetPo);
    if (!vendorId) {
      toast({ variant: "destructive", title: "Vendor not found", description: "Unable to resolve vendor for this Purchase Order." });
      return;
    }
    setSaving(true);
    try {
      const nextEntry: PurchaseOrderEntry = { ...targetPo, status: "ISSUED" };
      await savePOToSupabase(manualEntryToStoredPO(nextEntry, vendorId));
      const refreshed = await syncPOsFromSupabase(true);
      const updated = refreshed.find((p) => p.poNumber === targetPo.poNumber);
      setHydratedDetailOrder(updated ? storedPOToManualEntry(updated) : nextEntry);
      toast({ title: "Purchase Order marked as Issued" });
    } catch (err: any) {
      toast({ variant: "destructive", title: "Failed to mark as issued", description: err?.message || "Unable to update PO status." });
    } finally {
      setSaving(false);
    }
  };

  const markAsReceived = async () => {
    const targetPo = activeOrder;
    if (!targetPo || targetPo.status === "CANCELLED") return;
    const vendorId = resolveVendorIdForManualOrder(targetPo);
    if (!vendorId) {
      toast({ variant: "destructive", title: "Vendor not found", description: "Unable to resolve vendor for this Purchase Order." });
      return;
    }
    setSaving(true);
    try {
      const nextEntry: PurchaseOrderEntry = { ...targetPo, receiveStatus: "RECEIVED" };
      await savePOToSupabase(manualEntryToStoredPO(nextEntry, vendorId));
      const refreshed = await syncPOsFromSupabase(true);
      const updated = refreshed.find((p) => p.poNumber === targetPo.poNumber);
      setHydratedDetailOrder(updated ? storedPOToManualEntry(updated) : nextEntry);
      toast({ title: "Purchase Order marked as Received" });
    } catch (err: any) {
      toast({ variant: "destructive", title: "Failed to mark as received", description: err?.message || "Unable to update receive status." });
    } finally {
      setSaving(false);
    }
  };

  const handleSendPoEmail = async (overridePo?: PurchaseOrderEntry) => {
    const targetPo = overridePo || activeOrder;
    if (!targetPo) return;
    const matchedVendor = liveVendors.find(
      (v) => v.id === targetPo.vendorId || v.name.trim().toLowerCase() === targetPo.vendorName.trim().toLowerCase(),
    );
    const vendorEmail = String(matchedVendor?.email || "").trim();
    if (!vendorEmail) {
      toast({
        variant: "destructive",
        title: "Vendor email missing",
        description: `No email address is configured for ${targetPo.vendorName}.`,
      });
      return;
    }
    setSendingEmail(true);
    try {
      const totals = getTotals(targetPo);
      const vendorId = resolveVendorIdForManualOrder(targetPo) || matchedVendor?.id || "";
      const adaptedPo = manualEntryToStoredPO(targetPo, vendorId);
      const dataUrl = await generatePOPdfBase64(adaptedPo);
      const pdfBase64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
      await dispatchPlatformEmail({
        category: "purchase_order_notification",
        to: [vendorEmail],
        subject: `Purchase Order ${targetPo.poNumber}`,
        htmlBody: `<p>Hello ${targetPo.vendorName},</p><p>Please find attached Purchase Order <strong>${targetPo.poNumber}</strong> dated ${targetPo.date} for <strong>${money(totals.total)}</strong>.</p>`,
        textBody: `Purchase Order ${targetPo.poNumber} dated ${targetPo.date} for ${money(totals.total)}.`,
        attachments: pdfBase64
          ? [{ filename: `${targetPo.poNumber}.pdf`, content: pdfBase64, contentType: "application/pdf" }]
          : undefined,
        referenceType: "purchase_order",
        referenceId: targetPo.poNumber,
      });
      const sentTimestamp = new Date().toISOString();
      setSentPoNumbers((prev) => new Set(prev).add(targetPo.poNumber));
      if (vendorId && isSupabaseUuid(vendorId)) {
        const nextEntry: PurchaseOrderEntry = {
          ...targetPo,
          status: targetPo.status === "DRAFT" ? "ISSUED" : targetPo.status,
          emailSentAt: sentTimestamp,
        };
        await savePOToSupabase(manualEntryToStoredPO(nextEntry, vendorId));
        const refreshed = await syncPOsFromSupabase(true);
        const updated = refreshed.find((p) => p.poNumber === targetPo.poNumber);
        setHydratedDetailOrder(updated ? storedPOToManualEntry(updated) : nextEntry);
      } else {
        setHydratedDetailOrder((prev) => (prev ? { ...prev, emailSentAt: sentTimestamp } : prev));
      }
      toast({ title: `Mail sent to ${targetPo.vendorName}`, description: `Purchase Order ${targetPo.poNumber} sent to ${vendorEmail}` });
    } catch (err: any) {
      toast({ variant: "destructive", title: "Email failed", description: err?.message || "Could not send Purchase Order email." });
    } finally {
      setSendingEmail(false);
    }
  };

  const handleClonePo = () => {
    if (!activeOrder) return;
    navigate("/transactions/purchase/purchase-orders/create", { state: { cloneFrom: activeOrder } });
  };

  const handleDownloadSystemPdf = async (po: StoredPO) => {
    try {
      await downloadPOPdf(po);
    } catch (err) {
      toast({ title: "PDF generation failed", description: String(err) });
    }
  };

  const vendorNames = useMemo(
    () => liveVendors.filter((v) => !v.archived && isSupabaseUuid(v.id)).map((v) => v.name),
    [liveVendors],
  );

  // Products belonging to the currently-selected vendor
  const vendorProducts = useMemo<VendorProduct[]>(() => {
    if (!form.vendorName) return [];
    const vendor = liveVendors.find((v) => v.name === form.vendorName);
    if (!vendor) return [];
    return getVendorProducts(vendor.id).filter((p) => p.status === "Active");
  }, [form.vendorName, liveVendors]);

  // Existing POs / VOs belonging to the currently-selected vendor
  const vendorOrdersForForm = useMemo<PurchaseOrderEntry[]>(() => {
    if (!form.vendorName) return [];
    const vendor = liveVendors.find((v) => v.name === form.vendorName);
    const vendorNameLower = form.vendorName.trim().toLowerCase();
    const combined: PurchaseOrderEntry[] = [
      ...manualOrders,
      ...systemOrders.map(storedPOToManualEntry),
    ];
    const seen = new Set<string>();
    return combined.filter((po) => {
      if (!po.poNumber || seen.has(po.poNumber)) return false;
      const matchesVendor =
        (vendor?.id && po.vendorId === vendor.id) ||
        po.vendorName.trim().toLowerCase() === vendorNameLower;
      if (!matchesVendor || po.status === "CANCELLED") return false;
      seen.add(po.poNumber);
      return true;
    });
  }, [form.vendorName, liveVendors, manualOrders, systemOrders]);

  // Build HSN lookup map by category (same logic as CartPage)
  const hsnByCategory = useMemo(() => {
    const map = new Map<string, string>();
    getHsnCodes().forEach((h) => {
      if (h.status === "Active" && h.productCategory)
        map.set(h.productCategory.toLowerCase(), h.code);
    });
    getProductCategoryTaxMap().forEach((m) => {
      if (m.defaultHsnCode && m.productCategory)
        map.set(m.productCategory.toLowerCase(), m.defaultHsnCode);
    });
    return map;
  }, []);

  const handlePickVendorProduct = (itemId: string, productId: string) => {
    const product = vendorProducts.find((p) => p.id === productId);
    if (!product) return;
    const category = product.category || "";
    const hsnSac = hsnByCategory.get(category.toLowerCase()) || "";
    const taxPercent = getEffectiveVendorTaxPct(category, form.includeInterStateGst);
    setF("items", form.items.map((item) =>
      item.id === itemId
        ? {
          ...item,
          itemName: product.productName,
          description: category,
          hsnSac,
          rate: parseFloat(product.price) || 0,
          quantity: parseFloat(product.moq) || 1,
          taxPercent: taxPercent || 18,
          productType: product.productType,
          physicalType: product.physicalType,
        }
        : item
    ));
  };

  const formTotals = getTotals({ items: form.items, discountPercent: form.discountPercent, shippingCharges: form.shippingCharges, tdsType: form.tdsType, tdsPercent: form.tdsPercent, adjustment: form.adjustment });

  // ── FORM PAGE ──────────────────────────────────────────────────────────────
  if (isFormMode) {
    const editingPoObj = editingId
      ? manualOrders.find((o) => o.id === editingId || o.poNumber === editingId) ||
      systemOrders.map(storedPOToManualEntry).find((o) => o.id === editingId || o.poNumber === editingId) ||
      (hydratedDetailOrder && (hydratedDetailOrder.id === editingId || hydratedDetailOrder.poNumber === editingId) ? hydratedDetailOrder : null)
      : null;
    return (
      <div className="min-h-screen bg-gray-50">
        {/* Sticky toolbar */}
        <div className="sticky top-0 z-30 bg-white border-b border-gray-200 shadow-sm">
          <div className="px-6 py-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button onClick={backToList} className="flex items-center gap-1.5 text-sm font-medium text-gray-500 hover:text-gray-900 transition-colors shrink-0">
                <ArrowLeft size={16} /> Back
              </button>
              <span className="text-gray-300">|</span>
              <h1 className="text-sm font-bold text-gray-900 truncate">
                {editingId ? `Edit ${editingPoObj?.poNumber || "Purchase Order"}` : "New Purchase Order"}
              </h1>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" onClick={backToList} className="px-4 py-2 text-sm font-medium text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
                Cancel
              </button>
              {editingId ? (
                <button
                  type="button"
                  onClick={() => saveOrder(editingPoObj?.status === "ISSUED" || editingPoObj?.status === "APPROVED")}
                  disabled={saving}
                  className="flex items-center gap-1.5 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
                >
                  <Save size={14} />
                  {saving ? "Saving…" : "Save"}
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => saveOrder(false)} disabled={saving} className="px-4 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50">
                    Save as Draft
                  </button>
                  <button type="button" onClick={() => saveOrder(true)} disabled={saving} className="flex items-center gap-1.5 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50">
                    <Save size={14} />
                    {saving ? "Saving…" : "Save & Issue"}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="w-full px-6 py-7">
          {/* Section 1 — Vendor & Header */}
          <Section title="Vendor & Order Header" icon={Truck}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <FieldLabel required>Vendor Name</FieldLabel>
                <div className="flex gap-2">
                  <select
                    className={sel}
                    value={form.vendorName}
                    onChange={(e) => {
                      const v = e.target.value;
                      const matched = liveVendors.find((vd) => vd.name === v);
                      setForm((c) => ({
                        ...c,
                        vendorName: v,
                        vendorAddress: getVendorAddressFromList(liveVendors, v),
                        vendorGstin: matched?.taxId || matched?.gstin || "",
                      }));
                    }}
                  >
                    <option value="">Select a Vendor</option>
                    {vendorNames.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                  <button type="button" className="px-3 py-2 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors" onClick={() => toast({ title: "Search vendor" })}>
                    <Link2 size={14} className="text-gray-500" />
                  </button>
                </div>
              </div>
              <div>
                <FieldLabel>Purchase Order #</FieldLabel>
                <input type="text" className={inp} value={editingId ? (editingPoObj?.poNumber ?? "") : "Auto Generated on Save"} disabled />
              </div>
              <div>
                <FieldLabel>PO Number (Copy from Vendor Order)</FieldLabel>
                <select
                  className={sel}
                  value={form.sourcePoNumber || ""}
                  disabled={!form.vendorName}
                  onChange={(e) => {
                    const selectedNum = e.target.value;
                    if (!selectedNum) {
                      setF("sourcePoNumber", "");
                      return;
                    }
                    const applyPo = (po: PurchaseOrderEntry) => {
                      setForm((c) => ({
                        ...c,
                        sourcePoNumber: po.poNumber,
                        vendorAddress: c.vendorAddress || po.vendorAddress,
                        referenceNumber: po.referenceNumber || c.referenceNumber,
                        paymentTerms: po.paymentTerms || c.paymentTerms,
                        deliveryDate: indianToIso(po.deliveryDate) || c.deliveryDate,
                        notes: po.notes || c.notes,
                        discountPercent: po.discountPercent ?? c.discountPercent,
                        items: po.items.length
                          ? po.items.map((it, idx) => ({ ...it, id: `po-copy-${Date.now()}-${idx}` }))
                          : c.items,
                      }));
                    };
                    const summary = vendorOrdersForForm.find((p) => p.poNumber === selectedNum);
                    if (summary) applyPo(summary);
                    void loadPurchaseOrderByNumberFromSupabase(selectedNum)
                      .then((full) => {
                        if (full) applyPo(storedPOToManualEntry(full));
                      })
                      .catch(() => undefined);
                  }}
                >
                  <option value="">{form.vendorName ? "Select a PO Number (optional)" : "Select a vendor first"}</option>
                  {vendorOrdersForForm.map((po) => (
                    <option key={po.poNumber} value={po.poNumber}>
                      {po.poNumber}{po.sourceOrderNumber ? ` (${po.sourceOrderNumber})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel>Vendor Address</FieldLabel>
                <textarea className={textareaClass} rows={4} value={form.vendorAddress} onChange={(e) => setF("vendorAddress", e.target.value)} placeholder="Vendor address" />
              </div>
              <div>
                <FieldLabel>Delivery Address</FieldLabel>
                <div className="flex items-center gap-6 mb-2">
                  {(["Organization", "Customer"] as const).map((t) => (
                    <label key={t} className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="radio" className="accent-blue-600" checked={form.deliveryAddressType === t} onChange={() => setF("deliveryAddressType", t)} />
                      {t}
                    </label>
                  ))}
                </div>
                <textarea className={textareaClass} rows={4} value={form.deliveryAddress} onChange={(e) => setF("deliveryAddress", e.target.value)} />
              </div>
              <div>
                <FieldLabel>Reference #</FieldLabel>
                <input type="text" className={inp} value={form.referenceNumber} onChange={(e) => setF("referenceNumber", e.target.value)} placeholder="e.g. REF-001" />
              </div>
              <div>
                <FieldLabel required>Date</FieldLabel>
                <input type="date" className={inp} value={form.date} onChange={(e) => setF("date", e.target.value)} />
              </div>
              <div>
                <FieldLabel required>Delivery Date</FieldLabel>
                <input type="date" className={inp} value={form.deliveryDate} onChange={(e) => setF("deliveryDate", e.target.value)} />
              </div>
              <div>
                <FieldLabel>Payment Terms</FieldLabel>
                <select className={sel} value={form.paymentTerms} onChange={(e) => setF("paymentTerms", e.target.value)}>
                  <option value="Due on Receipt">Due on Receipt</option>
                  <option value="Net 15">Net 15</option>
                  <option value="Net 30">Net 30</option>
                  <option value="Net 45">Net 45</option>
                  <option value="Net 60">Net 60</option>
                </select>
              </div>
              <div>
                <FieldLabel>Shipment Preference</FieldLabel>
                <input type="text" className={inp} value={form.shipmentPreference} onChange={(e) => setF("shipmentPreference", e.target.value)} placeholder="e.g. Any, FedEx, etc." />
                <label className="mt-2 flex items-center gap-2 text-sm cursor-pointer select-none">
                  <input type="checkbox" className="accent-blue-600 w-4 h-4" checked={form.includeInterStateGst} onChange={(e) => setF("includeInterStateGst", e.target.checked)} />
                  This tax rate is applicable for intra-state usage
                </label>
              </div>
            </div>
          </Section>

          {/* Section 2 — Line Items (matches PO PDF columns) */}
          <Section title="Line Items" icon={FileText}>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[1050px]">
                <thead>
                  <tr className="bg-gray-50 border border-gray-200 rounded-lg">
                    <th className="text-center px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-10">#</th>
                    <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Item / Specification</th>
                    <th className="text-left px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-32">Account</th>
                    <th className="text-center px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">HSN/SAC</th>
                    <th className="text-center px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-20">Qty</th>
                    <th className="text-right px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-28">Unit Rate</th>
                    <th className="text-right px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-20">Disc</th>
                    <th className="text-right px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">Taxable</th>
                    <th className="text-center px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">GST Rate</th>
                    <th className="text-right px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">GST</th>
                    <th className="text-right px-2.5 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-28">Net Amount</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {form.items.map((item, rowIdx) => {
                    const base = item.quantity * item.rate;
                    const disc = (base * (form.discountPercent || 0)) / 100;
                    const taxable = base - disc;
                    const gst = (taxable * (item.taxPercent || 0)) / 100;
                    const netAmount = taxable + gst;
                    return (
                      <tr key={item.id} className="border-b border-gray-100">
                        <td className="px-2 py-2 text-center text-xs text-gray-400">{rowIdx + 1}</td>
                        <td className="px-2 py-2">
                          {vendorProducts.length > 0 && (
                            <select
                              className={`${sel} mb-1 text-xs text-blue-700 border-blue-200 bg-blue-50`}
                              value={item.itemName && vendorProducts.some(p => p.productName === item.itemName) ? vendorProducts.find(p => p.productName === item.itemName)?.id ?? "" : ""}
                              onChange={(e) => e.target.value && handlePickVendorProduct(item.id, e.target.value)}
                            >
                              <option value="">— Pick from vendor catalog —</option>
                              {vendorProducts.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.productName}{p.price ? ` · ${currencySymbol}${p.price}` : ""}
                                </option>
                              ))}
                            </select>
                          )}
                          <input className={inp + " mb-1"} value={item.itemName} onChange={(e) => handleItemChange(item.id, "itemName", e.target.value)} placeholder="Item name" />
                          <input className={inp} value={item.description} onChange={(e) => handleItemChange(item.id, "description", e.target.value)} placeholder="Specification / Description" />
                        </td>
                        <td className="px-2 py-2"><input className={inp} value={item.account} onChange={(e) => handleItemChange(item.id, "account", e.target.value)} placeholder="Account" /></td>
                        <td className="px-2 py-2"><input className={inp + " text-center"} value={item.hsnSac} onChange={(e) => handleItemChange(item.id, "hsnSac", e.target.value)} placeholder="HSN/SAC" /></td>
                        <td className="px-2 py-2"><input className={inp + " text-center"} value={String(item.quantity)} onChange={(e) => handleItemChange(item.id, "quantity", e.target.value)} /></td>
                        <td className="px-2 py-2"><input className={inp + " text-right"} value={String(item.rate)} onChange={(e) => handleItemChange(item.id, "rate", e.target.value)} /></td>
                        <td className="px-2 py-2 text-right text-gray-600">{disc.toFixed(2)}</td>
                        <td className="px-2 py-2 text-right text-gray-700 font-medium">{taxable.toFixed(2)}</td>
                        <td className="px-2 py-2">
                          <select className={sel + " text-center"} value={String(item.taxPercent)} onChange={(e) => handleItemChange(item.id, "taxPercent", e.target.value)}>
                            {[0, 5, 12, 18, 28].map((r) => <option key={r} value={r}>{r}%</option>)}
                          </select>
                        </td>
                        <td className="px-2 py-2 text-right text-gray-700">{gst.toFixed(2)}</td>
                        <td className="px-2 py-2 text-right font-semibold text-gray-900">{netAmount.toFixed(2)}</td>
                        <td className="px-2 py-2 text-center">
                          <button type="button" onClick={() => handleRemoveRow(item.id)} className="text-gray-300 hover:text-red-500 transition-colors"><X size={14} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={handleAddRow} className="text-sm text-blue-600 hover:underline font-medium">+ Add New Row</button>
              <button type="button" onClick={() => toast({ title: "Bulk add items" })} className="text-sm text-gray-500 hover:text-gray-800">+ Add Items in Bulk</button>
            </div>

            {/* Totals + Notes */}
            <div className="mt-5 grid grid-cols-1 md:grid-cols-[1fr_300px] gap-5">
              <div>
                <FieldLabel>Notes to Vendor</FieldLabel>
                <textarea className={textareaClass} rows={4} value={form.notes} onChange={(e) => setF("notes", e.target.value)} placeholder="Add note to vendor" />
              </div>
              <div className="border border-gray-200 rounded-lg overflow-hidden text-sm">
                <table className="w-full">
                  <tbody>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">Gross Subtotal</td>
                      <td className="px-4 py-2.5 text-right text-gray-900">{money(formTotals.subtotal)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 font-semibold text-gray-900">
                        Item Level Discounts (−)
                        <span className="ml-2 text-xs font-normal text-gray-400">
                          <input type="number" min={0} max={100} className="w-12 px-1.5 py-0.5 text-right text-xs border border-gray-200 rounded focus:outline-none focus:border-blue-400 bg-white" value={form.discountPercent} onChange={(e) => setF("discountPercent", toNumber(e.target.value))} />%
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold text-gray-900">− {money(formTotals.discountAmount)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 font-semibold text-gray-900">Total Taxable Value</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-gray-900">{money(formTotals.taxableBase)}</td>
                    </tr>
                    {form.includeInterStateGst ? (
                      <tr className="border-b border-gray-100">
                        <td className="px-4 py-2.5 text-gray-600">
                          IGST{formTotals.gstSlabs.length > 0 ? ` (${formTotals.gstSlabs.map(s => `${s.rate}%`).join(", ")})` : ""}
                        </td>
                        <td className="px-4 py-2.5 text-right text-gray-900">{money(formTotals.taxAmount)}</td>
                      </tr>
                    ) : (
                      <>
                        <tr className="border-b border-gray-100">
                          <td className="px-4 py-2.5 text-gray-600">CGST</td>
                          <td className="px-4 py-2.5 text-right text-gray-900">{money(formTotals.cgst)}</td>
                        </tr>
                        <tr className="border-b border-gray-100">
                          <td className="px-4 py-2.5 text-gray-600">SGST</td>
                          <td className="px-4 py-2.5 text-right text-gray-900">{money(formTotals.sgst)}</td>
                        </tr>
                      </>
                    )}
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">Shipping &amp; Handling Charges</td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" min={0} className="w-28 px-2 py-1 text-right text-sm border border-gray-200 rounded focus:outline-none focus:border-blue-400 bg-white" value={form.shippingCharges} onChange={(e) => setF("shippingCharges", toNumber(e.target.value))} />
                      </td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">Round Off Adjustment</td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" className="w-28 px-2 py-1 text-right text-sm border border-gray-200 rounded focus:outline-none focus:border-blue-400 bg-white" placeholder="e.g. -0.50" value={form.adjustment} onChange={(e) => setF("adjustment", toNumber(e.target.value))} />
                      </td>
                    </tr>
                    <tr className="bg-blue-50">
                      <td className="px-4 py-3 font-bold text-gray-900">Total Payable</td>
                      <td className="px-4 py-3 text-right font-bold text-gray-900">{money(formTotals.total)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </Section>

          {/* Section 3 — Terms */}
          <Section title="Terms & Conditions">
            <div>
              <FieldLabel>Terms & Conditions</FieldLabel>
              <textarea className={textareaClass} rows={5} value={form.termsAndConditions} onChange={(e) => setF("termsAndConditions", e.target.value)} />
            </div>
          </Section>

          {/* Bottom action bar */}
          <div className="flex items-center gap-3 mt-2 pt-5 border-t border-gray-200">
            <button type="button" onClick={() => saveOrder(true)} disabled={saving} className="flex items-center gap-1.5 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50">
              <Save size={14} />{saving ? "Saving…" : "Save & Issue"}
            </button>
            <button type="button" onClick={() => saveOrder(false)} disabled={saving} className="px-5 py-2.5 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50">
              Save as Draft
            </button>
            <button type="button" onClick={backToList} className="px-5 py-2.5 text-sm font-medium text-gray-500 hover:text-gray-800 transition-colors">Cancel</button>
          </div>
        </div>
      </div>
    );
  }

  // ── DETAIL PAGE (manual & system POs) ──────────────────────────────────────
  if (detailId && activeOrder) {
    const totals = getTotals(activeOrder);
    const isDraft = activeOrder.status === "DRAFT";
    return (
      <div className="min-h-screen bg-gray-50">
        <div className="w-full space-y-5 p-6">
          {/* Convert to Bill confirmation banner */}
          {confirmConvert && (
            <div className="bg-gradient-to-r from-blue-50 to-emerald-50 border border-blue-200 rounded-xl p-5">
              <div className="flex items-start gap-4">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shrink-0">
                  <ReceiptText className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-gray-900">Convert {activeOrder.poNumber} to a Bill?</p>
                  <p className="text-xs text-gray-500 mt-0.5">A new bill will be created from this purchase order and you'll be taken to it immediately.</p>
                  <div className="flex gap-3 mt-4">
                    <Button size="sm" className="bg-blue-600 hover:bg-blue-700 text-white" onClick={() => { setConfirmConvert(false); void convertToBill(); }}>Yes, Convert to Bill</Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirmConvert(false)}>Cancel</Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Cancel confirmation banner */}
          {confirmCancel && (
            <div className="bg-gradient-to-r from-rose-50 to-orange-50 border border-rose-200 rounded-xl p-5">
              <div className="flex items-start gap-4">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-600 text-white shrink-0">
                  <ShieldAlert className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-gray-900">Cancel {activeOrder.poNumber}?</p>
                  <p className="text-xs text-gray-500 mt-0.5">This will stop further billing actions. The record is preserved in history.</p>
                  <div className="flex gap-3 mt-4">
                    <Button variant="destructive" size="sm" disabled={saving} onClick={() => void cancelOrder()}>Confirm Cancel</Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirmCancel(false)}>Keep Purchase Order</Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {confirmDeleteDraft && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
              <div className="bg-white rounded-xl border border-gray-200 shadow-lg max-w-md w-full p-6 flex gap-4">
                <Trash2 size={20} className="text-red-500 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-gray-900">Delete Draft {activeOrder.poNumber}?</p>
                  <p className="text-xs text-gray-500 mt-0.5">This permanently removes the Draft Purchase Order from Supabase. Confirmed POs cannot be deleted.</p>
                  <div className="flex gap-3 mt-4">
                    <Button variant="destructive" size="sm" disabled={saving} onClick={() => void deleteDraftOrder()}>Delete Draft</Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirmDeleteDraft(false)}>Keep Draft</Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Top Header + Action Toolbar (matches attached Image 2) */}
          <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-200">
              <div className="flex items-center gap-3">
                <button onClick={backToList} className="p-1.5 hover:bg-gray-100 rounded-md text-gray-500 hover:text-gray-900" title="Back to Purchase Orders">
                  <ArrowLeft size={18} />
                </button>
                <h1 className="text-lg font-bold text-gray-900">{activeOrder.poNumber}</h1>
                <Badge className={`text-xs font-semibold ${MANUAL_STATUS_STYLE[activeOrder.status]}`} variant="outline">
                  {activeOrder.status.replace("_", " ")}
                </Badge>
              </div>
              <div className="flex items-center gap-2">
                {activeOrder.attachedFiles && activeOrder.attachedFiles.length > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-1 text-xs text-gray-600 bg-gray-100 rounded" title="Attachments">
                    <Paperclip size={13} /> {activeOrder.attachedFiles.length}
                  </span>
                )}
                {activeOrder.notes && (
                  <span className="inline-flex items-center gap-1 px-2 py-1 text-xs text-gray-600 bg-gray-100 rounded" title="Notes present">
                    <MessageSquare size={13} />
                  </span>
                )}
                <button onClick={backToList} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-md hover:bg-gray-100" title="Close">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 px-4 py-2.5 bg-gray-50/60">
              <Button
                size="sm"
                variant="ghost"
                className="h-8 text-xs text-gray-700 hover:bg-gray-100"
                disabled={
                  activeOrder.status === "CANCELLED" ||
                  activeOrder.billedStatus === "BILLED" ||
                  billedPoNumbers.has(activeOrder.poNumber.toUpperCase())
                }
                onClick={() => navigate(`/transactions/purchase/purchase-orders/${activeOrder.poNumber}/edit`)}
              >
                <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 text-xs text-gray-700 hover:bg-gray-100"
                disabled={sendingEmail}
                onClick={() => void handleSendPoEmail()}
              >
                <Mail className="mr-1.5 h-3.5 w-3.5" />{" "}
                {sendingEmail
                  ? "Sending…"
                  : (activeOrder.emailSentAt || sentPoNumbers.has(activeOrder.poNumber))
                    ? "Resend Mail"
                    : "Send Email"}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="ghost" className="h-8 text-xs text-gray-700 hover:bg-gray-100" disabled={pdfLoading}>
                    <Download className="mr-1.5 h-3.5 w-3.5" /> {pdfLoading ? "Generating…" : "PDF/Print"}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => void handleDownloadPdf()}>
                    <Download className="mr-2 h-3.5 w-3.5" /> Download PDF
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => window.print()}>
                    <Printer className="mr-2 h-3.5 w-3.5" /> Print
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {isDraft && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 text-xs text-gray-700 hover:bg-gray-100"
                  disabled={saving}
                  onClick={() => void markAsIssued()}
                >
                  <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" /> Mark as Issued
                </Button>
              )}
              {!["CANCELLED", "DRAFT", "PENDING_APPROVAL", "REJECTED"].includes(activeOrder.status) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 text-xs text-gray-700 hover:bg-gray-100"
                  onClick={() => setGrnModalOpen(true)}
                >
                  Record GRN / Inspect
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" className="h-8 w-8 ml-1" aria-label="More PO actions">
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-48">
                  {isDraft && (
                    <DropdownMenuItem onSelect={() => void markAsIssued()}>
                      <CheckCircle2 className="mr-2 h-3.5 w-3.5" /> Mark as Issued
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => setConfirmConvert(true)}
                    disabled={
                      activeOrder.status === "CANCELLED" ||
                      activeOrder.billedStatus === "BILLED" ||
                      billedPoNumbers.has(activeOrder.poNumber.toUpperCase())
                    }
                  >
                    <ReceiptText className="mr-2 h-3.5 w-3.5" /> Convert to Bill
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={handleClonePo}>
                    <Copy className="mr-2 h-3.5 w-3.5" /> Clone
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => void markAsReceived()}
                    disabled={activeOrder.status === "CANCELLED" || activeOrder.receiveStatus === "RECEIVED"}
                  >
                    <CheckCircle2 className="mr-2 h-3.5 w-3.5" /> Mark as Received
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {isDraft ? (
                    <DropdownMenuItem onSelect={() => setConfirmDeleteDraft(true)} className="text-red-600 focus:text-red-600">
                      <Trash2 className="mr-2 h-3.5 w-3.5" /> Delete
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      onSelect={() => setConfirmCancel(true)}
                      disabled={
                        activeOrder.status === "CANCELLED" ||
                        activeOrder.billedStatus === "BILLED" ||
                        billedPoNumbers.has(activeOrder.poNumber.toUpperCase())
                      }
                      className="text-red-600 focus:text-red-600"
                    >
                      <Trash2 className="mr-2 h-3.5 w-3.5" /> Cancel PO
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <GrnInspectionModal
            open={grnModalOpen}
            onOpenChange={setGrnModalOpen}
            poNumber={activeOrder.poNumber}
            vendorName={activeOrder.vendorName}
            receivedBy={user?.name || user?.email || "Warehouse Team"}
            lines={activeOrder.items.map((it, idx) => ({
              subOrderId: `${activeOrder.poNumber}-${idx + 1}`,
              itemName: it.itemName || `Item ${idx + 1}`,
              orderedQty: Math.max(1, Number(it.quantity) || 1),
            }))}
            onSuccess={async (grn) => {
              const nextReceive: ReceiveStatus = grn.status === "Received" ? "RECEIVED" : "YET TO BE RECEIVED";
              const vendorId = resolveVendorIdForManualOrder(activeOrder);
              if (!vendorId) return;
              try {
                await savePOToSupabase(manualEntryToStoredPO({ ...activeOrder, receiveStatus: nextReceive }, vendorId));
                await syncPOsFromSupabase();
              } catch (err: any) {
                toast({
                  variant: "destructive",
                  title: "Failed to update PO receive status",
                  description: err?.message || "Unable to persist GRN status to Supabase.",
                });
              }
            }}
          />

          {/* WHAT'S NEXT? banner */}
          {isDraft ? (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-gray-200 rounded-xl px-5 py-3.5 shadow-sm">
              <p className="text-sm text-gray-700">
                <span className="font-semibold text-blue-600 mr-1.5">✦ WHAT'S NEXT?</span>
                Send this purchase order to your vendor or mark it as issued.
              </p>
              <div className="flex items-center gap-2">
                <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8" disabled={sendingEmail} onClick={() => void handleSendPoEmail()}>
                  <Send className="mr-1.5 h-3.5 w-3.5" /> {sendingEmail ? "Sending…" : "Send Purchase Order"}
                </Button>
                <Button size="sm" variant="outline" className="text-xs h-8" disabled={saving} onClick={() => void markAsIssued()}>
                  Mark as Issued
                </Button>
              </div>
            </div>
          ) : !["CANCELLED", "PENDING_APPROVAL", "REJECTED"].includes(activeOrder.status) &&
            activeOrder.billedStatus === "YET TO BE BILLED" &&
            !billedPoNumbers.has(activeOrder.poNumber.toUpperCase()) ? (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 rounded-xl px-5 py-3.5">
              <p className="text-sm font-medium text-emerald-800">WHAT'S NEXT? Convert this to a bill to complete your purchase.</p>
              <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8" onClick={() => void convertToBill()}>Convert to Bill</Button>
            </div>
          ) : null}

          {/* Status bar + view toggle */}
          <Card className="border-gray-200 shadow-sm">
            <CardContent className="px-6 py-4">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <span className="text-gray-500">Bill Status : <span className="text-gray-800 font-semibold">{activeOrder.billedStatus}</span></span>
                  <span className="text-gray-300">|</span>
                  <span className="text-gray-500">Receive Status : <span className="text-gray-800 font-semibold">{activeOrder.receiveStatus}</span></span>
                  {activeOrder.approvalRequestId && (
                    <Button size="sm" variant="outline" onClick={() => navigate(`/configuration/workflows?request=${activeOrder.approvalRequestId}`)}>
                      View Approval
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-gray-500">Show PDF View</span>
                  <button
                    type="button"
                    onClick={() => setShowPdfView((v) => !v)}
                    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${showPdfView ? "bg-blue-600" : "bg-gray-300"}`}
                  >
                    <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform shadow-sm ${showPdfView ? "translate-x-4" : "translate-x-1"}`} />
                  </button>
                </div>
              </div>

              {showPdfView ? (
                <PurchaseOrderPdfView order={activeOrder} />
              ) : (
                <div className="grid gap-4 md:grid-cols-4">
                  {[
                    { label: "Subtotal", value: money(totals.subtotal), color: "text-gray-900" },
                    { label: "Tax", value: money(totals.taxAmount), color: "text-gray-900" },
                    { label: "Adjustment", value: money(activeOrder.adjustment), color: "text-gray-900" },
                    { label: "Total", value: money(totals.total), color: "text-blue-700" },
                  ].map((item) => (
                    <div key={item.label} className="bg-gradient-to-br from-gray-50 to-blue-50/30 border border-gray-200 rounded-xl p-4">
                      <p className="text-xs text-gray-500 uppercase tracking-wide mb-1">{item.label}</p>
                      <p className={`text-xl font-bold ${item.color}`}>{item.value}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // ── LIST PAGE ──────────────────────────────────────────────────────────────
  // Merge manual + system POs into a unified display list
  type UnifiedPO = {
    key: string;
    source: "manual" | "system";
    date: string;
    poNumber: string;
    referenceNumber: string;
    vendorName: string;
    statusLabel: string;
    statusClass: string;
    billedStatus: string;
    amount: number;
    deliveryDate: string;
    overdueDays: number;
    entry: PurchaseOrderEntry;
    onClick: () => void;
    onDownload?: () => void;
  };

  const unifiedList: UnifiedPO[] = [
    ...manualOrders.map((o): UnifiedPO => {
      const totals = getTotals(o);
      return {
        key: o.id,
        source: "manual",
        date: o.date,
        poNumber: o.poNumber,
        referenceNumber: o.referenceNumber || "—",
        vendorName: o.vendorName,
        statusLabel: o.status,
        statusClass: MANUAL_STATUS_STYLE[o.status],
        billedStatus: billedPoNumbers.has(o.poNumber.toUpperCase()) ? "BILLED" : o.billedStatus,
        amount: totals.total,
        deliveryDate: o.deliveryDate || "—",
        overdueDays: getOverdueDays(o.deliveryDate),
        entry: o,
        onClick: () => navigate(`/transactions/purchase/purchase-orders/${o.poNumber}`),
        onDownload: async () => { try { await generateManualPOPdf(o); } catch (e) { toast({ title: "PDF failed" }); } },
      };
    }),
    ...systemOrders.map((o): UnifiedPO => ({
      key: o.poNumber,
      source: "system",
      date: fmtDate(o.createdOn),
      poNumber: o.poNumber,
      referenceNumber: o.referenceNumber || o.subOrderId || "—",
      vendorName: o.vendorName,
      statusLabel: getPODisplayStatus(o.status),
      statusClass: SYS_STATUS_STYLE[getPODisplayStatus(o.status)] || SYS_STATUS_STYLE.Pending,
      billedStatus:
        billedPoNumbers.has(o.poNumber.toUpperCase()) ||
        (o as any).metadata?.billedStatus === "BILLED"
          ? "BILLED"
          : o.status === "Cancelled"
            ? "VOID"
            : "YET TO BE BILLED",
      amount: o.grandTotal,
      deliveryDate: o.requestedDelivery ? fmtDate(o.requestedDelivery) : "—",
      overdueDays: 0,
      entry: storedPOToManualEntry(o),
      onClick: () => navigate(`/transactions/purchase/purchase-orders/${o.poNumber}`),
      onDownload: async () => {
        try {
          const full = await loadPurchaseOrderByNumberFromSupabase(o.poNumber);
          await handleDownloadSystemPdf(full ?? o);
        } catch {
          toast({ title: "PDF failed" });
        }
      },
    })),
  ];

  const filteredList = unifiedList;
  const pageList = filteredList;

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="w-full space-y-5 p-6">
        {/* Header */}
        <Card className="border-gray-200 shadow-sm">
          <CardContent className="px-6 py-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-gray-900">All Purchase Orders</h2>
                {unifiedList.length > 0 && <p className="text-sm text-gray-400 mt-0.5">{unifiedList.length} purchase order{unifiedList.length !== 1 ? "s" : ""}</p>}
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search PO, vendor…" className="pl-8 pr-3 py-1.5 text-sm border border-gray-200 rounded-lg outline-none focus:border-blue-400 bg-white w-52" />
                </div>
                <Button variant="outline" size="sm" onClick={() => void syncPOsFromSupabase()} disabled={loadingPOs} title="Refresh"><RefreshCw className={`h-4 w-4 ${loadingPOs ? "animate-spin" : ""}`} /></Button>
                <Button className="bg-blue-600 hover:bg-blue-700 text-white" onClick={() => navigate("/transactions/purchase/purchase-orders/create")}>
                  <Plus className="mr-2 h-4 w-4" /> New
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {loadError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-5 py-3.5 text-red-800">
            <div className="flex items-center gap-2.5 text-sm">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
              <span>Failed to load purchase orders from Supabase: {loadError}</span>
            </div>
            <Button size="sm" variant="outline" className="border-red-300 bg-white text-red-700 hover:bg-red-100" onClick={() => void syncPOsFromSupabase()}>
              Retry
            </Button>
          </div>
        )}

        {/* Table */}
        <Card className="border-gray-200 shadow-sm">
          <CardContent className="px-6 py-5">
            <Table>
              <TableHeader>
                <TableRow className="border-gray-200">
                  <TableHead className="w-10 pl-2"><Checkbox checked={false} /></TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Date</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Purchase Order #</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Reference #</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Vendor Name</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Status</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Billed Status</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-right">Amount</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Delivery Date</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-center w-16">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredList.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={10} className="py-14 text-center">
                      <div className="flex flex-col items-center gap-3 text-gray-400">
                        <FileText size={36} className="text-gray-300" />
                        <p className="text-sm font-medium">{search.trim() ? "No purchase orders match your search" : "No purchase orders yet"}</p>
                        {!search.trim() && (
                          <p className="text-xs text-gray-300">Create one manually or raise a PO from an order.</p>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  pageList.map((o) => (
                    <TableRow
                      key={o.key}
                      onClick={o.onClick}
                      className="border-gray-100 hover:bg-gray-50/70 transition-colors cursor-pointer"
                    >
                      <TableCell className="pl-2" onClick={(e) => e.stopPropagation()}><Checkbox checked={false} /></TableCell>
                      <TableCell className="text-sm text-gray-600 whitespace-nowrap py-3.5">{o.date}</TableCell>
                      <TableCell className="py-3.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            o.onClick();
                          }}
                          className="text-sm font-semibold text-blue-600 hover:underline"
                        >
                          {o.poNumber}
                        </button>
                        {o.source === "system" && <span className="ml-1.5 text-xs bg-purple-100 text-purple-600 px-1.5 py-0.5 rounded-full">Order</span>}
                      </TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5">{o.referenceNumber}</TableCell>
                      <TableCell className="py-3.5">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 bg-blue-600">
                            {(o.vendorName?.[0] ?? "V").toUpperCase()}
                          </div>
                          <span className="text-sm font-medium text-gray-800">{o.vendorName}</span>
                        </div>
                      </TableCell>
                      <TableCell className="py-3.5">
                        <Badge className={`text-xs font-semibold ${o.statusClass}`} variant="outline">{o.statusLabel.replace("_", " ")}</Badge>
                      </TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5">{o.billedStatus}</TableCell>
                      <TableCell className="text-sm font-semibold text-gray-800 py-3.5 text-right whitespace-nowrap">{money(o.amount)}</TableCell>
                      <TableCell className="py-3.5">
                        <p className="text-sm text-gray-600">{o.deliveryDate}</p>
                        {o.overdueDays > 0 && <p className="text-xs text-red-500">Overdue by {o.overdueDays}d</p>}
                      </TableCell>
                      <TableCell className="py-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={`Actions for ${o.poNumber}`}
                              className="inline-flex items-center justify-center w-8 h-8 rounded-md hover:bg-gray-100 text-gray-600 transition-colors"
                            >
                              <MoreVertical size={16} />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem
                              disabled={
                                o.entry.status === "CANCELLED" ||
                                o.billedStatus === "BILLED" ||
                                billedPoNumbers.has(o.poNumber.toUpperCase())
                              }
                              onClick={() => navigate(`/transactions/purchase/purchase-orders/${o.poNumber}/edit`)}
                            >
                              <Pencil size={14} className="mr-2" /> Edit PO
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={!o.onDownload}
                              onClick={() => { o.onDownload?.(); }}
                            >
                              <Download size={14} className="mr-2" /> Download PDF
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={
                                saving ||
                                String(o.statusLabel || "").trim().toLowerCase() !== "delivered" ||
                                o.billedStatus === "BILLED" ||
                                billedPoNumbers.has(o.poNumber.toUpperCase())
                              }
                              onClick={() => navigate("/transactions/purchase/bills/create", { state: { fromPo: o.entry } })}
                            >
                              <ReceiptText size={14} className="mr-2" /> {o.billedStatus === "BILLED" || billedPoNumbers.has(o.poNumber.toUpperCase()) ? "Converted to Bill" : "Convert to Bill"}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={sendingEmail || o.entry.status === "CANCELLED"}
                              onClick={() => { void handleSendPoEmail(o.entry); }}
                            >
                              <Mail size={14} className="mr-2" /> Send PO to Vendor
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              disabled={
                                saving ||
                                o.entry.status === "CANCELLED" ||
                                o.billedStatus === "BILLED" ||
                                billedPoNumbers.has(o.poNumber.toUpperCase())
                              }
                              className="text-red-600 focus:text-red-600"
                              onClick={() => { void cancelOrder(o.entry); }}
                            >
                              <X size={14} className="mr-2" /> Cancel PO
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
            <ServerPaginationBar
              page={currentPage}
              pageSize={pageSize}
              totalCount={totalCount}
              onPageChange={setCurrentPage}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setCurrentPage(1);
              }}
              loading={loadingPOs}
              itemLabel="purchase orders"
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ── Inline PDF view component ─────────────────────────────────────────────────
function PurchaseOrderPdfView({ order }: { order: PurchaseOrderEntry }) {
  const totals = getTotals(order);
  const org = loadConfig().organization;
  const isDigitalPOItem = (item: PurchaseOrderItem) => isDigitalDocumentProduct({
    productType: item.productType,
    physicalType: item.physicalType,
    fulfillmentType: item.fulfillmentType,
    itemName: item.itemName,
  });
  const physicalItems = order.items.filter((item) => !isDigitalPOItem(item));
  const digitalItems = order.items.filter(isDigitalPOItem);

  const brandName = (org.displayName || org.companyName || "Nido Tech").trim();
  const brandSubtitle = (org.industry || "").trim();

  return (
    <div className="relative mx-auto max-w-[920px] border border-gray-200 bg-white rounded-xl p-8 shadow-sm text-[#373E48] overflow-hidden">
      {order.status === "DRAFT" && (
        <div className="pointer-events-none absolute -left-10 top-5 -rotate-45 bg-gray-500 px-12 py-1 text-xs font-semibold uppercase tracking-wider text-white shadow-sm">
          Draft
        </div>
      )}

      {/* Top Row: Logo + Brand (left) | PURCHASE ORDER + # Box (right) */}
      <div className="flex items-start justify-between gap-6 mb-5">
        <div className="flex items-center gap-3.5">
          {org.logoUrl ? (
            <img src={org.logoUrl} alt={brandName} className="h-12 w-12 rounded-lg object-contain border border-gray-100" />
          ) : (
            <div className="h-11 w-11 rounded-xl bg-[#1F5FBE] flex items-center justify-center text-white text-xl font-bold shrink-0">
              N
            </div>
          )}
          <div>
            <p className="text-lg font-bold text-[#1C2738] leading-tight">{brandName}</p>
            {brandSubtitle && <p className="text-[11px] text-[#69707B] mt-0.5">{brandSubtitle}</p>}
          </div>
        </div>
        <div className="text-right">
          <p className="text-lg font-bold tracking-wide text-[#1C2738]">PURCHASE ORDER</p>
          <div className="mt-2 inline-flex items-center justify-between gap-4 border border-[#DADEE4] rounded px-3 py-1.5 min-w-[160px]">
            <span className="text-sm font-semibold text-[#1F5FBE]">#</span>
            <span className="text-xs font-bold text-[#1C2738]">{order.poNumber}</span>
          </div>
        </div>
      </div>

      {/* Second Row: Company Address (left) | PO Dates & Terms (right) */}
      <div className="flex flex-wrap items-start justify-between gap-6 mb-6 text-xs">
        <div className="space-y-0.5 max-w-sm">
          <p className="font-bold text-[#1C2738]">{org.companyName || org.displayName || "Nido Tech"}</p>
          {(org.registeredAddress || org.billingAddress) && (
            <p className="whitespace-pre-line text-[#373E48]">{org.registeredAddress || org.billingAddress}</p>
          )}
          {(org.phone || org.email) && (
            <p className="text-[#373E48]">
              {[org.phone && `Phone: ${org.phone}`, org.email && `Email: ${org.email}`].filter(Boolean).join(" | ")}
            </p>
          )}
          {org.gstNumber && <p className="text-[#373E48]">GSTIN: {org.gstNumber}</p>}
        </div>
        <div className="text-right space-y-1">
          <p>PO Date: <span className="font-medium text-[#1C2738]">{order.date || "—"}</span></p>
          {order.deliveryDate && <p>Delivery Date: <span className="font-medium text-[#1C2738]">{order.deliveryDate}</span></p>}
          {order.paymentTerms && <p>Payment Terms: <span className="font-medium text-[#1C2738]">{order.paymentTerms}</span></p>}
        </div>
      </div>

      {/* Vendor Details / Ship To Location Cards (matches drawCard in generatePO.ts) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <div className="border border-[#DADEE4] rounded-md overflow-hidden">
          <div className="bg-[#F8FAFC] px-3.5 py-2 border-b border-[#DADEE4]">
            <p className="text-[11px] font-bold uppercase tracking-wide text-[#1F5FBE]">Vendor Details</p>
          </div>
          <div className="p-3.5 text-xs space-y-1">
            <p className="font-bold text-[#1C2738]">{order.vendorName}</p>
            {order.vendorAddress && <p className="whitespace-pre-line text-[#373E48]">{order.vendorAddress}</p>}
            {order.vendorGstin && <p className="text-[#373E48]">GSTIN: {order.vendorGstin}</p>}
          </div>
        </div>
        <div className="border border-[#DADEE4] rounded-md overflow-hidden">
          <div className="bg-[#F8FAFC] px-3.5 py-2 border-b border-[#DADEE4]">
            <p className="text-[11px] font-bold uppercase tracking-wide text-[#1F5FBE]">Ship To Location</p>
          </div>
          <div className="p-3.5 text-xs space-y-1">
            <p className="font-bold text-[#1C2738]">{order.deliveryLegalName || org.companyName || org.displayName || "Nido Tech"}</p>
            <p className="whitespace-pre-line text-[#373E48]">{order.deliveryAddress || org.registeredAddress || org.billingAddress || "—"}</p>
            {(order.deliveryGstin || org.gstNumber) && (
              <p className="text-[#373E48]">GSTIN: {order.deliveryGstin || org.gstNumber}</p>
            )}
          </div>
        </div>
      </div>

      {/* Line items table (matches generatePOPdfBase64 10-column grid) */}
      {[
        { label: "Physical Products", items: physicalItems, digital: false },
        { label: "Digital Products", items: digitalItems, digital: true },
      ].filter((group) => group.items.length > 0).map((group) => (
        <div key={group.label} className="overflow-x-auto mb-5">
          <table className="w-full text-xs border-collapse border border-[#DADEE4]">
            <thead>
              <tr className="bg-[#F8FAFC] text-[#1C2738]">
                <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">#</th>
                <th className="border border-[#DADEE4] px-2 py-2 text-left font-bold">ITEM / SPECIFICATION</th>
                {group.digital ? (
                  <>
                    <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">TYPE</th>
                    <th className="border border-[#DADEE4] px-2 py-2 text-left font-bold">PRICING MODEL</th>
                    <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">{DIGITAL_PRODUCT_HEADERS.provisioning.toUpperCase()}</th>
                    <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">HSN/SAC</th>
                  </>
                ) : (
                  <>
                    <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">HSN/SAC</th>
                    <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">QTY</th>
                    <th className="border border-[#DADEE4] px-2 py-2 text-right font-bold">UNIT RATE</th>
                    <th className="border border-[#DADEE4] px-2 py-2 text-right font-bold">DISC</th>
                  </>
                )}
                <th className="border border-[#DADEE4] px-2 py-2 text-right font-bold">TAXABLE</th>
                <th className="border border-[#DADEE4] px-2 py-2 text-center font-bold">GST RATE</th>
                <th className="border border-[#DADEE4] px-2 py-2 text-right font-bold">GST</th>
                <th className="border border-[#DADEE4] px-2 py-2 text-right font-bold">NET AMOUNT</th>
              </tr>
            </thead>
            <tbody>
              {group.items.map((item, i) => {
                const presentation = getDocumentProductPresentation(item, { quantity: item.quantity });
                const base = item.quantity * item.rate;
                const disc = (base * (order.discountPercent || 0)) / 100;
                const taxable = base - disc;
                const gst = (taxable * (item.taxPercent || 0)) / 100;
                const netAmount = taxable + gst;
                return (
                  <tr key={item.id}>
                    <td className="border border-[#DADEE4] px-2 py-2 text-center">{i + 1}</td>
                    <td className="border border-[#DADEE4] px-2 py-2">
                      <p className="font-bold text-[#1C2738]">{item.itemName || "—"}</p>
                      {item.description && <p className="text-[11px] text-[#69707B]">{item.description}</p>}
                    </td>
                    {group.digital ? (
                      <>
                        <td className="border border-[#DADEE4] px-2 py-2 text-center">{presentation.type}</td>
                        <td className="border border-[#DADEE4] px-2 py-2">{presentation.pricingModel}</td>
                        <td className="border border-[#DADEE4] px-2 py-2 text-center">{presentation.provisioningTime}</td>
                        <td className="border border-[#DADEE4] px-2 py-2 text-center">{item.hsnSac || "—"}</td>
                      </>
                    ) : (
                      <>
                        <td className="border border-[#DADEE4] px-2 py-2 text-center">{item.hsnSac || ""}</td>
                        <td className="border border-[#DADEE4] px-2 py-2 text-center">{item.quantity}</td>
                        <td className="border border-[#DADEE4] px-2 py-2 text-right">{item.rate.toFixed(2)}</td>
                        <td className="border border-[#DADEE4] px-2 py-2 text-right">{disc.toFixed(2)}</td>
                      </>
                    )}
                    <td className="border border-[#DADEE4] px-2 py-2 text-right">{taxable.toFixed(2)}</td>
                    <td className="border border-[#DADEE4] px-2 py-2 text-center">
                      <div>{item.taxPercent}%</div>
                      <div className="text-[10px] text-[#69707B]">{order.includeInterStateGst ? "IGST" : "CGST+SGST"}</div>
                    </td>
                    <td className="border border-[#DADEE4] px-2 py-2 text-right">{gst.toFixed(2)}</td>
                    <td className="border border-[#DADEE4] px-2 py-2 text-right font-bold text-[#1C2738]">{netAmount.toFixed(2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}

      {/* Bottom: Left Instructions + Terms | Right Summary Box */}
      <div className="grid grid-cols-1 md:grid-cols-[1fr_320px] gap-6 mb-6">
        <div className="space-y-4 text-xs">
          <div>
            <p className="font-bold uppercase tracking-wide text-[#1F5FBE] mb-1.5">PURCHASE ORDER INSTRUCTIONS</p>
            <ol className="space-y-1 text-[#373E48]">
              {PO_INSTRUCTIONS.map((instrFn, idx) => (
                <li key={idx}>{idx + 1}. {instrFn(order.poNumber)}</li>
              ))}
            </ol>
          </div>
          <div>
            <p className="font-bold uppercase tracking-wide text-[#1F5FBE] mb-1.5">INVOICING &amp; PAYMENT TERMS</p>
            <div className="space-y-0.5 text-[#373E48]">
              <p>Payment Terms: {order.paymentTerms || "Net 30 Days from receipt of invoice & goods inspection"}</p>
              <p>Billing Contact: {org.email || "accounts.payable@nido-tech.com"}</p>
              {org.gstNumber && <p>Tax Registration: GSTIN {org.gstNumber}</p>}
              <p>Dispatch Mode: {order.shipmentPreference || "Express Road Freight"}</p>
            </div>
          </div>
          {order.notes && (
            <div>
              <p className="font-bold uppercase tracking-wide text-[#1F5FBE] mb-1">NOTES</p>
              <p className="whitespace-pre-line text-[#373E48]">{order.notes}</p>
            </div>
          )}
          {order.termsAndConditions && (
            <div>
              <p className="font-bold uppercase tracking-wide text-[#1F5FBE] mb-1">TERMS &amp; CONDITIONS</p>
              <p className="whitespace-pre-line text-[#373E48]">{order.termsAndConditions}</p>
            </div>
          )}
        </div>

        <div className="border border-[#DADEE4] rounded-md overflow-hidden text-xs self-start">
          <table className="w-full">
            <tbody>
              <tr className="border-b border-[#DADEE4]">
                <td className="px-3.5 py-2 text-[#373E48]">Gross Subtotal</td>
                <td className="px-3.5 py-2 text-right text-[#1C2738]">{money(totals.subtotal)}</td>
              </tr>
              <tr className="border-b border-[#DADEE4]">
                <td className="px-3.5 py-2 text-[#373E48]">Item Level Discounts (−)</td>
                <td className="px-3.5 py-2 text-right text-[#1C2738]">− {money(totals.discountAmount)}</td>
              </tr>
              <tr className="border-b border-[#DADEE4]">
                <td className="px-3.5 py-2 font-semibold text-[#1C2738]">Total Taxable Value</td>
                <td className="px-3.5 py-2 text-right font-semibold text-[#1C2738]">{money(totals.taxableBase)}</td>
              </tr>
              {order.includeInterStateGst ? (
                <tr className="border-b border-[#DADEE4]">
                  <td className="px-3.5 py-2 text-[#373E48]">
                    IGST{totals.gstSlabs.length > 0 ? ` (${totals.gstSlabs.map((s) => `${s.rate}%`).join(", ")})` : ""}
                  </td>
                  <td className="px-3.5 py-2 text-right text-[#1C2738]">{money(totals.taxAmount)}</td>
                </tr>
              ) : (
                <>
                  <tr className="border-b border-[#DADEE4]">
                    <td className="px-3.5 py-2 text-[#373E48]">CGST</td>
                    <td className="px-3.5 py-2 text-right text-[#1C2738]">{money(totals.cgst)}</td>
                  </tr>
                  <tr className="border-b border-[#DADEE4]">
                    <td className="px-3.5 py-2 text-[#373E48]">SGST</td>
                    <td className="px-3.5 py-2 text-right text-[#1C2738]">{money(totals.sgst)}</td>
                  </tr>
                </>
              )}
              {(order.shippingCharges ?? 0) > 0 && (
                <tr className="border-b border-[#DADEE4]">
                  <td className="px-3.5 py-2 text-[#373E48]">Shipping &amp; Handling Charges</td>
                  <td className="px-3.5 py-2 text-right text-[#1C2738]">{money(order.shippingCharges ?? 0)}</td>
                </tr>
              )}
              {totals.tdsAmount > 0 && (
                <tr className="border-b border-[#DADEE4]">
                  <td className="px-3.5 py-2 text-[#373E48]">{order.tdsType || "TDS"} ({order.tdsPercent || 0}%)</td>
                  <td className="px-3.5 py-2 text-right text-[#1C2738]">{order.tdsType === "TCS" ? "+" : "−"} {money(totals.tdsAmount)}</td>
                </tr>
              )}
              {order.adjustment !== 0 && (
                <tr className="border-b border-[#DADEE4]">
                  <td className="px-3.5 py-2 text-[#373E48]">Round Off Adjustment</td>
                  <td className="px-3.5 py-2 text-right text-[#1C2738]">{order.adjustment < 0 ? "−" : ""}{money(Math.abs(order.adjustment))}</td>
                </tr>
              )}
              <tr className="bg-[#EFF6FF]">
                <td className="px-3.5 py-2.5 font-bold text-[#1C2738]">Total Payable</td>
                <td className="px-3.5 py-2.5 text-right font-bold text-[#1C2738]">{money(totals.total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Total in Words + Authorized Person Signature */}
      <div className="flex flex-wrap items-end justify-between gap-6 pt-3 mb-6">
        <div className="max-w-lg">
          <p className="text-[11px] font-bold uppercase tracking-wide text-[#1F5FBE] mb-1">TOTAL PO VALUE IN WORDS</p>
          <p className="text-xs font-bold text-[#1C2738]">{numberToWords(totals.total)}</p>
        </div>
        <div className="text-center min-w-[160px] pt-6">
          <div className="border-t border-[#69707B] pt-1.5 text-[11px] text-[#69707B]">
            Authorized Person
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="border-t border-[#DADEE4] pt-3 text-center text-[11px] text-[#69707B]">
        This is a computer-generated Purchase Order. Please send acknowledgment upon receipt.
      </div>
    </div>
  );
}
