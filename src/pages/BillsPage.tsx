import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { usePageMeta } from "@/contexts/PageMetaContext";
import { toast } from "@/hooks/use-toast";
import { validateRequiredDocumentFields } from "@/lib/documentValidation";
import { getVendors, replaceVendorsFromSupabase, type StoredVendor } from "@/lib/vendorDataStore";
import { loadVendorByIdFromSupabase, loadVendorsFromSupabase } from "@/lib/vendorsApi";
import { getClients } from "@/lib/clientStore";
import { getAllPOs, getPOByNumber, replacePOsFromSupabase, updatePO, type StoredPO } from "@/lib/purchaseOrderStore";
import { loadPurchaseOrderByNumberFromSupabase, loadPurchaseOrdersFromSupabase } from "@/lib/purchaseOrdersApi";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import { loadConfig, getPrefix, type AddressDetails } from "@/lib/configService";
import { safeReadJson } from "@/lib/utils";
import { generateBillPdf, generateBillPdfBase64 } from "@/lib/billPdf";
import { supabase } from "@/lib/supabase";
import {
  deleteVendorBillInSupabase,
  hasAuthenticatedSupabaseSession,
  loadVendorBillsFromSupabase,
  saveVendorBillInSupabase,
  type ThreeWayMatchResult,
} from "@/lib/financeApi";
import { dispatchPlatformEmail } from "@/lib/emailDispatchApi";
import { ThreeWayMatchBadge } from "@/components/finance/ThreeWayMatchBadge";
import { useI18n } from "@/i18n/I18nProvider";
import { formatCurrency } from "@/lib/formatters";
import { DIGITAL_PRODUCT_HEADERS, getDocumentProductPresentation, isDigitalDocumentProduct } from "@/lib/productDocumentRules";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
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
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Copy,
  CreditCard,
  Download,
  Ellipsis,
  Eye,
  FileDown,
  FileText,
  Loader2,
  Mail,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";

// ── Types ─────────────────────────────────────────────────────────────────────
type BillStatus = "DRAFT" | "PENDING" | "OPEN" | "PAID";

interface BillItem {
  id: string;
  itemDetails: string;
  account: string;
  hsnSac: string;
  quantity: number;
  rate: number;
  discount: number;
  taxPercent: number;
  customerName: string;
  productType?: string;
  physicalType?: string;
  fulfillmentType?: string;
  commercialTerms?: {
    productType?: string;
    pricingModel?: string;
    leadTimePrimary?: string;
    leadTimeSecondary?: string;
  };
}

interface BillAttachment {
  name: string;
  size: number;
  type: string;
}

interface BillEntry {
  id: string;
  billNumber: string;
  orderNumber: string;
  sourcePurchaseOrderId?: string;
  referenceNumber: string;
  vendorId?: string;
  vendorName: string;
  vendorAddress: string;
  vendorBillingAddress?: string;
  vendorShippingAddress?: string;
  gstTreatment?: string;
  vendorGstin?: string;
  sourceOfSupply?: string;
  destinationOfSupply?: string;
  deliveryTarget?: "organization" | "customer";
  deliveryCustomerId?: string;
  deliveryAddress?: string;
  deliveryGstin?: string;
  deliveryLegalName?: string;
  taxMode?: "exclusive" | "inclusive";
  discountLevel?: "transaction" | "line";
  billDate: string;
  dueDate: string;
  paymentTerms: string;
  reverseCharge: boolean;
  status: BillStatus;
  notes: string;
  attachmentType: string;
  attachedFiles?: BillAttachment[];
  paymentMade: number;
  items: BillItem[];
  tdsType: "TDS" | "TCS";
  tdsPercent?: number;
  adjustment: number;
  threeWayMatch?: ThreeWayMatchResult | null;
  serverGrandTotal?: number;
}

interface BillForm {
  vendorName: string;
  vendorAddress: string;
  vendorBillingAddress: string;
  vendorShippingAddress: string;
  gstTreatment: string;
  vendorGstin: string;
  sourceOfSupply: string;
  destinationOfSupply: string;
  deliveryTarget: "organization" | "customer";
  deliveryCustomerId: string;
  deliveryAddress: string;
  deliveryGstin: string;
  deliveryLegalName: string;
  taxMode: "exclusive" | "inclusive";
  discountLevel: "transaction" | "line";
  billNumber: string;
  orderNumber: string;
  sourcePurchaseOrderId?: string;
  referenceNumber: string;
  billDate: string;
  dueDate: string;
  paymentTerms: string;
  reverseCharge: boolean;
  notes: string;
  attachmentType: string;
  attachedFiles: BillAttachment[];
  items: BillItem[];
  tdsType: "TDS" | "TCS";
  tdsPercent: number;
  adjustment: number;
  threeWayMatch?: ThreeWayMatchResult | null;
  serverGrandTotal?: number;
}

// ── Constants ─────────────────────────────────────────────────────────────────
const BILLS_STORAGE_KEY = "nido_purchase_bills_v1";

const STATUS_STYLE: Record<BillStatus, string> = {
  DRAFT: "bg-gray-100 text-gray-600 border-gray-200",
  PENDING: "bg-amber-100 text-amber-800 border-amber-200",
  OPEN: "bg-blue-100 text-blue-700 border-blue-200",
  PAID: "bg-emerald-100 text-emerald-700 border-emerald-200",
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const toNumber = (v: unknown, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const normalizeLookup = (v: unknown) => String(v || "").trim().toLowerCase();

const INDIAN_SUPPLY_STATES: Array<{ code: string; gstCode: string; name: string; label: string }> = [
  { code: "KA", gstCode: "29", name: "Karnataka", label: "[KA] - Karnataka" },
  { code: "MH", gstCode: "27", name: "Maharashtra", label: "[MH] - Maharashtra" },
  { code: "DL", gstCode: "07", name: "Delhi", label: "[DL] - Delhi" },
  { code: "TN", gstCode: "33", name: "Tamil Nadu", label: "[TN] - Tamil Nadu" },
  { code: "TS", gstCode: "36", name: "Telangana", label: "[TS] - Telangana" },
  { code: "AP", gstCode: "37", name: "Andhra Pradesh", label: "[AP] - Andhra Pradesh" },
  { code: "GJ", gstCode: "24", name: "Gujarat", label: "[GJ] - Gujarat" },
  { code: "KL", gstCode: "32", name: "Kerala", label: "[KL] - Kerala" },
  { code: "WB", gstCode: "19", name: "West Bengal", label: "[WB] - West Bengal" },
  { code: "UP", gstCode: "09", name: "Uttar Pradesh", label: "[UP] - Uttar Pradesh" },
  { code: "RJ", gstCode: "08", name: "Rajasthan", label: "[RJ] - Rajasthan" },
  { code: "HR", gstCode: "06", name: "Haryana", label: "[HR] - Haryana" },
  { code: "PB", gstCode: "03", name: "Punjab", label: "[PB] - Punjab" },
  { code: "MP", gstCode: "23", name: "Madhya Pradesh", label: "[MP] - Madhya Pradesh" },
  { code: "OR", gstCode: "21", name: "Odisha", label: "[OR] - Odisha" },
];

const BILL_ACCOUNTS = [
  "Cost of Goods Sold",
  "Purchases",
  "Materials",
  "Subcontractor",
  "Office Supplies",
  "IT & Software",
  "Freight & Shipping",
];

const resolveSupplyState = (stateOrGst?: string | null, fallback = "[KA] - Karnataka"): string => {
  const raw = String(stateOrGst || "").trim();
  if (!raw) return fallback;
  const gstPrefix = raw.slice(0, 2);
  const byGst = INDIAN_SUPPLY_STATES.find((s) => s.gstCode === gstPrefix);
  if (byGst) return byGst.label;
  const lower = raw.toLowerCase();
  const byName = INDIAN_SUPPLY_STATES.find(
    (s) => s.label.toLowerCase() === lower || s.name.toLowerCase() === lower || s.code.toLowerCase() === lower,
  );
  return byName ? byName.label : fallback;
};

const formatAddressBlock = (details?: Partial<AddressDetails> | null, fallbackText?: string): string => {
  if (details) {
    const cityStateZip = [details.city, details.state, details.pincode].filter(Boolean).join(", ");
    const lines = [details.street1, details.street2, cityStateZip, details.country].filter(Boolean);
    if (lines.length > 0) return lines.join("\n");
  }
  return String(fallbackText || "").trim();
};

const formatVendorBillingAddress = (vendor?: Partial<StoredVendor> | null): string => {
  if (!vendor) return "";
  const line1 = vendor.billingAddressLine1 || vendor.addressLine1 || "";
  const line2 = vendor.billingAddressLine2 || vendor.addressLine2 || "";
  const cityStateZip = [
    vendor.billingCity || vendor.city || "",
    vendor.billingState || vendor.state || "",
    vendor.billingZip || vendor.zipCode || "",
  ]
    .filter(Boolean)
    .join(", ");
  const country = vendor.billingCountry || vendor.country || "";
  const formatted = [line1, line2, cityStateZip, country].filter(Boolean).join("\n");
  return formatted || formatVendorAddress(vendor);
};

const formatVendorShippingAddress = (vendor?: Partial<StoredVendor> | null): string => {
  if (!vendor) return "";
  const line1 = vendor.shippingAddressLine1 || "";
  const line2 = vendor.shippingAddressLine2 || "";
  const cityStateZip = [
    vendor.shippingCity || "",
    vendor.shippingState || "",
    vendor.shippingZip || "",
  ]
    .filter(Boolean)
    .join(", ");
  const country = vendor.shippingCountry || "";
  const formatted = [line1, line2, cityStateZip, country].filter(Boolean).join("\n");
  return formatted || formatVendorBillingAddress(vendor);
};

const getDefaultOrgDeliveryInfo = () => {
  try {
    const cfg = loadConfig();
    const org = cfg.organization;
    const addr = formatAddressBlock(
      org.shippingAddressDetails,
      formatAddressBlock(org.billingAddressDetails, org.registeredAddress || org.billingAddress),
    );
    const phoneLine = org.phone ? `\n${org.phone}` : "";
    return {
      deliveryAddress: `${org.displayName || org.companyName || "Nido Technologies"}${addr ? `\n${addr}` : ""}${phoneLine}`,
      deliveryGstin: org.gstNumber || "",
      deliveryLegalName: org.companyName || org.displayName || "Nido Technologies",
      destinationOfSupply: resolveSupplyState(
        org.shippingAddressDetails?.state || org.billingAddressDetails?.state || org.gstNumber,
        "[KA] - Karnataka",
      ),
    };
  } catch {
    return {
      deliveryAddress: "Nido Technologies",
      deliveryGstin: "",
      deliveryLegalName: "Nido Technologies",
      destinationOfSupply: "[KA] - Karnataka",
    };
  }
};

const formatVendorAddress = (vendor?: Partial<StoredVendor> | null): string => {
  if (!vendor) return "";
  if (vendor.address && vendor.address.trim()) return vendor.address.trim();
  const line1 = vendor.billingAddressLine1 || vendor.addressLine1 || "";
  const line2 = vendor.billingAddressLine2 || vendor.addressLine2 || "";
  const cityStateZip = [
    vendor.billingCity || vendor.city || "",
    vendor.billingState || vendor.state || "",
    vendor.billingZip || vendor.zipCode || "",
  ]
    .filter(Boolean)
    .join(", ");
  const country = vendor.billingCountry || vendor.country || "";
  return [line1, line2, cityStateZip, country].filter(Boolean).join("\n");
};

const money = (v: number) => formatCurrency(v);

const todayIso = () => new Date().toISOString().slice(0, 10);

/** Convert any date string to dd/mm/yyyy for storage. Accepts ISO (yyyy-mm-dd)
 *  or already-Indian (dd/mm/yyyy) or empty/undefined. */
const toIndianDate = (v: unknown): string => {
  const s = String(v ?? "").trim();
  if (!s) return "";
  // already dd/mm/yyyy
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  // ISO yyyy-mm-dd
  const [y, m, d] = s.split("-");
  if (y && m && d && y.length === 4) return `${d}/${m}/${y}`;
  return s; // return as-is rather than lose data
};

/** Convert any stored date to ISO yyyy-mm-dd for <input type="date">.
 *  Handles dd/mm/yyyy, ISO, and empty/undefined. */
const toIsoDate = (v: string | undefined): string => {
  if (!v) return "";
  // already ISO
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  // dd/mm/yyyy
  const [dd, mm, yyyy] = v.split("/");
  if (dd && mm && yyyy && yyyy.length === 4)
    return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  return "";
};

// Keep aliases used internally
const isoToIndian = toIndianDate;
const indianToIso = toIsoDate;

const getBillTotals = (
  entry: Pick<BillEntry, "items" | "adjustment" | "tdsType" | "tdsPercent" | "taxMode">,
) => {
  const isInclusive = entry.taxMode === "inclusive";
  const totalQuantity = entry.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  let grossSubtotal = 0;
  let totalDiscount = 0;
  const slabMap: Record<number, { taxable: number; cgst: number; sgst: number }> = {};

  entry.items.forEach((item) => {
    const rawBase = item.quantity * item.rate;
    const rawDisc = (rawBase * item.discount) / 100;
    const afterDisc = rawBase - rawDisc;
    const rate = item.taxPercent || 0;
    const divisor = isInclusive && rate > 0 ? 1 + rate / 100 : 1;
    const itemGross = rawBase / divisor;
    const itemDisc = rawDisc / divisor;
    const taxable = afterDisc / divisor;
    grossSubtotal += itemGross;
    totalDiscount += itemDisc;
    if (!slabMap[rate]) slabMap[rate] = { taxable: 0, cgst: 0, sgst: 0 };
    slabMap[rate].taxable += taxable;
    slabMap[rate].cgst += (taxable * (rate / 2)) / 100;
    slabMap[rate].sgst += (taxable * (rate / 2)) / 100;
  });

  const totalTaxableValue = grossSubtotal - totalDiscount;
  const gstSlabs = Object.entries(slabMap)
    .filter(([, v]) => v.taxable > 0)
    .map(([rate, v]) => ({ rate: Number(rate), ...v }))
    .sort((a, b) => a.rate - b.rate);

  const totalGst = gstSlabs.reduce((s, sl) => s + sl.cgst + sl.sgst, 0);
  const tdsPercent = Number(entry.tdsPercent) || 0;
  const tdsSignedAmount =
    tdsPercent > 0
      ? ((totalTaxableValue * tdsPercent) / 100) * (entry.tdsType === "TCS" ? 1 : -1)
      : 0;
  const total = totalTaxableValue + totalGst + tdsSignedAmount + entry.adjustment;

  return {
    totalQuantity,
    grossSubtotal,
    totalDiscount,
    subtotal: totalTaxableValue,
    tax: totalGst,
    cgst: totalGst / 2,
    sgst: totalGst / 2,
    gstSlabs,
    tdsAmount: Math.abs(tdsSignedAmount),
    tdsSignedAmount,
    total,
  };
};

const getBillPrefix = () => {
  const configured = getPrefix("bill");
  // BL- was the legacy built-in default; new bills use the requested
  // human-readable Bill- prefix while still respecting custom settings.
  return configured === "BL-" || configured === "BILL-" || !configured ? "Bill-" : configured;
};

const nextBillNumber = (entries: BillEntry[]) => {
  const prefix = getBillPrefix();
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escapedPrefix}(\\d+)$`, "i");
  const max = entries.reduce((current, entry) => {
    const match = entry.billNumber.trim().match(pattern);
    const parsed = match ? Number(match[1]) : 0;
    return Number.isFinite(parsed) ? Math.max(current, parsed) : current;
  }, 0);
  return `${prefix}${String(max + 1).padStart(5, "0")}`;
};

const newItem = (id: string): BillItem => ({
  id,
  itemDetails: "",
  account: "",
  hsnSac: "",
  quantity: 1,
  rate: 0,
  discount: 0,
  taxPercent: 9,
  customerName: "",
});

const DEFAULT_BILLS: BillEntry[] = [
  {
    id: "bill-104",
    billNumber: "104",
    orderNumber: "PO-00001",
    sourcePurchaseOrderId: "po-1",
    referenceNumber: "",
    vendorName: "Global Supply Co",
    vendorAddress: "456 Supply Ave, Houston, TX",
    billDate: "06/03/2021",
    dueDate: "06/03/2021",
    paymentTerms: "Due on Receipt",
    reverseCharge: false,
    status: "PAID",
    notes: "Ring completed for March - 2021",
    attachmentType: "Upload File",
    paymentMade: 4543,
    tdsType: "TDS",
    adjustment: 0,
    items: [
      { id: "bill-item-1", itemDetails: "Job Work 1\nFor Job Work for Admin", account: "Subcontractor", quantity: 1, rate: 3800, discount: 0, taxPercent: 9, customerName: "" },
    ],
  },
  {
    id: "bill-11",
    billNumber: "11",
    orderNumber: "PO-00005",
    sourcePurchaseOrderId: "po-5",
    referenceNumber: "",
    vendorName: "SecureTech Ltd",
    vendorAddress: "789 Security Blvd, New York, NY",
    billDate: "26/06/2021",
    dueDate: "26/06/2021",
    paymentTerms: "Net 15",
    reverseCharge: false,
    status: "PAID",
    notes: "Closed payment",
    attachmentType: "Upload File",
    paymentMade: 18880,
    tdsType: "TDS",
    adjustment: 0,
    items: [
      { id: "bill-item-2", itemDetails: "Power Unit", account: "Materials", quantity: 2, rate: 8000, discount: 0, taxPercent: 18, customerName: "" },
    ],
  },
];

/** Normalize a raw stored/legacy record into a fully-typed BillEntry.
 *  Any missing or wrong-typed field gets a safe default so downstream code
 *  can assume all fields are present and correctly typed. */
const normalizeBill = (raw: Record<string, unknown>): BillEntry => {
  const VALID_STATUSES: BillStatus[] = ["DRAFT", "PENDING", "OPEN", "PAID"];
  const rawStatus = String(raw.status ?? "OPEN").toUpperCase();
  const status: BillStatus =
    rawStatus.includes("PENDING")
      ? "PENDING"
      : VALID_STATUSES.includes(rawStatus as BillStatus)
        ? (rawStatus as BillStatus)
        : "OPEN";

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: BillItem[] = rawItems.map((it: unknown, idx: number): BillItem => {
    const item = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    return {
      id: String(item.id ?? `item-${Date.now()}-${idx}`),
      itemDetails: String(item.itemDetails ?? item.description ?? item.itemName ?? ""),
      account: String(item.account ?? ""),
      hsnSac: String(item.hsnSac ?? item.hsn_sac ?? ""),
      quantity: toNumber(item.quantity, 1),
      rate: toNumber(item.rate, 0),
      discount: toNumber(item.discount, 0),
      taxPercent: toNumber(item.taxPercent, 9),
      customerName: String(item.customerName ?? ""),
    };
  });

  return {
    id: String(raw.id ?? `bill-${Date.now()}`),
    billNumber: String(raw.billNumber ?? raw.bill_number ?? ""),
    orderNumber: String(raw.orderNumber ?? raw.order_number ?? ""),
    sourcePurchaseOrderId: raw.sourcePurchaseOrderId != null ? String(raw.sourcePurchaseOrderId) : undefined,
    referenceNumber: String(raw.referenceNumber ?? raw.reference_number ?? ""),
    vendorId: raw.vendorId != null ? String(raw.vendorId) : undefined,
    vendorName: String(raw.vendorName ?? raw.vendor_name ?? ""),
    vendorAddress: String(raw.vendorAddress ?? raw.vendor_address ?? ""),
    vendorBillingAddress: raw.vendorBillingAddress != null ? String(raw.vendorBillingAddress) : undefined,
    vendorShippingAddress: raw.vendorShippingAddress != null ? String(raw.vendorShippingAddress) : undefined,
    gstTreatment: raw.gstTreatment != null ? String(raw.gstTreatment) : undefined,
    vendorGstin: raw.vendorGstin != null ? String(raw.vendorGstin) : undefined,
    sourceOfSupply: raw.sourceOfSupply != null ? String(raw.sourceOfSupply) : undefined,
    destinationOfSupply: raw.destinationOfSupply != null ? String(raw.destinationOfSupply) : undefined,
    deliveryTarget: raw.deliveryTarget === "customer" ? "customer" : "organization",
    deliveryCustomerId: raw.deliveryCustomerId != null ? String(raw.deliveryCustomerId) : undefined,
    deliveryAddress: raw.deliveryAddress != null ? String(raw.deliveryAddress) : undefined,
    deliveryGstin: raw.deliveryGstin != null ? String(raw.deliveryGstin) : undefined,
    deliveryLegalName: raw.deliveryLegalName != null ? String(raw.deliveryLegalName) : undefined,
    taxMode: raw.taxMode === "inclusive" ? "inclusive" : "exclusive",
    discountLevel: raw.discountLevel === "line" ? "line" : "transaction",
    billDate: toIndianDate(String(raw.billDate ?? raw.bill_date ?? raw.date ?? "")),
    dueDate: toIndianDate(String(raw.dueDate ?? raw.due_date ?? "")),
    paymentTerms: String(raw.paymentTerms ?? raw.payment_terms ?? "Due on Receipt"),
    reverseCharge: Boolean(raw.reverseCharge ?? raw.reverse_charge ?? false),
    status,
    notes: String(raw.notes ?? ""),
    attachmentType: String(raw.attachmentType ?? raw.attachment_type ?? "Upload File"),
    attachedFiles: Array.isArray(raw.attachedFiles) ? (raw.attachedFiles as BillAttachment[]) : [],
    paymentMade: toNumber(raw.paymentMade ?? raw.payment_made, 0),
    items: items.length ? items : [newItem(`item-${Date.now()}`)],
    tdsType: raw.tdsType === "TCS" ? "TCS" : "TDS",
    tdsPercent: toNumber(raw.tdsPercent, 0),
    adjustment: toNumber(raw.adjustment, 0),
    threeWayMatch:
      raw.threeWayMatch && typeof raw.threeWayMatch === "object"
        ? (raw.threeWayMatch as ThreeWayMatchResult)
        : null,
  };
};

const readBills = (): BillEntry[] => {
  const parsed = safeReadJson<unknown>(BILLS_STORAGE_KEY, []);
  if (!Array.isArray(parsed)) return [];
  const normalized = parsed
    .filter((entry) => !!entry && typeof entry === "object")
    .map((entry) => normalizeBill(entry as Record<string, unknown>))
    .filter((entry) => entry.id && entry.billNumber !== undefined);
  return normalized;
};

const blankForm = (): BillForm => {
  const orgDelivery = getDefaultOrgDeliveryInfo();
  return {
    vendorName: "",
    vendorAddress: "",
    vendorBillingAddress: "",
    vendorShippingAddress: "",
    gstTreatment: "Registered Business - Regular",
    vendorGstin: "",
    sourceOfSupply: "[KA] - Karnataka",
    destinationOfSupply: orgDelivery.destinationOfSupply,
    deliveryTarget: "organization",
    deliveryCustomerId: "",
    deliveryAddress: orgDelivery.deliveryAddress,
    deliveryGstin: orgDelivery.deliveryGstin,
    deliveryLegalName: orgDelivery.deliveryLegalName,
    taxMode: "exclusive",
    discountLevel: "transaction",
    billNumber: "",
    orderNumber: "",
    referenceNumber: "",
    billDate: todayIso(),
    dueDate: todayIso(),
    paymentTerms: "Due on Receipt",
    reverseCharge: false,
    notes: "",
    attachmentType: "Upload File",
    attachedFiles: [],
    tdsType: "TDS",
    tdsPercent: 0,
    adjustment: 0,
    items: [newItem(`tmp-${Date.now()}`)],
  };
};

// ── Style tokens (matches PurchaseOrdersPage) ─────────────────────────────────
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

// ── Inline PDF view (matches PurchaseOrderPdfView style) ──────────────────────
function BillPdfView({
  bill,
  onMatchUpdated,
}: {
  bill: BillEntry;
  onMatchUpdated?: (billId: string, result: ThreeWayMatchResult) => void;
}) {
  const totals = getBillTotals(bill);
  const totalAmount = totals.total > 0 ? totals.total : (bill.serverGrandTotal || 0);
  const balanceDue = Math.max(totalAmount - bill.paymentMade, 0);
  const hasDigitalItems = bill.items.some(isDigitalDocumentProduct);
  const hasPhysicalItems = bill.items.some((item) => !isDigitalDocumentProduct(item));

  return (
    <div className="mx-auto max-w-[900px] border border-gray-200 bg-white rounded-xl p-8 shadow-sm text-gray-900">
      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div className="flex items-center gap-4">
          <div className="h-16 w-16 rounded-xl bg-blue-600 flex items-center justify-center text-white text-2xl font-bold">N</div>
          <div>
            <p className="text-xs uppercase text-gray-400 tracking-wider">{bill.status}</p>
            <div className="flex flex-wrap items-center gap-2 mt-0.5">
              <p className="text-sm font-semibold text-blue-700">Bill #{bill.billNumber}</p>
              <ThreeWayMatchBadge
                billId={bill.id}
                billNumber={bill.billNumber}
                initialMatch={bill.threeWayMatch ?? null}
                hasPoLink={Boolean(bill.sourcePurchaseOrderId || bill.orderNumber)}
                onMatchUpdated={(result) => onMatchUpdated?.(bill.id, result)}
              />
            </div>
          </div>
        </div>
        <div className="text-right">
          <p className="text-3xl font-serif tracking-widest text-gray-800">BILL</p>
          <div className="mt-2 bg-blue-50 rounded-lg px-4 py-2">
            <p className="text-xs text-gray-500">Balance Due</p>
            <p className="text-lg font-bold text-gray-900">{money(balanceDue)}</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-6 mb-6">
        <div>
          <p className="text-xs text-gray-400 uppercase tracking-wide mb-1">Bill From</p>
          <p className="text-sm font-semibold text-blue-700">{bill.vendorName}</p>
          <p className="text-xs text-gray-600 whitespace-pre-line mt-1">{bill.vendorAddress}</p>
        </div>
        <div className="space-y-1">
          {([
            ["Bill #", bill.billNumber],
            ["Bill Date", bill.billDate],
            ["Due Date", bill.dueDate],
            ["Payment Terms", bill.paymentTerms],
            ...(bill.orderNumber ? [["Order #", bill.orderNumber]] : []),
          ] as [string, string][]).map(([l, v]) => (
            <div key={l} className="flex text-sm border-b border-gray-50">
              <span className="w-36 bg-gray-50 px-3 py-1.5 text-gray-500 text-xs font-medium">{l}</span>
              <span className="px-3 py-1.5 text-gray-800 text-xs">{v}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Items table */}
      <table className="w-full text-sm mb-4">
        <thead>
          <tr className="bg-gray-50 border border-gray-200">
            <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">#</th>
            <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Item & Description</th>
            <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Account</th>
            {hasPhysicalItems && <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Qty</th>}
            {hasPhysicalItems && <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Rate</th>}
            {hasDigitalItems && <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">{DIGITAL_PRODUCT_HEADERS.provisioning}</th>}
            <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Amount</th>
          </tr>
        </thead>
        <tbody>
          {bill.items.map((item, i) => {
            const digital = isDigitalDocumentProduct(item);
            const base = item.quantity * item.rate;
            const discountAmount = (base * item.discount) / 100;
            const taxable = base - discountAmount;
            return (
              <tr key={item.id} className="border-b border-gray-100">
                <td className="px-3 py-2.5 text-gray-500">{i + 1}</td>
                <td className="px-3 py-2.5 whitespace-pre-wrap"><p className="font-medium">{item.itemDetails || "—"}</p></td>
                <td className="px-3 py-2.5 text-gray-500">{item.account || "—"}</td>
                {hasPhysicalItems && <td className="px-3 py-2.5 text-right">{digital ? "—" : item.quantity.toFixed(2)}</td>}
                {hasPhysicalItems && <td className="px-3 py-2.5 text-right">{digital ? "—" : item.rate.toFixed(2)}</td>}
                {hasDigitalItems && <td className="px-3 py-2.5 text-right">{digital ? getDocumentProductPresentation(item, { quantity: item.quantity }).provisioningTime : "—"}</td>}
                <td className="px-3 py-2.5 text-right font-medium">{taxable.toFixed(2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Totals */}
      <div className="flex justify-end mb-6">
        <div className="w-72 space-y-1.5 text-sm">
          <div className="flex justify-between text-gray-600"><span>Sub Total</span><span>{money(totals.subtotal)}</span></div>
          {totals.gstSlabs.length > 0 ? (
            totals.gstSlabs.map((slab) => (
              <div key={`pdf-slab-${slab.rate}`} className="space-y-1.5">
                <div className="flex justify-between text-gray-600">
                  <span>CGST ({slab.rate / 2}%)</span>
                  <span>{money(slab.cgst)}</span>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>SGST ({slab.rate / 2}%)</span>
                  <span>{money(slab.sgst)}</span>
                </div>
              </div>
            ))
          ) : (
            <>
              <div className="flex justify-between text-gray-600"><span>CGST</span><span>{money(totals.cgst)}</span></div>
              <div className="flex justify-between text-gray-600"><span>SGST</span><span>{money(totals.sgst)}</span></div>
            </>
          )}
          {totals.tdsAmount > 0 && (
            <div className="flex justify-between text-gray-600">
              <span>{bill.tdsType} ({bill.tdsPercent || 0}%)</span>
              <span>{bill.tdsType === "TDS" ? "−" : "+"}{money(totals.tdsAmount)}</span>
            </div>
          )}
          {bill.adjustment !== 0 && <div className="flex justify-between text-gray-600"><span>Adjustment</span><span>{money(bill.adjustment)}</span></div>}
          <div className="flex justify-between font-medium text-gray-800 pt-1 border-t border-gray-100"><span>Total</span><span>{money(totalAmount)}</span></div>
          <div className="flex justify-between text-red-600"><span>Payment Made (-)</span><span>{money(bill.paymentMade)}</span></div>
          <div className="flex justify-between pt-2 border-t border-gray-200 font-bold text-gray-900 text-base"><span>Balance Due</span><span>{money(balanceDue)}</span></div>
        </div>
      </div>

      {bill.notes && (
        <div className="mb-6">
          <p className="text-xs text-gray-400 uppercase tracking-wide mb-1">Notes</p>
          <p className="text-sm text-gray-600 whitespace-pre-line">{bill.notes}</p>
        </div>
      )}

      <div className="mt-8 text-sm text-gray-500 border-t border-gray-100 pt-4">
        <p>Authorized Signature ___________________________</p>
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function BillsPage() {
  const { currencySymbol } = useI18n();
  const { setMeta } = usePageMeta();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id?: string }>();
  const [vendors, setVendors] = useState<StoredVendor[]>(() => getVendors().filter((v) => !v.archived));
  const [purchaseOrders, setPurchaseOrders] = useState<StoredPO[]>(() => getAllPOs());
  const clients = useMemo(() => getClients() ?? [], []);

  const [bills, setBills] = useState<BillEntry[]>(readBills);
  const [form, setForm] = useState<BillForm>(blankForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showPdfView, setShowPdfView] = useState(true);
  const [activeTab, setActiveTab] = useState<"overview" | "items" | "journal">("overview");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | BillStatus>("all");
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingBills, setLoadingBills] = useState(false);
  const [billsLoadError, setBillsLoadError] = useState<string | null>(null);

  const loadBills = useCallback(async () => {
    try {
      if (!(await hasAuthenticatedSupabaseSession())) return;
      setLoadingBills(true);
      setBillsLoadError(null);
      const rows = await loadVendorBillsFromSupabase();
      const mapped: BillEntry[] = rows.map((row) => {
        const rawStatus = String(row.status || "").toUpperCase();
        const status: BillStatus =
          rawStatus === "PAID"
            ? "PAID"
            : rawStatus === "DRAFT"
              ? "DRAFT"
              : rawStatus.includes("PENDING")
                ? "PENDING"
                : "OPEN";
        const rawMeta =
          row.metadata && typeof row.metadata === "object"
            ? (row.metadata as Record<string, unknown>)
            : {};
        const storedMatch =
          rawMeta.three_way_match && typeof rawMeta.three_way_match === "object"
            ? (rawMeta.three_way_match as ThreeWayMatchResult)
            : null;
        const dbItems = Array.isArray(row.vendor_bill_items) ? row.vendor_bill_items : [];
        return {
          id: row.id,
          billNumber: String(row.bill_number || ""),
          orderNumber: row.po_number || "",
          sourcePurchaseOrderId: row.purchase_order_id || row.po_number || undefined,
          referenceNumber: row.vendor_invoice_number || row.internal_reference || "",
          vendorId: row.vendor_id || undefined,
          vendorName: String(row.vendor_name || "Vendor"),
          vendorAddress: String(rawMeta.vendor_address || ""),
          vendorBillingAddress: rawMeta.vendor_billing_address ? String(rawMeta.vendor_billing_address) : undefined,
          vendorShippingAddress: rawMeta.vendor_shipping_address ? String(rawMeta.vendor_shipping_address) : undefined,
          gstTreatment: rawMeta.gst_treatment ? String(rawMeta.gst_treatment) : undefined,
          vendorGstin: rawMeta.vendor_gstin ? String(rawMeta.vendor_gstin) : undefined,
          sourceOfSupply: rawMeta.source_of_supply ? String(rawMeta.source_of_supply) : undefined,
          destinationOfSupply: rawMeta.destination_of_supply ? String(rawMeta.destination_of_supply) : undefined,
          deliveryTarget: rawMeta.delivery_target === "customer" ? "customer" : "organization",
          deliveryCustomerId: rawMeta.delivery_customer_id ? String(rawMeta.delivery_customer_id) : undefined,
          deliveryAddress: rawMeta.delivery_address ? String(rawMeta.delivery_address) : undefined,
          deliveryGstin: rawMeta.delivery_gstin ? String(rawMeta.delivery_gstin) : undefined,
          deliveryLegalName: rawMeta.delivery_legal_name ? String(rawMeta.delivery_legal_name) : undefined,
          taxMode: rawMeta.tax_mode === "inclusive" ? "inclusive" : "exclusive",
          discountLevel: rawMeta.discount_level === "line" ? "line" : "transaction",
          billDate: toIndianDate(row.bill_date),
          dueDate: toIndianDate(row.due_date || row.bill_date),
          paymentTerms: row.payment_terms || "Due on Receipt",
          reverseCharge: Boolean(rawMeta.reverse_charge),
          status,
          notes: row.notes || "",
          attachmentType: "Upload File",
          attachedFiles: Array.isArray(row.attachments) ? (row.attachments as BillAttachment[]) : [],
          paymentMade: Number(row.amount_paid) || 0,
          items: dbItems.length
            ? dbItems.map((it, idx) => {
              const qty = Number(it.quantity) || 0;
              const unitPrice = Number(it.unit_price) || 0;
              const base = qty * unitPrice;
              const discAmt = Number(it.discount) || 0;
              const discPct = base > 0 && discAmt > 0 ? Math.round((discAmt / base) * 10000) / 100 : 0;
              const itemMeta = (it as { metadata?: Record<string, unknown> }).metadata || {};
              return {
                id: String(it.id ?? `${row.id}-item-${idx}`),
                itemDetails: String(it.description ?? ""),
                account: String(itemMeta.account ?? ""),
                hsnSac: String(it.hsn_sac ?? ""),
                quantity: qty,
                rate: unitPrice,
                discount: discPct,
                taxPercent: Number(it.gst_rate) || 0,
                customerName: String(itemMeta.customerName ?? ""),
              };
            })
            : [newItem(`item-${row.id}`)],
          tdsType: rawMeta.tds_type === "TCS" ? "TCS" : "TDS",
          tdsPercent: Number(rawMeta.tds_percent) || 0,
          adjustment: Number(rawMeta.adjustment) || 0,
          threeWayMatch: storedMatch,
          serverGrandTotal: Number(row.grand_total) || 0,
        };
      });
      setBills((current) => {
        if (!mapped.length) {
          const seedIds = new Set(DEFAULT_BILLS.map((d) => d.id));
          return current.filter((c) => !seedIds.has(c.id));
        }
        const byBillNo = new Map(mapped.map((m) => [m.billNumber, m]));
        const localOnly = current.filter((c) => !byBillNo.has(c.billNumber));
        return [...mapped, ...localOnly];
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not load vendor bills from Supabase.";
      setBillsLoadError(message);
      toast({
        variant: "destructive",
        title: "Failed to load bills",
        description: message,
      });
    } finally {
      setLoadingBills(false);
    }
  }, []);

  useEffect(() => {
    void loadBills();
  }, [loadBills]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!(await hasAuthenticatedSupabaseSession())) return;
        const [remoteVendors, remotePOs] = await Promise.all([
          loadVendorsFromSupabase().catch(() => null),
          loadPurchaseOrdersFromSupabase().catch(() => null),
        ]);
        if (!active) return;
        if (Array.isArray(remoteVendors)) {
          replaceVendorsFromSupabase(remoteVendors);
          setVendors(remoteVendors.filter((v) => !v.archived));
        }
        if (Array.isArray(remotePOs)) {
          replacePOsFromSupabase(remotePOs);
          setPurchaseOrders(remotePOs);
        }
      } catch {
        // Fallback to in-memory stores
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleMatchUpdated = (billId: string, result: ThreeWayMatchResult) => {
    setBills((current) => {
      const next = current.map((b) =>
        b.id === billId ? { ...b, threeWayMatch: result } : b,
      );
      try {
        localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const createMode = location.pathname.endsWith("/create");
  const editMode = location.pathname.endsWith("/edit") && !!params.id;
  const isFormMode = createMode || editMode;
  const detailId = !isFormMode ? params.id : null;

  const selectedBill = useMemo(
    () => (params.id ? bills.find((b) => b.id === params.id) || null : null),
    [bills, params.id],
  );

  useEffect(() => {
    if (!selectedBill) return;
    const hasPopulatedItems = selectedBill.items.some(
      (it) => String(it.itemDetails || "").trim().length > 0 || Number(it.rate) > 0,
    );
    const matchedVendor = vendors.find(
      (v) =>
        (selectedBill.vendorId && v.id === selectedBill.vendorId) ||
        normalizeLookup(v.name) === normalizeLookup(selectedBill.vendorName),
    );
    const resolvedAddress = selectedBill.vendorAddress || formatVendorAddress(matchedVendor);
    const resolvedGstin = selectedBill.vendorGstin || String(matchedVendor?.taxId || matchedVendor?.gstin || "").trim();

    if ((!selectedBill.vendorAddress && resolvedAddress) || (!selectedBill.vendorGstin && resolvedGstin)) {
      setBills((prev) =>
        prev.map((b) =>
          b.id === selectedBill.id
            ? {
              ...b,
              vendorAddress: b.vendorAddress || resolvedAddress,
              vendorGstin: b.vendorGstin || resolvedGstin || undefined,
            }
            : b,
        ),
      );
    }

    if (hasPopulatedItems || !selectedBill.orderNumber) return;
    let active = true;
    void loadPurchaseOrderByNumberFromSupabase(selectedBill.orderNumber)
      .then((po) => {
        if (!active || !po || !Array.isArray(po.items) || po.items.length === 0) return;
        const nonCancelled = po.items.filter(
          (line) => String(line.status || "").trim().toLowerCase() !== "cancelled",
        );
        const sourceLines = nonCancelled.length > 0 ? nonCancelled : po.items;
        const hydratedItems: BillItem[] = sourceLines.map((line, idx) => ({
          ...newItem(`hydrated-${selectedBill.id}-${idx}`),
          itemDetails: line.item || "",
          account: line.category || "",
          hsnSac: line.hsnCode || "",
          quantity: Number(line.qty) || 1,
          rate: Number(line.unitPrice) || 0,
          discount: 0,
          taxPercent: Number(line.gstPct ?? ((po.sgstPct || 0) + (po.cgstPct || 18))),
          productType: line.productType,
          commercialTerms: line.commercialTerms,
        }));
        setBills((prev) =>
          prev.map((b) =>
            b.id === selectedBill.id
              ? {
                ...b,
                vendorAddress: b.vendorAddress || po.vendorAddress || resolvedAddress,
                items: hydratedItems,
              }
              : b,
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedBill?.id, selectedBill?.orderNumber, vendors]);
  const selectedVendor = useMemo(
    () => vendors.find((vendor) => vendor.name === form.vendorName),
    [vendors, form.vendorName],
  );
  const vendorPurchaseOrders = useMemo(() => {
    const vendorName = normalizeLookup(form.vendorName);
    const vendorId = selectedVendor?.id;
    if (!vendorName && !vendorId) return [];
    const sourcePOs = purchaseOrders.length > 0 ? purchaseOrders : getAllPOs();
    return sourcePOs.filter((po) => {
      const matchesVendor =
        (vendorId && po.vendorId === vendorId) ||
        (vendorName && normalizeLookup(po.vendorName) === vendorName);
      if (!matchesVendor) return false;
      const poStatus = String(po.status || "").trim().toLowerCase();
      return poStatus !== "draft" && poStatus !== "cancelled";
    });
  }, [form.vendorName, selectedVendor?.id, purchaseOrders]);

  useEffect(() => {
    setMeta({ title: selectedBill?.billNumber || "Bills" });
    return () => setMeta({});
  }, [selectedBill]);

  useEffect(() => {
    if (createMode) {
      setEditingId(null);
      const baseForm = { ...blankForm(), billNumber: nextBillNumber(bills) };
      const fromPo = (location.state as { fromPo?: any } | null)?.fromPo;
      if (!fromPo) {
        setForm(baseForm);
        return;
      }
      const matchedVendor = vendors.find(
        (v) =>
          (fromPo.vendorId && v.id === fromPo.vendorId) ||
          (fromPo.vendorName && v.name.trim().toLowerCase() === String(fromPo.vendorName).trim().toLowerCase()),
      );
      const rawItems = Array.isArray(fromPo.items) ? fromPo.items : [];
      const mappedItems = rawItems.map((it: any, idx: number) => ({
        ...newItem(`bill-item-${Date.now()}-${idx}`),
        itemDetails: it.itemName || it.item || "",
        account: it.account || it.category || "",
        hsnSac: it.hsnSac || it.hsnCode || "",
        quantity: Number(it.quantity ?? it.qty) || 1,
        rate: Number(it.rate ?? it.unitPrice) || 0,
        discount: Number(fromPo.discountPercent) || 0,
        taxPercent: Number(it.taxPercent ?? it.gstPct) || 18,
      }));
      const vendorAddr = matchedVendor?.address || fromPo.vendorAddress || "";
      setForm({
        ...baseForm,
        vendorId: matchedVendor?.id || fromPo.vendorId || "",
        vendorName: matchedVendor?.name || fromPo.vendorName || "",
        vendorAddress: vendorAddr,
        vendorBillingAddress: vendorAddr,
        vendorShippingAddress: vendorAddr,
        vendorGstin: matchedVendor?.gstin || fromPo.vendorGstin || "",
        orderNumber: fromPo.poNumber || "",
        sourcePurchaseOrderId: fromPo.poNumber || "",
        referenceNumber: fromPo.referenceNumber || "",
        paymentTerms: fromPo.paymentTerms || baseForm.paymentTerms,
        notes: fromPo.notes || "",
        adjustment: Number(fromPo.adjustment) || 0,
        items: mappedItems.length > 0 ? mappedItems : baseForm.items,
      });
      if (mappedItems.length === 0 && fromPo.poNumber) {
        void loadPurchaseOrderByNumberFromSupabase(fromPo.poNumber)
          .then((detailedPo) => {
            if (!detailedPo?.items?.length) return;
            const detailedLines = detailedPo.items
              .filter((line) => String(line.status || "").trim().toLowerCase() !== "cancelled")
              .map((line, idx) => ({
                ...newItem(`bill-item-${Date.now()}-${line.subOrderId || idx}`),
                itemDetails: line.item,
                account: line.category || "",
                hsnSac: line.hsnCode || "",
                quantity: line.qty,
                rate: line.unitPrice,
                taxPercent: line.gstPct ?? ((detailedPo.sgstPct || 0) + (detailedPo.cgstPct || 18)),
                productType: line.productType,
                commercialTerms: line.commercialTerms,
              }));
            if (detailedLines.length > 0) {
              setForm((curr) => ({ ...curr, items: detailedLines }));
            }
          })
          .catch(() => undefined);
      }
      return;
    }
    if (editMode && selectedBill) {
      setEditingId(selectedBill.id);
      const orgDelivery = getDefaultOrgDeliveryInfo();
      setForm({
        vendorName: selectedBill.vendorName,
        vendorAddress: selectedBill.vendorAddress,
        vendorBillingAddress: selectedBill.vendorBillingAddress || selectedBill.vendorAddress,
        vendorShippingAddress: selectedBill.vendorShippingAddress || selectedBill.vendorAddress,
        gstTreatment: selectedBill.gstTreatment || "Registered Business - Regular",
        vendorGstin: selectedBill.vendorGstin || "",
        sourceOfSupply: selectedBill.sourceOfSupply || "[KA] - Karnataka",
        destinationOfSupply: selectedBill.destinationOfSupply || orgDelivery.destinationOfSupply,
        deliveryTarget: selectedBill.deliveryTarget || "organization",
        deliveryCustomerId: selectedBill.deliveryCustomerId || "",
        deliveryAddress: selectedBill.deliveryAddress || orgDelivery.deliveryAddress,
        deliveryGstin: selectedBill.deliveryGstin || orgDelivery.deliveryGstin,
        deliveryLegalName: selectedBill.deliveryLegalName || orgDelivery.deliveryLegalName,
        taxMode: selectedBill.taxMode || "exclusive",
        discountLevel: selectedBill.discountLevel || "transaction",
        billNumber: selectedBill.billNumber,
        orderNumber: selectedBill.orderNumber,
        sourcePurchaseOrderId: selectedBill.sourcePurchaseOrderId,
        referenceNumber: selectedBill.referenceNumber,
        billDate: indianToIso(selectedBill.billDate),
        dueDate: indianToIso(selectedBill.dueDate),
        paymentTerms: selectedBill.paymentTerms,
        reverseCharge: selectedBill.reverseCharge,
        notes: selectedBill.notes,
        attachmentType: selectedBill.attachmentType,
        attachedFiles: selectedBill.attachedFiles || [],
        items: selectedBill.items.map((item) => ({ ...item })),
        tdsType: selectedBill.tdsType,
        tdsPercent: selectedBill.tdsPercent || 0,
        adjustment: selectedBill.adjustment,
      });
    }
  }, [createMode, editMode, params.id]);

  const persist = (next: BillEntry[], targetBill?: BillEntry) => {
    setBills(next);
    localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(next));
    try {
      if (typeof (supabase as { auth?: { getSession?: unknown } })?.auth?.getSession === "function") {
        void supabase.auth.getSession().then(({ data }) => {
          const target = targetBill ?? next[0];
          if (data?.session?.user?.id && target) {
            const billItems = Array.isArray(target.items) ? target.items : [];
            const totals = getBillTotals(target);
            const matchedVendorId =
              target.vendorId ||
              vendors.find((v) => v.name === target.vendorName)?.id;
            const matchedPo = purchaseOrders.find(
              (po) => po.poNumber === (target.sourcePurchaseOrderId || target.orderNumber),
            );
            const matchedPoId =
              (matchedPo as { dbPoId?: string } | undefined)?.dbPoId || matchedPo?.id;
            const mappedItems = billItems
              .filter((it) => String(it.itemDetails || "").trim() || Number(it.rate) > 0)
              .map((it) => {
                const qty = Math.max(0.001, Number(it.quantity) || 1);
                const unitPrice = Math.max(0, Number(it.rate) || 0);
                const isInclusive = target.taxMode === "inclusive";
                const gstRate = Math.max(0, Number(it.taxPercent) || 0);
                const divisor = isInclusive && gstRate > 0 ? 1 + gstRate / 100 : 1;
                const effectiveUnitPrice = unitPrice / divisor;
                const base = qty * effectiveUnitPrice;
                const discAmount = Math.round(((base * (Number(it.discount) || 0)) / 100) * 100) / 100;
                const taxable = Math.max(0, base - discAmount);
                const gstAmount = Math.round((taxable * gstRate) / 100 * 100) / 100;
                return {
                  description: String(it.itemDetails || "").trim() || "Item",
                  hsn_sac: it.hsnSac || null,
                  quantity: qty,
                  unit_price: Math.round(effectiveUnitPrice * 100) / 100,
                  discount: discAmount,
                  gst_rate: gstRate,
                  cgst_amount: Math.round((gstAmount / 2) * 100) / 100,
                  sgst_amount: Math.round((gstAmount / 2) * 100) / 100,
                  line_total: Math.round((taxable + gstAmount) * 100) / 100,
                  metadata: {
                    account: it.account || "",
                    customerName: it.customerName || "",
                  },
                };
              });
            void saveVendorBillInSupabase(
              {
                bill_number: target.billNumber || target.id,
                vendor_id: matchedVendorId,
                vendor_name: target.vendorName,
                vendor_invoice_number: target.referenceNumber || undefined,
                purchase_order_id: matchedPoId,
                po_number: target.sourcePurchaseOrderId || target.orderNumber || undefined,
                bill_date: indianToIso(target.billDate) || todayIso(),
                due_date: indianToIso(target.dueDate) || undefined,
                payment_terms: target.paymentTerms || undefined,
                notes: target.notes,
                status:
                  target.status === "PAID"
                    ? "Paid"
                    : target.status === "DRAFT"
                      ? "Draft"
                      : target.status === "PENDING"
                        ? "Pending Approval"
                        : "Approved",
                subtotal: Math.round(totals.grossSubtotal * 100) / 100,
                total_discount: Math.round(totals.totalDiscount * 100) / 100,
                taxable_amount: Math.round(totals.subtotal * 100) / 100,
                cgst_amount: Math.round(totals.cgst * 100) / 100,
                sgst_amount: Math.round(totals.sgst * 100) / 100,
                total_tax: Math.round(totals.tax * 100) / 100,
                tds_amount: Math.round(totals.tdsAmount * 100) / 100,
                grand_total: Math.round(totals.total * 100) / 100,
                amount_paid: Math.round((Number(target.paymentMade) || 0) * 100) / 100,
                attachments: target.attachedFiles || [],
                metadata: {
                  vendor_address: target.vendorAddress,
                  vendor_billing_address: target.vendorBillingAddress,
                  vendor_shipping_address: target.vendorShippingAddress,
                  gst_treatment: target.gstTreatment,
                  vendor_gstin: target.vendorGstin,
                  source_of_supply: target.sourceOfSupply,
                  destination_of_supply: target.destinationOfSupply,
                  delivery_target: target.deliveryTarget,
                  delivery_customer_id: target.deliveryCustomerId,
                  delivery_address: target.deliveryAddress,
                  delivery_gstin: target.deliveryGstin,
                  delivery_legal_name: target.deliveryLegalName,
                  tax_mode: target.taxMode,
                  discount_level: target.discountLevel,
                  reverse_charge: target.reverseCharge,
                  tds_type: target.tdsType,
                  tds_percent: target.tdsPercent || 0,
                  adjustment: target.adjustment,
                  ...(target.threeWayMatch ? { three_way_match: target.threeWayMatch } : {}),
                },
              },
              mappedItems,
            )
              .then((saved) => {
                if (typeof window !== "undefined") {
                  window.dispatchEvent(new CustomEvent("nidoBillsUpdated"));
                }
                if (saved?.id && saved.id !== target.id) {
                  setBills((cur) => {
                    const replaced = cur.map((b) =>
                      b.id === target.id || b.billNumber === saved.bill_number
                        ? { ...b, id: saved.id }
                        : b,
                    );
                    try {
                      localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(replaced));
                    } catch {
                      // ignore
                    }
                    return replaced;
                  });
                }
              })
              .catch((err) => {
                toast({
                  variant: "destructive",
                  title: "Failed to save bill in Supabase",
                  description: err instanceof Error ? err.message : "Unable to save vendor bill.",
                });
              });
          }
        });
      }
    } catch {
      // ignore in offline/test mode
    }
  };

  const backToList = () => navigate("/transactions/purchase/bills", { replace: true });

  const openPaymentMadeForBill = (bill: BillEntry) => {
    navigate("/transactions/purchase/payments-made/create", {
      state: {
        vendorName: bill.vendorName,
        billId: bill.id,
        billNumber: bill.billNumber,
        referenceNumber: bill.referenceNumber || bill.orderNumber || "",
        notes: bill.notes || `Payment for Bill ${bill.billNumber}`,
      },
    });
  };

  // ── Form handlers ────────────────────────────────────────────────────────
  const setF = <K extends keyof BillForm>(key: K, value: BillForm[K]) =>
    setForm((c) => ({ ...c, [key]: value }));

  const handleAddRow = () => setF("items", [...form.items, newItem(`tmp-${Date.now()}`)]);

  const handleItemChange = (id: string, key: keyof BillItem, value: string) =>
    setF("items", form.items.map((item) => {
      if (item.id !== id) return item;
      if (["quantity", "rate", "discount", "taxPercent"].includes(key)) return { ...item, [key]: toNumber(value) };
      return { ...item, [key]: value };
    }));

  const handleRemoveRow = (id: string) => {
    const next = form.items.filter((i) => i.id !== id);
    setF("items", next.length ? next : [newItem(`tmp-${Date.now()}`)]);
  };

  const attachBillPdfToPO = async (billEntry: BillEntry) => {
    const poNumber = (billEntry.sourcePurchaseOrderId || billEntry.orderNumber || "").trim();
    if (!poNumber) return;
    const po = getPOByNumber(poNumber);
    if (!po) return;
    try {
      const dataUrl = await generateBillPdfBase64({
        billNumber: billEntry.billNumber,
        orderNumber: billEntry.orderNumber,
        referenceNumber: billEntry.referenceNumber,
        vendorName: billEntry.vendorName,
        vendorAddress: billEntry.vendorAddress,
        billDate: billEntry.billDate,
        dueDate: billEntry.dueDate,
        paymentTerms: billEntry.paymentTerms,
        reverseCharge: billEntry.reverseCharge,
        status: billEntry.status,
        notes: billEntry.notes,
        items: billEntry.items,
        tdsType: billEntry.tdsType,
        adjustment: billEntry.adjustment,
        paymentMade: billEntry.paymentMade,
      });
      const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : "";
      const billDocument = {
        id: `doc-bill-${billEntry.id}`,
        billId: billEntry.id,
        name: `Bill-${billEntry.billNumber}.pdf`,
        ext: "pdf",
        type: "Bill",
        uploadedBy: "System",
        uploadedOn: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        size: `${Math.max(1, Math.round((base64.length * 0.75) / 1024))} KB`,
        dataUrl,
      };
      const existingDocs = Array.isArray(po.documents) ? po.documents : [];
      const nextDocs = [
        ...existingDocs.filter((doc: any) => doc.id !== billDocument.id && doc.billId !== billEntry.id),
        billDocument,
      ];
      try {
        updatePO(po.poNumber, { documents: nextDocs });
      } catch {
        const { dataUrl: _omitted, ...compactDoc } = billDocument;
        updatePO(po.poNumber, {
          documents: [
            ...existingDocs.filter((doc: any) => doc.id !== billDocument.id && doc.billId !== billEntry.id),
            compactDoc,
          ],
        });
      }
    } catch {
      // Bill remains saved even if PDF attachment fails.
    }
  };

  const saveBill = async (status: BillStatus) => {
    if (
      !validateRequiredDocumentFields(
        [
          { label: "Vendor Name", valid: Boolean(form.vendorName.trim()) },
          { label: "Bill #", valid: Boolean(form.billNumber.trim()) },
          { label: "Bill Date", valid: Boolean(form.billDate) },
          { label: "Due Date", valid: Boolean(form.dueDate) },
          { label: "At least one Line Item", valid: form.items.some((item) => item.itemDetails.trim()) },
        ],
        "bill",
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      if (editingId) {
        const existingEntry = bills.find((entry) => entry.id === editingId);
        const updatedEntry: BillEntry | null = existingEntry
          ? {
            ...existingEntry,
            vendorName: form.vendorName, vendorAddress: form.vendorAddress,
            vendorBillingAddress: form.vendorBillingAddress,
            vendorShippingAddress: form.vendorShippingAddress,
            gstTreatment: form.gstTreatment,
            vendorGstin: form.vendorGstin,
            sourceOfSupply: form.sourceOfSupply,
            destinationOfSupply: form.destinationOfSupply,
            deliveryTarget: form.deliveryTarget,
            deliveryCustomerId: form.deliveryCustomerId,
            deliveryAddress: form.deliveryAddress,
            deliveryGstin: form.deliveryGstin,
            deliveryLegalName: form.deliveryLegalName,
            taxMode: form.taxMode,
            discountLevel: form.discountLevel,
            billNumber: form.billNumber, orderNumber: form.orderNumber,
            sourcePurchaseOrderId: form.sourcePurchaseOrderId,
            referenceNumber: form.referenceNumber,
            billDate: isoToIndian(form.billDate), dueDate: isoToIndian(form.dueDate),
            paymentTerms: form.paymentTerms, reverseCharge: form.reverseCharge,
            status, notes: form.notes, attachmentType: form.attachmentType,
            attachedFiles: form.attachedFiles,
            items: form.items, tdsType: form.tdsType, tdsPercent: form.tdsPercent, adjustment: form.adjustment,
          }
          : null;
        const updated = bills.map((entry) =>
          entry.id === editingId && updatedEntry ? updatedEntry : entry,
        );
        persist(updated, updatedEntry ?? undefined);
        if (updatedEntry) await attachBillPdfToPO(updatedEntry);
        toast({ title: "Bill updated" });
        navigate(`/transactions/purchase/bills/${editingId}`, { replace: true });
      } else {
        const id = `bill-${Date.now()}`;
        const created: BillEntry = {
          id,
          billNumber: form.billNumber || nextBillNumber(bills),
          orderNumber: form.orderNumber,
          sourcePurchaseOrderId: form.sourcePurchaseOrderId,
          referenceNumber: form.referenceNumber,
          vendorName: form.vendorName,
          vendorAddress: form.vendorAddress,
          vendorBillingAddress: form.vendorBillingAddress,
          vendorShippingAddress: form.vendorShippingAddress,
          gstTreatment: form.gstTreatment,
          vendorGstin: form.vendorGstin,
          sourceOfSupply: form.sourceOfSupply,
          destinationOfSupply: form.destinationOfSupply,
          deliveryTarget: form.deliveryTarget,
          deliveryCustomerId: form.deliveryCustomerId,
          deliveryAddress: form.deliveryAddress,
          deliveryGstin: form.deliveryGstin,
          deliveryLegalName: form.deliveryLegalName,
          taxMode: form.taxMode,
          discountLevel: form.discountLevel,
          billDate: isoToIndian(form.billDate),
          dueDate: isoToIndian(form.dueDate),
          paymentTerms: form.paymentTerms,
          reverseCharge: form.reverseCharge,
          status,
          notes: form.notes,
          attachmentType: form.attachmentType,
          attachedFiles: form.attachedFiles,
          paymentMade: status === "PAID" ? getBillTotals({ items: form.items, adjustment: form.adjustment, tdsType: form.tdsType, tdsPercent: form.tdsPercent, taxMode: form.taxMode }).total : 0,
          items: form.items,
          tdsType: form.tdsType,
          tdsPercent: form.tdsPercent,
          adjustment: form.adjustment,
        };
        persist([created, ...bills], created);
        await attachBillPdfToPO(created);
        toast({ title: status === "DRAFT" ? "Bill saved as draft" : "Bill saved as open" });
        navigate(`/transactions/purchase/bills/${id}`, { replace: true });
      }
    } finally {
      setSaving(false);
    }
  };

  // ── Detail actions ───────────────────────────────────────────────────────
  const markPaid = () => {
    if (!selectedBill) return;
    const totals = getBillTotals(selectedBill);
    const paidBill = { ...selectedBill, status: "PAID" as const, paymentMade: totals.total };
    persist(bills.map((b) => b.id === selectedBill.id ? paidBill : b), paidBill);
    toast({ title: "Bill marked as paid" });
  };

  const duplicateBill = () => {
    if (!selectedBill) return;
    const cloned: BillEntry = {
      ...selectedBill,
      id: `bill-${Date.now()}`,
      billNumber: nextBillNumber(bills),
      status: "DRAFT",
      paymentMade: 0,
      items: selectedBill.items.map((item) => ({ ...item, id: `bill-item-${Date.now()}-${Math.random()}` })),
    };
    persist([cloned, ...bills]);
    navigate(`/transactions/purchase/bills/${cloned.id}`);
    toast({ title: "Bill duplicated" });
  };

  const updateBillStatus = (bill: BillEntry, nextStatus: "DRAFT" | "PENDING" | "PAID") => {
    const computedTotal = getBillTotals(bill).total;
    const total = computedTotal > 0 ? computedTotal : (bill.serverGrandTotal || 0);
    const updatedBill: BillEntry = {
      ...bill,
      status: nextStatus,
      paymentMade: nextStatus === "PAID" ? total : 0,
    };
    persist(
      bills.map((b) => (b.id === bill.id ? updatedBill : b)),
      updatedBill,
    );
    const label = nextStatus === "DRAFT" ? "Draft" : nextStatus === "PENDING" ? "Pending" : "Paid";
    toast({ title: `Bill ${bill.billNumber} updated to ${label}` });
  };

  const handleDeleteBill = async (bill: BillEntry, navigateBack = false) => {
    if (bill.paymentMade > 0 || bill.status === "PAID") {
      toast({
        variant: "destructive",
        title: "Cannot delete bill",
        description: "Payment made is done for this bill, so it cannot be deleted.",
      });
      return;
    }
    if (!window.confirm(`Delete bill ${bill.billNumber}? This action cannot be undone.`)) return;
    try {
      if (await hasAuthenticatedSupabaseSession()) {
        await deleteVendorBillInSupabase(bill.id);
      }
      const next = bills.filter((b) => b.id !== bill.id);
      setBills(next);
      try {
        localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      if (navigateBack) backToList();
      toast({ title: `Bill ${bill.billNumber} deleted` });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Failed to delete bill",
        description: err instanceof Error ? err.message : "Unable to delete vendor bill.",
      });
    }
  };

  const handleSendBillToVendor = async (bill: BillEntry) => {
    try {
      let vendor = vendors.find((v) => v.name === bill.vendorName || v.id === bill.vendorId);
      if (vendor?.id && !vendor.email && isSupabaseUuid(vendor.id)) {
        vendor = (await loadVendorByIdFromSupabase(vendor.id).catch(() => null)) || vendor;
      }
      const recipientEmail = String(vendor?.email || "").trim();
      if (!recipientEmail) {
        toast({
          variant: "destructive",
          title: "Vendor email missing",
          description: `No email address is configured for ${bill.vendorName}.`,
        });
        return;
      }
      const dataUrl = await generateBillPdfBase64({
        billNumber: bill.billNumber,
        orderNumber: bill.orderNumber,
        referenceNumber: bill.referenceNumber,
        vendorName: bill.vendorName,
        vendorAddress: bill.vendorAddress || formatVendorAddress(vendor),
        billDate: bill.billDate,
        dueDate: bill.dueDate,
        paymentTerms: bill.paymentTerms,
        reverseCharge: bill.reverseCharge,
        status: bill.status,
        notes: bill.notes,
        items: bill.items,
        tdsType: bill.tdsType,
        adjustment: bill.adjustment,
        paymentMade: bill.paymentMade,
      });
      const base64Content = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : "";
      const res = await dispatchPlatformEmail({
        category: "bill_notification",
        to: [recipientEmail],
        subject: `Vendor Bill ${bill.billNumber} — NIDO Technologies`,
        htmlBody: `<p>Hello ${bill.vendorName},</p><p>Please find attached Vendor Bill <strong>${bill.billNumber}</strong>${bill.orderNumber ? ` for Purchase Order <strong>${bill.orderNumber}</strong>` : ""}.</p><p>Bill Date: ${bill.billDate || "—"}<br/>Due Date: ${bill.dueDate || "—"}</p>`,
        textBody: `Hello ${bill.vendorName}, Please find attached Vendor Bill ${bill.billNumber}${bill.orderNumber ? ` for Purchase Order ${bill.orderNumber}` : ""}.`,
        attachments: base64Content
          ? [{ filename: `Bill-${bill.billNumber}.pdf`, content: base64Content, contentType: "application/pdf" }]
          : [],
        referenceType: "vendor_bill",
        referenceId: bill.billNumber,
      });
      if (!res.sent) {
        toast({
          variant: "destructive",
          title: "Failed to send bill email",
          description: res.error || "Email service could not deliver the bill.",
        });
        return;
      }
      toast({ title: `Bill ${bill.billNumber} sent to ${recipientEmail}` });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Failed to send bill",
        description: err instanceof Error ? err.message : "Unable to send bill to vendor.",
      });
    }
  };

  const deleteBill = () => {
    if (!selectedBill) return;
    void handleDeleteBill(selectedBill, true);
  };

  const handleDownloadPdf = async () => {
    if (!selectedBill) return;
    setPdfLoading(true);
    try {
      await generateBillPdf({
        billNumber: selectedBill.billNumber,
        orderNumber: selectedBill.orderNumber,
        referenceNumber: selectedBill.referenceNumber,
        vendorName: selectedBill.vendorName,
        vendorAddress: selectedBill.vendorAddress,
        billDate: selectedBill.billDate,
        dueDate: selectedBill.dueDate,
        paymentTerms: selectedBill.paymentTerms,
        notes: selectedBill.notes,
        paymentMade: selectedBill.paymentMade,
        adjustment: selectedBill.adjustment,
        items: selectedBill.items,
      });
    } catch (err) {
      console.error(err);
      toast({ title: "PDF generation failed", description: String(err) });
    } finally {
      setPdfLoading(false);
    }
  };

  const formTotals = getBillTotals({
    items: form.items,
    adjustment: form.adjustment,
    tdsType: form.tdsType,
    tdsPercent: form.tdsPercent,
    taxMode: form.taxMode,
  });
  const hasDigitalFormItems = form.items.some(isDigitalDocumentProduct);
  const hasPhysicalFormItems = form.items.some((item) => !isDigitalDocumentProduct(item));

  // ── FORM PAGE ──────────────────────────────────────────────────────────────
  if (isFormMode) {
    const vendorNames = vendors.filter((v) => !v.archived).map((v) => v.name);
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
                {editingId ? `Edit Bill ${bills.find((b) => b.id === editingId)?.billNumber || ""}` : "New Bill"}
              </h1>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" onClick={backToList} className="px-4 py-2 text-sm font-medium text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
                Cancel
              </button>
              <button type="button" onClick={() => saveBill("DRAFT")} disabled={saving} className="px-4 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50">
                Save as Draft
              </button>
              <button type="button" onClick={() => saveBill("OPEN")} disabled={saving} className="flex items-center gap-1.5 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50">
                <Save size={14} />
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="w-full px-6 py-7">
          {/* Section 1 — Vendor & Header */}
          <Section title="Vendor & Bill Header" icon={FileText}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <FieldLabel required>Vendor Name</FieldLabel>
                <select
                  className={sel}
                  value={form.vendorName}
                  onChange={(e) => {
                    const v = e.target.value;
                    const vendor = vendors.find((vd) => vd.name === v);
                    const address = formatVendorAddress(vendor);
                    const billingAddr = formatVendorBillingAddress(vendor);
                    const shippingAddr = formatVendorShippingAddress(vendor);
                    const vendorGst = String(vendor?.taxId || vendor?.gstin || "").trim();
                    const vendorState = resolveSupplyState(
                      vendor?.billingState || vendor?.state || vendorGst,
                      form.sourceOfSupply || "[KA] - Karnataka",
                    );
                    const gstTreat =
                      vendor?.vendorType ||
                      (vendorGst ? "Registered Business - Regular" : "Unregistered Business");
                    setForm((current) => ({
                      ...current,
                      vendorName: v,
                      vendorAddress: address,
                      vendorBillingAddress: billingAddr,
                      vendorShippingAddress: shippingAddr,
                      gstTreatment: gstTreat,
                      vendorGstin: vendorGst,
                      sourceOfSupply: vendorState,
                      paymentTerms: vendor?.paymentTerms || current.paymentTerms,
                      orderNumber: "",
                      sourcePurchaseOrderId: undefined,
                    }));
                    if (vendor?.id && isSupabaseUuid(vendor.id)) {
                      void loadVendorByIdFromSupabase(vendor.id)
                        .then((detailed) => {
                          if (!detailed) return;
                          const detailedAddress = formatVendorAddress(detailed);
                          const detailedBilling = formatVendorBillingAddress(detailed);
                          const detailedShipping = formatVendorShippingAddress(detailed);
                          const detailedGst = String(detailed.taxId || detailed.gstin || "").trim();
                          const detailedState = resolveSupplyState(
                            detailed.billingState || detailed.state || detailedGst,
                            "[KA] - Karnataka",
                          );
                          const detailedTreat =
                            detailed.vendorType ||
                            (detailedGst ? "Registered Business - Regular" : "Unregistered Business");
                          setVendors((prev) => prev.map((item) => (item.id === detailed.id ? detailed : item)));
                          setForm((current) =>
                            current.vendorName === v
                              ? {
                                ...current,
                                vendorAddress: detailedAddress || current.vendorAddress,
                                vendorBillingAddress: detailedBilling || current.vendorBillingAddress,
                                vendorShippingAddress: detailedShipping || current.vendorShippingAddress,
                                gstTreatment: detailedTreat || current.gstTreatment,
                                vendorGstin: detailedGst || current.vendorGstin,
                                sourceOfSupply: detailedState || current.sourceOfSupply,
                                paymentTerms: detailed.paymentTerms || current.paymentTerms,
                              }
                              : current,
                          );
                        })
                        .catch(() => undefined);
                    }
                  }}
                >
                  <option value="">Select a Vendor</option>
                  {vendorNames.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </div>
              <div>
                <FieldLabel>Bill #</FieldLabel>
                <input type="text" className={inp + " bg-gray-50 text-gray-500 cursor-not-allowed"} value={form.billNumber} readOnly tabIndex={-1} />
              </div>
              <div>
                <FieldLabel>Vendor Address</FieldLabel>
                <textarea className={textareaClass} rows={4} value={form.vendorAddress} onChange={(e) => setF("vendorAddress", e.target.value)} placeholder="Vendor address" />
              </div>
              <div className="space-y-4">
                <div>
                  <FieldLabel required>Bill Date</FieldLabel>
                  <input type="date" className={inp} value={form.billDate} onChange={(e) => setF("billDate", e.target.value)} />
                </div>
                <div>
                  <FieldLabel required>Due Date</FieldLabel>
                  <input type="date" className={inp} value={form.dueDate} onChange={(e) => setF("dueDate", e.target.value)} />
                </div>
              </div>
              <div>
                <FieldLabel>PO Number</FieldLabel>
                <select
                  className={sel}
                  value={form.orderNumber}
                  onChange={(e) => {
                    const selectedPoNumber = e.target.value;
                    if (!selectedPoNumber) {
                      setForm((current) => ({
                        ...current,
                        orderNumber: "",
                        sourcePurchaseOrderId: undefined,
                      }));
                      return;
                    }
                    const applyPoToForm = (po: StoredPO | null | undefined) => {
                      if (!po) return;
                      const nonCancelledLines = (po.items || []).filter(
                        (line) => String(line.status || "").trim().toLowerCase() !== "cancelled",
                      );
                      const deliveredLines = nonCancelledLines.filter(
                        (line) => String(line.status || "").trim().toLowerCase() === "delivered",
                      );
                      const targetLines = deliveredLines.length > 0 ? deliveredLines : nonCancelledLines;
                      const poItems = targetLines.map((line, idx) => ({
                        ...newItem(`bill-item-${Date.now()}-${line.subOrderId || idx}`),
                        itemDetails: line.item,
                        account: line.category || "",
                        hsnSac: line.hsnCode || "",
                        quantity: line.qty,
                        rate: line.unitPrice,
                        taxPercent: line.gstPct ?? ((po.sgstPct || 0) + (po.cgstPct || 18)),
                        productType: line.productType,
                        commercialTerms: line.commercialTerms,
                      }));
                      const poRef =
                        po.referenceNumber ||
                        targetLines.find((line) => line.referenceNumber)?.referenceNumber ||
                        "";
                      setForm((current) => ({
                        ...current,
                        orderNumber: po.poNumber,
                        sourcePurchaseOrderId: po.poNumber,
                        vendorAddress: current.vendorAddress || po.vendorAddress || "",
                        referenceNumber: poRef || current.referenceNumber,
                        paymentTerms: po.paymentTerms || current.paymentTerms,
                        items: poItems.length ? poItems : current.items,
                      }));
                    };
                    const summaryPo = vendorPurchaseOrders.find((candidate) => candidate.poNumber === selectedPoNumber);
                    applyPoToForm(summaryPo);
                    void loadPurchaseOrderByNumberFromSupabase(selectedPoNumber)
                      .then((detailedPo) => {
                        if (detailedPo) applyPoToForm(detailedPo);
                      })
                      .catch(() => undefined);
                  }}
                  disabled={!form.vendorName}
                >
                  <option value="">
                    {form.vendorName ? "Select a PO" : "Select a vendor first"}
                  </option>
                  {vendorPurchaseOrders.map((po) => (
                    <option key={po.poNumber} value={po.poNumber}>{po.poNumber}</option>
                  ))}
                </select>
              </div>
              <div>
                <FieldLabel>Reference Number</FieldLabel>
                <input type="text" className={inp} value={form.referenceNumber} onChange={(e) => setF("referenceNumber", e.target.value)} placeholder="e.g. REF-001" />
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
              <div className="flex items-center gap-3 pt-5">
                <input type="checkbox" className="accent-blue-600 w-4 h-4" id="reverseCharge" checked={form.reverseCharge} onChange={(e) => setF("reverseCharge", e.target.checked)} />
                <label htmlFor="reverseCharge" className="text-sm text-gray-600 cursor-pointer">This transaction is applicable for reverse charge</label>
              </div>
            </div>

            {/* Vendor Billing / Shipping, GST Treatment & Supply States */}
            <div className="mt-5 pt-5 border-t border-gray-100 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <FieldLabel>Vendor Billing Address</FieldLabel>
                  <textarea
                    className={textareaClass}
                    rows={3}
                    value={form.vendorBillingAddress}
                    onChange={(e) => setF("vendorBillingAddress", e.target.value)}
                    placeholder="Auto-populated from selected vendor"
                  />
                </div>
                <div>
                  <FieldLabel>Vendor Shipping Address</FieldLabel>
                  <textarea
                    className={textareaClass}
                    rows={3}
                    value={form.vendorShippingAddress}
                    onChange={(e) => setF("vendorShippingAddress", e.target.value)}
                    placeholder="Auto-populated from selected vendor"
                  />
                </div>
                <div>
                  <FieldLabel>GST Treatment</FieldLabel>
                  <select
                    className={sel}
                    value={form.gstTreatment}
                    onChange={(e) => setF("gstTreatment", e.target.value)}
                  >
                    <option value="Registered Business - Regular">Registered Business - Regular</option>
                    <option value="Registered Business - Composition">Registered Business - Composition</option>
                    <option value="Unregistered Business">Unregistered Business</option>
                    <option value="Overseas">Overseas</option>
                    <option value="Special Economic Zone">Special Economic Zone</option>
                  </select>
                </div>
                <div>
                  <FieldLabel>Vendor GSTIN</FieldLabel>
                  <input
                    type="text"
                    className={inp}
                    value={form.vendorGstin}
                    onChange={(e) => setF("vendorGstin", e.target.value.toUpperCase())}
                    placeholder="e.g. 29AABCU9603R1ZM"
                  />
                </div>
                <div>
                  <FieldLabel required>Source of Supply</FieldLabel>
                  <select
                    className={sel}
                    value={form.sourceOfSupply}
                    onChange={(e) => setF("sourceOfSupply", e.target.value)}
                  >
                    {INDIAN_SUPPLY_STATES.map((st) => (
                      <option key={`src-${st.code}`} value={st.label}>{st.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <FieldLabel required>Destination of Supply</FieldLabel>
                  <select
                    className={sel}
                    value={form.destinationOfSupply}
                    onChange={(e) => setF("destinationOfSupply", e.target.value)}
                  >
                    {INDIAN_SUPPLY_STATES.map((st) => (
                      <option key={`dst-${st.code}`} value={st.label}>{st.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Delivery Address & Recipient GST Details */}
              <div className="pt-4 border-t border-gray-100">
                <div className="flex flex-wrap items-center gap-6 mb-3">
                  <FieldLabel required>Delivery Address</FieldLabel>
                  <div className="flex items-center gap-4 text-sm">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-gray-700">
                      <input
                        type="radio"
                        name="billDeliveryTarget"
                        className="accent-blue-600"
                        checked={form.deliveryTarget === "organization"}
                        onChange={() => {
                          const orgDelivery = getDefaultOrgDeliveryInfo();
                          setForm((c) => ({
                            ...c,
                            deliveryTarget: "organization",
                            deliveryCustomerId: "",
                            deliveryAddress: orgDelivery.deliveryAddress,
                            deliveryGstin: orgDelivery.deliveryGstin,
                            deliveryLegalName: orgDelivery.deliveryLegalName,
                            destinationOfSupply: orgDelivery.destinationOfSupply,
                          }));
                        }}
                      />
                      Organization
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-gray-700">
                      <input
                        type="radio"
                        name="billDeliveryTarget"
                        className="accent-blue-600"
                        checked={form.deliveryTarget === "customer"}
                        onChange={() =>
                          setForm((c) => ({
                            ...c,
                            deliveryTarget: "customer",
                            deliveryCustomerId: "",
                            deliveryAddress: "",
                            deliveryGstin: "",
                            deliveryLegalName: "",
                          }))
                        }
                      />
                      Customer
                    </label>
                  </div>
                  {form.deliveryTarget === "customer" && (
                    <div className="w-full sm:w-72">
                      <select
                        className={sel}
                        value={form.deliveryCustomerId}
                        onChange={(e) => {
                          const cid = e.target.value;
                          const client = clients.find((cl) => String(cl.id) === cid || cl.name === cid);
                          if (!client) {
                            setForm((c) => ({
                              ...c,
                              deliveryCustomerId: "",
                              deliveryAddress: "",
                              deliveryGstin: "",
                              deliveryLegalName: "",
                            }));
                            return;
                          }
                          const addrParts = [
                            client.name,
                            client.shippingAddress || client.billingAddress,
                            [
                              client.shippingCity || client.billingCity,
                              client.shippingState || client.billingState,
                              client.shippingPincode || client.billingPincode,
                            ]
                              .filter(Boolean)
                              .join(", "),
                            client.phone || client.mobile,
                          ]
                            .filter(Boolean)
                            .join("\n");
                          const clientGst = String(client.gstin || client.taxId || "").trim();
                          setForm((c) => ({
                            ...c,
                            deliveryCustomerId: String(client.id || client.name),
                            deliveryAddress: addrParts,
                            deliveryGstin: clientGst,
                            deliveryLegalName: String(client.legalName || client.name || ""),
                            destinationOfSupply: resolveSupplyState(
                              client.shippingState || client.billingState || clientGst,
                              c.destinationOfSupply,
                            ),
                          }));
                        }}
                      >
                        <option value="">Select a Customer</option>
                        {clients.map((cl) => (
                          <option key={cl.id || cl.name} value={cl.id || cl.name}>
                            {cl.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div>
                    <textarea
                      className={textareaClass}
                      rows={4}
                      value={form.deliveryAddress}
                      onChange={(e) => setF("deliveryAddress", e.target.value)}
                      placeholder="Delivery address"
                    />
                  </div>
                  <div className="bg-gray-50/70 border border-gray-200 rounded-lg p-3.5 space-y-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                      Delivery Recipient GST Details
                    </p>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">GSTIN</label>
                      <input
                        type="text"
                        className={inp}
                        value={form.deliveryGstin}
                        onChange={(e) => setF("deliveryGstin", e.target.value.toUpperCase())}
                        placeholder="Recipient GSTIN"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Business Legal Name</label>
                      <input
                        type="text"
                        className={inp}
                        value={form.deliveryLegalName}
                        onChange={(e) => setF("deliveryLegalName", e.target.value)}
                        placeholder="Business legal name"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </Section>

          {/* Section 2 — Line Items */}
          <Section title="Line Items" icon={FileText}>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[1000px]">
                <thead>
                  <tr className="bg-gray-50 border border-gray-200">
                    <th className="text-center px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-10">#</th>
                    <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Item / Specification</th>
                    <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-40">Account</th>
                    <th className="text-center px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-28">HSN/SAC</th>
                    {hasPhysicalFormItems && <th className="text-center px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-20">Qty</th>}
                    {hasPhysicalFormItems && (
                      <>
                        <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-28">Unit Rate</th>
                        <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">Disc</th>
                      </>
                    )}
                    {hasDigitalFormItems && <th className="text-center px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">{DIGITAL_PRODUCT_HEADERS.provisioning}</th>}
                    <th className="text-left px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-32">Order Details</th>
                    <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-28">Taxable</th>
                    <th className="text-center px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">GST Rate</th>
                    <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-24">GST</th>
                    <th className="text-right px-3 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide w-28">Net Amount</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {form.items.map((item, rowIdx) => {
                    const digital = isDigitalDocumentProduct(item);
                    const divisor = form.taxMode === "inclusive" && item.taxPercent > 0 ? 1 + item.taxPercent / 100 : 1;
                    const base = (item.quantity * item.rate) / divisor;
                    const discountAmount = (base * item.discount) / 100;
                    const taxable = base - discountAmount;
                    const gst = (taxable * item.taxPercent) / 100;
                    const netAmount = taxable + gst;
                    return (
                      <tr key={item.id} className="border-b border-gray-100">
                        <td className="px-2 py-2 text-center text-gray-400 text-xs">{rowIdx + 1}</td>
                        <td className="px-2 py-2">
                          <input className={inp} value={item.itemDetails} onChange={(e) => handleItemChange(item.id, "itemDetails", e.target.value)} placeholder="Item name / specification" />
                        </td>
                        <td className="px-2 py-2">
                          <select
                            className={sel}
                            value={item.account || ""}
                            onChange={(e) => handleItemChange(item.id, "account", e.target.value)}
                          >
                            <option value="">Select Account</option>
                            {BILL_ACCOUNTS.map((acc) => (
                              <option key={acc} value={acc}>{acc}</option>
                            ))}
                            {item.account && !BILL_ACCOUNTS.includes(item.account) && (
                              <option value={item.account}>{item.account}</option>
                            )}
                          </select>
                        </td>
                        <td className="px-2 py-2">
                          <input className={inp + " text-center"} value={item.hsnSac} onChange={(e) => handleItemChange(item.id, "hsnSac", e.target.value)} placeholder="HSN/SAC" />
                        </td>
                        {hasPhysicalFormItems && (
                          <td className="px-2 py-2">
                            {digital ? <span className="block text-center text-gray-400">—</span> : (
                              <input className={inp + " text-center"} value={String(item.quantity)} onChange={(e) => handleItemChange(item.id, "quantity", e.target.value)} />
                            )}
                          </td>
                        )}
                        {hasPhysicalFormItems && (digital ? (
                          <>
                            <td className="px-2 py-2 text-center text-gray-400">—</td>
                            <td className="px-2 py-2 text-center text-gray-400">—</td>
                          </>
                        ) : (
                          <>
                            <td className="px-2 py-2">
                              <input className={inp + " text-right"} value={String(item.rate)} onChange={(e) => handleItemChange(item.id, "rate", e.target.value)} />
                            </td>
                            <td className="px-2 py-2">
                              <input className={inp + " text-right"} value={String(item.discount)} onChange={(e) => handleItemChange(item.id, "discount", e.target.value)} placeholder="0" />
                            </td>
                          </>
                        ))}
                        {hasDigitalFormItems && <td className="px-2 py-2 text-center text-xs text-gray-600">{digital ? getDocumentProductPresentation(item, { quantity: item.quantity }).provisioningTime : "—"}</td>}
                        <td className="px-2 py-2 text-xs text-gray-600">
                          {form.orderNumber ? (
                            <div className="leading-tight">
                              <div className="font-medium text-gray-800">PO#: {form.orderNumber}</div>
                              <div className="text-[11px] text-gray-400">Qty: {item.quantity}</div>
                            </div>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>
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
              <button type="button" onClick={() => toast({ title: "Bulk actions" })} className="text-sm text-gray-500 hover:text-gray-800">Purchase Discounts</button>
              <button type="button" onClick={() => toast({ title: "Reporting tags" })} className="text-sm text-gray-500 hover:text-gray-800">Reporting Tags</button>
            </div>

            {/* Totals */}
            <div className="mt-5 grid grid-cols-1 md:grid-cols-[1fr_360px] gap-5">
              <div className="space-y-4">
                <div>
                  <FieldLabel>Notes to Vendor</FieldLabel>
                  <textarea className={textareaClass} rows={4} value={form.notes} onChange={(e) => setF("notes", e.target.value)} placeholder="Add notes" />
                </div>
                <div className="border border-dashed border-gray-300 rounded-lg p-3.5 bg-gray-50/50">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <FieldLabel>Attach File(s) to Bill</FieldLabel>
                      <p className="text-[11px] text-gray-400">You can upload a maximum of 5 files, 25MB each</p>
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors">
                      <span>Upload File</span>
                      <input
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          const picked = Array.from(e.target.files || []);
                          if (!picked.length) return;
                          const valid = picked
                            .filter((file) => file.size <= 25 * 1024 * 1024)
                            .map((file) => ({ name: file.name, size: file.size, type: file.type }));
                          setForm((c) => ({
                            ...c,
                            attachedFiles: [...c.attachedFiles, ...valid].slice(0, 5),
                          }));
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  {form.attachedFiles.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {form.attachedFiles.map((file, idx) => (
                        <span
                          key={`${file.name}-${idx}`}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-white border border-gray-200 rounded-md text-gray-700"
                        >
                          <span className="max-w-[180px] truncate">{file.name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setForm((c) => ({
                                ...c,
                                attachedFiles: c.attachedFiles.filter((_, i) => i !== idx),
                              }))
                            }
                            className="text-gray-400 hover:text-red-500"
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="border border-gray-200 rounded-lg overflow-hidden text-sm">
                <table className="w-full">
                  <tbody>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">
                        <div>Gross Subtotal</div>
                        <div className="text-[11px] text-gray-400">Total Quantity : {formTotals.totalQuantity}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right text-gray-900">{money(formTotals.grossSubtotal)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 font-semibold text-gray-900">Item Level Discounts (−)</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-gray-900">− {money(formTotals.totalDiscount)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 font-semibold text-gray-900">Total Taxable Value</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-gray-900">{money(formTotals.subtotal)}</td>
                    </tr>
                    {formTotals.gstSlabs.map((slab) => (
                      <>
                        <tr key={`cgst-${slab.rate}`} className="border-b border-gray-100">
                          <td className="px-4 py-2 text-gray-500 pl-6">CGST @ {slab.rate / 2}%</td>
                          <td className="px-4 py-2 text-right text-gray-700">{money(slab.cgst)}</td>
                        </tr>
                        <tr key={`sgst-${slab.rate}`} className="border-b border-gray-100">
                          <td className="px-4 py-2 text-gray-500 pl-6">SGST @ {slab.rate / 2}%</td>
                          <td className="px-4 py-2 text-right text-gray-700">{money(slab.sgst)}</td>
                        </tr>
                      </>
                    ))}
                    {formTotals.gstSlabs.length === 0 && (
                      <tr className="border-b border-gray-100">
                        <td className="px-4 py-2.5 text-gray-500">Total GST</td>
                        <td className="px-4 py-2.5 text-right text-gray-700">{money(0)}</td>
                      </tr>
                    )}
                    <tr className="border-b border-gray-100 bg-gray-50/50">
                      <td className="px-4 py-2 text-gray-700 font-medium">Total Tax Amount</td>
                      <td className="px-4 py-2 text-right font-medium text-gray-900">{money(formTotals.tax)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2 text-gray-600">
                        <div className="flex items-center gap-3 mb-1">
                          <label className="inline-flex items-center gap-1 text-xs cursor-pointer">
                            <input
                              type="radio"
                              name="billTdsType"
                              className="accent-blue-600"
                              checked={form.tdsType === "TDS"}
                              onChange={() => setF("tdsType", "TDS")}
                            />
                            TDS
                          </label>
                          <label className="inline-flex items-center gap-1 text-xs cursor-pointer">
                            <input
                              type="radio"
                              name="billTdsType"
                              className="accent-blue-600"
                              checked={form.tdsType === "TCS"}
                              onChange={() => setF("tdsType", "TCS")}
                            />
                            TCS
                          </label>
                        </div>
                        <select
                          aria-label="TDS or TCS Tax Rate"
                          className="w-full px-2 py-1 text-xs border border-gray-200 rounded bg-white text-gray-700 focus:outline-none focus:border-blue-400"
                          value={String(form.tdsPercent)}
                          onChange={(e) => setF("tdsPercent", toNumber(e.target.value))}
                        >
                          <option value="0">Select a Tax (0%)</option>
                          <option value="1">1%</option>
                          <option value="2">2%</option>
                          <option value="5">5%</option>
                          <option value="10">10%</option>
                        </select>
                      </td>
                      <td className="px-4 py-2 text-right text-gray-700 align-bottom">
                        {form.tdsType === "TDS" ? "− " : "+ "}
                        {money(formTotals.tdsAmount)}
                      </td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">Adjustment</td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" className="w-24 px-2 py-1 text-right text-sm border border-gray-200 rounded focus:outline-none focus:border-blue-400 bg-white" value={form.adjustment} onChange={(e) => setF("adjustment", toNumber(e.target.value))} />
                      </td>
                    </tr>
                    <tr className="border-t-2 border-gray-300 bg-blue-50/40">
                      <td className="px-4 py-3 font-bold text-gray-900">Total</td>
                      <td className="px-4 py-3 text-right font-bold text-gray-900">{money(formTotals.total)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </Section>

          {/* Bottom action bar */}
          <div className="flex items-center gap-3 mt-2 pt-5 border-t border-gray-200">
            <button type="button" onClick={() => saveBill("OPEN")} disabled={saving} className="flex items-center gap-1.5 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50">
              <Save size={14} />{saving ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => saveBill("DRAFT")} disabled={saving} className="px-5 py-2.5 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50">
              Save as Draft
            </button>
            <button type="button" onClick={backToList} className="px-5 py-2.5 text-sm font-medium text-gray-500 hover:text-gray-800 transition-colors">Cancel</button>
            <p className="ml-auto text-xs text-gray-400">PDF Template: Standard Template <span className="text-blue-600 cursor-pointer hover:underline">Change</span></p>
          </div>
        </div>
      </div>
    );
  }

  // ── DETAIL PAGE ────────────────────────────────────────────────────────────
  if (detailId && selectedBill) {
    const totals = getBillTotals(selectedBill);
    const totalAmount = totals.total > 0 ? totals.total : (selectedBill.serverGrandTotal || 0);
    const balanceDue = Math.max(totalAmount - selectedBill.paymentMade, 0);
    const hasDigitalBillItems = selectedBill.items.some(isDigitalDocumentProduct);
    const hasPhysicalBillItems = selectedBill.items.some((item) => !isDigitalDocumentProduct(item));
    const tabs = [
      ["overview", "Overview"],
      ["items", `Line Items (${selectedBill.items.length})`],
      ["journal", "Journal"],
    ] as const;

    return (
      <div className="space-y-5 pb-6">
        {/* Header card (matches InvoiceDetails) */}
        <div className="flex flex-wrap items-start justify-between gap-3 bg-white rounded-lg border border-gray-200 p-4 sm:p-5">
          <div className="flex items-start gap-4">
            <button onClick={backToList} className="p-2 hover:bg-gray-100 rounded-lg mt-0.5" title="Back to Bills">
              <ArrowLeft size={20} className="text-gray-600" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-3 mb-1.5">
                <h2 className="text-xl font-bold text-gray-900">Bill #{selectedBill.billNumber}</h2>
                <Badge className={`text-xs font-semibold ${STATUS_STYLE[selectedBill.status]}`} variant="outline">{selectedBill.status}</Badge>
                <ThreeWayMatchBadge
                  billId={selectedBill.id}
                  billNumber={selectedBill.billNumber}
                  initialMatch={selectedBill.threeWayMatch ?? null}
                  hasPoLink={Boolean(selectedBill.sourcePurchaseOrderId || selectedBill.orderNumber)}
                  onMatchUpdated={(result) => handleMatchUpdated(selectedBill.id, result)}
                />
              </div>
              <p className="text-sm text-gray-600">Vendor: <span className="font-medium text-gray-900">{selectedBill.vendorName}</span></p>
              {selectedBill.orderNumber && <p className="text-sm text-gray-500">PO Reference: {selectedBill.orderNumber}</p>}
              <p className="text-sm text-gray-600 mt-0.5">
                Total: <span className="font-semibold text-gray-900">{money(totalAmount)}</span>
                <span className="mx-2 text-gray-300">|</span>
                Balance Due: <span className="font-semibold text-blue-700">{money(balanceDue)}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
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
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Bill actions"
                  className="p-2 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50"
                >
                  <MoreVertical size={20} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  disabled={selectedBill.paymentMade > 0 || selectedBill.status === "PAID"}
                  onSelect={() => {
                    if (selectedBill.paymentMade > 0 || selectedBill.status === "PAID") return;
                    navigate(`/transactions/purchase/bills/${selectedBill.id}/edit`);
                  }}
                >
                  <Pencil className="mr-2 h-4 w-4" /> Edit Bill
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleDownloadPdf} disabled={pdfLoading}>
                  <Download className="mr-2 h-4 w-4" />
                  {pdfLoading ? "Generating…" : "Download PDF"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void handleSendBillToVendor(selectedBill)}>
                  <Mail className="mr-2 h-4 w-4" /> Send to Vendor
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => openPaymentMadeForBill(selectedBill)}
                  disabled={selectedBill.status === "PAID"}
                >
                  <CreditCard className="mr-2 h-4 w-4" /> Payment Made
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={markPaid} disabled={selectedBill.status === "PAID"}>
                  Mark as Paid
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={duplicateBill}>
                  <Copy className="mr-2 h-4 w-4" /> Duplicate Bill
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  aria-disabled={selectedBill.paymentMade > 0 || selectedBill.status === "PAID"}
                  title={
                    selectedBill.paymentMade > 0 || selectedBill.status === "PAID"
                      ? "Payment made is done for this bill, so it cannot be deleted."
                      : "Delete this bill"
                  }
                  onSelect={() => void handleDeleteBill(selectedBill, true)}
                  className={
                    selectedBill.paymentMade > 0 || selectedBill.status === "PAID"
                      ? "text-gray-400 opacity-50 cursor-not-allowed focus:text-gray-400"
                      : "text-red-600 focus:text-red-600"
                  }
                >
                  <Trash2 className="mr-2 h-4 w-4" /> Delete Bill
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Underline Tabs */}
        <div className="flex gap-5 border-b border-gray-200 overflow-x-auto">
          {tabs.map(([value, label]) => (
            <button
              key={value}
              onClick={() => setActiveTab(value as typeof activeTab)}
              className={`pb-3 px-1 font-medium text-sm whitespace-nowrap ${activeTab === value ? "text-blue-600 border-b-2 border-blue-600" : "text-gray-600 hover:text-gray-900"}`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Overview Tab */}
        {activeTab === "overview" && (
          <div className="space-y-5">
            {showPdfView ? (
              <div className="bg-white rounded-lg border border-gray-200 p-4 sm:p-5">
                <BillPdfView bill={selectedBill} onMatchUpdated={handleMatchUpdated} />
              </div>
            ) : (
              <>
                {/* 4 Metric Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-1.5">Vendor</p>
                    <p className="text-base font-bold text-gray-900 leading-tight">{selectedBill.vendorName}</p>
                    {selectedBill.vendorGstin && <p className="text-xs text-gray-500 mt-1">GSTIN: {selectedBill.vendorGstin}</p>}
                  </div>
                  <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-1.5">Bill Window</p>
                    <p className="text-base font-bold text-gray-900">{selectedBill.billDate}</p>
                    <p className="text-sm text-gray-500 mt-1">Due {selectedBill.dueDate}</p>
                  </div>
                  <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-1.5">Amount</p>
                    <p className="text-base font-bold text-gray-900">{money(totalAmount)}</p>
                    <p className="text-sm text-gray-500 mt-1">{selectedBill.items.length} item{selectedBill.items.length !== 1 ? "s" : ""}</p>
                  </div>
                  <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-1.5">References</p>
                    {selectedBill.orderNumber && <p className="text-sm font-medium text-gray-900">PO: {selectedBill.orderNumber}</p>}
                    {selectedBill.referenceNumber && <p className="text-xs text-gray-500 mt-0.5">Ref: {selectedBill.referenceNumber}</p>}
                    {!selectedBill.orderNumber && !selectedBill.referenceNumber && <p className="text-sm text-gray-400">—</p>}
                  </div>
                </div>

                {/* Billed From & Delivery Address */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div className="bg-white rounded-lg border border-gray-200 p-5">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-3">BILLED FROM (VENDOR)</p>
                    <p className="font-bold text-gray-900 mb-1">{selectedBill.vendorName}</p>
                    <p className="text-sm text-gray-600 whitespace-pre-line">
                      {selectedBill.vendorBillingAddress || selectedBill.vendorAddress || "No billing address"}
                    </p>
                    {selectedBill.gstTreatment && <p className="text-xs text-gray-500 mt-2">GST Treatment: {selectedBill.gstTreatment}</p>}
                    {selectedBill.sourceOfSupply && <p className="text-xs text-gray-500 mt-0.5">Source of Supply: {selectedBill.sourceOfSupply}</p>}
                  </div>
                  <div className="bg-white rounded-lg border border-gray-200 p-5">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-3">DELIVERY ADDRESS</p>
                    {selectedBill.deliveryLegalName && <p className="font-bold text-gray-900 mb-1">{selectedBill.deliveryLegalName}</p>}
                    <p className="text-sm text-gray-600 whitespace-pre-line">{selectedBill.deliveryAddress || "Organization default address"}</p>
                    {selectedBill.deliveryGstin && <p className="text-xs text-gray-500 mt-2">GSTIN: {selectedBill.deliveryGstin}</p>}
                    {selectedBill.destinationOfSupply && <p className="text-xs text-gray-500 mt-0.5">Destination of Supply: {selectedBill.destinationOfSupply}</p>}
                  </div>
                </div>

                {selectedBill.notes && (
                  <div className="bg-white rounded-lg border border-gray-200 p-5">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-2">NOTES TO VENDOR</p>
                    <p className="text-sm text-gray-600 whitespace-pre-line">{selectedBill.notes}</p>
                  </div>
                )}

                {selectedBill.attachedFiles && selectedBill.attachedFiles.length > 0 && (
                  <div className="bg-white rounded-lg border border-gray-200 p-5">
                    <p className="text-xs uppercase text-gray-400 tracking-wide font-semibold mb-2">ATTACHMENTS</p>
                    <div className="flex flex-wrap gap-2">
                      {selectedBill.attachedFiles.map((f, idx) => (
                        <span key={`${f.name}-${idx}`} className="px-2.5 py-1 text-xs rounded border border-gray-200 bg-gray-50 text-gray-700">
                          {f.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Line Items Tab */}
        {activeTab === "items" && (
          <div className="space-y-5">
            <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[700px]">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200">
                      {[
                        "#",
                        "ITEM / DESCRIPTION",
                        "ACCOUNT",
                        ...(hasPhysicalBillItems ? ["QTY"] : []),
                        ...(hasPhysicalBillItems ? [`RATE (${currencySymbol})`, "DISC %"] : []),
                        ...(hasDigitalBillItems ? [DIGITAL_PRODUCT_HEADERS.provisioning] : []),
                        `TAXABLE (${currencySymbol})`,
                        "GST RATE",
                        `GST (${currencySymbol})`,
                        `AMOUNT (${currencySymbol})`,
                      ].map((h) => (
                        <th key={h} className="px-3 py-3 text-left text-xs font-semibold text-gray-600 whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedBill.items.map((item, index) => {
                      const digital = isDigitalDocumentProduct(item);
                      const base = item.quantity * item.rate;
                      const discountAmount = (base * item.discount) / 100;
                      const taxable = base - discountAmount;
                      const gst = (taxable * item.taxPercent) / 100;
                      return (
                        <tr key={item.id} className="border-b border-gray-100">
                          <td className="px-3 py-3 text-gray-400 text-center">{index + 1}</td>
                          <td className="px-3 py-3 whitespace-pre-wrap">
                            <p className="font-semibold text-gray-900">{item.itemDetails || "—"}</p>
                          </td>
                          <td className="px-3 py-3 text-gray-600">{item.account || "—"}</td>
                          {hasPhysicalBillItems && <td className="px-3 py-3 text-center">{digital ? "—" : item.quantity}</td>}
                          {hasPhysicalBillItems && (digital ? (
                            <>
                              <td className="px-3 py-3 text-center text-gray-400">—</td>
                              <td className="px-3 py-3 text-center text-gray-400">—</td>
                            </>
                          ) : (
                            <>
                              <td className="px-3 py-3 text-right">{item.rate.toFixed(2)}</td>
                              <td className="px-3 py-3 text-center text-gray-500">{item.discount > 0 ? `${item.discount}%` : "—"}</td>
                            </>
                          ))}
                          {hasDigitalBillItems && <td className="px-3 py-3 text-center text-gray-600">{digital ? getDocumentProductPresentation(item, { quantity: item.quantity }).provisioningTime : "—"}</td>}
                          <td className="px-3 py-3 text-right">{taxable.toFixed(2)}</td>
                          <td className="px-3 py-3 text-center">{item.taxPercent}%</td>
                          <td className="px-3 py-3 text-right">{gst.toFixed(2)}</td>
                          <td className="px-3 py-3 text-right font-semibold text-gray-900">{(taxable + gst).toFixed(2)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Summary */}
            <div className="flex justify-end">
              <div className="w-full sm:w-96 bg-white rounded-lg border border-gray-200 overflow-hidden text-sm">
                <table className="w-full">
                  <tbody>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-500">Gross Subtotal</td>
                      <td className="px-4 py-2.5 text-right">{money(totals.grossSubtotal)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 font-medium text-gray-800">Total Taxable Value</td>
                      <td className="px-4 py-2.5 text-right font-medium">{money(totals.subtotal)}</td>
                    </tr>
                    {totals.gstSlabs.length > 0 ? (
                      totals.gstSlabs.map((slab) => (
                        <>
                          <tr key={`det-cgst-${slab.rate}`} className="border-b border-gray-100">
                            <td className="px-4 py-2 text-gray-500 pl-6">CGST ({slab.rate / 2}%)</td>
                            <td className="px-4 py-2 text-right text-gray-700">{money(slab.cgst)}</td>
                          </tr>
                          <tr key={`det-sgst-${slab.rate}`} className="border-b border-gray-100">
                            <td className="px-4 py-2 text-gray-500 pl-6">SGST ({slab.rate / 2}%)</td>
                            <td className="px-4 py-2 text-right text-gray-700">{money(slab.sgst)}</td>
                          </tr>
                        </>
                      ))
                    ) : (
                      <>
                        <tr className="border-b border-gray-100">
                          <td className="px-4 py-2 text-gray-500 pl-6">CGST</td>
                          <td className="px-4 py-2 text-right text-gray-700">{money(totals.cgst)}</td>
                        </tr>
                        <tr className="border-b border-gray-100">
                          <td className="px-4 py-2 text-gray-500 pl-6">SGST</td>
                          <td className="px-4 py-2 text-right text-gray-700">{money(totals.sgst)}</td>
                        </tr>
                      </>
                    )}
                    {totals.tdsAmount > 0 && (
                      <tr className="border-b border-gray-100">
                        <td className="px-4 py-2.5 text-gray-500">{selectedBill.tdsType} ({selectedBill.tdsPercent || 0}%)</td>
                        <td className="px-4 py-2.5 text-right">{selectedBill.tdsType === "TDS" ? "−" : "+"}{money(totals.tdsAmount)}</td>
                      </tr>
                    )}
                    {selectedBill.adjustment !== 0 && (
                      <tr className="border-b border-gray-100">
                        <td className="px-4 py-2.5 text-gray-500">Adjustment</td>
                        <td className="px-4 py-2.5 text-right">{money(selectedBill.adjustment)}</td>
                      </tr>
                    )}
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-500">Payment Made (−)</td>
                      <td className="px-4 py-2.5 text-right text-emerald-700 font-medium">{money(selectedBill.paymentMade)}</td>
                    </tr>
                    <tr className="bg-blue-50">
                      <td className="px-4 py-3 font-bold text-gray-900">Balance Due</td>
                      <td className="px-4 py-3 text-right font-bold text-blue-700">{money(balanceDue)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Journal Tab */}
        {activeTab === "journal" && (
          <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/70">
              <p className="text-xs font-bold uppercase tracking-widest text-gray-700">Journal Entry</p>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs font-bold uppercase text-gray-500">Account</TableHead>
                    <TableHead className="text-xs font-bold uppercase text-gray-500 text-right">Debit ({currencySymbol})</TableHead>
                    <TableHead className="text-xs font-bold uppercase text-gray-500 text-right">Credit ({currencySymbol})</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(() => {
                    const accountMap = new Map<string, number>();
                    selectedBill.items.forEach((item) => {
                      const base = item.quantity * item.rate;
                      const discountAmount = (base * item.discount) / 100;
                      const taxable = base - discountAmount;
                      const key = item.account || "Purchase Account";
                      accountMap.set(key, (accountMap.get(key) || 0) + taxable);
                    });
                    return Array.from(accountMap.entries()).map(([account, amount]) => (
                      <TableRow key={account}>
                        <TableCell className="text-sm text-gray-800">{account}</TableCell>
                        <TableCell className="text-right text-sm">{amount.toFixed(2)}</TableCell>
                        <TableCell className="text-right text-sm text-gray-400">—</TableCell>
                      </TableRow>
                    ));
                  })()}
                  <TableRow>
                    <TableCell className="text-sm text-gray-800">Input SGST</TableCell>
                    <TableCell className="text-right text-sm">{totals.sgst.toFixed(2)}</TableCell>
                    <TableCell className="text-right text-sm text-gray-400">—</TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell className="text-sm text-gray-800">Input CGST</TableCell>
                    <TableCell className="text-right text-sm">{totals.cgst.toFixed(2)}</TableCell>
                    <TableCell className="text-right text-sm text-gray-400">—</TableCell>
                  </TableRow>
                  <TableRow className="bg-gray-50">
                    <TableCell className="text-sm font-semibold text-gray-800">Accounts Payable</TableCell>
                    <TableCell className="text-right text-sm text-gray-400">—</TableCell>
                    <TableCell className="text-right text-sm font-semibold">{totalAmount.toFixed(2)}</TableCell>
                  </TableRow>
                  <TableRow className="bg-blue-50/50">
                    <TableCell className="text-sm font-bold text-gray-900 py-3">Total</TableCell>
                    <TableCell className="text-right text-sm font-bold py-3">{totalAmount.toFixed(2)}</TableCell>
                    <TableCell className="text-right text-sm font-bold py-3">{totalAmount.toFixed(2)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── LIST PAGE (matches InvoicePage) ────────────────────────────────────────
  const filteredBills = bills.filter((b) => {
    if (statusFilter !== "all" && b.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (b.billNumber ?? "").toLowerCase().includes(q) ||
      (b.vendorName ?? "").toLowerCase().includes(q) ||
      (b.referenceNumber ?? "").toLowerCase().includes(q) ||
      (b.orderNumber ?? "").toLowerCase().includes(q)
    );
  });

  const parseBillDueTime = (due: string): number | null => {
    const iso = indianToIso(due);
    if (!iso) return null;
    const t = new Date(`${iso}T00:00:00`).getTime();
    return Number.isNaN(t) ? null : t;
  };
  const todayStart = new Date(`${todayIso()}T00:00:00`).getTime();
  const in30Days = todayStart + 30 * 24 * 60 * 60 * 1000;
  const paymentSummary = bills.reduce(
    (acc, bill) => {
      const computed = getBillTotals(bill).total;
      const total = computed > 0 ? computed : (bill.serverGrandTotal || 0);
      const balance = bill.status === "PAID" ? 0 : Math.max(total - (bill.paymentMade || 0), 0);
      if (balance <= 0 || bill.status === "DRAFT") return acc;
      acc.totalOutstanding += balance;
      const dueTs = parseBillDueTime(bill.dueDate);
      if (dueTs !== null) {
        if (dueTs === todayStart) acc.dueToday += balance;
        if (dueTs >= todayStart && dueTs <= in30Days) acc.dueWithin30Days += balance;
        if (dueTs < todayStart) acc.overdue += balance;
      }
      return acc;
    },
    { totalOutstanding: 0, dueToday: 0, dueWithin30Days: 0, overdue: 0 },
  );

  const exportBillsCsv = () => {
    const headers = ["Bill Date", "Bill #", "Order #", "Reference #", "Vendor", "Status", "Due Date", "Total Amount", "Payment Made", "Balance Due"];
    const rows = filteredBills.map((b) => {
      const computed = getBillTotals(b).total;
      const total = computed > 0 ? computed : (b.serverGrandTotal || 0);
      const bal = Math.max(total - (b.paymentMade || 0), 0);
      return [b.billDate, b.billNumber, b.orderNumber, b.referenceNumber, b.vendorName, b.status, b.dueDate, total.toFixed(2), (b.paymentMade || 0).toFixed(2), bal.toFixed(2)];
    });
    const csv = [headers, ...rows].map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vendor-bills-${todayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6" onClick={() => setHeaderMenuOpen(false)}>
      {/* Header (matches InvoicePage) */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-gray-500 mb-1">Create and manage vendor bills</p>
          <h1 className="text-2xl font-bold text-gray-900">Bills</h1>
        </div>
        <div className="flex items-center gap-2 relative" onClick={(e) => e.stopPropagation()}>
          <Button className="bg-blue-600 hover:bg-blue-700 text-white" onClick={() => navigate("/transactions/purchase/bills/create")}>
            <Plus className="mr-2 h-4 w-4" /> New Bill
          </Button>
          <button
            type="button"
            onClick={() => setHeaderMenuOpen((v) => !v)}
            className="p-2 hover:bg-gray-100 rounded-lg"
            aria-label="Bills options"
          >
            <MoreVertical size={20} className="text-gray-600" />
          </button>
          {headerMenuOpen && (
            <div className="absolute right-0 top-full mt-2 w-48 bg-white border border-gray-200 rounded-lg shadow-lg py-2 z-50">
              <button
                onClick={() => { navigate("/transactions/purchase/bills/create"); setHeaderMenuOpen(false); }}
                className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
              >
                <Plus size={16} /> New Bill
              </button>
              <button
                onClick={() => { exportBillsCsv(); setHeaderMenuOpen(false); }}
                className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
              >
                <FileDown size={16} /> Export CSV
              </button>
            </div>
          )}
        </div>
      </div>

      {loadingBills && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-800">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Syncing vendor bills from server…</span>
        </div>
      )}

      {billsLoadError && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{billsLoadError}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-7 border-red-200 bg-white text-red-700 hover:bg-red-100"
            onClick={() => void loadBills()}
          >
            <RefreshCw className="mr-1.5 h-3 w-3" /> Retry
          </Button>
        </div>
      )}

      {/* Search & Status filter (matches InvoicePage) */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bills, vendor, PO, reference..."
            className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:outline-none focus:border-blue-500"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as "all" | BillStatus)}
          className="px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white"
        >
          <option value="all">All statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="PENDING">Pending</option>
          <option value="OPEN">Open</option>
          <option value="PAID">Paid</option>
        </select>
      </div>

      {/* Payment Summary (matches InvoicePage) */}
      <div className="bg-slate-50/80 border border-gray-200 rounded-lg px-5 py-4">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 mb-3">
          PAYMENT SUMMARY
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-center">
          <div className="flex items-center gap-3.5 pr-4 lg:border-r lg:border-gray-200">
            <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <ArrowUpRight size={18} />
            </div>
            <div>
              <p className="text-xs font-medium text-gray-500">Total Outstanding Payables</p>
              <p className="text-base font-bold text-gray-900 mt-0.5">{money(paymentSummary.totalOutstanding)}</p>
            </div>
          </div>
          <div className="lg:px-4 lg:border-r lg:border-gray-200">
            <p className="text-xs font-medium text-gray-500">Due Today</p>
            <p className="text-base font-semibold text-amber-600 mt-0.5">{money(paymentSummary.dueToday)}</p>
          </div>
          <div className="lg:px-4 lg:border-r lg:border-gray-200">
            <p className="text-xs font-medium text-gray-500">Due Within 30 Days</p>
            <p className="text-base font-semibold text-gray-900 mt-0.5">{money(paymentSummary.dueWithin30Days)}</p>
          </div>
          <div className="lg:pl-4">
            <p className="text-xs font-medium text-gray-500">Overdue Bills</p>
            <p className="text-base font-semibold text-gray-900 mt-0.5">{money(paymentSummary.overdue)}</p>
          </div>
        </div>
      </div>

      {/* Table (matches InvoicePage) */}
      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
        {filteredBills.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-gray-400 mb-4">
              {search.trim() || statusFilter !== "all" ? "No bills match your filters" : "No bills found"}
            </p>
            <button
              onClick={() => navigate("/transactions/purchase/bills/create")}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg font-medium text-sm"
            >
              <Plus size={16} /> Create Bill
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  {[
                    "DATE",
                    "BILL #",
                    "ORDER #",
                    "VENDOR",
                    "STATUS",
                    "3-WAY MATCH",
                    "DUE DATE",
                    "TOTAL AMOUNT",
                    "PAYMENT MADE",
                    "BALANCE DUE",
                    "ACTIONS",
                  ].map((heading) => (
                    <th
                      key={heading}
                      className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase tracking-wider whitespace-nowrap"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredBills.map((bill) => {
                  const computedTotal = getBillTotals(bill).total;
                  const total = computedTotal > 0 ? computedTotal : (bill.serverGrandTotal || 0);
                  const balanceDue = Math.max(total - (bill.paymentMade || 0), 0);
                  return (
                    <tr
                      key={bill.id}
                      className="border-b border-gray-200 hover:bg-gray-50/50 cursor-pointer"
                      onClick={() => navigate(`/transactions/purchase/bills/${bill.id}`)}
                    >
                      <td className="px-4 py-3 text-sm text-gray-600 whitespace-nowrap">{bill.billDate}</td>
                      <td className="px-4 py-3 text-sm">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/transactions/purchase/bills/${bill.id}`);
                          }}
                          className="text-blue-600 hover:underline font-semibold"
                        >
                          {bill.billNumber}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-600 whitespace-nowrap">{bill.orderNumber || "—"}</td>
                      <td className="px-4 py-3 text-sm text-gray-900 font-medium">{bill.vendorName}</td>
                      <td className="px-4 py-3 text-sm">
                        <Badge className={`text-xs font-semibold ${STATUS_STYLE[bill.status]}`} variant="outline">{bill.status}</Badge>
                      </td>
                      <td className="px-4 py-3 text-sm" onClick={(e) => e.stopPropagation()}>
                        <ThreeWayMatchBadge
                          billId={bill.id}
                          billNumber={bill.billNumber}
                          initialMatch={bill.threeWayMatch ?? null}
                          hasPoLink={Boolean(bill.sourcePurchaseOrderId || bill.orderNumber)}
                          compact
                          onMatchUpdated={(result) => handleMatchUpdated(bill.id, result)}
                        />
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-600 whitespace-nowrap">{bill.dueDate}</td>
                      <td className="px-4 py-3 text-sm font-medium text-gray-900 whitespace-nowrap">{money(total)}</td>
                      <td className="px-4 py-3 text-sm font-medium text-emerald-700 whitespace-nowrap">{money(bill.paymentMade || 0)}</td>
                      <td className="px-4 py-3 text-sm font-semibold text-gray-900 whitespace-nowrap">{money(balanceDue)}</td>
                      <td className="px-4 py-3 text-sm" onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              title="Actions"
                              className="p-1.5 hover:bg-gray-100 rounded"
                            >
                              <MoreVertical size={16} className="text-gray-600" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem onSelect={() => navigate(`/transactions/purchase/bills/${bill.id}`)}>
                              <Eye className="mr-2 h-4 w-4" /> View Details
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={bill.paymentMade > 0 || bill.status === "PAID"}
                              onSelect={() => {
                                if (bill.paymentMade > 0 || bill.status === "PAID") return;
                                navigate(`/transactions/purchase/bills/${bill.id}/edit`);
                              }}
                            >
                              <Pencil className="mr-2 h-4 w-4" /> Edit Bill
                            </DropdownMenuItem>
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>Update Status</DropdownMenuSubTrigger>
                              <DropdownMenuSubContent>
                                <DropdownMenuItem onSelect={() => updateBillStatus(bill, "DRAFT")}>
                                  Draft
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => updateBillStatus(bill, "PENDING")}>
                                  Pending
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => updateBillStatus(bill, "PAID")}>
                                  Paid
                                </DropdownMenuItem>
                              </DropdownMenuSubContent>
                            </DropdownMenuSub>
                            <DropdownMenuItem
                              onSelect={() => {
                                void generateBillPdf({
                                  billNumber: bill.billNumber,
                                  orderNumber: bill.orderNumber,
                                  referenceNumber: bill.referenceNumber,
                                  vendorName: bill.vendorName,
                                  vendorAddress: bill.vendorAddress,
                                  billDate: bill.billDate,
                                  dueDate: bill.dueDate,
                                  paymentTerms: bill.paymentTerms,
                                  reverseCharge: bill.reverseCharge,
                                  status: bill.status,
                                  notes: bill.notes,
                                  paymentMade: bill.paymentMade,
                                  adjustment: bill.adjustment,
                                  items: bill.items,
                                }).catch(() => toast({ title: "PDF failed" }));
                              }}
                            >
                              <Download className="mr-2 h-4 w-4" /> Download PDF
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void handleSendBillToVendor(bill)}>
                              <Mail className="mr-2 h-4 w-4" /> Send to Vendor
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => openPaymentMadeForBill(bill)}
                              disabled={bill.status === "PAID"}
                            >
                              <CreditCard className="mr-2 h-4 w-4" /> Payment Made
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              aria-disabled={bill.paymentMade > 0 || bill.status === "PAID"}
                              title={
                                bill.paymentMade > 0 || bill.status === "PAID"
                                  ? "Payment made is done for this bill, so it cannot be deleted."
                                  : "Delete this bill"
                              }
                              onSelect={() => void handleDeleteBill(bill)}
                              className={
                                bill.paymentMade > 0 || bill.status === "PAID"
                                  ? "text-gray-400 opacity-50 cursor-not-allowed focus:text-gray-400"
                                  : "text-red-600 focus:text-red-600"
                              }
                            >
                              <Trash2 className="mr-2 h-4 w-4" /> Delete Bill
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
