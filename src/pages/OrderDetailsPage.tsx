import { useState, useRef, useEffect, useMemo } from "react";
import { countWords, enforceMaxWords, MAX_CANCELLATION_REASON_WORDS, resolveTrackingLink } from "@/lib/utils";
import { useParams, useLocation, useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { Building2, Mail, Phone, Truck, UserRound } from "lucide-react";
import { useMyOrders, isOrderAssignmentCompleted } from "@/contexts/MyOrdersContext";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { getClientForPortal, getClients } from "@/lib/clientStore";
import { getPortalUsersByClient } from "@/lib/portalUserStore";
import { getUsers, NIDO_USERS_EVENT, type NidoUser } from "@/lib/nidoUsersStore";
import { loadNidoUsersFromSupabase } from "@/lib/nidoUsersApi";
import { hasAuthenticatedSupabaseSession } from "@/lib/financeApi";
import {
  appendOrderNoteInSupabase,
  loadOrderByNumberFromSupabase,
  loadOrderNotesFromSupabase,
  updateOrderAssignmentInSupabase,
  updateOrderStatusInSupabase,
} from "@/lib/ordersApi";
import { supabase } from "@/lib/supabase";
import { invalidateEgressCache } from "@/lib/egressCache";
import {
  getLiveAssignmentConfig,
  hydrateLiveAssignmentConfigFromSupabase,
  LIVE_ASSIGNMENT_UPDATED_EVENT,
  resolveAndAssignOrderLive,
  resolveAndAssignPurchaseOrderLive,
} from "@/lib/liveAssignmentStore";
import { sortByDropdownLabel } from "@/lib/alphabeticalDropdowns";
import { dispatchPlatformEmail } from "@/lib/emailDispatchApi";
import { sendOrderShippedEmail } from "@/lib/orderConfirmationEmail";
import { getVendorById, replaceVendorsFromSupabase } from "@/lib/vendorDataStore";
import { getCatalogProducts, normalizeCatalogProductName } from "@/lib/catalogStore";
import { loadVendorsFromSupabase } from "@/lib/vendorsApi";
import { loadVendorProductsFromSupabase } from "@/lib/vendorProductsApi";
import {
  canCancelOrderByPurchaseOrders,
  CLIENT_PHYSICAL_ORDER_CANCEL_WINDOW_MS,
  getOrderCreatedTimestampMs,
  isWithinClientCancellationWindow,
} from "@/lib/orderCancellationEligibility";
import { getInvoiceById, getInvoices, hydrateInvoicesFromSupabase, isInvoicesHydrated } from "@/lib/invoiceStore";
import { loadClientInvoiceByIdFromSupabase } from "@/lib/financeApi";
import { autoGenerateProformaInvoiceForOrderItem } from "@/lib/autoProformaInvoice";
import { downloadInvoicePdf } from "@/lib/invoicePdf";
import { savePO, generatePoNumber, updatePO, updatePOAndPersist, appendPOActivity, getAllPOs, deleteDraftPO, cancelDraftPOsForOrder, removeSubOrderFromDraftPOs, getPOAggregateAfterLineCancellation, formatVendorOrderNumber, type StoredPO, type POLineItem } from "@/lib/purchaseOrderStore";
import { cancelPOInSupabase, createDraftPOsForOrderInSupabase, loadPurchaseOrderByNumberFromSupabase, loadPurchaseOrderHistoryFromSupabase, loadPurchaseOrdersFromSupabase, raisePOAndConsumeStockInSupabase, savePOToSupabase } from "@/lib/purchaseOrdersApi";
import { cancelProcurementOrderItemInSupabase, reassignProcurementItemVendorInSupabase, updateProcurementOrderItemStatusInSupabase } from "@/lib/itemLifecycleApi";
import { createDraftRenewalForActivatedItem } from "@/lib/stage6hOperationalApi";
import {
  completeReturnPickupInSupabase,
  loadReturnRequestsFromSupabase,
  requestItemReturnInSupabase,
  reviewReturnRequestInSupabase,
  scheduleReturnPickupInSupabase,
} from "@/lib/returnsApi";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import { convertReservedToAllocated, releaseVendorReservation, restoreAllocatedPhysicalStock } from "@/lib/vendorStore";
import { attachPOPdfToPO, downloadDataUri, downloadPOPdf, getPODataUri } from "@/lib/generatePO";
import { getClientSLA } from "@/lib/slaEngine";
import { computeSLAStatus, parseLooseDate, type SLAStatus } from "@/lib/slaUtils";
import ProductConfigurationSummary from "@/components/shared/ProductConfigurationSummary";
import OrderDetailsSummaryCard from "@/pages/OrderDetailsSummaryCard";
import {
  calculateRemainingOrderPricing,
  getOrderLineUnitPriceInclusive,
  getOrderSubOrderId,
} from "@/lib/orderPricing";
import { formatCurrency } from "@/lib/formatters";
import { getNotePresentation, isProvisionedOrDeliveredStatusNote, isVendorOrderOnlyNote, sortNotesSequentially } from "@/lib/notePresentation";
import { getEffectiveTaxPctForCategory } from "@/lib/taxEngine";
import { getCartTaxRate } from "@/lib/vendorCartPricing";
import { releaseStock, consumeStockForPO } from "@/lib/stockEngine";
import {
  computeClientSellingPriceExclGst,
  computeVendorComparisons,
  getLandedCost,
  getVendorCommonSettings,
  type VendorComparisonRow,
} from "@/lib/priceEngineStore";
import { getPrefix } from "@/lib/configService";
import { createApprovalRequest, cancelApprovalRequestsForReference, loadApprovalBootstrap } from "@/lib/approvalEngine";
import {
  deriveMasterOrderFulfillmentStatus,
  syncMasterOrderFulfillmentStatus,
  type FulfillmentStatus,
} from "@/lib/orderFulfillmentStatus";
import {
  getAvailabilityLabel,
  getProductCommercialTerms,
} from "@/lib/productCommercialTerms";
import { formatLeadTimeByType, getProductType, isPhysicalOrHybridProduct } from "@/lib/productTypeRules";
import { getOrderProductTypeMetadata } from "@/lib/orderProductType";
import { DIGITAL_PRODUCT_HEADERS, getDocumentProductPresentation, isDigitalDocumentProduct } from "@/lib/productDocumentRules";
import {
  deriveDigitalFulfillmentStatus,
  formatPartiallyProvisionedStatus,
  getDigitalFulfillmentStatusIndex,
  getDigitalFulfillmentStatusSequence,
  hasDigitalLicenseBeenProvisioned,
} from "@/lib/digitalFulfillmentStatuses";
import { toast } from "sonner";
import {
  appendOrderActivity,
  appendOrderActivityOnce,
  createActivityNote,
  formatClientNoteActor,
  getActivityActor,
  type ActivityNote,
} from "@/lib/orderActivityStore";

// ── Mock Data ─────────────────────────────────────────────────────────────────
const VENDOR_POOL = [
  { id: "VA", name: "Vendor A", location: "Bengaluru, Karnataka", color: "#e6a817", rating: 4.6, deliveryDays: "3 - 4 Days", pricePerUnit: 120, gstin: "29ABCDE1234F1Z5", onTimeDelivery: "95%", qualityRating: "4.5 / 5", totalOrders: 152 },
  { id: "VB", name: "Vendor B", location: "Mumbai, Maharashtra", color: "#2b6cb0", rating: 4.2, deliveryDays: "5 - 6 Days", pricePerUnit: 115, gstin: "27BCDFE5678G2Z1", onTimeDelivery: "89%", qualityRating: "4.2 / 5", totalOrders: 98 },
  { id: "VC", name: "Vendor C", location: "Pune, Maharashtra", color: "#276749", rating: 4.0, deliveryDays: "2 - 3 Days", pricePerUnit: 125, gstin: "27CDEFG9012H3Z4", onTimeDelivery: "82%", qualityRating: "4.0 / 5", totalOrders: 74 },
  { id: "VD", name: "Vendor D", location: "Delhi, NCR", color: "#6b21a8", rating: 3.8, deliveryDays: "4 - 5 Days", pricePerUnit: 110, gstin: "07DEFGH3456I4Z7", onTimeDelivery: "78%", qualityRating: "3.8 / 5", totalOrders: 61 },
];


// Documents and notes start empty; users add them interactively
const INITIAL_DOCS: {
  id: string;
  name: string;
  ext: string;
  size: string;
  type: string;
  uploadedBy: string;
  uploadedOn: string;
  description: string;
  dataUrl?: string;
  passwordHash?: string;
}[] = [];
type OrderNote = ActivityNote;
const INITIAL_NOTES: OrderNote[] = [];
const DOCUMENT_GRID_COLUMNS = "minmax(220px, 1.5fr) minmax(110px, 0.8fr) minmax(160px, 1fr) minmax(120px, 0.9fr) minmax(220px, 2fr) 64px";

const ALL_STATUS_MAP = {
  Pending: { bg: "#f9fafb", color: "#6b7280", border: "#e5e7eb" },
  Confirmed: { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
  Processing: { bg: "#faf5ff", color: "#6b21a8", border: "#d8b4fe" },
  "Pending Shipping": { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
  Shipped: { bg: "#eff6ff", color: "#1e40af", border: "#bfdbfe" },
  Delivered: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  "Return Request Raised": { bg: "#f5f3ff", color: "#6d28d9", border: "#ddd6fe" },
  "Return Request Accepted": { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
  "Return Approved": { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
  "Pickup Scheduled": { bg: "#eff6ff", color: "#1d4ed8", border: "#bfdbfe" },
  "Pickup Done": { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
  "Partially Shipped": { bg: "#eff6ff", color: "#1e40af", border: "#bfdbfe" },
  "Partially Delivered": { bg: "#ecfdf5", color: "#065f46", border: "#6ee7b7" },
  Provisioning: { bg: "#eff6ff", color: "#1d4ed8", border: "#bfdbfe" },
  "Partially Provisioned": { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
  Provisioned: { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
  Activated: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  "Activated & Completed": { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Completed: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
};

const DOC_ICON = {
  pdf: { bg: "#fee2e2", color: "#dc2626", label: "PDF" },
  xlsx: { bg: "#d1fae5", color: "#059669", label: "XLS" },
  docx: { bg: "#dbeafe", color: "#2563eb", label: "DOC" },
  png: { bg: "#fef9c3", color: "#ca8a04", label: "IMG" },
  jpg: { bg: "#fef9c3", color: "#ca8a04", label: "IMG" },
};
const getDocIcon = ext => DOC_ICON[ext?.toLowerCase()] || { bg: "#f3f4f6", color: "#6b7280", label: ext?.toUpperCase() || "FILE" };

// ── Shared UI Helpers ─────────────────────────────────────────────────────────
function DocTypeIcon({ ext, size = 38 }) {
  const ic = getDocIcon(ext);
  return (
    <div style={{ width: size, height: size, borderRadius: 6, background: ic.bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, color: ic.color, flexShrink: 0 }}>
      {ic.label}
    </div>
  );
}

function Avatar({ initial, color, size = 28 }) {
  return (
    <div style={{ width: size, height: size, borderRadius: "50%", background: color, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: size * 0.38, fontWeight: 700, flexShrink: 0 }}>
      {initial}
    </div>
  );
}

function StatusPill({ status, compact = false }) {
  const baseStatus = String(status || "").replace(/\s+\([^)]*\)$/, "");
  const s = ALL_STATUS_MAP[status] || ALL_STATUS_MAP[baseStatus] || { bg: "#f9fafb", color: "#374151", border: "#e5e7eb" };
  return <span style={{ padding: compact ? "3px 7px" : "4px 11px", borderRadius: 14, fontSize: compact ? 11 : 12.5, fontWeight: 500, background: s.bg, color: s.color, border: `1px solid ${s.border}`, whiteSpace: compact ? "normal" : "nowrap", overflowWrap: compact ? "anywhere" : undefined, lineHeight: compact ? 1.25 : undefined, textAlign: compact ? "center" : undefined, display: "inline-block", maxWidth: compact ? "100%" : undefined, boxSizing: "border-box" }}>{status}</span>;
}

function StarRating({ rating, max = 5 }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 1 }}>
      {Array.from({ length: max }).map((_, i) => {
        const filled = i < Math.floor(rating);
        const half = !filled && i < rating;
        return (
          <span key={i} style={{ color: filled || half ? "#f59e0b" : "#d1d5db", fontSize: 13 }}>
            {filled ? "★" : half ? "⯨" : "★"}
          </span>
        );
      })}
      <span style={{ fontSize: 12.5, color: "#374151", fontWeight: 600, marginLeft: 4 }}>{rating}</span>
    </span>
  );
}

const lbSt = { display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 };
const inSt: any = { width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box", outline: "none" };

// ── Overlay / ModalBox helpers ────────────────────────────────────────────────
function Overlay({ children, onClose, closeOnBackdrop = true }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={closeOnBackdrop ? onClose : undefined}>
      <div onClick={e => e.stopPropagation()}>{children}</div>
    </div>
  );
}
function ModalBox({ title, onClose, children, width = 440 }) {
  return (
    <div style={{ background: "hsl(var(--card))", borderRadius: 12, width, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid hsl(var(--border))" }}>
        <span style={{ fontSize: 15, fontWeight: 700, color: "hsl(var(--foreground))" }}>{title}</span>
        <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "hsl(var(--muted-foreground))" }}>×</button>
      </div>
      {children}
    </div>
  );
}
function ModalFooter({ onCancel, onSave, saveLabel = "Save", skipConfirmation = false }) {
  return (
    <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
      <button onClick={onCancel} style={{ flex: 1, padding: "9px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Cancel</button>
      <button onClick={onSave} data-confirmation-skip={skipConfirmation ? "" : undefined} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>{saveLabel}</button>
    </div>
  );
}

// ── Vendor Selection Modal (popup) — uses Price Engine top-4 ─────────────────
/**
 * Returns the full vendor stock capacity for a product as originally entered,
 * regardless of how much the shop/cart has reserved so far.
 *
 * The shop's reserveStock() deducts from vendorStore live stock each time a
 * client adds to cart / places an order. For Vendor Selection (Nido-internal),
 * we need the original capacity: live stock + everything reserved across all
 * active (non-cancelled) orders for this product from this vendor.
 */
function getFullVendorStock(vendorId: string, masterProductCode: string, liveStock: number): number {
  try {
    const orders = JSON.parse(localStorage.getItem("nido_my_orders") || "[]");
    let totalReserved = 0;
    for (const order of orders) {
      if (order.status === "Cancelled") continue;
      for (const item of (order.cartItems || [])) {
        if (item.productCode !== masterProductCode) continue;
        for (const alloc of (item.vendorAllocations || [])) {
          if (alloc.vendorId === vendorId) {
            totalReserved += (alloc.allocated || 0);
          }
        }
      }
      }
    return liveStock + totalReserved;
  } catch {
    return liveStock;
  }
}

function VendorSelectionModal({ sub, clientId = "", selectedVendorId, excludedVendorIds = [], onSelect, onClose }) {
  const isDigital = isDigitalDocumentProduct(sub);
  const digitalProductType = getProductType(sub.commercialTerms?.productType || sub.productType);
  const clientConfigEntries = useMemo(
    () =>
      Object.entries((sub.configuration || {}) as Record<string, string>).filter(
        ([k, v]) => Boolean(k && v),
      ),
    [sub.configuration],
  );

  const [vendorHydrationTick, setVendorHydrationTick] = useState(0);
  useEffect(() => {
    let active = true;
    const bump = () => {
      if (active) setVendorHydrationTick((t) => t + 1);
    };
    window.addEventListener("nidoVendorsUpdated", bump);
    window.addEventListener("vendorProductsUpdated", bump);
    void Promise.allSettled([
      loadVendorsFromSupabase().then((rows) => {
        if (Array.isArray(rows)) replaceVendorsFromSupabase(rows);
      }),
      loadVendorProductsFromSupabase(true),
    ]).then(bump);
    return () => {
      active = false;
      window.removeEventListener("nidoVendorsUpdated", bump);
      window.removeEventListener("vendorProductsUpdated", bump);
    };
  }, []);

  const comparisons: VendorComparisonRow[] = useMemo(() => {
    if (!sub.productCode) return [];
    return computeVendorComparisons(sub.productCode, sub.category, true)
      .filter(vendor => !excludedVendorIds.includes(vendor.vendorId))
      .slice(0, 4);
  }, [sub.productCode, sub.category, excludedVendorIds, vendorHydrationTick]);

  const getVendorConfigAdjustment = (c: VendorComparisonRow): number => {
    if (!isDigital || clientConfigEntries.length === 0) return 0;
    const vendorVars = Array.isArray(c.variations) ? c.variations : [];
    if (vendorVars.length === 0) return Number(sub.configurationPriceAdjustment) || 0;
    let totalAdj = 0;
    for (const [cfgName, cfgVal] of clientConfigEntries) {
      const matchedVar = vendorVars.find(
        (v) => v.name.trim().toLowerCase() === cfgName.trim().toLowerCase(),
      );
      if (!matchedVar) continue;
      const valLower = String(cfgVal).trim().toLowerCase();
      const matchedOpt = (matchedVar.options || []).find((opt) => {
        const optLower = opt.label.trim().toLowerCase();
        return optLower === valLower || valLower.startsWith(optLower);
      });
      if (matchedOpt) totalAdj += Number(matchedOpt.priceAdjustment) || 0;
    }
    return totalAdj;
  };

  const getVendorLandedCost = (c: VendorComparisonRow): number => {
    const configAdj = getVendorConfigAdjustment(c);
    const effectiveVendorPrice = Math.max(0, c.basePrice + configAdj);
    const effectiveVendorLandedCost =
      configAdj !== 0 || isDigital
        ? getLandedCost(effectiveVendorPrice, getVendorCommonSettings(c.vendorId), sub.category || "")
        : c.landedCostPerUnit;
    return effectiveVendorLandedCost > 0 ? effectiveVendorLandedCost : effectiveVendorPrice;
  };

  const getClientSellingUnitPrice = (c: VendorComparisonRow): number => {
    const effectiveVendorLandedCost = getVendorLandedCost(c);
    return clientId
      ? computeClientSellingPriceExclGst(
          clientId,
          sub.productCode || "",
          sub.category || "",
          effectiveVendorLandedCost,
        )
      : effectiveVendorLandedCost;
  };

  const validateDigitalVendor = (c: VendorComparisonRow): { ok: boolean; missing: string[]; reason: string } => {
    if (!isDigital) return { ok: true, missing: [], reason: "" };
    if (clientConfigEntries.length === 0) {
      return { ok: true, missing: [], reason: "" };
    }
    const vendorVars = Array.isArray(c.variations) ? c.variations : [];
    const missing: string[] = [];
    for (const [cfgName, cfgVal] of clientConfigEntries) {
      const matchedVar = vendorVars.find(
        (v) => v.name.trim().toLowerCase() === cfgName.trim().toLowerCase(),
      );
      if (!matchedVar) {
        missing.push(`${cfgName}: ${cfgVal}`);
        continue;
      }
      const valLower = String(cfgVal).trim().toLowerCase();
      const matchedOpt = (matchedVar.options || []).find((opt) => {
        const optLower = opt.label.trim().toLowerCase();
        return optLower === valLower || valLower.startsWith(optLower);
      });
      if (!matchedOpt) {
        missing.push(`${cfgName}: ${cfgVal}`);
      }
    }
    if (missing.length > 0) {
      return {
        ok: false,
        missing,
        reason: `Selected configuration (${missing.join(", ")}) is not available with this vendor.`,
      };
    }
    return { ok: true, missing: [], reason: "" };
  };

  // Digital products always have unlimited stock; physical products use vendor stock.
  const getVendorStock = (c: VendorComparisonRow): number =>
    isDigital ? Math.max(sub.qty, 999999) : c.stock;

  const fmt = (n: number) =>
    "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // On-time delivery % — deterministic approximation from rating
  const onTimePct = (c: VendorComparisonRow) =>
    Math.min(99, Math.round(c.rating * 5 + 74));

  // Lead time: split roughly 60/40 into dispatch + transit
  const splitLT = (lt: number) => {
    const d = Math.ceil(lt * 0.6);
    return { d, t: lt - d, total: lt };
  };

  // ── Checkbox + qty state ─────────────────────────────────────────────────
  const [rowQtys, setRowQtys] = useState<Record<string, number>>(() => {
    const q: Record<string, number> = {};
    for (const c of comparisons) q[c.vendorId] = 0;
    const pre = selectedVendorId || comparisons[0]?.vendorId;
    if (pre) q[pre] = sub.qty;
    return q;
  });
  const [checkedSet, setCheckedSet] = useState<Set<string>>(() => {
    const s = new Set<string>();
    const pre = selectedVendorId || comparisons[0]?.vendorId;
    if (pre) s.add(pre);
    return s;
  });
  // Which vendor's details are shown at the bottom
  const [detailVendorId, setDetailVendorId] = useState<string>(
    selectedVendorId || comparisons[0]?.vendorId || ""
  );

  const handleToggleCheck = (vendorId: string) => {
    const comp = comparisons.find(x => x.vendorId === vendorId);
    if (comp && !checkedSet.has(vendorId)) {
      const check = validateDigitalVendor(comp);
      if (!check.ok) {
        toast.error(`${comp.vendorName} cannot be selected: ${check.reason}`);
        setDetailVendorId(vendorId);
        return;
      }
    }
    // An order item has exactly one vendor. The vendor selected in Shop is
    // carried into this view; this picker is only for replacing that vendor
    // while its PO is still Draft. Never split one item across vendors here.
    setCheckedSet(prev => {
      const next = new Set<string>();
      if (!prev.has(vendorId)) next.add(vendorId);
      setRowQtys({ [vendorId]: next.size ? sub.qty : 0 });
      return next;
    });
    setDetailVendorId(vendorId);
  };

  const handleQtyChange = (vendorId: string, val: number) => {
    const comp = comparisons.find(x => x.vendorId === vendorId);
    if (comp && val > 0) {
      const check = validateDigitalVendor(comp);
      if (!check.ok) {
        toast.error(`${comp.vendorName} cannot be selected: ${check.reason}`);
        return;
      }
    }
    const n = Math.max(0, val);
    setRowQtys({ [vendorId]: n });
    setCheckedSet(n > 0 ? new Set([vendorId]) : new Set());
  };

  const selectedComps = comparisons.filter(c => checkedSet.has(c.vendorId));
  const totalAllocated = selectedComps.reduce((s, c) => s + (rowQtys[c.vendorId] || 0), 0);
  const remaining = sub.qty - totalAllocated;

  // True when no single vendor can cover the full order qty alone
  const needsSplit = comparisons.length > 0 && !comparisons.some(c => getVendorStock(c) >= sub.qty);
  // Total available across all vendors
  const totalAvailable = comparisons.reduce((s, c) => s + getVendorStock(c), 0);

  const buildMeta = (vendorId: string) => {
    const c = comparisons.find(x => x.vendorId === vendorId);
    const v = getVendorById(vendorId);
    return {
      vendorId,
      vendorName: c?.vendorName || vendorId,
      unitPrice: c ? getVendorLandedCost(c) : 0,
      clientSellingPriceExclGst: c ? getClientSellingUnitPrice(c) : 0,
      location: v ? `${v.city || ""}, ${v.state || ""}`.replace(/^,\s*/, "").replace(/,\s*$/, "") : "",
      gstin: v?.taxId || (v as any)?.pan || "",
      contact: v?.primaryContact || "",
      email: v?.email || "",
      phone: v?.phone || "",
      addressLine1: v?.addressLine1 || (v as any)?.address || "",
      addressLine2: v?.addressLine2 || "",
      city: v?.city || "",
      state: v?.state || "",
      pincode: v?.zipCode || "",
      commercialTerms: c
        ? getProductCommercialTerms(
            sub.commercialTerms?.productType,
            { moq: c.moq, leadTime: c.leadTime, stock: c.stock },
          )
        : sub.commercialTerms,
    };
  };

  const [pendingConfirmAllocs, setPendingConfirmAllocs] = useState<Array<{
    vendorId: string;
    qty: number;
    meta: ReturnType<typeof buildMeta>;
  }> | null>(null);

  const handleConfirm = () => {
    const allocs = selectedComps
      .map(c => ({ vendorId: c.vendorId, qty: rowQtys[c.vendorId] || 0, meta: buildMeta(c.vendorId) }))
      .filter(a => a.qty > 0);
    if (allocs.length === 0) return;

    const primaryComp = selectedComps[0];
    const prevUnitPrice = Math.max(
      0,
      Number(sub.originalUnitPriceExclGst ?? sub.unitPriceExclGst) || 0,
    );
    const nextUnitPrice = primaryComp ? getClientSellingUnitPrice(primaryComp) : prevUnitPrice;
    const vendorChanged = Boolean(selectedVendorId && allocs[0].vendorId !== selectedVendorId);
    const priceChanged = Math.abs(nextUnitPrice - prevUnitPrice) > 0.005;

    if (vendorChanged || priceChanged) {
      setPendingConfirmAllocs(allocs);
      return;
    }

    onSelect(sub.id, allocs);
    onClose();
  };

  const handleFinalizeConfirm = () => {
    if (!pendingConfirmAllocs || pendingConfirmAllocs.length === 0) return;
    onSelect(sub.id, pendingConfirmAllocs);
    setPendingConfirmAllocs(null);
    onClose();
  };

  const detailComp = comparisons.find(c => c.vendorId === detailVendorId);
  const detailVendorInfo = detailVendorId ? getVendorById(detailVendorId) : undefined;
  const canConfirm = selectedComps.length > 0 && totalAllocated === sub.qty;

  // 15-column grid for physical; 13-column grid for digital (Availability + Provisioning Time + Variations, no Score).
  const TABLE_MIN_WIDTH = isDigital ? 1160 : 1180;
  const GRID = isDigital
    ? "36px 32px minmax(150px, 1fr) 100px 104px 116px minmax(190px, 1.3fr) 62px 72px 106px 64px 106px 90px"
    : "36px 32px minmax(150px, 1fr) 100px 72px 72px 72px 110px 62px 72px 106px 56px 60px 106px 90px";

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.48)", zIndex: 600, display: "flex", alignItems: "stretch", justifyContent: "stretch" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 0, width: "100vw", height: "100vh", maxWidth: "none", maxHeight: "none", boxShadow: "none", overflow: "hidden", display: "flex", flexDirection: "column" }}>

        {/* ── Header ── */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", padding: "18px 24px 14px", borderBottom: "1px solid #e5e7eb" }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 16, color: "#111827", display: "flex", alignItems: "center", gap: 10 }}>
              Vendor Selection
              <span style={{ color: "#d1d5db", fontWeight: 300, fontSize: 18 }}>|</span>
              <span style={{ fontWeight: 500, color: "#374151", fontSize: 14 }}>{sub.id} ({sub.itemName})</span>
            </div>
            <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 4 }}>Compare vendors and allocate quantity to get the best value for your order.</div>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af", lineHeight: 1, padding: 0, marginTop: 2 }}>×</button>
        </div>

        {/* ── Info bar — 4 stat cards ── */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", borderBottom: "1px solid #e5e7eb" }}>
          {[
            { icon: "📋", label: "Required Qty", value: `${sub.qty} Nos` },
            { icon: "📅", label: "Required Date", value: sub.requiredDate },
            { icon: "🏷", label: "Product Code", value: sub.productCode || "—" },
            { icon: "🔖", label: "HSN Code", value: "—" },
          ].map((card, i) => (
            <div key={i} style={{ padding: "14px 20px", borderRight: i < 3 ? "1px solid #e5e7eb" : "none", display: "flex", alignItems: "center", gap: 12, background: "#fafafa" }}>
              <span style={{ fontSize: 22 }}>{card.icon}</span>
              <div>
                <div style={{ fontSize: 11, color: "#9ca3af", fontWeight: 500, marginBottom: 3 }}>{card.label}</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: "#111827" }}>{card.value}</div>
              </div>
            </div>
          ))}
        </div>

        {/* ── Client-selected configuration banner (Digital) OR Split-required / stock warning banner (Physical) ── */}
        {isDigital && clientConfigEntries.length > 0 && (
          <div style={{ padding: "10px 24px", background: "#eff6ff", borderBottom: "1px solid #bfdbfe", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: "#1e40af" }}>
              Client Selected Configuration (Shop):
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {clientConfigEntries.map(([label, val]) => (
                <span
                  key={label}
                  style={{ fontSize: 11.5, background: "#fff", border: "1px solid #93c5fd", color: "#1e3a8a", borderRadius: 6, padding: "2px 8px", fontWeight: 600 }}
                >
                  {label}: {val}
                </span>
              ))}
            </div>
          </div>
        )}
        {!isDigital && comparisons.length > 0 && totalAvailable < sub.qty && (
          <div style={{ padding: "10px 24px", background: totalAvailable < sub.qty ? "#fef2f2" : "#fffbeb", borderBottom: "1px solid " + (totalAvailable < sub.qty ? "#fecaca" : "#fde68a"), display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 16 }}>{totalAvailable < sub.qty ? "⚠️" : "ℹ️"}</span>
            <div>
                  <span style={{ fontSize: 13, color: "#991b1b", fontWeight: 600 }}>
                    Combined stock across all vendors ({totalAvailable} Nos) is less than the required qty ({sub.qty} Nos). Select a vendor with enough stock before confirming.
                  </span>
            </div>
          </div>
        )}

        <div style={{ overflow: "auto", flex: 1 }}>
          {/* ── Vendor comparison table ── */}
          {comparisons.length === 0 ? (
            <div style={{ padding: "40px 20px", textAlign: "center", color: "#9ca3af" }}>
              <div style={{ fontSize: 26, marginBottom: 8 }}>🏪</div>
              <div style={{ fontSize: 14, fontWeight: 600, color: "#374151" }}>No vendor pricing data found</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>Add this product to a vendor's catalog, then configure the Price Engine.</div>
            </div>
          ) : (
            <div style={{ minWidth: TABLE_MIN_WIDTH }}>
              {/* Group-header row */}
              <div style={{ display: "grid", gridTemplateColumns: GRID, background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#374151", textAlign: "center" }}>
                <div style={{ padding: "9px 0", borderRight: "1px solid #e5e7eb" }} />
                <div style={{ padding: "9px 0", borderRight: "1px solid #e5e7eb" }}>#</div>
                <div style={{ padding: "9px 12px", textAlign: "left", borderRight: "1px solid #e5e7eb" }}>Vendor</div>
                <div style={{ padding: "9px 6px", background: "#fffbeb", color: "#92400e", borderRight: "1px solid #e5e7eb" }}>Price (₹)</div>
                {isDigital ? (
                  <>
                    <div style={{ padding: "9px 6px", gridColumn: "span 2", background: "#eff6ff", color: "#1d4ed8", borderRight: "1px solid #e5e7eb" }}>Availability &amp; Delivery</div>
                    <div style={{ padding: "9px 6px", background: "#eef2ff", color: "#4338ca", borderRight: "1px solid #e5e7eb" }}>Variations</div>
                  </>
                ) : (
                  <div style={{ padding: "9px 6px", gridColumn: "span 4", background: "#eff6ff", color: "#1d4ed8", borderRight: "1px solid #e5e7eb" }}>Stock Breakdown &amp; Delivery</div>
                )}
                <div style={{ padding: "9px 6px", gridColumn: "span 2", background: "#f0fdf4", color: "#15803d", borderRight: "1px solid #e5e7eb" }}>Vendor Performance</div>
                <div style={{ padding: "9px 6px", gridColumn: "span 2", background: "#faf5ff", color: "#7e22ce", borderRight: "1px solid #e5e7eb" }}>Commercial Terms</div>
                {!isDigital && (
                  <div style={{ padding: "9px 6px", background: "#fef3c7", color: "#92400e", borderRight: "1px solid #e5e7eb" }}>Score</div>
                )}
                <div style={{ padding: "9px 6px", borderRight: "1px solid #e5e7eb" }}>Allocate Qty</div>
                <div style={{ padding: "9px 6px" }}>Total (₹)</div>
              </div>

              {/* Sub-header row */}
              <div style={{ display: "grid", gridTemplateColumns: GRID, background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 10.5, fontWeight: 600, color: "#6b7280", textAlign: "center" }}>
                <div style={{ padding: "6px 0" }} />
                <div style={{ padding: "6px 0" }} />
                <div style={{ padding: "6px 12px", textAlign: "left" }} />
                <div style={{ padding: "6px 4px", background: "#fffef5" }}>Client Price<br />(Per Unit)</div>
                {isDigital ? (
                  <>
                    <div style={{ padding: "6px 4px", background: "#f0fdf4", color: "#166534" }}>Availability</div>
                    <div style={{ padding: "6px 4px", background: "#f0f7ff" }}>Provisioning<br />Time</div>
                    <div style={{ padding: "6px 4px", background: "#eef2ff", color: "#4338ca" }}>Client Selected<br />Variations</div>
                  </>
                ) : (
                  <>
                    <div style={{ padding: "6px 4px", background: "#f0f7ff" }}>Current<br />Stock</div>
                    <div style={{ padding: "6px 4px", background: "#fff7ed", color: "#c2410c" }}>Already<br />Reserved</div>
                    <div style={{ padding: "6px 4px", background: "#f0fdf4", color: "#166534" }}>Available<br />Stock</div>
                    <div style={{ padding: "6px 4px", background: "#f0f7ff" }}>Lead Time<br />(Dispatch + Transit)</div>
                  </>
                )}
                <div style={{ padding: "6px 4px", background: "#f0fdf4" }}>Rating</div>
                <div style={{ padding: "6px 4px", background: "#f0fdf4" }}>On-Time<br />Delivery</div>
                <div style={{ padding: "6px 4px", background: "#fdf4ff" }}>Payment Terms</div>
                <div style={{ padding: "6px 4px", background: "#fdf4ff" }}>MOQ</div>
                {!isDigital && <div style={{ padding: "6px 4px", background: "#fef9c3" }} />}
                <div style={{ padding: "6px 4px" }} />
                <div style={{ padding: "6px 4px" }} />
              </div>

              {/* Data rows */}
              {comparisons.map((c, i) => {
                const isChecked = checkedSet.has(c.vendorId);
                const stock = getVendorStock(c);
                const digitalCheck = validateDigitalVendor(c);
                const stockOk = isDigital ? digitalCheck.ok : stock >= sub.qty;
                const qty = rowQtys[c.vendorId] || 0;
                const moqVal = c.moq || 0;
                const moqOk = qty === 0 || qty >= moqVal;
                const lt = splitLT(c.leadTime);
                const digitalLt = formatLeadTimeByType(c.leadTime, digitalProductType);
                const clientUnitPrice = getClientSellingUnitPrice(c);
                const lineTotal = clientUnitPrice * qty;
                const isLowest = i === 0;
                const vendorVars = Array.isArray(c.variations) ? c.variations : [];

                return (
                  <div
                    key={c.vendorId}
                    onClick={() => setDetailVendorId(c.vendorId)}
                    style={{ display: "grid", gridTemplateColumns: GRID, alignItems: "center", borderBottom: "1px solid #f0f0f0", background: isChecked ? "#eff6ff" : !digitalCheck.ok ? "#fafafa" : "#fff", cursor: "pointer" }}
                  >
                    {/* Checkbox */}
                    <div style={{ display: "flex", justifyContent: "center", padding: "14px 0" }} onClick={e => { e.stopPropagation(); handleToggleCheck(c.vendorId); }}>
                      <div style={{ width: 18, height: 18, border: `2px solid ${isChecked ? "#2563eb" : !digitalCheck.ok ? "#fca5a5" : "#d1d5db"}`, borderRadius: 4, background: isChecked ? "#2563eb" : !digitalCheck.ok ? "#fef2f2" : "#fff", display: "flex", alignItems: "center", justifyContent: "center", cursor: !digitalCheck.ok ? "not-allowed" : "pointer", flexShrink: 0 }}>
                        {isChecked && <span style={{ color: "#fff", fontSize: 11, fontWeight: 800, lineHeight: 1 }}>✓</span>}
                      </div>
                    </div>

                    {/* # badge */}
                    <div style={{ display: "flex", justifyContent: "center" }}>
                      <div style={{ width: 22, height: 22, borderRadius: "50%", background: isLowest ? "#fef9c3" : "#f3f4f6", color: isLowest ? "#92400e" : "#6b7280", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700 }}>{i + 1}</div>
                    </div>

                    {/* Vendor name */}
                    <div style={{ padding: "14px 12px" }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5, color: "#111827" }}>{c.vendorName}</div>
                      <div style={{ display: "flex", gap: 5, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
                        {isLowest && <span style={{ fontSize: 10, background: "#fef9c3", color: "#92400e", border: "1px solid #fcd34d", borderRadius: 8, padding: "1px 7px", fontWeight: 600 }}>Recommended</span>}
                        {isLowest && <span style={{ fontSize: 10.5, color: "#2563eb", fontWeight: 500 }}>Lowest Client Price</span>}
                      </div>
                    </div>

                    {/* Client Selling Price */}
                    <div style={{ textAlign: "center" }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: "#2563eb" }}>{fmt(clientUnitPrice)}</div>
                    </div>

                    {isDigital ? (
                      <>
                        {/* Availability: Available / Not Available */}
                        <div style={{ textAlign: "center", padding: "8px 4px" }}>
                          {c.digitalAvailability === "not_available" ? (
                            <span style={{ display: "inline-block", padding: "3px 8px", borderRadius: 10, fontSize: 11, fontWeight: 700, background: "#fef2f2", color: "#dc2626", border: "1px solid #fecaca" }}>
                              Not Available
                            </span>
                          ) : (
                            <span style={{ display: "inline-block", padding: "3px 8px", borderRadius: 10, fontSize: 11, fontWeight: 700, background: "#f0fdf4", color: "#166534", border: "1px solid #bbf7d0" }}>
                              Available
                            </span>
                          )}
                        </div>

                        {/* Provisioning Time (replicated from Vendor Products Digital tab) */}
                        <div style={{ textAlign: "center", padding: "8px 4px" }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600, color: "#0369a1" }}>{digitalLt.primary}</div>
                          {digitalLt.secondary && (
                            <div style={{ fontSize: 10.5, color: "#16a34a", fontWeight: 500 }}>{digitalLt.secondary}</div>
                          )}
                        </div>

                        {/* Client-selected variations validated against this vendor */}
                        <div style={{ padding: "8px 10px", fontSize: 11, lineHeight: 1.45 }}>
                          {clientConfigEntries.length === 0 ? (
                            <span style={{ color: "#9ca3af" }}>No variations selected</span>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                              {clientConfigEntries.map(([cfgName, cfgVal]) => {
                                const matchedVar = vendorVars.find(
                                  (v) => v.name.trim().toLowerCase() === cfgName.trim().toLowerCase(),
                                );
                                const valLower = String(cfgVal).trim().toLowerCase();
                                const hasMatch = Boolean(
                                  matchedVar &&
                                  (matchedVar.options || []).some((opt) => {
                                    const optLower = opt.label.trim().toLowerCase();
                                    return optLower === valLower || valLower.startsWith(optLower);
                                  }),
                                );
                                return (
                                  <div
                                    key={cfgName}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 4,
                                      color: hasMatch ? "#166534" : "#b91c1c",
                                    }}
                                  >
                                    <span style={{ fontWeight: 700 }}>{hasMatch ? "✓" : "✕"}</span>
                                    <span>
                                      <strong style={{ color: hasMatch ? "#111827" : "#b91c1c" }}>{cfgName}:</strong>{" "}
                                      {cfgVal}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        {/* Current Stock */}
                        <div style={{ textAlign: "center" }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: "#374151" }}>{c.currentStock}</div>
                          <div style={{ fontSize: 10, color: "#9ca3af" }}>Physical</div>
                        </div>

                        {/* Already Reserved */}
                        <div style={{ textAlign: "center" }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: c.reservedStock > 0 ? "#c2410c" : "#6b7280" }}>{c.reservedStock}</div>
                          <div style={{ fontSize: 10, color: "#9ca3af" }}>Reserved</div>
                        </div>

                        {/* Available Stock */}
                        <div style={{ textAlign: "center" }}>
                          <span style={{ display: "inline-block", padding: "3px 8px", borderRadius: 10, fontSize: 12, fontWeight: 600, background: stockOk ? "#f0fdf4" : "#fff7ed", color: stockOk ? "#166534" : "#c2410c", border: `1px solid ${stockOk ? "#bbf7d0" : "#fed7aa"}` }}>
                            {stock}
                          </span>
                        </div>

                        {/* Lead Time */}
                        <div style={{ textAlign: "center" }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: "#0369a1" }}>{lt.d} + {lt.t}d</div>
                          <div style={{ fontSize: 11, color: "#6b7280" }}>({lt.total} Days)</div>
                        </div>
                      </>
                    )}

                    {/* Rating */}
                    <div style={{ textAlign: "center" }}>
                      <span style={{ fontSize: 13.5, fontWeight: 600, color: "#111827" }}>{c.rating.toFixed(1)}</span>
                      <span style={{ color: "#f59e0b", marginLeft: 3 }}>★</span>
                    </div>

                    {/* On-Time Delivery */}
                    <div style={{ textAlign: "center" }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#374151" }}>{onTimePct(c)}%</div>
                    </div>

                    {/* Payment Terms */}
                    <div style={{ textAlign: "center" }}>
                      <div style={{ fontSize: 12, color: "#374151" }}>{c.paymentTerms || "—"}</div>
                    </div>

                    {/* MOQ */}
                    <div style={{ textAlign: "center" }}>
                      <div style={{ fontSize: 12, color: "#374151" }}>{moqVal > 0 ? `${moqVal}` : "—"}</div>
                    </div>

                    {/* Score (physical only) */}
                    {!isDigital && (
                      <div style={{ textAlign: "center" }}>
                        <span style={{ display: "inline-block", padding: "2px 6px", borderRadius: 8, fontSize: 12, fontWeight: 700, background: "#fef9c3", color: "#92400e" }}>
                          {Math.round(c.score)}
                        </span>
                      </div>
                    )}

                    {/* Allocate Qty — stepper input capped to vendor available stock for physical, or unlimited for available digital */}
                    <div style={{ padding: "10px 6px" }} onClick={e => e.stopPropagation()}>
                      <div style={{ display: "flex", alignItems: "center", border: `1px solid ${!isDigital && qty > stock ? "#f87171" : "#d1d5db"}`, borderRadius: 6, overflow: "hidden", background: isDigital && !digitalCheck.ok ? "#f3f4f6" : "#fff" }}>
                        <input
                          type="number"
                          min={0}
                          max={isDigital ? undefined : stock}
                          disabled={isDigital && !digitalCheck.ok}
                          value={qty}
                          onChange={e => {
                            const parsed = parseInt(e.target.value) || 0;
                            handleQtyChange(c.vendorId, isDigital ? Math.max(0, parsed) : Math.min(parsed, stock));
                          }}
                          style={{ flex: 1, width: 0, border: "none", outline: "none", textAlign: "center", fontSize: 13, fontWeight: 600, padding: "6px 4px", fontFamily: "inherit", background: "transparent" }}
                        />
                        <div style={{ display: "flex", flexDirection: "column", borderLeft: "1px solid #e5e7eb" }}>
                          <button
                            disabled={isDigital && !digitalCheck.ok}
                            onClick={() => handleQtyChange(c.vendorId, isDigital ? qty + 1 : Math.min(qty + 1, stock))}
                            style={{ border: "none", background: "#f9fafb", cursor: isDigital && !digitalCheck.ok ? "not-allowed" : "pointer", padding: "3px 6px", fontSize: 8, lineHeight: 1, color: "#374151", borderBottom: "1px solid #e5e7eb" }}
                          >▲</button>
                          <button
                            disabled={isDigital && !digitalCheck.ok}
                            onClick={() => handleQtyChange(c.vendorId, Math.max(0, qty - 1))}
                            style={{ border: "none", background: "#f9fafb", cursor: isDigital && !digitalCheck.ok ? "not-allowed" : "pointer", padding: "3px 6px", fontSize: 8, lineHeight: 1, color: "#374151" }}
                          >▼</button>
                        </div>
                      </div>
                      <div style={{ fontSize: 10, marginTop: 3, color: isDigital && !digitalCheck.ok ? "#dc2626" : "#9ca3af" }}>
                        {isDigital ? (digitalCheck.ok ? "Unlimited" : "Unavailable") : `Max: ${stock}`}
                      </div>
                      {isChecked && moqVal > 0 && !moqOk && (
                        <div style={{ fontSize: 10, color: "#dc2626", fontWeight: 600 }}>▲ Below MOQ</div>
                      )}
                    </div>

                    {/* Total Cost */}
                    <div style={{ textAlign: "right", paddingRight: 8 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{fmt(lineTotal)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* ── Selected Vendors summary ── */}
          {selectedComps.length > 0 && (
            <div style={{ padding: "16px 20px 0" }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, color: "#2563eb", marginBottom: 10 }}>Selected Vendor</div>
              <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, overflow: "hidden" }}>
                <div style={{ display: "grid", gridTemplateColumns: "28px 1fr 130px 1fr 130px", padding: "8px 16px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.3 }}>
                  {["#", "Vendor", "Allocate Qty", "Client Selling Price (Per Unit)", "Total Cost (₹)"].map(h => <div key={h}>{h}</div>)}
                </div>
                {selectedComps.map((c, i) => {
                  const q = rowQtys[c.vendorId] || 0;
                  const unitClientPrice = getClientSellingUnitPrice(c);
                  return (
                    <div key={c.vendorId} style={{ display: "grid", gridTemplateColumns: "28px 1fr 130px 1fr 130px", padding: "10px 16px", alignItems: "center", borderBottom: i < selectedComps.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
                      <div style={{ fontSize: 12.5, color: "#6b7280" }}>{i + 1}</div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{c.vendorName}</div>
                      <div style={{ fontSize: 13, color: "#374151" }}>{q} Nos</div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#2563eb" }}>{fmt(unitClientPrice)}</div>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{fmt(unitClientPrice * q)}</div>
                    </div>
                  );
                })}
                {/* Total row */}
                <div style={{ display: "grid", gridTemplateColumns: "28px 1fr 130px 1fr 130px", padding: "10px 16px", background: "#f9fafb", borderTop: "2px solid #e5e7eb" }}>
                  <div />
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#111827" }}>Total</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#111827" }}>{totalAllocated} Nos</div>
                  <div />
                  <div style={{ fontSize: 14, fontWeight: 800, color: "#111827" }}>
                    {fmt(selectedComps.reduce((s, c) => s + getClientSellingUnitPrice(c) * (rowQtys[c.vendorId] || 0), 0))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── Vendor Details ── */}
          {detailVendorInfo && (
            <div style={{ padding: "14px 20px" }}>
              <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: "14px 18px" }}>
                <div style={{ fontSize: 11.5, color: "#6b7280", fontWeight: 600, letterSpacing: 0.5, marginBottom: 6 }}>Vendor Details</div>
                <div style={{ fontWeight: 700, fontSize: 14, color: "#111827", marginBottom: 10 }}>{detailVendorInfo.name}</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 40px" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    {[
                      ["GSTIN", detailVendorInfo.taxId || (detailVendorInfo as any).pan || "—"],
                      ["Location", detailVendorInfo.city || "—"],
                      ["Contact", detailVendorInfo.primaryContact || "—"],
                    ].map(([k, v]) => (
                      <div key={k} style={{ fontSize: 12.5, color: "#374151", display: "flex", gap: 6 }}>
                        <span style={{ minWidth: 56, color: "#6b7280" }}>{k}</span>
                        <span>:</span>
                        <span style={{ color: "#111827" }}>{v}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    {[
                      ["Rating", `${detailVendorInfo.rating.toFixed(1)} / 5`],
                      ["Category", detailVendorInfo.category || "—"],
                      ["MOQ", detailComp ? `${detailComp.moq} units` : "—"],
                      ["Payment Terms", detailComp?.paymentTerms || "—"],
                    ].map(([k, v]) => (
                      <div key={k} style={{ fontSize: 12.5, color: "#374151", display: "flex", gap: 6 }}>
                        <span style={{ minWidth: 90, color: "#6b7280" }}>{k}</span>
                        <span>:</span>
                        <span style={{ color: "#111827", fontWeight: k === "Category" || k === "Payment Terms" ? 600 : 400 }}>{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 24px", borderTop: "1px solid #e5e7eb", gap: 16 }}>
          <button
            onClick={onClose}
            style={{ padding: "9px 26px", border: "1px solid #d1d5db", borderRadius: 8, background: "#fff", color: "#374151", cursor: "pointer", fontWeight: 600, fontSize: 14, fontFamily: "inherit" }}
          >
            Cancel
          </button>

          {/* Allocation progress */}
          <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 12, justifyContent: "center" }}>
            <div style={{ fontSize: 13, color: "#6b7280" }}>
              Allocated: <strong style={{ color: totalAllocated === sub.qty ? "#16a34a" : "#374151" }}>{totalAllocated}</strong> / {sub.qty} Nos
            </div>
            {remaining > 0 && (
              <span style={{ fontSize: 12, fontWeight: 600, background: "#fff7ed", color: "#c2410c", border: "1px solid #fed7aa", borderRadius: 8, padding: "2px 10px" }}>
                {remaining} Nos still unassigned
              </span>
            )}
            {remaining < 0 && (
              <span style={{ fontSize: 12, fontWeight: 600, background: "#fef2f2", color: "#991b1b", border: "1px solid #fecaca", borderRadius: 8, padding: "2px 10px" }}>
                Over by {Math.abs(remaining)} Nos
              </span>
            )}
            {remaining === 0 && totalAllocated > 0 && (
              <span style={{ fontSize: 12, fontWeight: 600, background: "#f0fdf4", color: "#166534", border: "1px solid #bbf7d0", borderRadius: 8, padding: "2px 10px" }}>
                ✓ Fully covered
              </span>
            )}
          </div>

          <button
            onClick={handleConfirm}
            disabled={!canConfirm}
            style={{ padding: "10px 30px", border: "none", borderRadius: 8, background: canConfirm ? "#2563eb" : "#93c5fd", color: "#fff", cursor: canConfirm ? "pointer" : "not-allowed", fontWeight: 700, fontSize: 14, fontFamily: "inherit" }}
          >
            Confirm Selection
          </button>
        </div>

        {/* ── Price Change Confirmation Popup ── */}
        {pendingConfirmAllocs && pendingConfirmAllocs.length > 0 && (() => {
          const nextAlloc = pendingConfirmAllocs[0];
          const prevVendorName =
            sub.selectedVendorName ||
            sub.vendorName ||
            (selectedVendorId ? getVendorById(selectedVendorId)?.name : "") ||
            "Previous Vendor";
          const nextVendorName = nextAlloc.meta.vendorName || nextAlloc.vendorId;
          const prevUnitPrice = Math.max(
            0,
            Number(sub.originalUnitPriceExclGst ?? sub.unitPriceExclGst) || 0,
          );
          const nextComp = comparisons.find(c => c.vendorId === nextAlloc.vendorId);
          const nextUnitPrice = nextComp
            ? getClientSellingUnitPrice(nextComp)
            : Number(nextAlloc.meta.clientSellingPriceExclGst ?? nextAlloc.meta.unitPrice) || 0;
          const diffPerUnit = nextUnitPrice - prevUnitPrice;
          const prevTotal = prevUnitPrice * sub.qty;
          const nextTotal = nextUnitPrice * sub.qty;
          const diffTotal = nextTotal - prevTotal;
          const isIncrease = diffPerUnit > 0.005;
          const isDecrease = diffPerUnit < -0.005;

          return (
            <div
              style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 650, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
              onClick={() => setPendingConfirmAllocs(null)}
            >
              <div
                onClick={e => e.stopPropagation()}
                style={{ background: "#fff", borderRadius: 12, width: 480, maxWidth: "100%", boxShadow: "0 12px 40px rgba(0,0,0,0.22)", overflow: "hidden" }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 22px", borderBottom: "1px solid #e5e7eb" }}>
                  <div>
                    <div style={{ fontSize: 15.5, fontWeight: 700, color: "#111827" }}>Confirm Vendor Selection</div>
                    <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>{sub.itemName} · {sub.qty} Nos</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingConfirmAllocs(null)}
                    style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af", lineHeight: 1 }}
                  >
                    ×
                  </button>
                </div>

                <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 14, fontSize: 13 }}>
                  {/* Direction badge */}
                  <div style={{
                    padding: "10px 14px",
                    borderRadius: 8,
                    border: `1px solid ${isIncrease ? "#fed7aa" : isDecrease ? "#bbf7d0" : "#e5e7eb"}`,
                    background: isIncrease ? "#fff7ed" : isDecrease ? "#f0fdf4" : "#f9fafb",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}>
                    <span style={{ fontWeight: 700, color: isIncrease ? "#c2410c" : isDecrease ? "#15803d" : "#374151" }}>
                      {isIncrease
                        ? "Price Change: Low → High"
                        : isDecrease
                          ? "Price Change: High → Low"
                          : "No Price Change"}
                    </span>
                    <span style={{ fontWeight: 700, fontSize: 12.5, color: isIncrease ? "#c2410c" : isDecrease ? "#15803d" : "#6b7280" }}>
                      {diffPerUnit > 0 ? `+${fmt(diffPerUnit)}` : diffPerUnit < 0 ? `-${fmt(Math.abs(diffPerUnit))}` : fmt(0)} / unit
                    </span>
                  </div>

                  {/* Vendor comparison */}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                    <div style={{ padding: "12px 14px", borderRadius: 8, border: "1px solid #e5e7eb", background: "#f9fafb" }}>
                      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", color: "#6b7280", marginBottom: 4 }}>Previous Vendor</div>
                      <div style={{ fontWeight: 700, color: "#111827", marginBottom: 8 }}>{prevVendorName}</div>
                      <div style={{ fontSize: 12, color: "#4b5563" }}>Unit Price: <strong style={{ color: "#111827" }}>{fmt(prevUnitPrice)}</strong></div>
                      <div style={{ fontSize: 12, color: "#4b5563", marginTop: 2 }}>Total: <strong style={{ color: "#111827" }}>{fmt(prevTotal)}</strong></div>
                    </div>
                    <div style={{ padding: "12px 14px", borderRadius: 8, border: "1px solid #bfdbfe", background: "#eff6ff" }}>
                      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", color: "#1d4ed8", marginBottom: 4 }}>Selected Vendor</div>
                      <div style={{ fontWeight: 700, color: "#111827", marginBottom: 8 }}>{nextVendorName}</div>
                      <div style={{ fontSize: 12, color: "#1e3a8a" }}>Unit Price: <strong>{fmt(nextUnitPrice)}</strong></div>
                      <div style={{ fontSize: 12, color: "#1e3a8a", marginTop: 2 }}>Total: <strong>{fmt(nextTotal)}</strong></div>
                    </div>
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 10, borderTop: "1px solid #f3f4f6", fontSize: 12.5 }}>
                    <span style={{ color: "#6b7280", fontWeight: 500 }}>Total Order Line Impact ({sub.qty} Nos)</span>
                    <span style={{ fontWeight: 700, color: isIncrease ? "#c2410c" : isDecrease ? "#15803d" : "#374151" }}>
                      {diffTotal > 0 ? `+${fmt(diffTotal)}` : diffTotal < 0 ? `-${fmt(Math.abs(diffTotal))}` : fmt(0)}
                    </span>
                  </div>
                </div>

                <div style={{ padding: "12px 22px", borderTop: "1px solid #e5e7eb", background: "#f9fafb", display: "flex", justifyContent: "flex-end", gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => setPendingConfirmAllocs(null)}
                    style={{ padding: "8px 18px", borderRadius: 7, border: "1px solid #d1d5db", background: "#fff", color: "#374151", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleFinalizeConfirm}
                    style={{ padding: "8px 22px", borderRadius: 7, border: "none", background: "#2563eb", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}
                  >
                    Confirm
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

// ── Vendor Selection Tab ──────────────────────────────────────────────────────
function VendorSelectionTab({ subOrders, selectedVendors, selectedVendorMeta, onOpenModal }) {
  // Returns [{vendorId, vendorName, stock}] per vendor for this product.
  // Use the stock value exactly as entered in vendor product assignment.
  const getVendorStockBreakdown = (productCode: string) => {
    if (!productCode) return [];
    return computeVendorComparisons(productCode).map(c => ({
      vendorId: c.vendorId,
      vendorName: c.vendorName,
      stock: c.stock,
    }));
  };

  const COLS = "20px 70px 1fr 42px 55px 180px 90px 70px";
  const HEADERS = ["#", "SUB ORDER ID", "ITEM DETAILS", "QTY", "REQ DATE", "VENDOR STOCK", "SELECTED VENDOR", "ACTION"];

  return (
    <div style={{ padding: "20px 24px 28px" }}>
      <div style={{ fontWeight: 700, fontSize: 15, color: "#111827", marginBottom: 4 }}>Vendor Selection</div>
      <div style={{ fontSize: 13, color: "#6b7280", marginBottom: 18 }}>
        Click "Select Vendor" to open the Price Engine dialog. The <strong>Vendor Stock</strong> column shows live individual stock per vendor so you can plan splits before selecting.
      </div>

      <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden" }}>
        {/* Header */}
        <div style={{ display: "grid", gridTemplateColumns: COLS, gap: "2px", padding: "8px 10px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 10, fontWeight: 700, color: "#6b7280", letterSpacing: 0.4 }}>
          {HEADERS.map(h => <div key={h}>{h}</div>)}
        </div>

        {subOrders.map((sub, idx) => {
          const meta = selectedVendorMeta[sub.id];
          const hasVendor = !!meta || !!selectedVendors[sub.id];
          const displayName = meta?.vendorName || selectedVendors[sub.id] || null;
          const displayLoc = meta?.location || "";
          const stockBreakdown = getVendorStockBreakdown(sub.productCode);
          const totalStock = stockBreakdown.reduce((s, v) => s + v.stock, 0);

          return (
            <div key={sub.id} style={{ display: "grid", gridTemplateColumns: COLS, gap: "2px", padding: "10px", alignItems: "center", borderBottom: idx < subOrders.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
              {/* # */}
              <div style={{ color: "#6b7280", fontSize: 13 }}>{sub.num}</div>

              {/* Sub Order ID */}
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#2563eb" }}>{sub.id}</div>
                <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>{sub.category}</div>
              </div>

              {/* Item Details */}
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ width: 36, height: 36, background: "#f3f4f6", borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, flexShrink: 0 }}>📦</div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13, color: "#111827" }}>{sub.itemName}</div>
                  {!isDigitalDocumentProduct(sub) && sub.referenceNumber && <div style={{ fontSize: 11, color: "#6b7280" }}>Reference No: {sub.referenceNumber}</div>}
                  {!isDigitalDocumentProduct(sub) && sub.serialNumber && <div style={{ fontSize: 11, color: "#6b7280" }}>Serial No: {sub.serialNumber}</div>}
                </div>
              </div>

              {/* Qty */}
              <div style={{ fontSize: 13, fontWeight: 500 }}>{sub.qty}<div style={{ fontSize: 10, color: "#9ca3af" }}>Nos</div></div>

              {/* Req Date */}
              <div style={{ fontSize: 12, color: "#374151" }}>{sub.requiredDate}</div>

              {/* Vendor Stock — per-vendor breakdown */}
              <div>
                {stockBreakdown.length === 0 ? (
                  <span style={{ fontSize: 11.5, color: "#9ca3af" }}>No data</span>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    {stockBreakdown.map(v => {
                      const ok = v.stock >= sub.qty;
                      const zero = v.stock === 0;
                      return (
                        <div key={v.vendorId} style={{ display: "flex", alignItems: "center", gap: 5 }}>
                          <span style={{ fontSize: 11.5, color: "#374151", fontWeight: 500, minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.vendorName}</span>
                          <span style={{ display: "inline-block", padding: "1px 6px", borderRadius: 8, fontSize: 11, fontWeight: 700, flexShrink: 0,
                            background: zero ? "#f3f4f6" : ok ? "#f0fdf4" : "#fef2f2",
                            color: zero ? "#9ca3af" : ok ? "#166534" : "#991b1b",
                            border: `1px solid ${zero ? "#e5e7eb" : ok ? "#bbf7d0" : "#fecaca"}` }}>
                            {v.stock} Nos
                          </span>
                        </div>
                      );
                    })}
                    {/* Total */}
                    <div style={{ display: "flex", alignItems: "center", gap: 5, marginTop: 2, paddingTop: 3, borderTop: "1px dashed #e5e7eb" }}>
                      <span style={{ fontSize: 11, color: "#6b7280", flex: 1 }}>Total</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: totalStock >= sub.qty ? "#15803d" : "#b91c1c" }}>{totalStock} Nos</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Selected Vendor */}
              <div>
                {displayName ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <div style={{ width: 24, height: 24, borderRadius: "50%", background: "#2563eb", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                      {(displayName[0] || "V").toUpperCase()}
                    </div>
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: "#111827" }}>{displayName}</div>
                      {displayLoc && <div style={{ fontSize: 11, color: "#6b7280" }}>{displayLoc.split(",")[0]}</div>}
                    </div>
                  </div>
                ) : (
                  <span style={{ fontSize: 12, color: "#9ca3af" }}>Not selected</span>
                )}
              </div>

              {/* Action */}
              <div>
                <button
                  onClick={() => onOpenModal(sub)}
                  style={{ padding: "6px 12px", border: `1px solid ${hasVendor ? "#2563eb" : "#d1d5db"}`, borderRadius: 7, background: hasVendor ? "#eff6ff" : "#fff", color: hasVendor ? "#2563eb" : "#374151", cursor: "pointer", fontWeight: 600, fontSize: 12.5, fontFamily: "inherit", whiteSpace: "nowrap" }}
                >
                  {hasVendor ? "Change" : "Select Vendor"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── View Items Modal ──────────────────────────────────────────────────────────
function ViewItemsModal({ group, onClose }) {
  // group: { vendorName, location, unitPrice, subOrders }
  const fmtINR = (n: number) => "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2 });
  const total = group.subOrders.reduce((a, s) => a + group.unitPrice * s.qty, 0);
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 700, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 14, width: 780, boxShadow: "0 12px 48px rgba(0,0,0,0.22)", overflow: "hidden", maxHeight: "88vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 24px", borderBottom: "1px solid #e5e7eb" }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15, color: "#111827" }}>Items for {group.vendorName}</div>
            <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 3 }}>{group.subOrders.length} item{group.subOrders.length !== 1 ? "s" : ""}{group.location ? ` · ${group.location}` : ""}</div>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af", lineHeight: 1 }}>×</button>
        </div>
        <div style={{ overflow: "auto", flex: 1 }}>
          <div style={{ display: "grid", gridTemplateColumns: "30px 100px 1fr 50px 110px 110px", gap: "2px", padding: "10px 16px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.5 }}>
            {["#", "SUB ORDER ID", "ITEM DETAILS", "QTY", "UNIT PRICE", "TOTAL"].map(h => <div key={h}>{h}</div>)}
          </div>
          {group.subOrders.map((sub, idx) => (
            <div key={sub.id} style={{ display: "grid", gridTemplateColumns: "30px 100px 1fr 50px 110px 110px", gap: "2px", padding: "12px 16px", alignItems: "start", borderBottom: idx < group.subOrders.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
              <div style={{ color: "#6b7280", fontSize: 13, paddingTop: 3 }}>{sub.num}</div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#374151" }}>{sub.id}</div>
                <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>{sub.category}</div>
              </div>
              <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                <div style={{ width: 40, height: 40, background: "#f3f4f6", borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>📦</div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, color: "#111827" }}>{sub.itemName}</div>
                  {!isDigitalDocumentProduct(sub) && sub.referenceNumber && <div style={{ fontSize: 11.5, color: "#6b7280" }}>Reference No: {sub.referenceNumber}</div>}
                  {!isDigitalDocumentProduct(sub) && sub.serialNumber && <div style={{ fontSize: 11.5, color: "#6b7280" }}>Serial No: {sub.serialNumber}</div>}
                  {sub.specs.map(s => <div key={s} style={{ fontSize: 11.5, color: "#6b7280" }}>• {s}</div>)}
                  {sub.configuration && Object.keys(sub.configuration).length > 0 && (
                    <div style={{ marginTop: 6, padding: "6px 8px", borderRadius: 6, background: "#f5f3ff", color: "#5b21b6", fontSize: 11 }}>
                      <strong>Selected configuration</strong>
                      <div style={{ marginTop: 3, display: "flex", flexWrap: "wrap", gap: "2px 10px" }}>
                        {Object.entries(sub.configuration).map(([label, value]) => (
                          <span key={label}>{label.replace(/-\d+$/, "")}: <strong>{value}</strong></span>
                        ))}
                      </div>
                    </div>
                  )}
                  {sub.commercialTerms && (
                    <div style={{ marginTop: 7, display: "grid", gridTemplateColumns: "1fr 1fr", gap: "3px 12px", fontSize: 10.5, color: "#6b7280" }}>
                      <span>Pricing Model: <strong style={{ color: "#374151" }}>{sub.commercialTerms.pricingModel}</strong></span>
                      <span>MOQ / Min Qty: <strong style={{ color: "#374151" }}>{sub.commercialTerms.moqLabel}</strong></span>
                      <span>Lead Time / SLA: <strong style={{ color: "#374151" }}>{sub.commercialTerms.leadTimePrimary}{sub.commercialTerms.leadTimeSecondary ? ` · ${sub.commercialTerms.leadTimeSecondary}` : ""}</strong></span>
                      <span>Availability: <strong style={{ color: sub.commercialTerms.availabilityStatus === "Out of Stock" ? "#dc2626" : "#059669" }}>{getAvailabilityLabel(sub.commercialTerms)}</strong></span>
                    </div>
                  )}
                </div>
              </div>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{sub.qty}</div>
              <div style={{ fontSize: 13, color: "#374151" }}>{fmtINR(group.unitPrice)}</div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{fmtINR(group.unitPrice * sub.qty)}</div>
            </div>
          ))}
        </div>
        <div style={{ padding: "14px 24px", borderTop: "1px solid #e5e7eb", display: "flex", justifyContent: "space-between", alignItems: "center", background: "#f9fafb" }}>
          <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>Total</span>
          <span style={{ fontWeight: 800, fontSize: 15, color: "#111827" }}>{fmtINR(total)}</span>
        </div>
      </div>
    </div>
  );
}

// ── Vendor Selected Summary Tab ───────────────────────────────────────────────
// Simplified: shows ordered qty only. No checkboxes, no stock column, no custom qty input.
function VendorSelectedSummaryTab({ subOrders, selectedVendors, selectedVendorMeta, vendorAllocations, createdPOs, onCreatePurchaseOrders, onCancelPO }) {
  const fmtINR = (n: number) => "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2 });

  // ── Pending items: vendor selected but PO not yet raised ──
  type PendingItem = {
    sub: any;
    allocations: Array<{ vendorId: string; qty: number; vendorName: string; unitPrice: number; location: string }>;
  };
  const pendingItems: PendingItem[] = [];
  for (const sub of subOrders) {
    const vid = selectedVendors[sub.id];
    if (!vid || Object.values(createdPOs).some((po: any) => poCoversSubOrder(po, sub.id))) continue;
    const allocs = vendorAllocations?.[sub.id];
    if (allocs && allocs.length > 0) {
      pendingItems.push({
        sub,
        allocations: allocs.map((a: any) => ({
          vendorId: a.vendorId,
          qty: a.qty,
          vendorName: a.meta?.vendorName || a.vendorId,
          unitPrice: a.meta?.unitPrice || 0,
          location: a.meta?.location || "",
        })),
      });
    } else {
      const meta = selectedVendorMeta[sub.id];
      pendingItems.push({
        sub,
        allocations: [{ vendorId: vid, qty: sub.qty, vendorName: meta?.vendorName || vid, unitPrice: meta?.unitPrice || 0, location: meta?.location || "" }],
      });
    }
  }

  // ── Created POs ──
  const poList = Object.values(createdPOs) as any[];
  const uniquePOs = Array.from(new Map(poList.map(p => [p.poNumber, p])).values());
  const hasPOs = uniquePOs.length > 0;
  const poTotal = uniquePOs.reduce((a, p) => a + (p.grandTotal ?? p.total ?? 0), 0);
  const poCreatedAt = hasPOs
    ? new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) +
      " " + new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
    : "";
  const nothingAtAll = !hasPOs && pendingItems.length === 0;

  const COL_PO  = "160px 180px 1fr 90px 150px 110px 100px";
  const COL_PND = "1fr 200px 90px 110px 120px";

  return (
    <div style={{ padding: "20px 24px 28px", display: "flex", flexDirection: "column", gap: 28 }}>

      {/* ── Empty state ── */}
      {nothingAtAll && (
        <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "48px 20px", textAlign: "center", color: "#9ca3af", background: "#fafafa" }}>
          <div style={{ fontSize: 32, marginBottom: 10 }}>🏪</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: "#374151", marginBottom: 4 }}>No vendors selected yet</div>
          <div style={{ fontSize: 13 }}>Use the "Select Vendor" button in the Vendor Selection tab.</div>
        </div>
      )}

      {/* ── Created POs section ── */}
      {hasPOs && (
        <div>
          <div style={{ background: "linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%)", border: "1px solid #86efac", borderRadius: 14, padding: "22px 28px", marginBottom: 18, display: "flex", alignItems: "flex-start", gap: 18 }}>
            <div style={{ width: 46, height: 46, borderRadius: "50%", background: "#16a34a", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0, color: "#fff" }}>✓</div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 16, color: "#14532d", marginBottom: 4 }}>
                {uniquePOs.length} Purchase Order{uniquePOs.length !== 1 ? "s" : ""} Created Successfully!
              </div>
              <div style={{ fontSize: 13.5, color: "#166534", lineHeight: 1.6 }}>
                POs have been dispatched to the respective vendors. Each vendor received an individual PO.
              </div>
              <div style={{ fontSize: 12, color: "#4ade80", marginTop: 6, fontWeight: 500 }}>Generated on {poCreatedAt}</div>
            </div>
          </div>

          <div style={{ fontWeight: 700, fontSize: 14, color: "#111827", marginBottom: 10 }}>Created Purchase Orders</div>
          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ display: "grid", gridTemplateColumns: COL_PO, padding: "10px 20px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.5 }}>
              {["VO NUMBER", "VENDOR", "ITEM", "QTY", "AMOUNT (INR)", "STATUS", "ACTION"].map(h => <div key={h}>{h}</div>)}
            </div>
            {uniquePOs.map((po, i) => (
              <div key={po.poNumber} style={{ display: "grid", gridTemplateColumns: COL_PO, padding: "15px 20px", alignItems: "center", borderBottom: i < uniquePOs.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: "#2563eb" }}>{formatVendorOrderNumber(po.poNumber)}</div>
                  <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>Vendor Order</div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ width: 30, height: 30, borderRadius: "50%", background: "#2563eb", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, flexShrink: 0 }}>
                    {(po.vendorName?.[0] || "V").toUpperCase()}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#111827" }}>{po.vendorName}</div>
                </div>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: "#374151" }}>{po.item}</div>
                  <div style={{ fontSize: 11, color: "#9ca3af" }}>Sub Order: {po.subOrderId}</div>
                </div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{po.qty} Nos</div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#111827" }}>{fmtINR(po.grandTotal ?? po.total ?? 0)}</div>
                <div>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "4px 10px", borderRadius: 20, background: "#f0fdf4", color: "#166534", border: "1px solid #bbf7d0", fontSize: 12, fontWeight: 600 }}>
                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#16a34a", display: "inline-block" }} />Created
                  </span>
                </div>
                <div>
                  <button
                    onClick={() => { if (window.confirm(`Cancel ${po.poNumber}? This will remove the PO and allow vendor re-selection.`)) onCancelPO(po.subOrderId); }}
                    style={{ background: "none", border: "1px solid #fca5a5", borderRadius: 6, color: "#dc2626", cursor: "pointer", fontSize: 12, fontWeight: 600, padding: "4px 10px", fontFamily: "inherit" }}
                  >Cancel PO</button>
                </div>
              </div>
            ))}
            <div style={{ display: "grid", gridTemplateColumns: COL_PO, padding: "12px 20px", background: "#f9fafb", borderTop: "2px solid #e5e7eb" }}>
              <div style={{ fontWeight: 700, fontSize: 13, color: "#111827", gridColumn: "1 / 5" }}>{uniquePOs.length} PO{uniquePOs.length !== 1 ? "s" : ""} Created</div>
              <div style={{ fontWeight: 800, fontSize: 14, color: "#111827" }}>{fmtINR(poTotal)}</div>
              <div /><div />
            </div>
          </div>
        </div>
      )}

      {/* ── Pending: vendor allocated, PO not yet raised ── */}
      {pendingItems.length > 0 && (
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, gap: 12, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, color: "#111827" }}>
                {hasPOs ? "Additional Vendor Selections — Pending PO" : "Vendor Selections — Ready to Raise PO"}
              </div>
              <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 3 }}>
                A separate PO is raised per vendor. Multi-vendor splits each create their own PO.
              </div>
            </div>
            <button
              onClick={() => onCreatePurchaseOrders(pendingItems.map(p => p.sub.id))}
              style={{ padding: "9px 22px", border: "none", borderRadius: 8, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 700, fontSize: 14, fontFamily: "inherit", whiteSpace: "nowrap" }}
            >
              Raise Purchase Orders ({pendingItems.length})
            </button>
          </div>

          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden" }}>
            {/* Header */}
            <div style={{ display: "grid", gridTemplateColumns: COL_PND, padding: "10px 20px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.4 }}>
              {["ITEM / SUB-ORDER", "VENDOR(S)", "ORDERED QTY", "UNIT PRICE", "EST. TOTAL"].map(h => <div key={h}>{h}</div>)}
            </div>

            {/* Rows */}
            {pendingItems.map((pi, idx) => {
              const isMulti = pi.allocations.length > 1;
              const totalQty = pi.allocations.reduce((s, a) => s + a.qty, 0);
              const estTotal = pi.allocations.reduce((s, a) => s + a.unitPrice * a.qty, 0);
              const primaryAlloc = pi.allocations[0];
              return (
                <div key={pi.sub.id} style={{ borderBottom: idx < pendingItems.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
                  <div style={{ display: "grid", gridTemplateColumns: COL_PND, padding: "14px 20px", alignItems: "start" }}>
                    {/* Item */}
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13, color: "#111827", marginBottom: 2 }}>{pi.sub.itemName}</div>
                      <div style={{ fontSize: 11, color: "#9ca3af" }}>{pi.sub.id}</div>
                      {pi.sub.category && <div style={{ fontSize: 11, color: "#6b7280", marginTop: 1 }}>{pi.sub.category}</div>}
                    </div>
                    {/* Vendor(s) */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      {isMulti
                        ? pi.allocations.map((a, ai) => (
                          <div key={ai} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <div style={{ width: 22, height: 22, borderRadius: "50%", background: ai === 0 ? "#2563eb" : "#16a34a", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                              {(a.vendorName[0] || "V").toUpperCase()}
                            </div>
                            <div>
                              <div style={{ fontSize: 12.5, fontWeight: 600, color: "#111827" }}>{a.vendorName}</div>
                              <div style={{ fontSize: 11, color: "#6b7280" }}>{a.qty} Nos</div>
                            </div>
                          </div>
                        ))
                        : (
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <div style={{ width: 26, height: 26, borderRadius: "50%", background: "#2563eb", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, flexShrink: 0 }}>
                              {(primaryAlloc.vendorName[0] || "V").toUpperCase()}
                            </div>
                            <div>
                              <div style={{ fontSize: 12.5, fontWeight: 600, color: "#111827" }}>{primaryAlloc.vendorName}</div>
                              {primaryAlloc.location && <div style={{ fontSize: 11, color: "#6b7280" }}>{primaryAlloc.location}</div>}
                            </div>
                          </div>
                        )
                      }
                      {isMulti && <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>{pi.allocations.length} vendors · {pi.allocations.length} POs will be raised</div>}
                    </div>
                    {/* Ordered Qty */}
                    <div style={{ fontSize: 13, fontWeight: 600, color: "#111827", paddingTop: 2 }}>{totalQty} Nos</div>
                    {/* Unit Price */}
                    <div style={{ fontSize: 13, color: "#374151", paddingTop: 2 }}>
                      {isMulti
                        ? <span style={{ fontSize: 12, color: "#6b7280" }}>Split</span>
                        : fmtINR(primaryAlloc.unitPrice)
                      }
                    </div>
                    {/* Est. Total */}
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: "#111827", paddingTop: 2 }}>{fmtINR(estTotal)}</div>
                  </div>
                </div>
              );
            })}

            {/* Footer */}
            <div style={{ display: "grid", gridTemplateColumns: COL_PND, padding: "12px 20px", background: "#f9fafb", borderTop: "2px solid #e5e7eb" }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: "#111827" }}>{pendingItems.length} item{pendingItems.length !== 1 ? "s" : ""}</div>
              <div />
              <div style={{ fontSize: 13, fontWeight: 700, color: "#111827" }}>
                {pendingItems.reduce((a, pi) => a + pi.allocations.reduce((s, al) => s + al.qty, 0), 0)} Nos
              </div>
              <div />
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#111827" }}>
                {fmtINR(pendingItems.reduce((a, pi) => a + pi.allocations.reduce((s, al) => s + al.unitPrice * al.qty, 0), 0))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* What's next */}
      {hasPOs && pendingItems.length === 0 && (
        <div style={{ padding: "16px 20px", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 10, display: "flex", alignItems: "center", gap: 14 }}>
          <span style={{ fontSize: 22 }}>📋</span>
          <div style={{ fontSize: 13.5, color: "#1e40af", lineHeight: 1.6 }}>
            <strong>What's next?</strong> The vendors will receive their POs shortly and confirm delivery timelines. Track each order's status under the <strong>Sub Orders / Items</strong> tab.
          </div>
        </div>
      )}
    </div>
  );
}

const PASSWORD_PROTECTED_DOCUMENT_TYPES = new Set(["License", "Password Protected"]);

async function hashDocumentPassword(password: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function readDocumentAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The document could not be read."));
    reader.readAsDataURL(file);
  });
}

function PasswordDialog({
  title,
  description,
  confirmPassword = false,
  failureMessage = "The document could not be saved. Please try again.",
  recipientOptions = [],
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  confirmPassword?: boolean;
  failureMessage?: string;
  recipientOptions?: Array<{ value: string; label: string }>;
  onSubmit: (password: string, recipientEmail?: string) => boolean | void | Promise<boolean | void>;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [recipients, setRecipients] = useState(recipientOptions);
  const [recipient, setRecipient] = useState(recipientOptions[0]?.value || "");
  const [newRecipient, setNewRecipient] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const isVendorLocked = Boolean(lockedMethod);
  const readOnlyFieldStyle = isVendorLocked
    ? { ...inSt, background: "#f9fafb", color: "#374151", cursor: "default" as const }
    : inSt;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password) {
      setError("Please enter a password.");
      return;
    }
    if (confirmPassword && password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    if (confirmPassword && (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.trim()))) {
      setError("Select a valid recipient email address.");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const result = await onSubmit(password, confirmPassword ? recipient.trim() : undefined);
      if (result !== false) onClose();
      else setError(failureMessage);
    } catch {
      setError("The password could not be applied. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="document-password-title"
      style={{ position: "fixed", inset: 0, zIndex: 1400, background: "rgba(17, 24, 39, 0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
      onMouseDown={event => { if (event.target === event.currentTarget && !submitting) onClose(); }}
    >
      <form onSubmit={handleSubmit} style={{ width: "100%", maxWidth: 420, background: "#fff", borderRadius: 12, boxShadow: "0 16px 40px rgba(0,0,0,0.22)", padding: 24 }}>
        <div id="document-password-title" style={{ fontSize: 16, fontWeight: 700, color: "#111827", marginBottom: 6 }}>{title}</div>
        <div style={{ fontSize: 13, lineHeight: 1.5, color: "#6b7280", marginBottom: 18 }}>{description}</div>
        <label style={lbSt}>Password</label>
        <input
          autoFocus
          type="password"
          value={password}
          onChange={event => { setError(""); setPassword(event.target.value); }}
          placeholder="Enter password"
          autoComplete={confirmPassword ? "new-password" : "current-password"}
          style={inSt}
        />
        {confirmPassword && (
          <>
            <label style={{ ...lbSt, marginTop: 12 }}>Confirm Password</label>
            <input
              type="password"
              value={confirmation}
              onChange={event => { setError(""); setConfirmation(event.target.value); }}
              placeholder="Re-enter password"
              autoComplete="new-password"
              style={inSt}
            />
          </>
        )}
         {confirmPassword && (
           <div style={{ marginTop: 14 }}>
             <label style={lbSt}>Send password and document to</label>
             <select
               value={recipient}
               onChange={event => {
                 const value = event.target.value;
                 if (value === "__add_new__") {
                   setNewRecipient("");
                   setRecipient("");
                 } else {
                   setRecipient(value);
                   setNewRecipient("");
                 }
                 setError("");
               }}
               style={{ ...inSt, appearance: "none" }}
             >
               <option value="">Select an email address</option>
               {recipients.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
               <option value="__add_new__">＋ Add new email address</option>
             </select>
             {!recipient && (
               <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                 <input
                   type="email"
                   value={newRecipient}
                   onChange={event => { setNewRecipient(event.target.value); setError(""); }}
                   placeholder="Enter new email address"
                   autoComplete="email"
                   style={{ ...inSt, marginBottom: 0, flex: 1 }}
                 />
                 <button
                   type="button"
                   disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newRecipient.trim())}
                   onClick={() => {
                     const email = newRecipient.trim().toLowerCase();
                     const existing = recipients.find(option => option.value.toLowerCase() === email);
                     if (existing) {
                       setRecipient(existing.value);
                     } else {
                       setRecipients(previous => [...previous, { value: email, label: `New recipient — ${email}` }]);
                       setRecipient(email);
                     }
                     setNewRecipient("");
                     setError("");
                   }}
                   style={{ padding: "0 12px", border: "1px solid #2563eb", borderRadius: 7, background: "#eff6ff", color: "#1d4ed8", cursor: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newRecipient.trim()) ? "pointer" : "not-allowed", fontWeight: 600, fontFamily: "inherit", whiteSpace: "nowrap" }}
                 >
                   Add
                 </button>
               </div>
             )}
           </div>
         )}
        {error && <div role="alert" style={{ marginTop: 12, color: "#b91c1c", fontSize: 12.5 }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 22 }}>
          <button type="button" onClick={onClose} disabled={submitting} style={{ padding: "9px 18px", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", color: "#374151", cursor: submitting ? "not-allowed" : "pointer", fontWeight: 600, fontFamily: "inherit" }}>Cancel</button>
          <button type="submit" data-confirmation-skip disabled={submitting} style={{ padding: "9px 18px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: submitting ? "wait" : "pointer", fontWeight: 600, fontFamily: "inherit" }}>{submitting ? "Please wait..." : confirmPassword ? "Protect & Save" : "Unlock & Download"}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

// ── Upload Document Modal ─────────────────────────────────────────────────────
function UploadDocModal({
  onSave,
  recipientOptions = [],
  onClose,
  initialType = "",
  initialDescription = "",
}: {
  onSave: (
    doc: any,
    protectedDetails?: { password: string; recipientEmail: string },
  ) => boolean | Promise<boolean>;
  recipientOptions?: Array<{ value: string; label: string }>;
  onClose: () => void;
  initialType?: string;
  initialDescription?: string;
}) {
  const [file, setFile] = useState(null);
  const [form, setForm] = useState({ type: initialType, description: initialDescription });
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [showPasswordDialog, setShowPasswordDialog] = useState(false);
  const fileRef = useRef<any>();

  const handleFile = f => {
    if (f) {
      setError("");
      setFile(f);
    }
  };
  const ext = file ? (file as any).name.split(".").pop() : "";

  const saveDocument = async (password?: string, recipientEmail?: string) => {
    if (!file) return false;
    const documentFile = file as File;
    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + "\n" + now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const dataUrl = await readDocumentAsDataUrl(documentFile);
    const passwordHash = password ? await hashDocumentPassword(password) : undefined;
    const saved = await onSave({
      id: "d" + Date.now(),
      name: documentFile.name,
      ext,
      size: (documentFile.size / 1024).toFixed(0) + " KB",
      type: form.type,
      uploadedBy: getActivityActor("System Owner"),
      uploadedOn: dateStr,
      description: form.description,
      dataUrl,
      passwordHash,
    }, password && recipientEmail ? { password, recipientEmail } : undefined);
    return saved !== false;
  };

  const handleSave = () => {
    if (!file) {
      setError("Please attach a document before saving.");
      return;
    }
    if (!form.type) {
      setError("Please select a document type.");
      return;
    }
    if (PASSWORD_PROTECTED_DOCUMENT_TYPES.has(form.type)) {
      setShowPasswordDialog(true);
      return;
    }
    void saveDocument().then(saved => {
      if (saved) onClose();
      else setError("The document could not be saved. Please try again.");
    }).catch(() => setError("The document could not be saved. Please try again."));
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "#fff", zIndex: 600, overflowY: "auto" }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", minHeight: "100%", width: "100%", display: "flex", flexDirection: "column" }}>
        <div style={{ position: "sticky", top: 0, zIndex: 1, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 32px", background: "#fff", borderBottom: "1px solid #e5e7eb" }}>
          <span style={{ fontSize: 15, fontWeight: 700 }}>
            {initialType === "License" ? "Upload Licence / Key File" : "Upload Document"}
          </span>
          <button type="button" onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ width: "100%", maxWidth: 960, boxSizing: "border-box", margin: "0 auto", padding: "32px", flex: 1 }}>
          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }}
            onClick={() => fileRef.current.click()}
            style={{ border: `2px dashed ${dragging ? "#2563eb" : "#d1d5db"}`, borderRadius: 10, padding: "28px 20px", textAlign: "center", cursor: "pointer", background: dragging ? "#eff6ff" : "#f9fafb", marginBottom: 18, transition: "all 0.15s" }}>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.xlsx,.docx,.png,.jpg,.jpeg,.lic,.license,.key,.txt"
              style={{ display: "none" }}
              onClick={e => e.stopPropagation()}
              onChange={e => handleFile((e.target.files as any)[0])}
            />
            {file ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
                <DocTypeIcon ext={ext} size={36} />
                <div style={{ textAlign: "left" }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "#111827" }}>{(file as any).name}</div>
                  <div style={{ fontSize: 12, color: "#6b7280" }}>{((file as any).size / 1024).toFixed(0)} KB</div>
                </div>
                <button onClick={e => { e.stopPropagation(); setFile(null); }} style={{ marginLeft: 8, background: "none", border: "none", color: "#9ca3af", cursor: "pointer", fontSize: 18 }}>×</button>
              </div>
            ) : (
              <>
                <div style={{ fontSize: 28, marginBottom: 8, color: "#9ca3af" }}>⬆</div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: "#374151" }}>Click to upload or drag & drop</div>
                <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 4 }}>PDF, XLSX, DOCX, PNG, JPG, LIC, KEY, TXT supported</div>
              </>
            )}
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Document Type</label>
            <select value={form.type} onChange={e => { setError(""); setForm({ ...form, type: e.target.value }); }} style={{ ...inSt, appearance: "none" }}>
              <option value="">Select type</option>
              {["Purchase Order", "Quotation", "Invoice", "Contract", "Shipping Document", "License", "Password Protected", "Other"].map(t => <option key={t}>{t}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 6 }}>
            <label style={lbSt}>Description</label>
            <textarea rows={3} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="Add a description..." style={{ ...inSt, resize: "vertical" }} />
          </div>
          {error && (
            <div role="alert" style={{ marginTop: 12, padding: "9px 11px", borderRadius: 7, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 12.5, lineHeight: 1.4 }}>
              {error}
            </div>
          )}
        </div>
        <div style={{ borderTop: "1px solid #e5e7eb", padding: "16px 32px 24px", background: "#fff" }}>
          <div style={{ width: "100%", maxWidth: 960, margin: "0 auto", display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <button type="button" onClick={onClose} style={{ width: 160, padding: "10px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Cancel</button>
            <button type="button" data-confirmation-skip onClick={handleSave} style={{ width: 180, padding: "10px 0", border: "none", borderRadius: 7, background: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Save Document</button>
          </div>
        </div>
      </div>
      {showPasswordDialog && (
        <PasswordDialog
          title="Protect this document"
          description="Create a password for this document. Anyone who downloads it, including NIDO users and clients, must enter this password first."
          confirmPassword
          recipientOptions={recipientOptions}
          onSubmit={(password, recipientEmail) => saveDocument(password, recipientEmail).then(saved => {
            if (!saved) return false;
            onClose();
            return true;
          })}
          onClose={() => setShowPasswordDialog(false)}
        />
      )}
    </div>
  );
}

// ── Documents & Notes Tab ─────────────────────────────────────────────────────
function DocTypeTag({ type }) {
  const map: any = {
    "Purchase Order": { bg: "#eff6ff", color: "#1e40af", border: "#bfdbfe" },
    "Quotation": { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
    "Proforma Invoice": { bg: "#eef2ff", color: "#3730a3", border: "#c7d2fe" },
    "Invoice": { bg: "#faf5ff", color: "#6b21a8", border: "#d8b4fe" },
    "Contract": { bg: "#fff7ed", color: "#9a3412", border: "#fed7aa" },
    "Shipping Document": { bg: "#f0f9ff", color: "#0369a1", border: "#bae6fd" },
    License: { bg: "#fefce8", color: "#854d0e", border: "#fde68a" },
    "Password Protected": { bg: "#fdf2f8", color: "#9d174d", border: "#f9a8d4" },
    "Other": { bg: "#f9fafb", color: "#6b7280", border: "#e5e7eb" },
  };
  const s = map[type] || map["Other"];
  return <span style={{ padding: "3px 10px", borderRadius: 12, fontSize: 12, fontWeight: 500, background: s.bg, color: s.color, border: `1px solid ${s.border}`, whiteSpace: "nowrap" }}>{type}</span>;
}

function DocRowMenu({ onDownload, onRemove }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<any>(null);
  const triggerRef = useRef<any>(null);
  const menuRef = useRef<any>(null);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });

  const updateMenuPosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = 170;
     const menuHeight = onRemove ? 88 : 48;
    const gap = 6;
    const top = rect.bottom + gap + menuHeight <= window.innerHeight - 8
      ? rect.bottom + gap
      : Math.max(8, rect.top - menuHeight - gap);
    const left = Math.min(
      Math.max(8, rect.right - menuWidth),
      Math.max(8, window.innerWidth - menuWidth - 8),
    );
    setMenuPosition({ top, left });
  };

  useEffect(() => {
    const h = e => {
      if (
        ref.current &&
        !ref.current.contains(e.target) &&
        !menuRef.current?.contains(e.target)
      ) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  useEffect(() => {
    if (!open) return;
    updateMenuPosition();
    const closeOnScroll = () => setOpen(false);
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        ref={triggerRef}
        aria-label="Document actions"
        aria-expanded={open}
        onClick={() => {
          if (!open) updateMenuPosition();
          setOpen(v => !v);
        }}
        style={{ background: "none", border: "none", cursor: "pointer", color: "#6b7280", fontSize: 20, padding: "2px 6px", borderRadius: 6, lineHeight: 1 }}
      >⋮</button>
      {open && createPortal(
        <div
          ref={menuRef}
          style={{
            position: "fixed",
            top: menuPosition.top,
            left: menuPosition.left,
            background: "#fff",
            border: "1px solid #e5e7eb",
            borderRadius: 9,
            boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
            zIndex: 1200,
            width: 170,
            overflow: "hidden",
          }}
        >
          <button onClick={() => { onDownload(); setOpen(false); }} style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "10px 14px", border: "none", background: "none", textAlign: "left", cursor: "pointer", fontSize: 13.5, fontFamily: "inherit", color: "#374151" }}
            onMouseEnter={e => (e.currentTarget.style.background = "#f9fafb")} onMouseLeave={e => (e.currentTarget.style.background = "none")}>
            <span>⬇</span> Download Document
          </button>
          {onRemove && (
            <>
              <div style={{ height: 1, background: "#f3f4f6" }} />
              <button onClick={() => { onRemove(); setOpen(false); }} style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "10px 14px", border: "none", background: "none", textAlign: "left", cursor: "pointer", fontSize: 13.5, fontFamily: "inherit", color: "#dc2626" }}
                onMouseEnter={e => (e.currentTarget.style.background = "#fef2f2")} onMouseLeave={e => (e.currentTarget.style.background = "none")}>
                <span>🗑</span> Remove
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

function DocumentsNotesTab({
  orderId,
  locked = false,
  auditNote,
  onDocumentActivity,
  licenseUploadRequest,
}: {
  orderId: string;
  locked?: boolean;
  auditNote?: OrderNote | null;
  onDocumentActivity?: (text: string) => void;
  licenseUploadRequest?: { id: number; itemName: string } | null;
}) {
  const { user, isClientPortalUser, authContext } = useAuth();
  const { hasPermission: hasModulePermission, getModulePermissions, isSuperAdmin } = usePermissions();
  const hasExplicitVendorOrdersPerm =
    Object.keys(getModulePermissions("platform_vendors_orders")).length > 0;
  const canViewVendorOrders =
    !authContext ||
    isSuperAdmin ||
    (hasExplicitVendorOrdersPerm
      ? hasModulePermission("platform_vendors_orders", "view")
      : hasModulePermission("purchase_orders", "view") || hasModulePermission("vendors", "view"));
  const { orders } = useMyOrders();
  const notesKey = `nido_notes_${orderId}`;
  const docsKey = `nido_docs_${orderId}`;
  const currentOrder = orders.find(order => order.id === orderId);
  const recipientOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    const addRecipient = (email: string | undefined, label: string) => {
      const normalized = email?.trim().toLowerCase();
      if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || seen.has(normalized)) return;
      seen.add(normalized);
      options.push({ value: normalized, label: `${label} — ${normalized}` });
    };

    const client = getClients().find(candidate =>
      (currentOrder?.clientId && candidate.id === currentOrder.clientId)
      || candidate.name === currentOrder?.client,
    );
    addRecipient(client?.email, "Client");

    const portalClientId = currentOrder?.clientId || client?.id;
    if (portalClientId) {
      getPortalUsersByClient(portalClientId).forEach(portalUser => {
        addRecipient(portalUser.email, `Portal user: ${portalUser.name || "User"}`);
      });
    }
    return options;
  }, [currentOrder]);

  const [docs, setDocs] = useState(() => {
    try { return JSON.parse(localStorage.getItem(docsKey) || "null") || INITIAL_DOCS; } catch { return INITIAL_DOCS; }
  });
  const [notes, setNotes] = useState(() => {
    try { return JSON.parse(localStorage.getItem(notesKey) || "null") || INITIAL_NOTES; } catch { return INITIAL_NOTES; }
  });
  const [noteText, setNoteText] = useState("");
  const [visibility, setVisibility] = useState("Internal Note");
  const [showUpload, setShowUpload] = useState(false);
  const [protectedDocument, setProtectedDocument] = useState<any | null>(null);
  const [docSearch, setDocSearch] = useState("");
  const [docFeedback, setDocFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [uploadPreset, setUploadPreset] = useState<{ type: string; description: string } | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(() => Boolean(currentOrder?.orderNotes?.trim()));

  const mergeWithClientOrderNote = (baseNotes: OrderNote[]): OrderNote[] => {
    const seen = new Set<string>();
    const deduped: OrderNote[] = [];
    for (const item of baseNotes) {
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      deduped.push(item);
    }
    const checkoutNote = currentOrder?.orderNotes?.trim();
    if (checkoutNote) {
      const checkoutId = `client-checkout-note-${orderId}`;
      if (!seen.has(checkoutId)) {
        const checkoutDate = [currentOrder?.orderDate, currentOrder?.orderTime].filter(Boolean).join(" ").trim() || "Order Placed";
        deduped.push({
          id: checkoutId,
          author: currentOrder?.orderedBy || currentOrder?.client || "Client",
          date: checkoutDate,
          text: `Client Checkout Note: ${checkoutNote}`,
          visibility: "External Note",
        });
      }
    }
    return sortNotesSequentially(deduped);
  };

  const syncRemoteOrderNotes = async () => {
    try {
      const remoteNotes = await loadOrderNotesFromSupabase(orderId);
      const linkedPOs = getAllPOs().filter((po) => po.orderId === orderId && po.dbPoId);
      const poHistoryLists = await Promise.all(
        linkedPOs.map((po) =>
          loadPurchaseOrderHistoryFromSupabase(String(po.dbPoId))
            .then((items) =>
              items.map((item) => ({
                id: item.id,
                author: item.author,
                date: item.date,
                text: /^\[(PO|VO)-/i.test(String(item.text || "").trim())
                  ? item.text
                  : `[${po.poNumber}] ${item.text}`,
                visibility: (item.visibility === "External Note" ? "External Note" : "Internal Note") as
                  | "Internal Note"
                  | "External Note",
                ...(item.kind ? { kind: item.kind } : {}),
              })),
            )
            .catch(() => [] as OrderNote[]),
        ),
      );
      const combinedRemote = [...remoteNotes, ...poHistoryLists.flat()];
      setNotes(prev => mergeWithClientOrderNote([...combinedRemote, ...prev]));
    } catch {
      // Keep local notes if remote query is unavailable.
    }
  };

  useEffect(() => {
    if (currentOrder?.orderNotes?.trim()) {
      setNotesOpen(true);
    }
    setNotes(prev => mergeWithClientOrderNote(prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentOrder?.orderNotes, orderId]);

  useEffect(() => {
    if (!orderId) return;
    if (notesOpen) {
      void syncRemoteOrderNotes();
    }
    const intervalId = notesOpen
      ? window.setInterval(() => {
          void syncRemoteOrderNotes();
        }, 15000)
      : null;
    return () => {
      if (intervalId !== null) window.clearInterval(intervalId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, notesOpen]);

  useEffect(() => {
    if (!orderId || typeof (supabase as { channel?: unknown })?.channel !== "function") return;
    const channel = supabase
      .channel(`order-notes-sync-${orderId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "order_status_history",
        },
        () => {
          void syncRemoteOrderNotes();
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  useEffect(() => {
    if (!licenseUploadRequest || locked || isClientPortalUser) return;
    setDocFeedback(null);
    setUploadPreset({
      type: "License",
      description: `Licence/key file for ${licenseUploadRequest.itemName}`,
    });
    setShowUpload(true);
  }, [licenseUploadRequest?.id, locked, isClientPortalUser]);

  // Reload docs/notes when the order changes, and persist on every change so
  // both stay in sync between the owner platform and the client portal.
  useEffect(() => {
    try {
      const localNotes = JSON.parse(localStorage.getItem(notesKey) || "null") || INITIAL_NOTES;
      setNotes(mergeWithClientOrderNote(localNotes));
    } catch {
      setNotes(mergeWithClientOrderNote(INITIAL_NOTES));
    }
    try { setDocs(JSON.parse(localStorage.getItem(docsKey) || "null") || INITIAL_DOCS); } catch { setDocs(INITIAL_DOCS); }
    void syncRemoteOrderNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  useEffect(() => {
    const onOrderNotesUpdated = (event: Event) => {
      const detailOrderId = (event as CustomEvent)?.detail?.orderId;
      if (detailOrderId && detailOrderId !== orderId) return;
      try {
        const localNotes = JSON.parse(localStorage.getItem(notesKey) || "null") || INITIAL_NOTES;
        setNotes(prev => mergeWithClientOrderNote([...localNotes, ...prev]));
      } catch { /* ignore malformed notes */ }
      void syncRemoteOrderNotes();
    };
    const onOrderDocsUpdated = (event: Event) => {
      if ((event as CustomEvent).detail?.orderId !== orderId) return;
      try { setDocs(JSON.parse(localStorage.getItem(docsKey) || "null") || INITIAL_DOCS); } catch { /* ignore malformed docs */ }
    };
    window.addEventListener("orderNotesUpdated", onOrderNotesUpdated);
    window.addEventListener("orderDocsUpdated", onOrderDocsUpdated);
    return () => {
      window.removeEventListener("orderNotesUpdated", onOrderNotesUpdated);
      window.removeEventListener("orderDocsUpdated", onOrderDocsUpdated);
    };
  }, [orderId, notesKey, docsKey]);

  useEffect(() => {
    localStorage.setItem(notesKey, JSON.stringify(notes));
  }, [notes, notesKey]);

  useEffect(() => {
    try {
      localStorage.setItem(docsKey, JSON.stringify(docs));
    } catch {
      setDocFeedback({ type: "error", message: "Documents could not be saved because browser storage is unavailable or full." });
    }
  }, [docs, docsKey]);

  useEffect(() => {
    if (!auditNote) return;
    setNotes(prev => prev.some(note => note.id === auditNote.id) ? prev : [auditNote, ...prev]);
  }, [auditNote]);

  useEffect(() => {
    if (locked) {
      setShowUpload(false);
      setNoteText("");
    }
  }, [locked]);

  // Cross-tab sync: pick up notes/documents added from another open tab
  // (e.g. the owner platform and the client portal open side by side)
  // immediately, without needing a reload.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === notesKey) {
        try { setNotes(JSON.parse(e.newValue || "null") || INITIAL_NOTES); } catch { /* ignore */ }
      } else if (e.key === docsKey) {
        try { setDocs(JSON.parse(e.newValue || "null") || INITIAL_DOCS); } catch { /* ignore */ }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [notesKey, docsKey]);

  const [invoiceDocsTick, setInvoiceDocsTick] = useState(0);
  useEffect(() => {
    const syncInvoiceDocs = () => setInvoiceDocsTick((k) => k + 1);
    window.addEventListener("nidoInvoicesUpdated", syncInvoiceDocs);
    return () => window.removeEventListener("nidoInvoicesUpdated", syncInvoiceDocs);
  }, []);

  const allDocs = useMemo(() => {
    const orderInvoices = (invoiceDocsTick >= 0 ? getInvoices() : []).filter(
      inv => inv.status !== "Cancelled" && inv.originatingOrderId === orderId,
    );
    const missingInvoiceDocs = orderInvoices
      .filter(inv => !docs.some(d => d.invoiceId === inv.id || d.id === `doc-${inv.id}-proforma` || d.id === `doc-${inv.id}-invoice`))
      .map(inv => {
        const isProformaDoc = inv.status === "Proforma Invoice";
        const itemSummary = (inv.lineItems || [])
          .map(li => li.description?.trim())
          .filter(Boolean)
          .join(", ");
        return {
          id: `doc-${inv.id}-${isProformaDoc ? "proforma" : "invoice"}`,
          invoiceId: inv.id,
          name: `${inv.invoiceNumber}.pdf`,
          ext: "pdf",
          size: "PDF",
          type: isProformaDoc ? "Proforma Invoice" : "Invoice",
          uploadedBy: "System",
          uploadedOn: inv.invoiceDate || new Date(inv.createdAt).toLocaleDateString("en-IN"),
          description: `Generated from order ${orderId}${itemSummary ? ` (${itemSummary})` : ""}.`,
        };
      });
    return [...docs, ...missingInvoiceDocs];
  }, [docs, orderId, invoiceDocsTick]);

  const filteredDocs = allDocs.filter(d => !docSearch || d.name.toLowerCase().includes(docSearch.toLowerCase()) || d.type.toLowerCase().includes(docSearch.toLowerCase()));

  // Client portal users are on the "external" side of the conversation —
  // Internal Notes are staff-only and never leave the owner platform.
  const visibleNotes = notes.filter((n) => {
    if (isClientPortalUser && n.visibility === "Internal Note") return false;
    if (isClientPortalUser && /^Document (downloaded|uploaded|deleted):/i.test(String(n.text || "").trim())) return false;
    if (isClientPortalUser && /Proforma Invoice\b.*\bgenerated/i.test(String(n.text || ""))) return false;
    if (isVendorOrderOnlyNote(n) && !isProvisionedOrDeliveredStatusNote(n)) return false;
    return true;
  });

  const handleAddNote = () => {
    if (locked || !noteText.trim()) return;
    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " " + now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const author = isClientPortalUser
      ? formatClientNoteActor(currentOrder?.client, user?.name || user?.email, "Client")
      : (user?.name || "System Owner");
    // Portal notes are always external (visible to the owner platform) —
    // there's no "internal" concept on the client side.
    const noteVisibility: "Internal Note" | "External Note" = isClientPortalUser
      ? "External Note"
      : visibility === "Internal Note"
        ? "Internal Note"
        : "External Note";
    const noteId = `n_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const trimmedText = noteText.trim();
    setNotes(prev => mergeWithClientOrderNote([{ id: noteId, author, date: dateStr, text: trimmedText, visibility: noteVisibility }, ...prev]));
    setNoteText("");
    if (!isClientPortalUser) {
      setVisibility("Internal Note");
      const initials = author.split(/\s+/).filter(Boolean).map((p: string) => p[0]).join("").slice(0, 2).toUpperCase() || "SO";
      getAllPOs()
        .filter((po) => po.orderId === orderId)
        .forEach((po) => {
          appendPOActivity(po.poNumber, {
            id: noteId,
            author,
            initials,
            color: "#2563eb",
            date: dateStr,
            text: trimmedText,
            visibility: noteVisibility,
            kind: "activity",
          });
        });
    }
    void appendOrderNoteInSupabase({
      orderIdOrNumber: orderId,
      clientId: currentOrder?.clientId,
      eventId: noteId,
      eventType: "note",
      noteText: trimmedText,
      visibility: noteVisibility,
      actorName: author,
    }).catch(() => undefined);
  };

  const handleSaveDocument = async (
    doc: any,
    protectedDetails?: { password: string; recipientEmail: string },
  ): Promise<boolean> => {
    if (locked) return false;
    const nextDocs = [...docs, doc];
    try {
      // Persist before closing the modal so a successful confirmation always
      // means the document is actually stored for this order.
      localStorage.setItem(docsKey, JSON.stringify(nextDocs));
      setDocs(nextDocs);
    } catch {
      setDocFeedback({ type: "error", message: "The document could not be saved because browser storage is unavailable or full." });
      return false;
    }
    onDocumentActivity?.(`Document uploaded: ${doc.name || "Untitled document"} (${doc.type || "Document"}).`);

    if (protectedDetails) {
      try {
        const base64Content = typeof doc.dataUrl === "string" && doc.dataUrl.includes(",")
          ? doc.dataUrl.slice(doc.dataUrl.indexOf(",") + 1)
          : "";
        const result = await dispatchPlatformEmail({
          category: "procurement_notification",
          to: [protectedDetails.recipientEmail],
          subject: `Protected Document for Order ${orderId}: ${doc.name || "Document"}`,
          htmlBody: `<p>Hello ${currentOrder?.client || "Client"},</p><p>The protected document <strong>${doc.name || "protected document"}</strong> (${doc.type || "Document"}) for order <strong>${orderId}</strong> is attached.</p><p>Access Password: <code>${protectedDetails.password}</code></p>`,
          textBody: `Protected document ${doc.name || "protected document"} for order ${orderId}. Password: ${protectedDetails.password}`,
          attachments: base64Content
            ? [{ filename: doc.name || "protected-document", content: base64Content }]
            : [],
          referenceType: "order",
          referenceId: orderId,
        });
        if (!result.sent) {
          setDocFeedback({
            type: "error",
            message: `Document saved, but the password email could not be sent: ${result.error || "Email service unavailable."}`,
          });
        } else {
          setDocFeedback({ type: "success", message: `Protected document saved and emailed to ${protectedDetails.recipientEmail}.` });
        }
      } catch (error) {
        setDocFeedback({
          type: "error",
          message: `Document saved, but the password email could not be sent: ${error instanceof Error ? error.message : "Email service unavailable."}`,
        });
      }
    }
    return true;
  };

  const downloadDocument = (doc: any): boolean => {
    const sourceUrl = doc?.dataUrl || doc?.url || doc?.fileUrl || "";
    if (!sourceUrl && (doc?.invoiceId || doc?.type === "Proforma Invoice" || doc?.type === "Invoice")) {
      const baseName = String(doc?.name || "").replace(/\.pdf$/i, "");
      const linkedInvoice =
        (doc?.invoiceId ? getInvoiceById(doc.invoiceId) : undefined) ||
        getInvoices().find(
          (inv) =>
            inv.status !== "Cancelled" &&
            ((baseName && inv.invoiceNumber === baseName) ||
              (inv.originatingOrderId === orderId &&
                (doc?.type === "Proforma Invoice" ? inv.status === "Proforma Invoice" : true))),
        );
      if (linkedInvoice) {
        void loadClientInvoiceByIdFromSupabase(linkedInvoice.id)
          .catch(() => null)
          .then((detailed) => downloadInvoicePdf(detailed ?? linkedInvoice))
          .then(() => {
            onDocumentActivity?.(`Document downloaded: ${doc.name || "document"} (${doc.type || "Document"}).`);
          })
          .catch(() => {
            setDocFeedback({ type: "error", message: "The invoice PDF could not be generated. Please try again." });
            toast.error("The invoice PDF could not be generated. Please try again.");
          });
        return true;
      }
    }
    if (!sourceUrl && (doc?.poNumber || doc?.type === "Purchase Order")) {
      const poKey = doc.poNumber || String(doc.name || "").replace(/\.pdf$/i, "");
      const linkedPO = poKey ? getPOByNumber(poKey) : undefined;
      if (linkedPO) {
        void downloadPOPdf(linkedPO).then(() => {
          onDocumentActivity?.(`Document downloaded: ${doc.name || "document"} (${doc.type || "Document"}).`);
        }).catch(() => {
          setDocFeedback({ type: "error", message: "The purchase order PDF could not be generated. Please try again." });
          toast.error("The purchase order PDF could not be generated. Please try again.");
        });
        return true;
      }
    }
    if (!sourceUrl) {
      setDocFeedback({ type: "error", message: "This document is not available for download." });
      toast.error("This document is not available for download.");
      return false;
    }
    downloadDataUri(sourceUrl, doc.name || "document");
    onDocumentActivity?.(`Document downloaded: ${doc.name || "document"} (${doc.type || "Document"}).`);
    return true;
  };

  const handleDownloadDocument = (doc: any) => {
    if (doc.passwordHash) {
      setProtectedDocument(doc);
      return;
    }
    downloadDocument(doc);
  };

  const unlockAndDownload = async (password: string): Promise<boolean> => {
    if (!protectedDocument?.passwordHash) return false;
    const passwordHash = await hashDocumentPassword(password);
    if (passwordHash !== protectedDocument.passwordHash) return false;
    return downloadDocument(protectedDocument);
  };

  const handleRemoveDocument = (docId: string) => {
    if (locked) return;
    const nextDocs = docs.filter(d => d.id !== docId);
    try {
      localStorage.setItem(docsKey, JSON.stringify(nextDocs));
      setDocs(nextDocs);
      setDocFeedback({ type: "success", message: "Document removed successfully." });
    } catch {
      setDocFeedback({ type: "error", message: "The document could not be removed. Please try again." });
    }
  };

  return (
    <>
      {docFeedback && createPortal(
        <div
          role="alert"
          style={{
            position: "fixed",
            top: 24,
            right: 24,
            zIndex: 1200,
            minWidth: 300,
            maxWidth: 440,
            padding: "12px 14px",
            borderRadius: 9,
            background: docFeedback.type === "success" ? "#f0fdf4" : "#fef2f2",
            border: `1px solid ${docFeedback.type === "success" ? "#86efac" : "#fca5a5"}`,
            color: docFeedback.type === "success" ? "#166534" : "#b91c1c",
            boxShadow: "0 8px 28px rgba(0,0,0,0.18)",
            fontSize: 13,
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span>{docFeedback.message}</span>
          <button onClick={() => setDocFeedback(null)} aria-label="Dismiss message" style={{ border: "none", background: "none", color: "inherit", cursor: "pointer", fontSize: 18, lineHeight: 1, padding: 0 }}>×</button>
        </div>,
        document.body,
      )}
      <div style={{ padding: "20px 24px 28px" }}>
      {locked && (
        <div style={{ background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 9, padding: "12px 16px", marginBottom: 20, display: "flex", alignItems: "flex-start", gap: 10 }}>
          <span style={{ fontSize: 17, lineHeight: 1.2 }}>🔒</span>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: "#374151" }}>
              {isClientPortalUser ? "Notes are read-only" : "Documents & Notes are read-only"}
            </div>
            <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 3 }}>
              {isClientPortalUser
                ? "Existing notes remain available for review. New notes are disabled until a return request is raised."
                : "Existing notes and documents remain available for review and download. New uploads and notes are disabled until a return request is raised."}
            </div>
          </div>
        </div>
      )}
      {!isClientPortalUser && (
      <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginBottom: 16, background: "#fff" }}>
        <div
          onClick={() => setDocsOpen(prev => !prev)}
          role="button"
          tabIndex={0}
          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDocsOpen(prev => !prev); } }}
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", cursor: "pointer", background: docsOpen ? "#f9fafb" : "#fff", borderBottom: docsOpen ? "1px solid #e5e7eb" : "none" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 12, color: "#6b7280", transition: "transform 0.15s", display: "inline-block", transform: docsOpen ? "rotate(90deg)" : "rotate(0deg)" }}>▶</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14.5, color: "#111827" }}>Documents</div>
              <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 1 }}>{allDocs.length} document{allDocs.length !== 1 ? "s" : ""}</div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }} onClick={e => e.stopPropagation()}>
            <div style={{ position: "relative" }}>
              <span style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "#9ca3af", fontSize: 13 }}>🔍</span>
              <input value={docSearch} onChange={e => { setDocSearch(e.target.value); if (!docsOpen) setDocsOpen(true); }} placeholder="Search documents..."
                style={{ padding: "7px 12px 7px 28px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 13, fontFamily: "inherit", outline: "none", width: 200 }} />
            </div>
            {!isClientPortalUser && !locked && (
              <button onClick={() => { setDocFeedback(null); setDocsOpen(true); setShowUpload(true); }}
                style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 16px", border: "none", borderRadius: 8, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>
                ⬆ Upload Document
              </button>
            )}
          </div>
        </div>
        {docsOpen && (
          <div style={{ padding: "14px 18px 18px" }}>
            <div style={{ border: "1px solid #e5e7eb", borderRadius: 9, overflowX: "auto", overflowY: "hidden" }}>
              <div style={{ display: "grid", gridTemplateColumns: DOCUMENT_GRID_COLUMNS, minWidth: 980, gap: 12, padding: "10px 22px", boxSizing: "border-box", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.4, whiteSpace: "nowrap" }}>
                {["DOCUMENT NAME", "TYPE", "UPLOADED BY", "UPLOADED ON", "DESCRIPTION", "ACTIONS"].map(h => <div key={h}>{h}</div>)}
              </div>
              {filteredDocs.length === 0 ? (
                <div style={{ padding: "32px 20px", textAlign: "center", color: "#9ca3af", fontSize: 13.5 }}>No documents found.</div>
              ) : filteredDocs.map((doc, i) => (
                <div key={doc.id} style={{ display: "grid", gridTemplateColumns: DOCUMENT_GRID_COLUMNS, minWidth: 980, gap: 12, padding: "12px 22px", boxSizing: "border-box", alignItems: "center", borderBottom: i < filteredDocs.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
                  <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 10 }}>
                    <DocTypeIcon ext={doc.ext} />
                    <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                      <a
                        href="#"
                        onClick={e => {
                          e.preventDefault();
                          handleDownloadDocument(doc);
                        }}
                        style={{ color: "#2563eb", textDecoration: "none", fontSize: 13.5, fontWeight: 600, overflowWrap: "anywhere", cursor: "pointer" }}
                      >
                        {doc.name}
                      </a>
                      <div style={{ fontSize: 11.5, color: "#9ca3af", marginTop: 1 }}>{doc.size}</div>
                    </div>
                  </div>
                  <div style={{ minWidth: 0 }}><DocTypeTag type={doc.type} /></div>
                  <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 8 }}>
                    <Avatar initial="S" color="#2563eb" size={28} />
                    <span style={{ minWidth: 0, fontSize: 13, color: "#374151", overflowWrap: "anywhere" }}>{doc.uploadedBy}</span>
                  </div>
                  <div style={{ minWidth: 0, fontSize: 12.5, color: "#374151", whiteSpace: "pre-line", lineHeight: 1.5, overflowWrap: "anywhere" }}>{doc.uploadedOn}</div>
                  <div style={{ minWidth: 0, fontSize: 13, color: "#6b7280", lineHeight: 1.45, overflowWrap: "anywhere" }}>{doc.description}</div>
                  {isClientPortalUser ? (
                    <button onClick={() => handleDownloadDocument(doc)} style={{ justifySelf: "center", background: "none", border: "none", cursor: "pointer", color: "#2563eb", fontSize: 16 }} title="Download">⬇</button>
                  ) : (
                    <div style={{ justifySelf: "center", display: "flex", alignItems: "center", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => handleDownloadDocument(doc)}
                        style={{ background: "none", border: "none", cursor: "pointer", color: "#2563eb", fontSize: 15, padding: "2px 4px" }}
                        title="Download Document"
                        aria-label={`Download ${doc.name}`}
                      >
                        ⬇
                      </button>
                      <DocRowMenu onDownload={() => handleDownloadDocument(doc)} onRemove={locked ? undefined : () => handleRemoveDocument(doc.id)} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      )}

      <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", background: "#fff" }}>
        <div
          onClick={() => setNotesOpen(prev => !prev)}
          role="button"
          tabIndex={0}
          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setNotesOpen(prev => !prev); } }}
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 18px", cursor: "pointer", background: notesOpen ? "#f9fafb" : "#fff", borderBottom: notesOpen ? "1px solid #e5e7eb" : "none" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 12, color: "#6b7280", transition: "transform 0.15s", display: "inline-block", transform: notesOpen ? "rotate(90deg)" : "rotate(0deg)" }}>▶</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14.5, color: "#111827" }}>Notes</div>
              <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 1 }}>
                {visibleNotes.length} note{visibleNotes.length !== 1 ? "s" : ""}{isClientPortalUser ? " \u2014 messages between you and the NIDO team" : ""}
              </div>
            </div>
          </div>
        </div>
        {notesOpen && (
          <div style={{ padding: "14px 18px 18px" }}>
        {locked ? (
          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "16px", marginTop: 8, background: "#f9fafb", color: "#6b7280", fontSize: 13 }}>
            🔒 Notes are read-only while this order is cancelled, delivered, activated & completed, or pickup is complete. Existing conversation history is preserved.
          </div>
        ) : (
          <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginTop: 8, marginBottom: 18 }}>
            <style>{`
              .order-note-composer-grid {
                display: grid;
                grid-template-columns: minmax(0, 1fr) 240px;
              }
              @media (max-width: 680px) {
                .order-note-composer-grid { grid-template-columns: minmax(0, 1fr); }
              }
            `}</style>
            <div className="order-note-composer-grid" style={{ gridTemplateColumns: isClientPortalUser ? "1fr" : undefined }}>
              <div style={{ padding: "10px 14px", borderRight: isClientPortalUser ? "none" : "1px solid #e5e7eb" }}>
                <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 6, color: "#111827" }}>{isClientPortalUser ? "Message the NIDO team" : "Add Note"}</div>
                <textarea value={noteText} onChange={e => { if (e.target.value.length <= 500) setNoteText(e.target.value); }} placeholder="Write your note here..."
                  rows={3} style={{ width: "100%", border: "none", outline: "none", resize: "none", fontSize: 13.5, fontFamily: "inherit", color: "#374151", boxSizing: "border-box", background: "transparent", lineHeight: 1.4 }} />
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 2 }}>
                  <div style={{ fontSize: 12, color: "#9ca3af" }}>{noteText.length} / 500</div>
                  {isClientPortalUser && (
                    <button onClick={handleAddNote} disabled={!noteText.trim()}
                      style={{ padding: "6px 18px", border: "none", borderRadius: 8, background: noteText.trim() ? "#2563eb" : "#93c5fd", color: "#fff", cursor: noteText.trim() ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13.5, fontFamily: "inherit" }}>
                      Send
                    </button>
                  )}
                </div>
              </div>
              {!isClientPortalUser && (
                <div style={{ padding: "10px 14px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, color: "#374151", marginBottom: 8 }}>Visibility</div>
                    {[["Internal Note", "🔒", "Only visible to internal users"], ["External Note", "🌐", "Visible to the client on the portal"]].map(([label, icon, sub]) => (
                      <div key={label} onClick={() => setVisibility(label)} style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 8, cursor: "pointer" }}>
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
                    <button onClick={handleAddNote} disabled={!noteText.trim()}
                      style={{ padding: "6px 18px", border: "none", borderRadius: 8, background: noteText.trim() ? "#2563eb" : "#93c5fd", color: "#fff", cursor: noteText.trim() ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13.5, fontFamily: "inherit" }}>
                      Add
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        {visibleNotes.map((note, i) => {
          const notePres = getNotePresentation(
            note,
            getUsers(),
            note.author === user?.name ? user?.role : undefined,
          );
          return (
          <div key={note.id} style={{ display: "flex", gap: 12, marginBottom: 14, padding: note.kind ? "10px 12px 14px" : "8px 12px 14px", borderBottom: i < visibleNotes.length - 1 ? "1px solid #f3f4f6" : "none", borderLeft: `3px solid ${notePres.color}`, background: note.kind === "status-change" ? "#fffbeb" : note.kind ? "#f8fafc" : "transparent", borderRadius: 7 }}>
            <Avatar initial={(note.author?.[0] || "S").toUpperCase()} color={notePres.color} size={32} />
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>{notePres.displayAuthorWithRole}</span>
                {!isClientPortalUser && (
                  <span style={{ fontSize: 11, background: notePres.badgeBg, color: notePres.badgeText, border: `1px solid ${notePres.badgeBorder}`, padding: "1px 8px", borderRadius: 10, fontWeight: 600 }}>
                    {notePres.label}
                  </span>
                )}
                <span style={{ fontSize: 12, color: "#9ca3af" }}>{note.date}</span>
                {!isClientPortalUser && (
                  <span style={{ fontSize: 11, background: note.visibility === "Internal Note" ? "#eff6ff" : "#faf5ff", color: note.visibility === "Internal Note" ? "#1d4ed8" : "#7c3aed", padding: "2px 8px", borderRadius: 10, fontWeight: 500 }}>
                    {note.visibility === "Internal Note" ? "🔒 Internal" : "🌐 Visible to client"}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 13.5, color: isProvisionedOrDeliveredStatusNote(note) ? "#111827" : "#374151", fontWeight: isProvisionedOrDeliveredStatusNote(note) ? 700 : 400, lineHeight: 1.6, whiteSpace: "pre-line" }}>
                {note.kind && <span style={{ display: "inline-block", marginRight: 8, padding: "2px 7px", borderRadius: 8, background: note.kind === "status-change" ? "#fef3c7" : "#e5e7eb", color: note.kind === "status-change" ? "#92400e" : "#4b5563", fontSize: 10.5, fontWeight: 700, verticalAlign: "middle" }}>{note.kind === "status-change" ? "STATUS CHANGE" : "ACTIVITY"}</span>}
                {note.text}
              </div>
            </div>
          </div>
          );
        })}
          </div>
        )}
      </div>
       {!locked && showUpload && (
         <UploadDocModal
           onSave={handleSaveDocument}
           recipientOptions={recipientOptions}
           initialType={uploadPreset?.type || ""}
           initialDescription={uploadPreset?.description || ""}
           onClose={() => { setShowUpload(false); setUploadPreset(null); }}
         />
       )}
      {protectedDocument && (
        <PasswordDialog
          title="Password required"
          description={`Enter the password to download ${protectedDocument.name || "this document"}.`}
          failureMessage="Incorrect password. Please try again."
          onSubmit={unlockAndDownload}
          onClose={() => setProtectedDocument(null)}
        />
      )}
      </div>
    </>
  );
}

// ── Misc modals ───────────────────────────────────────────────────────────────
function EditAssignmentModal({ data, onSave, onClose }) {
  const [nidoUsers, setNidoUsers] = useState<NidoUser[]>(() => getUsers());
  useEffect(() => {
    let mounted = true;
    const syncUsers = () => setNidoUsers(getUsers());
    window.addEventListener(NIDO_USERS_EVENT, syncUsers);
    window.addEventListener("storage", syncUsers);
    void (async () => {
      try {
        const hasSession = await hasAuthenticatedSupabaseSession();
        if (!hasSession) return;
        const remoteUsers = await loadNidoUsersFromSupabase();
        if (mounted) {
          setNidoUsers(remoteUsers);
        }
      } catch {
        // Fallback to local users store when offline or in unit tests
      }
    })();
    return () => {
      mounted = false;
      window.removeEventListener(NIDO_USERS_EVENT, syncUsers);
      window.removeEventListener("storage", syncUsers);
    };
  }, []);

  const isPlaceholderAssignee = (val?: string) =>
    !val || val === "Unassigned" || val === "Assignment pending" || val === "—";

  const [form, setForm] = useState(() => {
    const initialAssignedTo = isPlaceholderAssignee(data?.assignedTo) ? "" : String(data.assignedTo);
    const matchedUser = nidoUsers.find(
      u => (u.name || u.email || u.employeeId || "").trim() === initialAssignedTo,
    );
    const initialRole = matchedUser?.role || (!data?.role || data.role === "—" ? "" : String(data.role));
    return {
      ...data,
      assignedTo: initialAssignedTo,
      role: initialRole,
    };
  });

  const userOptions = useMemo(() => {
    const list = nidoUsers
      .filter(u => u.status === "Active")
      .map(u => {
        const name = (u.name || u.email || u.employeeId || "").trim();
        const role = (u.role || "").trim();
        return {
          id: u.id,
          name,
          role,
          label: role ? `${name} — ${role}` : name,
        };
      })
      .filter(u => Boolean(u.name));
    if (form.assignedTo && !list.some(u => u.name === form.assignedTo)) {
      const role = (form.role || "").trim();
      list.push({
        id: "current-assignee",
        name: form.assignedTo,
        role,
        label: role ? `${form.assignedTo} — ${role}` : form.assignedTo,
      });
    }
    return sortByDropdownLabel(list, u => u.label);
  }, [nidoUsers, form.assignedTo, form.role]);

  const handleAssignedToChange = (selectedName: string) => {
    const matchedUser = nidoUsers.find(
      u => (u.name || u.email || u.employeeId || "").trim() === selectedName,
    );
    setForm((prev: any) => ({
      ...prev,
      assignedTo: selectedName,
      role: matchedUser ? (matchedUser.role || "") : (selectedName ? prev.role : ""),
    }));
  };

  const handleSave = () => {
    onSave({
      ...form,
      assignedTo: (form.assignedTo || "").trim() || "Unassigned",
      role: (form.role || "").trim() || "—",
    });
    onClose();
  };

  return (
    <Overlay onClose={onClose}>
      <ModalBox title="Edit Assignment" onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ marginBottom: 14 }}>
            <label htmlFor="order-assignment-user" style={lbSt}>Assigned To</label>
            <select
              id="order-assignment-user"
              value={form.assignedTo}
              onChange={e => handleAssignedToChange(e.target.value)}
              style={{ ...inSt, background: "#fff", cursor: "pointer" }}
            >
              <option value="">Select user</option>
              {userOptions.map(u => (
                <option key={u.id} value={u.name}>
                  {u.label}
                </option>
              ))}
            </select>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label htmlFor="order-assignment-role" style={lbSt}>Role</label>
            <input
              id="order-assignment-role"
              value={form.role}
              onChange={e => setForm({ ...form, role: e.target.value })}
              style={inSt}
            />
          </div>
          <div style={{ marginBottom: 14 }}>
            <label htmlFor="order-assignment-date" style={lbSt}>Assigned On</label>
            <input
              id="order-assignment-date"
              value={form.assignedOn}
              onChange={e => setForm({ ...form, assignedOn: e.target.value })}
              style={inSt}
            />
          </div>
          <div style={{ marginBottom: 14 }}>
            <label htmlFor="order-assignment-notes" style={lbSt}>Notes</label>
            <textarea
              id="order-assignment-notes"
              rows={3}
              value={form.notes}
              onChange={e => setForm({ ...form, notes: e.target.value })}
              style={{ ...inSt, resize: "vertical" }}
            />
          </div>
        </div>
        <ModalFooter onCancel={onClose} onSave={handleSave} skipConfirmation />
      </ModalBox>
    </Overlay>
  );
}

function AddTrackingModal({ current, onSave, onClose }) {
  const [form, setForm] = useState(() =>
    current
      ? {
          trackingNumber: current.trackingNumber || current.number || "",
          carrier: current.carrier || "",
          courierMode: current.courierMode || "",
          service: current.service || "",
          note: current.note && !/status changed from/i.test(current.note) ? current.note : "",
          linkLabel: current.linkLabel || current.link || current.linkUrl || current.url || "",
        }
      : { trackingNumber: "", carrier: "", courierMode: "", service: "", note: "", linkLabel: "" },
  );
  return (
    <Overlay onClose={onClose} closeOnBackdrop={false}>
      <ModalBox title={current ? "Update Tracking Info" : "Add Tracking Info"} onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Tracking Number *</label>
            <input value={form.trackingNumber} onChange={e => setForm({ ...form, trackingNumber: e.target.value })} placeholder="e.g. 1Z999AA1234567890" style={inSt} />
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Carrier / Courier *</label>
            <select value={form.carrier} onChange={e => setForm({ ...form, carrier: e.target.value })} style={{ ...inSt, appearance: "none" }}>
              <option value="">Select carrier</option>
              {["UPS", "FedEx", "DHL", "USPS", "BlueDart", "Delhivery", "DTDC", "Other"].map(c => <option key={c}>{c}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Mode of Courier</label>
            <select value={form.courierMode} onChange={e => setForm({ ...form, courierMode: e.target.value })} style={{ ...inSt, appearance: "none" }}>
              <option value="">Select mode</option>
              {["Air", "Surface", "Express", "Standard", "Same Day", "Hand Delivery"].map(m => <option key={m}>{m}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Tracking URL</label>
            <input value={form.linkLabel} onChange={e => setForm({ ...form, linkLabel: e.target.value })} placeholder="e.g. https://track.carrier.com/..." style={inSt} />
          </div>
        </div>
        <ModalFooter onCancel={onClose} onSave={() => { if (form.trackingNumber && form.carrier) { onSave(form); onClose(); } }} saveLabel="Save Tracking" skipConfirmation />
      </ModalBox>
    </Overlay>
  );
}

function ProvisionedDeliveryModal({
  itemName,
  initialMode,
  initialEmail,
  clientEmails,
  vendorMethod,
  vendorHowActivated,
  vendorActivatedAt,
  vendorNotes,
  vendorDocument,
  vendorSecureDeliveryUrl,
  onSave,
  onClose,
}: {
  itemName: string;
  initialMode?: string;
  initialEmail?: string;
  clientEmails: Array<{ value: string; label: string }>;
  vendorMethod?: "activated" | "key_received_via_mail";
  vendorHowActivated?: string;
  vendorActivatedAt?: string;
  vendorNotes?: string;
  vendorDocument?: any;
  vendorSecureDeliveryUrl?: string;
  onSave: (payload: {
    method: "activated" | "key_received_via_mail";
    howActivated?: string;
    activatedAt?: string;
    notes?: string;
    recipients?: string[];
    document?: any;
    secureDeliveryUrl?: string;
  }) => Promise<void> | void;
  onClose: () => void;
}) {
  const lockedMethod = vendorMethod;
  const defaultMethod: "activated" | "key_received_via_mail" =
    lockedMethod || (initialMode === "Activated" ? "activated" : "key_received_via_mail");
  const [method, setMethod] = useState<"activated" | "key_received_via_mail">(defaultMethod);
  const [howActivated, setHowActivated] = useState(vendorHowActivated || "");
  const [activatedAt, setActivatedAt] = useState(
    vendorActivatedAt || new Date().toISOString().split("T")[0],
  );
  const [activationNotes, setActivationNotes] = useState(vendorNotes || "");
  const [mailNotes, setMailNotes] = useState(vendorNotes || "");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (vendorMethod) setMethod(vendorMethod);
    if (vendorHowActivated !== undefined) setHowActivated(vendorHowActivated);
    if (vendorActivatedAt) setActivatedAt(vendorActivatedAt);
    if (vendorNotes !== undefined) {
      setActivationNotes(vendorNotes);
      setMailNotes(vendorNotes);
    }
  }, [vendorMethod, vendorHowActivated, vendorActivatedAt, vendorNotes]);
  const isVendorLocked = Boolean(lockedMethod);
  const readOnlyFieldStyle = isVendorLocked
    ? { ...inSt, background: "#f9fafb", color: "#374151", cursor: "default" as const }
    : inSt;

  const save = async () => {
    if (method === "activated") {
      if (!howActivated.trim() || !activatedAt.trim()) {
        setError("Enter how and when it was activated.");
        return;
      }
      setSubmitting(true);
      try {
        await onSave({
          method: "activated",
          howActivated: howActivated.trim(),
          activatedAt: activatedAt.trim(),
          notes: activationNotes.trim() || undefined,
        });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      await onSave({
        method: "key_received_via_mail",
        notes: mailNotes.trim() || undefined,
        document: vendorDocument,
        secureDeliveryUrl: vendorSecureDeliveryUrl,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Overlay onClose={onClose} closeOnBackdrop={false}>
      <ModalBox title="Provisioning Details" onClose={onClose} width={540}>
        <div style={{ padding: "18px 22px 10px", display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ fontSize: 13, color: "#4b5563" }}>
            Item: <strong style={{ color: "#111827" }}>{itemName}</strong>
          </div>

          {/* Method selector: locked to vendor selection when available */}
          <div style={{ display: "grid", gridTemplateColumns: lockedMethod ? "1fr" : "1fr 1fr", gap: 10 }}>
            {(!lockedMethod || lockedMethod === "activated") && (
              <button
                type="button"
                onClick={() => { if (!lockedMethod) { setMethod("activated"); setError(""); } }}
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: method === "activated" ? "2px solid #2563eb" : "1px solid #d1d5db",
                  background: method === "activated" ? "#eff6ff" : "#fff",
                  color: method === "activated" ? "#1d4ed8" : "#374151",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: lockedMethod ? "default" : "pointer",
                  fontFamily: "inherit",
                  textAlign: "left",
                }}
              >
                <div>Activated</div>
                <div style={{ fontSize: 11, fontWeight: 400, color: "#6b7280", marginTop: 2 }}>
                  {lockedMethod === "activated" ? "Selected from Vendor Order" : "Enter activation method & date"}
                </div>
              </button>
            )}
            {(!lockedMethod || lockedMethod === "key_received_via_mail") && (
              <button
                type="button"
                onClick={() => { if (!lockedMethod) { setMethod("key_received_via_mail"); setError(""); } }}
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: method === "key_received_via_mail" ? "2px solid #2563eb" : "1px solid #d1d5db",
                  background: method === "key_received_via_mail" ? "#eff6ff" : "#fff",
                  color: method === "key_received_via_mail" ? "#1d4ed8" : "#374151",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: lockedMethod ? "default" : "pointer",
                  fontFamily: "inherit",
                  textAlign: "left",
                }}
              >
                <div>Key received via mail</div>
                <div style={{ fontSize: 11, fontWeight: 400, color: "#6b7280", marginTop: 2 }}>
                  {lockedMethod === "key_received_via_mail" ? "Selected from Vendor Order" : "Attach key file & send to client"}
                </div>
              </button>
            )}
          </div>

          {method === "activated" ? (
            <>
              <div>
                <label style={lbSt}>How was it activated? *</label>
                <input
                  type="text"
                  value={howActivated}
                  readOnly={isVendorLocked}
                  onChange={e => { if (!isVendorLocked) { setHowActivated(e.target.value); setError(""); } }}
                  placeholder="e.g. Vendor Admin Portal, Tenant Assignment, SSO..."
                  style={readOnlyFieldStyle}
                />
              </div>
              <div>
                <label style={lbSt}>When was it done? *</label>
                <input
                  type="date"
                  value={activatedAt}
                  readOnly={isVendorLocked}
                  onChange={e => { if (!isVendorLocked) { setActivatedAt(e.target.value); setError(""); } }}
                  style={readOnlyFieldStyle}
                />
              </div>
              <div>
                <label style={lbSt}>Activation Details / Notes</label>
                <textarea
                  rows={3}
                  value={activationNotes}
                  readOnly={isVendorLocked}
                  onChange={e => { if (!isVendorLocked) setActivationNotes(e.target.value); }}
                  placeholder="Type activation details, confirmation reference, or notes..."
                  style={{ ...readOnlyFieldStyle, resize: isVendorLocked ? "none" : "vertical" }}
                />
              </div>
            </>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={lbSt}>Key / Mail Details</label>
                <textarea
                  rows={3}
                  value={mailNotes}
                  readOnly={isVendorLocked}
                  onChange={e => { if (!isVendorLocked) setMailNotes(e.target.value); }}
                  placeholder="Key / Mail details from Vendor PO..."
                  style={{ ...readOnlyFieldStyle, resize: isVendorLocked ? "none" : "vertical" }}
                />
              </div>
              {vendorSecureDeliveryUrl ? (
                <div style={{ padding: "10px 12px", borderRadius: 8, background: "#eff6ff", border: "1px solid #bfdbfe" }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "#1e40af", marginBottom: 4 }}>
                    One-Time OTP-Protected Download Link (sent to client on Save Details)
                  </div>
                  <a
                    href={vendorSecureDeliveryUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: 12, color: "#2563eb", wordBreak: "break-all", textDecoration: "underline" }}
                  >
                    {vendorSecureDeliveryUrl}
                  </a>
                </div>
              ) : vendorDocument?.name ? (
                <div style={{ fontSize: 12, color: "#4b5563" }}>
                  Key File: <strong>{vendorDocument.name}</strong>
                </div>
              ) : null}
            </div>
          )}

          {error && <div style={{ fontSize: 12, color: "#dc2626", fontWeight: 500 }}>{error}</div>}
        </div>
        <ModalFooter
          onCancel={onClose}
          onSave={save}
          saveLabel={submitting ? "Saving..." : "Save Details"}
          saveDisabled={submitting}
          skipConfirmation
        />
      </ModalBox>
    </Overlay>
  );
}

function RaiseReturnModal({ itemName, onSubmit, onClose }) {
  const [reason, setReason] = useState(""), [details, setDetails] = useState(""), [submitted, setSubmitted] = useState(false);
  if (submitted) return (
    <Overlay onClose={onClose}>
      <ModalBox title="Return Request Raised" onClose={onClose}>
        <div style={{ padding: "24px 22px", textAlign: "center" }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>✅</div>
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>Return request submitted!</div>
          <div style={{ color: "#6b7280", fontSize: 13 }}>Your return request for <b>{itemName}</b> has been raised.</div>
        </div>
        <div style={{ padding: "0 22px 20px" }}><button onClick={onClose} style={{ width: "100%", padding: "9px 0", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Done</button></div>
      </ModalBox>
    </Overlay>
  );
  return (
    <Overlay onClose={onClose}>
      <ModalBox title="Raise Return Request" onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: 7, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#166534" }}>Item: <b>{itemName}</b></div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Reason for Return</label>
            <select value={reason} onChange={e => setReason(e.target.value)} style={{ ...inSt, appearance: "none" }}>
              <option value="">Select a reason</option>
              {["Damaged / Defective", "Wrong Item Received", "Item Not as Described", "Changed Mind", "Quantity Mismatch", "Other"].map(r => <option key={r}>{r}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Additional Details</label>
            <textarea rows={3} value={details} onChange={e => setDetails(e.target.value)} placeholder="Describe the issue..." style={{ ...inSt, resize: "vertical" }} />
          </div>
          <div style={{ fontSize: 12, color: "#9ca3af", marginBottom: 8 }}>⚠️ Return requests can only be raised within 3 days of delivery.</div>
        </div>
        <ModalFooter onCancel={onClose} onSave={() => {
          if (!reason) return;
          onSubmit(reason, details.trim());
          setSubmitted(true);
        }} saveLabel="Submit Return Request" />
      </ModalBox>
    </Overlay>
  );
}

function PickupScheduledModal({
  itemName,
  onSubmit,
  onClose,
}: {
  itemName: string;
  onSubmit: (details: { pickupPersonName: string; pickupContactNumber: string; pickupDate: string; pickupTimeWindow: string }) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    pickupPersonName: "",
    pickupContactNumber: "",
    pickupDate: "",
    pickupTimeWindow: "",
  });
  const valid = Object.values(form).every(value => value.trim().length > 0);
  return (
    <Overlay onClose={onClose}>
      <ModalBox title="Schedule Return Pickup" onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 7, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#1e40af" }}>
            Item: <b>{itemName}</b>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Pickup Person Name <span style={{ color: "#dc2626" }}>*</span></label>
            <input value={form.pickupPersonName} onChange={e => setForm({ ...form, pickupPersonName: e.target.value })} placeholder="Enter pickup person name" style={inSt} />
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={lbSt}>Contact Number <span style={{ color: "#dc2626" }}>*</span></label>
            <input value={form.pickupContactNumber} onChange={e => setForm({ ...form, pickupContactNumber: e.target.value })} placeholder="Enter contact number" style={inSt} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 14 }}>
            <div>
              <label style={lbSt}>Pickup Date <span style={{ color: "#dc2626" }}>*</span></label>
              <input type="date" value={form.pickupDate} onChange={e => setForm({ ...form, pickupDate: e.target.value })} style={inSt} />
            </div>
            <div>
              <label style={lbSt}>Pickup Time / Window <span style={{ color: "#dc2626" }}>*</span></label>
              <input value={form.pickupTimeWindow} onChange={e => setForm({ ...form, pickupTimeWindow: e.target.value })} placeholder="within 2–4 PM" style={inSt} />
            </div>
          </div>
          <div style={{ fontSize: 12, color: "#6b7280" }}>Enter the time as a window, for example: “within 2–4 PM”.</div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Cancel</button>
          <button data-confirmation-skip onClick={() => { if (valid) { onSubmit(form); onClose(); } }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: valid ? "hsl(var(--primary))" : "#d1d5db", color: "#fff", cursor: valid ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Schedule Pickup</button>
        </div>
      </ModalBox>
    </Overlay>
  );
}

function PickupDoneModal({
  itemName,
  onSubmit,
  onClose,
}: {
  itemName: string;
  onSubmit: (details: { pickupDoneDate: string; pickupDoneTime: string }) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({ pickupDoneDate: "", pickupDoneTime: "" });
  const today = (() => {
    const now = new Date();
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
  })();
  const valid = form.pickupDoneDate >= today && form.pickupDoneTime.trim().length > 0;
  const formatTimeForDisplay = (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return time;
    const hour12 = hours % 12 || 12;
    return `${String(hour12).padStart(2, "0")}:${String(minutes).padStart(2, "0")} ${hours >= 12 ? "PM" : "AM"}`;
  };
  return (
    <Overlay onClose={onClose}>
      <ModalBox title="Confirm Pickup Done" onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ fontSize: 14, color: "#374151", marginBottom: 8 }}>
            Confirm that the return pickup for <b>{itemName}</b> has been completed.
          </div>
          <div style={{ background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: 7, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#9a3412" }}>
            Pickup Done is a final return status. Earlier item statuses and Documents & Notes will be locked again.
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div>
              <label style={lbSt}>Pickup Date <span style={{ color: "#dc2626" }}>*</span></label>
              <input
                type="date"
                min={today}
                value={form.pickupDoneDate}
                onChange={e => {
                  const value = e.target.value;
                  if (!value || value >= today) setForm({ ...form, pickupDoneDate: value });
                }}
                style={inSt}
              />
            </div>
            <div>
              <label style={lbSt}>Pickup Time <span style={{ color: "#dc2626" }}>*</span></label>
              <input
                type="time"
                lang="en-US"
                value={form.pickupDoneTime}
                onChange={e => setForm({ ...form, pickupDoneTime: e.target.value })}
                style={inSt}
              />
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Keep Scheduled</button>
          <button data-confirmation-skip onClick={() => { if (valid) { onSubmit({ ...form, pickupDoneTime: formatTimeForDisplay(form.pickupDoneTime) }); onClose(); } }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: valid ? "#16a34a" : "#d1d5db", color: "#fff", cursor: valid ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Confirm Pickup Done</button>
        </div>
      </ModalBox>
    </Overlay>
  );
}

function CancelOrderStatusModal({ onConfirm, onClose }: { onConfirm: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const ok = reason.trim().length > 0;
  return (
    <Overlay onClose={onClose}>
      <ModalBox title="Cancel Order" onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ fontSize: 14, color: "#374151", marginBottom: 8 }}>Are you sure you want to cancel this order?</div>
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 7, padding: "10px 14px", fontSize: 13, color: "#991b1b", marginBottom: 16 }}>⚠️ Once cancelled, this order cannot be edited, its status cannot be changed, and it cannot be processed further.</div>
          <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "#374151", marginBottom: 5 }}>
            Reason for Cancellation <span style={{ color: "#dc2626" }}>*</span>
          </label>
          <textarea
            value={reason}
            onChange={e => setReason(enforceMaxWords(e.target.value))}
            rows={3}
            placeholder="Enter reason for cancellation..."
            style={{ width: "100%", padding: "8px 10px", border: `1px solid ${ok ? "#d1d5db" : "#fca5a5"}`, borderRadius: 7, fontSize: 13, fontFamily: "inherit", resize: "vertical", boxSizing: "border-box", outline: "none" }}
          />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
            {!ok ? <div style={{ fontSize: 11.5, color: "#dc2626" }}>Reason is required before confirming cancellation.</div> : <span />}
            <span style={{ fontSize: 11, color: countWords(reason) >= MAX_CANCELLATION_REASON_WORDS ? "#dc2626" : "#6b7280" }}>
              {countWords(reason)} / {MAX_CANCELLATION_REASON_WORDS} words
            </span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "20px 22px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Keep Order</button>
          <button onClick={() => { if (!ok) return; onConfirm(reason.trim()); onClose(); }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: ok ? "#dc2626" : "#fca5a5", color: "#fff", cursor: ok ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit", transition: "background 0.15s" }}>Yes, Cancel Order</button>
        </div>
      </ModalBox>
    </Overlay>
  );
}

function CancelItemModal({ itemName, onConfirm, onClose }: { itemName: string; onConfirm: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const ok = reason.trim().length > 0;
  return (
    <Overlay onClose={onClose}>
      <ModalBox title="Cancel Item" onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ fontSize: 14, color: "#374151", marginBottom: 8 }}>Are you sure you want to cancel <b>{itemName}</b>?</div>
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 7, padding: "10px 14px", fontSize: 13, color: "#991b1b", marginBottom: 16 }}>⚠️ Cancelling this item will notify the vendor and update the order status.</div>
          <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "#374151", marginBottom: 5 }}>
            Reason for Cancellation <span style={{ color: "#dc2626" }}>*</span>
          </label>
          <textarea
            value={reason}
            onChange={e => setReason(enforceMaxWords(e.target.value))}
            rows={3}
            placeholder="Enter reason for cancellation..."
            style={{ width: "100%", padding: "8px 10px", border: `1px solid ${ok ? "#d1d5db" : "#fca5a5"}`, borderRadius: 7, fontSize: 13, fontFamily: "inherit", resize: "vertical", boxSizing: "border-box", outline: "none" }}
          />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
            {!ok ? <div style={{ fontSize: 11.5, color: "#dc2626" }}>Reason is required before confirming cancellation.</div> : <span />}
            <span style={{ fontSize: 11, color: countWords(reason) >= MAX_CANCELLATION_REASON_WORDS ? "#dc2626" : "#6b7280" }}>
              {countWords(reason)} / {MAX_CANCELLATION_REASON_WORDS} words
            </span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "20px 22px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Keep Item</button>
          <button onClick={() => { if (!ok) return; onConfirm(reason.trim()); onClose(); }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: ok ? "#dc2626" : "#fca5a5", color: "#fff", cursor: ok ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit", transition: "background 0.15s" }}>Yes, Cancel Item</button>
        </div>
      </ModalBox>
    </Overlay>
  );
}

function DeliveredConfirmationModal({ subject, onConfirm, onClose }: { subject: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Overlay onClose={onClose}>
      <ModalBox title={`Mark ${subject} as Delivered?`} onClose={onClose}>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ fontSize: 14, color: "#374151", marginBottom: 8 }}>
            Are you sure you want to mark this {subject} as <b>Delivered</b>?
          </div>
          <div style={{ background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: 7, padding: "10px 14px", fontSize: 13, color: "#9a3412" }}>
            Delivered is a final status. Documents & Notes become read-only, but existing files and conversation history remain available.
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "20px 22px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid hsl(var(--border))", borderRadius: 7, background: "hsl(var(--card))", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit", color: "hsl(var(--foreground))" }}>Keep Open</button>
          <button onClick={() => { onConfirm(); onClose(); }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: "#16a34a", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Confirm Delivered</button>
        </div>
      </ModalBox>
    </Overlay>
  );
}

function Stepper({ currentStatus, orderDate }: { currentStatus: string; orderDate?: string }) {
  const steps = [
    { label: "Pending", note: orderDate || "—" },
    { label: "Processing", note: orderDate || "—" },
    { label: "Pending Shipping", note: "Pending" },
    { label: "Partially Shipped", note: "In Progress" },
    { label: "Shipped", note: "Pending" },
    { label: "Partially Delivered", note: "Pending" },
    { label: "Delivered", note: "Pending" },
  ];
  const activeIdx = Math.max(0, steps.findIndex(s => s.label === currentStatus));
  return (
    <div style={{ display: "flex", alignItems: "flex-start", flex: 1, padding: "0 12px" }}>
      {steps.map((step, i) => {
        const done = i < activeIdx, active = i === activeIdx;
        return (
          <div key={step.label} style={{ display: "flex", alignItems: "flex-start", flex: 1 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", width: "100%" }}>
                {i > 0 && <div style={{ flex: 1, height: 2, background: done || active ? "#2563eb" : "#e5e7eb" }} />}
                <div style={{ width: 30, height: 30, borderRadius: "50%", background: done ? "#2563eb" : active ? "#eff6ff" : "#f9fafb", border: `2px solid ${done || active ? "#2563eb" : "#e5e7eb"}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: done ? "#fff" : "#2563eb", fontSize: 13, fontWeight: 700 }}>
                  {done ? "✓" : "↗"}
                </div>
                {i < steps.length - 1 && <div style={{ flex: 1, height: 2, background: done ? "#2563eb" : "#e5e7eb" }} />}
              </div>
              <div style={{ marginTop: 7, textAlign: "center" }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: active ? "#111827" : done ? "#374151" : "#9ca3af" }}>{step.label}</div>
                <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 1 }}>{active ? step.note : done ? "Done" : step.note}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const menuItemSt: any = { display: "flex", alignItems: "center", gap: 9, width: "100%", padding: "10px 14px", border: "none", background: "none", textAlign: "left", cursor: "pointer", fontSize: 13.5, fontFamily: "inherit", color: "#374151" };
const STATUS_STYLE: any = {
  Pending: { color: "#6b7280" },
  Confirmed: { color: "#92400e" },
  Processing: { color: "#6b21a8" },
  Shipped: { color: "#1e40af" },
  Delivered: { color: "#166534" },
  "Return Request Raised": { color: "#6d28d9" },
  "Return Request Accepted": { color: "#047857" },
  "Return Approved": { color: "#047857" },
  "Pickup Scheduled": { color: "#1d4ed8" },
  "Pickup Done": { color: "#047857" },
  Provisioning: { color: "#1d4ed8" },
  "Partially Provisioned": { color: "#92400e" },
  Provisioned: { color: "#047857" },
  Activated: { color: "#166534" },
  Completed: { color: "#166534" },
};
const ITEM_STATUS_SEQUENCE = ["Pending", "Confirmed", "Processing", "Pending Shipping", "Partially Shipped", "Shipped", "Partially Delivered", "Delivered", "Return Request Raised", "Return Request Accepted", "Pickup Scheduled", "Pickup Done"];
const RETURN_WORKFLOW_STATUSES = ["Return Request Raised", "Return Request Accepted", "Return Approved", "Pickup Scheduled", "Pickup Done"];

function ThreeDotMenu({
  sub,
  onUpdateStatus,
  onRequestShipped,
  onRequestDelivered,
  onCancel,
  cancelEnabled,
  cancelLockReason,
  onRaiseReturn,
  onAcceptReturn,
  canRaiseReturn,
  returnAllowed,
  returnLockReason,
  onRequestPickupScheduled,
  onRequestPickupDone,
  statusUpdatesEnabled,
  statusLockReason,
  shippedLockReason,
  deliveredLockReason,
  provisionedLockReason,
  hideStatusUpdate = false,
}: {
  sub: any;
  onUpdateStatus: (status: string) => void;
  onRequestShipped?: () => void;
  onRequestDelivered?: () => void;
  onCancel: () => void;
  cancelEnabled: boolean;
  cancelLockReason?: string;
  onRaiseReturn: () => void;
  onAcceptReturn?: () => void;
  canRaiseReturn: boolean;
  returnAllowed: boolean;
  returnLockReason?: string;
  onRequestPickupScheduled?: () => void;
  onRequestPickupDone?: () => void;
  statusUpdatesEnabled: boolean;
  statusLockReason?: string;
  shippedLockReason?: string;
  deliveredLockReason?: string;
  provisionedLockReason?: string;
  hideStatusUpdate?: boolean;
}) {
  const [open, setOpen] = useState(false), [statusSub, setStatusSub] = useState(false);
  const [statusWarning, setStatusWarning] = useState<{ status: string; reason: string } | null>(null);
  const ref = useRef<any>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    const h = e => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
        setStatusSub(false);
      }
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  useEffect(() => {
    if (!open) return;
    const closeMenu = () => {
      setOpen(false);
      setStatusSub(false);
    };
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
    };
  }, [open]);
  const isDigitalItem = isDigitalDocumentProduct(sub);
  const digitalStatusSequence = getDigitalFulfillmentStatusSequence(sub.qty);
  const currentDigitalStatusIndex = getDigitalFulfillmentStatusIndex(sub.itemStatus, sub.qty);
  const canPartiallyProvision = Number.isInteger(Number(sub.qty)) && Number(sub.qty) > 1;
  const digitalStatuses = isDigitalItem
    ? [digitalStatusSequence
        .slice(currentDigitalStatusIndex >= 0 ? currentDigitalStatusIndex + 1 : 0)
        .find(status => status !== "Partially Provisioned" || canPartiallyProvision)]
        .filter(Boolean)
    : [];
  const statuses = isDigitalItem
    ? digitalStatuses
    : sub.itemStatus === "Return Request Raised"
      ? ["Return Request Accepted"]
      : sub.itemStatus === "Return Request Accepted" || sub.itemStatus === "Return Approved"
        ? ["Pickup Scheduled"]
        : sub.itemStatus === "Pickup Scheduled"
          ? ["Pickup Done"]
          : sub.itemStatus === "Pickup Done"
            ? []
            : [
                "Pending",
                "Processing",
                "Pending Shipping",
                "Shipped",
                ...(sub.itemStatus === "Shipped" ? ["Delivered"] : []),
                ...(sub.itemStatus === "Delivered" && canRaiseReturn && returnAllowed ? ["Return Request Raised"] : []),
              ];
  const getStatusLockReason = (status: string): string | null => {
    if (status === sub.itemStatus) return "This item is already at this status.";
    if (statusLockReason) return statusLockReason;
    if (!statusUpdatesEnabled) return "Status updates are unavailable for a cancelled item or order.";
    if (status === "Shipped" && shippedLockReason) return shippedLockReason;
    if (status === "Delivered" && deliveredLockReason) return deliveredLockReason;
    if (status === "Provisioned" && provisionedLockReason) return provisionedLockReason;
     if (status === "Return Request Raised" && !canRaiseReturn) return "Return requests are available only for physical products.";
     if (status === "Return Request Raised" && !returnAllowed) return "The 3 working days (Mon–Fri) return window has expired.";
    const currentIndex = isDigitalItem
      ? getDigitalFulfillmentStatusIndex(sub.itemStatus, sub.qty)
      : ITEM_STATUS_SEQUENCE.indexOf(sub.itemStatus);
    const nextIndex = isDigitalItem
      ? getDigitalFulfillmentStatusIndex(status, sub.qty)
      : ITEM_STATUS_SEQUENCE.indexOf(status);
    if (currentIndex >= 0 && nextIndex >= 0 && nextIndex <= currentIndex) {
      return "Item statuses can only move forward. Complete the previous status first.";
    }
    return null;
  };
  const canAdvanceStatus = statuses.length > 0 && statusUpdatesEnabled;
  const toggleMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (open) {
      setOpen(false);
      setStatusSub(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = 220;
    const estimatedMenuHeight = 285;
    let top = rect.bottom + 4;
    if (top + estimatedMenuHeight > window.innerHeight - 8) {
      top = Math.max(8, rect.top - estimatedMenuHeight - 4);
    }
    const left = Math.min(
      Math.max(8, rect.right - menuWidth),
      Math.max(8, window.innerWidth - menuWidth - 8),
    );
    setMenuPosition({ top, left });
    setOpen(true);
  };
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button ref={buttonRef} onClick={toggleMenu} style={{ background: "none", border: "none", cursor: "pointer", color: "#6b7280", fontSize: 20, padding: "2px 6px", borderRadius: 6, lineHeight: 1 }}>⋮</button>
      {open && menuPosition && createPortal(
        <div ref={menuRef} style={{ position: "fixed", top: menuPosition.top, left: menuPosition.left, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 9, boxShadow: "0 8px 28px rgba(0,0,0,0.18)", zIndex: 1000, minWidth: 220, maxHeight: "calc(100vh - 16px)", overflow: "visible" }}>
          {!hideStatusUpdate && (
            <>
              <div
                style={{ position: "relative" }}
                onMouseEnter={() => setStatusSub(true)}
                onMouseLeave={() => setStatusSub(false)}
              >
            <button
              aria-disabled={!canAdvanceStatus}
              title={statusLockReason || (!statusUpdatesEnabled
                ? "Status updates are unavailable for a cancelled item or order."
                : statuses.length === 0
                  ? "This item is already at its final status."
                  : undefined)}
              style={{
                ...menuItemSt,
                background: statusSub ? "#f9fafb" : "none",
                color: canAdvanceStatus ? "#374151" : "#d1d5db",
                cursor: canAdvanceStatus ? "pointer" : "not-allowed",
              }}
            >
              <span>🔄</span> Update Status
              {statusLockReason
                ? <span style={{ marginLeft: "auto", fontSize: 10 }}>Locked</span>
                : !statusUpdatesEnabled
                  ? <span style={{ marginLeft: "auto", fontSize: 10 }}>Inactive</span>
                : statuses.length === 0
                  ? <span style={{ marginLeft: "auto", fontSize: 10 }}>Complete</span>
                  : <span style={{ marginLeft: "auto", color: "#9ca3af" }}>‹</span>}
            </button>
            {statusSub && canAdvanceStatus && (
              <div style={{ position: "absolute", top: 0, right: "100%", background: "#fff", border: "1px solid #e5e7eb", borderRadius: 9, boxShadow: "0 8px 28px rgba(0,0,0,0.18)", minWidth: 180, overflow: "hidden", zIndex: 1001 }}>
                {statuses.map(s => {
                  const lockReason = getStatusLockReason(s);
                  const isLocked = Boolean(lockReason);
                  return (
                  <button key={s} aria-disabled={isLocked} title={lockReason || undefined} onClick={() => {
                    if (isLocked) {
                      setStatusWarning({ status: s, reason: lockReason! });
                      setOpen(false);
                      setStatusSub(false);
                      return;
                    }
                    if (s === "Shipped" && onRequestShipped) {
                      onRequestShipped();
                    } else if (s === "Delivered" && onRequestDelivered) {
                      onRequestDelivered();
                    } else if (s === "Return Request Raised" && onRaiseReturn) {
                      onRaiseReturn();
                    } else if (s === "Return Request Accepted" && onAcceptReturn) {
                      onAcceptReturn();
                    } else if (s === "Pickup Scheduled" && onRequestPickupScheduled) {
                      onRequestPickupScheduled();
                    } else if (s === "Pickup Done" && onRequestPickupDone) {
                      onRequestPickupDone();
                    } else {
                      onUpdateStatus(s);
                    }
                    setOpen(false);
                    setStatusSub(false);
                  }}
                    style={{ ...menuItemSt, background: sub.itemStatus === s ? "#f0f7ff" : "none", color: isLocked ? "#9ca3af" : sub.itemStatus === s ? "#2563eb" : "#374151", fontWeight: sub.itemStatus === s ? 600 : 400, cursor: isLocked ? "not-allowed" : "pointer", opacity: isLocked ? 0.72 : 1 }}>
                    <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: "50%", background: STATUS_STYLE[s]?.color || STATUS_STYLE[String(s).replace(/\s+\([^)]*\)$/, "")]?.color || "#6b7280", marginRight: 8, flexShrink: 0 }} />
                    {s} {sub.itemStatus === s && "✓"} {isLocked && <span style={{ marginLeft: "auto", fontSize: 10 }}>Locked</span>}
                  </button>
                  );
                })}
              </div>
            )}
          </div>
          <div style={{ height: 1, background: "#f3f4f6", margin: "2px 0" }} />
            </>
          )}
          <button
            disabled={!cancelEnabled}
            title={!cancelEnabled ? (cancelLockReason || statusLockReason || "Cancellation is unavailable after shipment begins or the item is locked.") : undefined}
            style={{
              ...menuItemSt,
              color: cancelEnabled ? "#dc2626" : "#d1d5db",
              cursor: cancelEnabled ? "pointer" : "not-allowed",
            }}
            onClick={() => { if (cancelEnabled) { onCancel(); setOpen(false); } }}
          >
            <span>✕</span> Cancel Item
            {!cancelEnabled && <span style={{ marginLeft: "auto", fontSize: 10 }}>Locked</span>}
          </button>
          {canRaiseReturn && (() => {
            const resolvedReturnLockReason = returnLockReason || statusLockReason || (!returnAllowed ? (sub.itemStatus === "Delivered" ? "The 3 working days (Mon–Fri) return window has expired." : "Return requests are available only after delivery.") : undefined);
            const canClickReturn = Boolean(returnAllowed && !statusLockReason && !returnLockReason);
            return (
              <button
                disabled={!canClickReturn}
                title={resolvedReturnLockReason}
                style={{ ...menuItemSt, color: canClickReturn ? "#7c3aed" : "#d1d5db", cursor: canClickReturn ? "pointer" : "not-allowed" }}
                onClick={() => { if (canClickReturn) { onRaiseReturn(); setOpen(false); } }}>
                <span>↩</span> {sub.itemStatus === "Return Request Accepted" || sub.itemStatus === "Return Approved" ? "Return Request Accepted" : sub.itemStatus === "Return Request Raised" || sub.itemStatus === "Pickup Scheduled" || sub.itemStatus === "Pickup Done" ? "Return Request Raised" : "Raise Return Request"}
                {!canClickReturn && <span style={{ marginLeft: "auto", fontSize: 10, color: "#d1d5db", background: "#f9fafb", padding: "2px 5px", borderRadius: 4 }}>{statusLockReason || returnLockReason || sub.itemStatus !== "Delivered" || RETURN_WORKFLOW_STATUSES.includes(sub.itemStatus) ? "Locked" : "Expired"}</span>}
              </button>
            );
          })()}
        </div>,
        document.body,
      )}
      {statusWarning && createPortal(
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 1100, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={() => setStatusWarning(null)}>
          <div onClick={e => e.stopPropagation()} style={{ width: 420, background: "#fff", borderRadius: 12, boxShadow: "0 12px 44px rgba(0,0,0,0.22)", overflow: "hidden" }}>
            <div style={{ padding: "17px 20px", borderBottom: "1px solid #f3f4f6", fontWeight: 700, fontSize: 15, color: "#111827" }}>
              {statusWarning.status} is not available yet
            </div>
            <div style={{ padding: "20px", color: "#374151", fontSize: 13.5, lineHeight: 1.55 }}>
              {statusWarning.reason}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", padding: "0 20px 18px" }}>
              <button onClick={() => setStatusWarning(null)} style={{ padding: "8px 20px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Got it</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11.5, color: "#7b8492", marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13.5, fontWeight: 500, color: "#26313f", lineHeight: 1.4, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{value}</div>
    </div>
  );
}

function OrderSlaNotice({ sla }: { sla: SLAStatus }) {
  const stateStyle: Record<SLAStatus["state"], { background: string; border: string; color: string; dot: string; label: string }> = {
    "on-track": { background: "#eaf7f1", border: "#c6e5d8", color: "#286b52", dot: "#30956e", label: "On Track" },
    warning: { background: "#fff8e8", border: "#f1daa2", color: "#8a6716", dot: "#d5a327", label: "Warning" },
    breached: { background: "#fff0ef", border: "#f2c6c2", color: "#a23b35", dot: "#d84b43", label: "SLA Breached" },
    "sla-met": { background: "#eaf7f1", border: "#c6e5d8", color: "#286b52", dot: "#30956e", label: "SLA Met" },
    "sla-missed": { background: "#fff0ef", border: "#f2c6c2", color: "#a23b35", dot: "#d84b43", label: "SLA Missed" },
    unknown: { background: "#f7f8fa", border: "#e1e5eb", color: "#667085", dot: "#98a2b3", label: "No SLA" },
  };
  const style = stateStyle[sla.state];
  const deadline = sla.deadlineISO && sla.state !== "unknown"
    ? new Date(sla.deadlineISO).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div style={{ width: "100%", minWidth: 0, maxWidth: "none", padding: "12px 16px", display: "flex", alignItems: "flex-start", gap: 10, background: style.background, border: `1px solid ${style.border}`, borderRadius: 8, boxSizing: "border-box" }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, marginTop: 5, flexShrink: 0, borderRadius: "50%", background: style.dot }} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, color: style.color, fontSize: 13.5, lineHeight: 1.35 }}>
          <strong style={{ whiteSpace: "nowrap" }}>{style.label}</strong>
          <span style={{ textAlign: "right" }}>{sla.label}</span>
        </div>
        {deadline && (
          <div style={{ marginTop: 5, color: "#667085", fontSize: 12.5, lineHeight: 1.4 }}>
            SLA Deadline: <strong style={{ color: "#475467", fontWeight: 600 }}>{deadline}</strong>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function getOrderSnapshotDiscountPct(order?: MyOrder | null): number {
  const snap = order?.checkoutPricingSnapshot;
  if (!snap) return 0;
  const pct = Number(snap.totalDiscountPct);
  if (Number.isFinite(pct) && pct > 0) return Math.min(99.99, pct);
  const amount = Number(snap.totalDiscountAmount);
  const preSub = Number(snap.preSlabDiscountSubtotal);
  if (Number.isFinite(amount) && amount > 0 && Number.isFinite(preSub) && preSub > 0) {
    return Math.min(99.99, Math.round((amount / preSub) * 10000) / 100);
  }
  return 0;
}

function cartItemsToSubOrders(
  cartItems: any[],
  orderId: string,
  orderDate: string,
  poNumber: string,
  fallbackOrderDiscountPct = 0,
) {
  return (cartItems || []).map((item: any, idx: number) => {
    const taxRate = typeof item.checkoutGstRate === "number" && Number.isFinite(item.checkoutGstRate)
      ? item.checkoutGstRate
      : getCartTaxRate(item) ?? getEffectiveTaxPctForCategory(item.category || "");
    const rawItemDiscountPct = typeof item.cartDiscountPct === "number" && Number.isFinite(item.cartDiscountPct)
      ? Math.max(0, Math.min(99.99, item.cartDiscountPct))
      : 0;
    const cartDiscountPct = rawItemDiscountPct > 0
      ? rawItemDiscountPct
      : Math.max(0, Math.min(99.99, fallbackOrderDiscountPct));
    const checkoutUnitPriceExclGst = typeof item.checkoutUnitPriceExclGst === "number" && Number.isFinite(item.checkoutUnitPriceExclGst)
      ? Math.max(0, item.checkoutUnitPriceExclGst)
      : null;
    const checkoutUnitPriceInclusive = typeof item.checkoutUnitPriceInclusive === "number" && Number.isFinite(item.checkoutUnitPriceInclusive)
      ? Math.max(0, item.checkoutUnitPriceInclusive)
      : null;
    const rawOriginalExclGst = typeof item.clientSellingPriceExclGst === "number" && Number.isFinite(item.clientSellingPriceExclGst) && item.clientSellingPriceExclGst > 0
      ? Math.max(0, item.clientSellingPriceExclGst)
      : null;
    // checkoutUnitPriceExclGst is already the post-discount customer unit price.
    // Never apply cartDiscountPct a second time when checkoutUnitPriceExclGst is present;
    // instead, if clientSellingPriceExclGst was saved equal to the discounted price
    // (legacy checkout rows), reconstruct the pre-discount original price from it.
    const unitPriceExclGst = checkoutUnitPriceExclGst !== null
      ? checkoutUnitPriceExclGst
      : rawOriginalExclGst !== null
        ? rawOriginalExclGst * (1 - cartDiscountPct / 100)
        : (getOrderLineUnitPriceInclusive(item) * 100 / (100 + taxRate)) * (1 - cartDiscountPct / 100);
    const originalUnitPriceExclGst =
      rawOriginalExclGst !== null && (cartDiscountPct <= 0 || rawOriginalExclGst > unitPriceExclGst + 0.005)
        ? rawOriginalExclGst
        : cartDiscountPct > 0
          ? unitPriceExclGst / (1 - cartDiscountPct / 100)
          : unitPriceExclGst;
    const unitPriceInclusive = checkoutUnitPriceInclusive !== null
      ? checkoutUnitPriceInclusive
      : unitPriceExclGst * (1 + taxRate / 100);

    const catalogProducts = getCatalogProducts();
    const catalogMatch = catalogProducts.find(
      (cp) =>
        (item.masterCatalogueItemId && cp.id === item.masterCatalogueItemId) ||
        (item.productCode && (cp.skuCode === item.productCode || cp.masterProductCode === item.productCode)) ||
        normalizeCatalogProductName(cp.productName) === normalizeCatalogProductName(item.name),
    );
    const catalogSpecs = [
      ...(catalogMatch?.specifications || [])
        .map((s) => {
          const label = String(s.specification || "").trim();
          const val = [s.value, s.unit].filter(Boolean).join(" ").trim();
          return label && val ? `${label}: ${val}` : val || label;
        }),
      ...(catalogMatch?.generalSpecs || [])
        .map((s) => {
          const label = String(s.category || "").trim();
          const val = String(s.attributeValue || "").trim();
          return label && val ? `${label}: ${val}` : val || label;
        }),
    ].filter(Boolean);
    const itemSpecs = Array.isArray(item.specs) ? item.specs.filter(Boolean) : (item.specs ? [item.specs] : []);
    const mergedSpecs = itemSpecs.length > 0 ? itemSpecs : catalogSpecs;

    return {
      num: idx + 1,
      // New orders carry a stable generated ID. The legacy fallback intentionally
      // retains the historical SO- value for existing stored orders.
      id: item.subOrderId || `SO-${orderId}-${String(idx + 1).padStart(3, "0")}`,
      itemName: item.name,
      description: item.description || catalogMatch?.description || "",
      image: item.image || "",
      sku: item.productCode || `${getPrefix("sku") || "SKU-"}${item.id}`,
      category: item.category || "General",
      specs: mergedSpecs,
      productCode: item.productCode || "",
      referenceNumber: item.referenceNumber || "",
      serialNumber: Array.isArray(item.serialNumbers) && item.serialNumbers.length > 0 ? item.serialNumbers.join(", ") : "",
      // Vendor snapshot — set at add-to-cart time by the client's vendor selection.
      selectedVendorId: item.selectedVendorId || null,
      selectedVendorName: item.selectedVendorName || null,
      vendorName: item.selectedVendorName || "—",
      vendorInitial: item.selectedVendorName ? item.selectedVendorName[0].toUpperCase() : "—",
      vendorColor: item.selectedVendorId ? "#2563eb" : "#9ca3af",
      poNumber: poNumber,
      qty: item.quantity,
      unitPrice: formatCurrency(unitPriceInclusive),
      unitPriceInclusive,
      unitPriceExclGst,
      originalUnitPriceExclGst,
      taxRate,
      cartDiscountPct,
      total: formatCurrency(unitPriceInclusive * Number(item.quantity || 0)),
      requiredDate: item.leadTime ? `Within ${item.leadTime}` : "Within 30 Days",
      itemStatus: item.itemStatus || "Pending",
      updatedOn: orderDate,
      deliveredAt: item.deliveredAt ? new Date(item.deliveredAt) : null,
      tracking: (item.trackingNumber || item.carrier || item.trackingLink || item.dispatchNotes)
        ? {
            carrier: item.carrier || "",
            trackingNumber: item.trackingNumber || "",
            number: item.trackingNumber || "",
            linkLabel: item.trackingLink || "",
            link: item.trackingLink || "",
            note: item.dispatchNotes || "",
          }
        : null,
      dispatchedQty: typeof item.dispatchedQty === "number" ? item.dispatchedQty : 0,
      deliveredQty: typeof item.deliveredQty === "number" ? item.deliveredQty : 0,
      returnedQty: typeof item.returnedQty === "number" ? item.returnedQty : 0,
      stockAllocations: item.vendorAllocations || [],
      productType: item.productType,
      physicalType: item.physicalType,
      fulfillmentType: item.fulfillmentType,
      configuration: item.configuration && typeof item.configuration === "object" ? { ...item.configuration } : undefined,
      configurationPriceAdjustment: Number(item.configurationPriceAdjustment || 0),
      commercialTerms: item.commercialTerms || (
        item.productType || item.physicalType || item.fulfillmentType
          ? getProductCommercialTerms(
              item.productType || item.physicalType || (item.fulfillmentType === "digital" ? "Digital License" : ""),
              { moq: item.moq, leadTime: item.leadTime, stock: item.totalStock },
            )
          : undefined
      ),
    };
  });
}

function isPhysicalProduct(sub: any): boolean {
  return isPhysicalOrHybridProduct(getOrderProductTypeMetadata(sub));
}

// Returns are allowed for Delivered items within 3 working days (Mon–Fri only, excluding Sat & Sun).
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const RETURN_WORKING_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function getReturnWorkingDeadlineMs(deliveredMs: number): number {
  let cursor = deliveredMs;
  let remaining = RETURN_WORKING_WINDOW_MS;
  while (remaining > 0) {
    const istMs = cursor + IST_OFFSET_MS;
    const dayOfWeek = new Date(istMs).getUTCDay(); // 0 = Sun, 1..5 = Mon..Fri, 6 = Sat
    const msIntoDay = ((istMs % ONE_DAY_MS) + ONE_DAY_MS) % ONE_DAY_MS;
    const msUntilEndOfDay = ONE_DAY_MS - msIntoDay || ONE_DAY_MS;
    const step = Math.min(remaining, msUntilEndOfDay);
    if (dayOfWeek !== 0 && dayOfWeek !== 6) {
      remaining -= step;
    }
    cursor += step;
  }
  return cursor;
}

function isReturnAllowed(sub: any): boolean {
  if (!isPhysicalProduct(sub)) return false;
  if (sub.itemStatus !== "Delivered") return false;
  if (!sub.deliveredAt) return false;
  const deliveredMs = sub.deliveredAt instanceof Date ? sub.deliveredAt.getTime() : new Date(sub.deliveredAt).getTime();
  if (!Number.isFinite(deliveredMs)) return false;
  const nowMs = Date.now();
  return nowMs >= deliveredMs && nowMs <= getReturnWorkingDeadlineMs(deliveredMs);
}

// A grouped PO keeps its first sub-order in `subOrderId`, while all covered
// sub-orders are also stored in `subOrderIds` and on each line item. Check all
// three shapes so every item in the group shows the same PO.
function poLineMatchesSubOrder(line: any, subOrderId: string, subOrder?: any): boolean {
  if (line?.subOrderId === subOrderId) return true;
  // Never cross-match a line that explicitly belongs to a different sub-order
  // (e.g. same product ordered from two different vendors).
  if (line?.subOrderId && line.subOrderId !== subOrderId) return false;
  // Legacy POs may have a missing/wrong subOrderId while retaining the
  // product identity. Use product code/SKU only when an item object is
  // available, so current orders still prefer their stable subOrderId.
  if (!subOrder) return false;
  const productCode = String(subOrder.productCode || "").trim();
  const sku = String(subOrder.sku || "").trim();
  const itemName = String(subOrder.itemName || "").trim().toLowerCase();
  if (productCode && String(line?.productCode || "").trim() === productCode) return true;
  if (sku && String(line?.sku || "").trim() === sku) return true;
  return Boolean(itemName && String(line?.item || "").trim().toLowerCase() === itemName);
}

function findPOLineForSubOrder(po: any, subOrderId: string, subOrder?: any): any | undefined {
  const direct = Array.isArray(po?.items)
    ? po.items.find((line: any) => poLineMatchesSubOrder(line, subOrderId, subOrder))
    : undefined;
  if (direct) return direct;
  // Repair an older grouped PO whose subOrderIds are correct but whose line
  // itself has no usable subOrderId.
  const groupedIndex = Array.isArray(po?.subOrderIds) ? po.subOrderIds.indexOf(subOrderId) : -1;
  return groupedIndex >= 0 ? po.items?.[groupedIndex] : undefined;
}

function poCoversSubOrder(po: any, subOrderId: string, subOrder?: any): boolean {
  if (String(po?.status || "").toLowerCase() === "cancelled") return false;
  if (po?.subOrderId === subOrderId) return true;
  if (Array.isArray(po?.subOrderIds) && po.subOrderIds.includes(subOrderId)) {
    const matchingLine = findPOLineForSubOrder(po, subOrderId, subOrder);
    return String(matchingLine?.status || "").toLowerCase() !== "cancelled";
  }
  if (
    subOrder?.selectedVendorId &&
    po?.vendorId &&
    String(subOrder.selectedVendorId) !== String(po.vendorId)
  ) {
    return false;
  }
  const matchingLine = findPOLineForSubOrder(po, subOrderId, subOrder);
  if (String(matchingLine?.status || "").toLowerCase() === "cancelled") return false;
  return Array.isArray(po?.items) && po.items.some((item: any) => poLineMatchesSubOrder(item, subOrderId, subOrder));
}

export function isVendorOrderItemDelivered(orderPOs: any[], sub: any): boolean {
  const coveringPOs = orderPOs.filter(po => poCoversSubOrder(po, sub.id, sub));
  if (coveringPOs.length === 0) return false;
  return coveringPOs.every(po => {
    const matchingLine = findPOLineForSubOrder(po, sub.id, sub);
    if (matchingLine) {
      return String(matchingLine.status || "").trim().toLowerCase() === "delivered";
    }
    return String(po.status || "").trim().toLowerCase() === "delivered";
  });
}

export function isVendorOrderItemProvisioned(orderPOs: any[], sub: any): boolean {
  const coveringPOs = orderPOs.filter(po => poCoversSubOrder(po, sub.id, sub));
  if (coveringPOs.length === 0) return false;
  return coveringPOs.every(po => {
    const matchingLine = findPOLineForSubOrder(po, sub.id, sub);
    if (matchingLine) {
      return hasDigitalLicenseBeenProvisioned(String(matchingLine.status || ""), matchingLine.qty ?? sub.qty);
    }
    return hasDigitalLicenseBeenProvisioned(String(po.status || ""), sub.qty);
  });
}

function poStatusRank(po: any): number {
  const status = String(po?.status || "").toLowerCase();
  if (status === "cancelled" || status === "rejected") return -1;
  if (isConfirmedPO(po)) return 2;
  if (status === "draft") return 1;
  return 0;
}

/**
 * A legacy order can contain more than one PO record for the same item after
 * the old multi-vendor flow ran. The item view must never show both records:
 * confirmed procurement wins over draft, then the newest record wins.
 */
function getCanonicalPOForSubOrder(pos: any[], subOrderOrId: string | any): any | null {
  const subOrderId = typeof subOrderOrId === "string" ? subOrderOrId : subOrderOrId?.id;
  const subOrder = typeof subOrderOrId === "string" ? undefined : subOrderOrId;
  return pos
    .filter(po => poCoversSubOrder(po, subOrderId, subOrder))
    .sort((a, b) => {
      const rank = poStatusRank(b) - poStatusRank(a);
      if (rank !== 0) return rank;
      return String(b.createdOn || "").localeCompare(String(a.createdOn || ""));
    })[0] || null;
}

function getCancelledPOForSubOrder(pos: any[], subOrderId: string, subOrder?: any): any | null {
  return pos
    .filter(po => {
      const poIsCancelled = String(po?.status || "").toLowerCase() === "cancelled";
      const line = findPOLineForSubOrder(po, subOrderId, subOrder);
      const lineIsCancelled = String(line?.status || "").toLowerCase() === "cancelled";
      const vendorCancelledLine = lineIsCancelled && line?.cancelSource !== "order-details" && (
        line?.cancelSource === "vendor-po" ||
        (line?.cancelSource == null && subOrder?.itemStatus !== "Cancelled" && !poIsCancelled)
      );
      const poCoversItem =
        po?.subOrderId === subOrderId ||
        po?.subOrderIds?.includes?.(subOrderId) ||
        Boolean(line);
      return (poIsCancelled && poCoversItem) || vendorCancelledLine;
    })
    .sort((a, b) => String(b.createdOn || "").localeCompare(String(a.createdOn || "")))[0] || null;
}

function getUniqueDraftPOs(pos: any[]): any[] {
  const seenSubOrders = new Set<string>();
  return pos.filter(po => {
    if (String(po?.status || "").toLowerCase() !== "draft") return false;
    const ids = po.subOrderIds?.length
      ? po.subOrderIds
      : [po.subOrderId].filter(Boolean);
    if (ids.some((id: string) => seenSubOrders.has(id))) return false;
    ids.forEach((id: string) => seenSubOrders.add(id));
    return true;
  });
}

function getDraftPOAggregate(items: POLineItem[]): Partial<StoredPO> {
  const primary = items[0];
  const subtotal = items.reduce((sum, item) => sum + item.lineSubtotal, 0);
  const sgstAmt = Math.round(
    items.reduce((sum, item) => sum + item.lineSubtotal * ((item.gstPct ?? 18) / 2) / 100, 0) * 100,
  ) / 100;

  return {
    items,
    subOrderId: primary?.subOrderId || "",
    subOrderIds: items.map(item => item.subOrderId),
    item: primary?.item || "",
    sku: primary?.sku || "",
    category: primary?.category || "",
    hsnCode: primary?.hsnCode || "",
    specs: primary?.specs || [],
    referenceNumber: primary?.referenceNumber || "",
    serialNumber: primary?.serialNumber || "",
    qty: primary?.qty || 0,
    unitPrice: primary?.unitPrice || 0,
    subtotal,
    sgstPct: (primary?.gstPct ?? 18) / 2,
    cgstPct: (primary?.gstPct ?? 18) / 2,
    sgstAmt,
    cgstAmt: sgstAmt,
    grandTotal: subtotal + sgstAmt + sgstAmt,
  };
}

function hasPOItemShipmentStarted(po: any, subOrderId: string, subOrder?: any): boolean {
  if (!poCoversSubOrder(po, subOrderId)) return false;
  const matchingLine = (po.items || []).find((line: any) =>
    poLineMatchesSubOrder(line, subOrderId, subOrder),
  );
  const lineStatus = String(matchingLine?.status || "").toLowerCase();
  const poStatus = String(po.status || "").toLowerCase();
  const digitalLineStatus = String(matchingLine?.status || "");
  const digitalPOStatus = String(po.status || "");
  const digitalLine = Boolean(
    (matchingLine && isDigitalDocumentProduct(matchingLine)) ||
    (subOrder && isDigitalDocumentProduct(subOrder)),
  );
  const digitalQuantity = matchingLine?.qty ?? matchingLine?.quantity ?? subOrder?.qty;
  if (
    digitalLine &&
    (
      hasDigitalLicenseBeenProvisioned(digitalLineStatus, digitalQuantity) ||
      hasDigitalLicenseBeenProvisioned(digitalPOStatus, digitalQuantity)
    )
  ) return true;
  const lineStarted =
    lineStatus.includes("shipped") ||
    lineStatus.includes("dispatched") ||
    lineStatus.includes("delivered") ||
    lineStatus.includes("in transit");
  if (matchingLine) return lineStarted;
  const poWholeStarted =
    !poStatus.includes("partially") &&
    (poStatus.includes("shipped") ||
      poStatus.includes("dispatched") ||
      poStatus.includes("delivered") ||
      poStatus.includes("in transit"));
  return poWholeStarted;
}

function isConfirmedPO(po: any): boolean {
  const status = String(po?.status || "").toLowerCase();
  // Only a PO with an explicit non-draft status has been generated/issued.
  // Incomplete legacy records must not lock the customer order.
  return Boolean(status) && status !== "draft" && status !== "cancelled" && status !== "rejected";
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function MyOrderPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { orders, updateOrderStatus, setOrders } = useMyOrders();
  const { user, isClientPortalUser, authContext } = useAuth();
  const { hasPermission: hasModulePermission, getModulePermissions, isSuperAdmin } = usePermissions();
  const hasExplicitVendorOrdersPerm =
    Object.keys(getModulePermissions("platform_vendors_orders")).length > 0;
  const canViewVendorOrders =
    !authContext ||
    isSuperAdmin ||
    (hasExplicitVendorOrdersPerm
      ? hasModulePermission("platform_vendors_orders", "view")
      : hasModulePermission("purchase_orders", "view") || hasModulePermission("vendors", "view"));
  const orderId = id || "";

  // Find the real order from context
  const order = useMemo(() => orders.find(o => o.id === orderId), [orders, orderId]);

  useEffect(() => {
    if (!orderId) return;
    let active = true;
    void hasAuthenticatedSupabaseSession()
      .then((authed) => {
        if (!authed || !active) return null;
        return loadOrderByNumberFromSupabase(orderId);
      })
      .then((detailed) => {
        if (!active || !detailed) return;
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === detailed.id);
          return exists
            ? prev.map((o) => (o.id === detailed.id ? { ...o, ...detailed } : o))
            : [detailed, ...prev];
        });
      })
      .catch(() => {
        // Keep context order if offline
      });
    return () => {
      active = false;
    };
  }, [orderId, setOrders]);

  const orderClientId = order?.clientId || order?.cartItems?.find(item => item.clientId)?.clientId || "";

  const clientInfo = useMemo(() => {
    if (isClientPortalUser && user?.clientId) {
      return getClientForPortal(user.clientId) as any ?? null;
    }
    return getClients().find((entry: any) =>
      String(entry.id) === String(orderClientId) || entry.name === order?.client
    ) as any ?? null;
  }, [isClientPortalUser, orderClientId, order?.client, user?.clientId]);

  // ── Checkout fallbacks ────────────────────────────────────────────────────
  // For orders placed before paymentMethod/deliveryAddress were persisted on
  // the order itself, read them live from the same localStorage keys the
  // checkout flow writes, so those fields are never shown as "—".
  const paymentFallback = useMemo(() => {
    if (order?.paymentMethod) return null; // field already stored on order
    try {
      const saved: Record<string, string> = JSON.parse(
        localStorage.getItem("nido_payment_selection") || "{}"
      );
      const methodId = saved.paymentMethod || "card";
      const LABELS: Record<string, string> = {
        card: "Credit / Debit Card", netbanking: "Net Banking", upi: "UPI",
        wallets: "Wallet", neft: "NEFT / RTGS", ban: "Company BAN",
      };
      const WALLET_NAMES: Record<string, string> = {
        phonepe: "PhonePe", paytm: "Paytm", amazonpay: "Amazon Pay",
        googlepay: "Google Pay", mobikwik: "MobiKwik",
      };
      const label = LABELS[methodId] ?? methodId;
      let detail = "";
      switch (methodId) {
        case "card": {
          const last4 = saved.cardNumber?.replace(/\s/g, "").slice(-4) || "";
          const name = saved.cardName || "";
          detail = last4 ? `**** **** **** ${last4}${name ? ` • ${name}` : ""}` : "Card details entered";
          break;
        }
        case "netbanking": detail = saved.netBankingBank || "Bank selected"; break;
        case "upi": detail = saved.upiId || "UPI ID entered"; break;
        case "wallets": {
          const wName = WALLET_NAMES[saved.selectedWallet] ?? saved.selectedWallet ?? "Wallet selected";
          const mob = saved.walletMobile ? ` • +91 ${saved.walletMobile}` : "";
          detail = `${wName}${mob}`;
          break;
        }
        case "neft":
          detail = saved.neftAccountName
            ? `${saved.neftAccountName} • ${saved.neftBankName || ""}`.trim().replace(/•\s*$/, "")
            : "Bank account entered";
          break;
        case "ban": detail = "Billed to company account"; break;
      }
      return { label, detail };
    } catch { return null; }
  }, [order?.paymentMethod]);

  const deliveryInfo = useMemo(() => {
    const stored = order?.deliveryDetails;
    let savedAddress: any = null;
    try {
      const clientId = order?.clientId || localStorage.getItem("nido_shop_selected_client") || "";
      const addrs: any[] = JSON.parse(
        localStorage.getItem(`nido_delivery_addresses_${clientId}`) || "[]"
      );
      // Prefer an address whose formatted value matches the stored order,
      // then use the default/first address for legacy orders.
      savedAddress = addrs.find((a) =>
        order?.deliveryAddress &&
        [a.line1, a.line2, a.city, a.state, a.zip].filter(Boolean).join(", ") === order.deliveryAddress
      ) ?? addrs.find(a => a.isDefault) ?? addrs[0] ?? null;
    } catch {
      savedAddress = null;
    }

    const client = clientInfo;
    const source = stored || savedAddress || {};
    const address = order?.deliveryAddress || [
      source.line1, source.line2, source.city, source.state, source.country, source.zip,
    ].filter(Boolean).join(", ");

    return {
      label: source.label || "",
      attentionName: source.attentionName || source.attention ||
        (order as any)?.deliveryAttention || (order as any)?.deliveryAttn ||
        client?.shipping_attention || client?.shippingAttention || "",
      address,
      line1: source.line1 || "",
      line2: source.line2 || "",
      city: source.city || "",
      state: source.state || "",
      country: source.country || "",
      zip: source.zip || "",
      phone: source.phone || "",
      instructions: source.instructions || (order as any)?.deliveryInstructions || "",
    };
  }, [clientInfo, order]);

  // Client portal users only ever see the read-only Sub Orders / Items tab —
  // vendor sourcing (Vendor Selected Summary) is an owner-platform concern.
  const TABS = isClientPortalUser
    ? ["Sub Orders / Items"]
    : ["Sub Orders / Items", "Draft Purchase Orders"];
  const [activeTab, setActiveTab] = useState("Sub Orders / Items");
  // Incremented whenever a PO is created, updated, or has a line removed so
  // derived PO status/lock state refreshes immediately in this page.
  const [poRefreshKey, setPoRefreshKey] = useState(0);
  useEffect(() => {
    const refreshPOs = () => {
      setPoRefreshKey(k => k + 1);
      void hasAuthenticatedSupabaseSession().then((authed) => {
        if (!authed) return;
        void loadPurchaseOrdersFromSupabase(true)
          .then(() => setPoRefreshKey(k => k + 1))
          .catch(() => undefined);
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshPOs();
    };
    const onLocalPOUpdate = () => setPoRefreshKey(k => k + 1);
    window.addEventListener("purchaseOrdersUpdated", onLocalPOUpdate);
    window.addEventListener("focus", refreshPOs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("purchaseOrdersUpdated", onLocalPOUpdate);
      window.removeEventListener("focus", refreshPOs);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const orderPOs = useMemo(
    () => (poRefreshKey >= 0 ? getAllPOs() : []).filter(po => po.orderId === orderId),
    [poRefreshKey, orderId],
  );
  const [invoiceRefreshKey, setInvoiceRefreshKey] = useState(0);
  useEffect(() => {
    if (!isInvoicesHydrated()) {
      void hydrateInvoicesFromSupabase(true).catch(() => undefined);
    }
    const syncInvoices = () => setInvoiceRefreshKey((k) => k + 1);
    window.addEventListener("nidoInvoicesUpdated", syncInvoices);
    window.addEventListener("orderDocsUpdated", syncInvoices);
    window.addEventListener("storage", syncInvoices);
    return () => {
      window.removeEventListener("nidoInvoicesUpdated", syncInvoices);
      window.removeEventListener("orderDocsUpdated", syncInvoices);
      window.removeEventListener("storage", syncInvoices);
    };
  }, []);
  const { proformaSubOrderIds, attachedProformaSubOrderIds } = useMemo(() => {
    const ids = new Set<string>();
    const attachedIds = new Set<string>();
    const invoices = invoiceRefreshKey >= 0 ? getInvoices() : [];
    let orderDocs: Array<{ invoiceId?: string; type?: string }> = [];
    try {
      const rawDocs = localStorage.getItem(`nido_docs_${orderId}`);
      const parsed = rawDocs ? JSON.parse(rawDocs) : [];
      if (Array.isArray(parsed)) orderDocs = parsed;
    } catch {
      orderDocs = [];
    }
    const attachedInvoiceIds = new Set(
      orderDocs
        .filter((d) => d?.type === "Proforma Invoice" && d?.invoiceId)
        .map((d) => String(d.invoiceId)),
    );
    for (const inv of invoices) {
      if (inv.status !== "Proforma Invoice") continue;
      if (inv.originatingOrderId && inv.originatingOrderId !== orderId) continue;
      const isAttached = attachedInvoiceIds.has(String(inv.id)) || inv.originatingOrderId === orderId;
      for (const li of inv.lineItems || []) {
        if (li.subOrderId) {
          ids.add(li.subOrderId);
          if (isAttached) attachedIds.add(li.subOrderId);
        }
      }
    }
    return { proformaSubOrderIds: ids, attachedProformaSubOrderIds: attachedIds };
  }, [invoiceRefreshKey, orderId]);
  const hasDraftOrderPO = orderPOs.some(po => String(po.status || "").toLowerCase() === "draft");
  const canCancelOrderByPO = canCancelOrderByPurchaseOrders(orderPOs);
  const [approvalStatus, setApprovalStatus] = useState<string | null>(null);
  const refreshApprovalStatus = async () => {
    if (!orderId) {
      setApprovalStatus(null);
      return;
    }
    try {
      const data = await loadApprovalBootstrap();
      const matching = data.requests
        .filter(request => request.reference === orderId && request.module === "Order")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      setApprovalStatus(matching?.status || null);
    } catch {
      // The local order page remains usable if the optional approval backend
      // is unavailable; the server still enforces approval actions.
    }
  };
  const approvalPending = ["Pending", "In Progress", "Sent Back", "Escalated"].includes(approvalStatus || "");
  const awaitingApproval = Boolean(order?.deferPurchaseOrders && orderPOs.length === 0 && (approvalStatus == null || approvalPending));
  const [autoAssignmentEnabled, setAutoAssignmentEnabled] = useState<boolean>(() =>
    Boolean(getLiveAssignmentConfig()?.enabled),
  );
  useEffect(() => {
    let mounted = true;
    const syncAutoAssign = () => setAutoAssignmentEnabled(Boolean(getLiveAssignmentConfig()?.enabled));
    window.addEventListener(LIVE_ASSIGNMENT_UPDATED_EVENT, syncAutoAssign);
    window.addEventListener("storage", syncAutoAssign);
    void (async () => {
      try {
        const hasSession = await hasAuthenticatedSupabaseSession();
        if (!hasSession) return;
        const cfg = await hydrateLiveAssignmentConfigFromSupabase();
        if (mounted && cfg) {
          setAutoAssignmentEnabled(Boolean(cfg.enabled));
        }
      } catch {
        // Keep local cache
      }
    })();
    return () => {
      mounted = false;
      window.removeEventListener(LIVE_ASSIGNMENT_UPDATED_EVENT, syncAutoAssign);
      window.removeEventListener("storage", syncAutoAssign);
    };
  }, []);

  const isAssignmentPending = Boolean(
    !isClientPortalUser &&
    !autoAssignmentEnabled &&
    order &&
    String(order.status || "") !== "Cancelled" &&
    !isOrderAssignmentCompleted(order),
  );
  const normalizedCurrentRole = String(user?.role || "").trim().toLowerCase();
  const canEditOrderAssignment = Boolean(
    !isClientPortalUser &&
    (normalizedCurrentRole === "platform admin" ||
      normalizedCurrentRole === "system owner" ||
      normalizedCurrentRole === "super admin" ||
      user?.userType === "system_owner" ||
      hasModulePermission("procurement_order_reassignment", "edit") ||
      hasModulePermission("procurement_order_reassignment", "create") ||
      hasModulePermission("procurement_order_reassignment", "approve")),
  );
  const currentAssignedName = String(order?.assigned || "").trim();
  const isAssignedNamePresent = Boolean(
    currentAssignedName &&
    currentAssignedName !== "Unassigned" &&
    currentAssignedName !== "Assignment pending" &&
    currentAssignedName !== "—",
  );
  const currentUserNameLower = String(user?.name || "").trim().toLowerCase();
  const currentUserEmailLower = String(user?.email || "").trim().toLowerCase();
  const currentAssignedLower = currentAssignedName.toLowerCase();
  const isOrderAssignedToCurrentUser = Boolean(
    !isClientPortalUser &&
    isAssignedNamePresent &&
    ((currentUserNameLower && currentAssignedLower === currentUserNameLower) ||
      (currentUserEmailLower && currentAssignedLower === currentUserEmailLower)),
  );
  const isProcessingLockedForCurrentUser = Boolean(
    !isClientPortalUser &&
    !isAssignmentPending &&
    !isOrderAssignedToCurrentUser,
  );
  const processingLockMessage = isAssignedNamePresent
    ? `Only ${currentAssignedName} (the assigned user) can operate or process this order.`
    : "Assign this order to a user before processing it.";
  const statusLockReason = isAssignmentPending
    ? "Complete and save Assignment for this order before performing any actions."
    : isProcessingLockedForCurrentUser
      ? processingLockMessage
      : "Order status changes are locked until its Draft Purchase Orders are confirmed.";
  const [approvalError, setApprovalError] = useState("");
  const [confirmingPoNumber, setConfirmingPoNumber] = useState<string | null>(null);
  const [pdfRetryPoNumber, setPdfRetryPoNumber] = useState<string | null>(null);
  const [pendingCancelStatus, setPendingCancelStatus] = useState(false);
  const [pendingItemDelivered, setPendingItemDelivered] = useState<string | null>(null);
  const [documentsAuditNote, setDocumentsAuditNote] = useState<OrderNote | null>(null);
  const [provisionedDeliveryTarget, setProvisionedDeliveryTarget] = useState<{
    subId: string;
    itemName: string;
    deliveryMode: string;
    deliveryEmail: string;
    advanceStatus: boolean;
    vendorMethod?: "activated" | "key_received_via_mail";
    vendorHowActivated?: string;
    vendorActivatedAt?: string;
    vendorNotes?: string;
    vendorDocument?: any;
    vendorSecureDeliveryUrl?: string;
  } | null>(null);
  const [viewingProvisionDetails, setViewingProvisionDetails] = useState<{
    subId?: string;
    qty?: number;
    itemName: string;
    details: {
      method: "activated" | "key_received_via_mail";
      howActivated?: string;
      activatedAt?: string;
      notes?: string;
      recipients?: string[];
      documentName?: string;
      documentDataUrl?: string;
      savedAt?: string;
    };
  } | null>(null);
  const [provisionedUploadPrompt, setProvisionedUploadPrompt] = useState<{ subId: string; itemName: string } | null>(null);
  const [licenseUploadRequest, setLicenseUploadRequest] = useState<{ id: number; itemName: string } | null>(null);

  const queueDocumentsAuditNote = (
    text: string,
    kind: "activity" | "status-change" = "status-change",
    noteVisibility: "Internal Note" | "External Note" = "External Note",
  ) => {
    const now = new Date();
    const date = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      + " " + now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const actor = user?.name || user?.email || (isClientPortalUser ? "Client" : "System Owner");
    const id = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const fullText = `${text}\n\nActioned by: ${actor}\nActioned on: ${date}`;
    setDocumentsAuditNote({
      id,
      author: actor,
      date,
      text: fullText,
      visibility: noteVisibility,
      kind,
    });
    void appendOrderNoteInSupabase({
      orderIdOrNumber: orderId,
      clientId: order?.clientId,
      eventId: id,
      eventType: kind,
      noteText: fullText,
      visibility: noteVisibility,
      actorName: actor,
    }).catch(() => undefined);
  };

  // Cancels the order and marks it as Cancelled (cascades to all sub-orders via context).
  // Stock is no longer reserved at cart time, so no stock release is needed here.
  // Stock restoration (if any POs were already raised) is handled when the PO itself
  // is cancelled from the Vendor Orders page.
  // Per-item customer-facing overrides are persisted separately from the base
  // cart-item snapshot. Vendor/PO status and tracking stay on the PO store.
  const itemStateKey = `nido_subitems_${orderId}`;
  const loadItemState = (): Record<string, any> => {
    try { return JSON.parse(localStorage.getItem(itemStateKey) || "{}"); } catch { return {}; }
  };
  const orderSupabaseId =
    order?.supabaseId ||
    (order as { dbOrderId?: string } | undefined)?.dbOrderId ||
    "";
  const applyItemState = (base: any[], saved: Record<string, any>) =>
    base.map(s => {
      const savedState = saved[s.id];
      const useSupabaseAuthority = Boolean(orderSupabaseId);
      if (!savedState) return s;
      return {
        ...s,
        ...savedState,
        itemStatus: useSupabaseAuthority && s.itemStatus
          ? s.itemStatus
          : (savedState.itemStatus || s.itemStatus),
        statusOwner: savedState.statusOwner === "purchase-order" ? "order-details" : savedState.statusOwner,
        tracking: useSupabaseAuthority && s.tracking
          ? s.tracking
          : (savedState.trackingOwner === "order-details" ? savedState.tracking : null),
        deliveredAt: useSupabaseAuthority && s.deliveredAt
          ? s.deliveredAt
          : (savedState.deliveredAt ? new Date(savedState.deliveredAt) : s.deliveredAt),
      };
    });

  const [subOrders, setSubOrders] = useState(() =>
    order?.cartItems?.length
      ? applyItemState(cartItemsToSubOrders(order.cartItems, orderId, order.orderDate, order.poNumber, getOrderSnapshotDiscountPct(order)), loadItemState())
      : []
  );
  useEffect(() => {
    const onCatalogUpdate = () => {
      if (!order?.cartItems?.length) return;
      setSubOrders(
        applyItemState(
          cartItemsToSubOrders(order.cartItems, orderId, order.orderDate, order.poNumber, getOrderSnapshotDiscountPct(order)),
          loadItemState(),
        ),
      );
    };
    window.addEventListener("catalogUpdated", onCatalogUpdate);
    return () => window.removeEventListener("catalogUpdated", onCatalogUpdate);
  }, [order, orderId]);
  const activeOrderSubOrders = subOrders.filter(sub => sub.itemStatus !== "Cancelled");
  const hasUnconfirmedActiveOrderPO = activeOrderSubOrders.some(
    sub => !isConfirmedPO(getCanonicalPOForSubOrder(orderPOs, sub)),
  );
  const hasOrderProcurementFlow = awaitingApproval ||
    orderPOs.length > 0 ||
    activeOrderSubOrders.some(sub => Boolean(sub.selectedVendorId || sub.selectedVendorName));
  const isSubOrderLockedUntilPOConfirmed = (sub: any): boolean => {
    if (isAssignmentPending || awaitingApproval) return true;
    if (!sub) return false;
    const subHasDraftPO = orderPOs.some(
      po => String(po?.status || "").toLowerCase() === "draft" && poCoversSubOrder(po, sub.id, sub),
    );
    if (subHasDraftPO) return true;
    const canonicalPO = getCanonicalPOForSubOrder(orderPOs, sub);
    if (canonicalPO) return !isConfirmedPO(canonicalPO);
    return hasOrderProcurementFlow;
  };
  const getItemStatusLockReason = (sub: any): string =>
    isAssignmentPending
      ? "Complete and save Assignment for this order before performing any actions."
      : awaitingApproval
        ? "Order status changes are locked until approval is complete."
        : "Order status changes are locked until this item's Draft Purchase Order is confirmed.";
  const storedMasterStatus = String(order?.status || "Processing");
  // Reflect the current item statuses immediately instead of waiting for the
  // localStorage → context synchronization round-trip. The same derived status
  // is persisted below, keeping the shared order record and this page aligned.
  const masterStatus = useMemo(() => {
    if (storedMasterStatus === "Cancelled" || storedMasterStatus === "Draft") {
      return storedMasterStatus;
    }
    const itemCount = order?.cartItems?.length || 0;
    if (!itemCount || subOrders.length !== itemCount) return storedMasterStatus;
    return deriveMasterOrderFulfillmentStatus(
      subOrders.map(subOrder => subOrder.itemStatus),
      storedMasterStatus as FulfillmentStatus,
    );
  }, [order?.cartItems?.length, storedMasterStatus, subOrders]);
  const activeSubOrders = subOrders.filter(subOrder => String(subOrder.itemStatus || "").trim().toLowerCase() !== "cancelled");
  const isDigitalOnlyOrder = activeSubOrders.length > 0 && activeSubOrders.every(isDigitalDocumentProduct);
  const displayedMasterStatus = isDigitalOnlyOrder
    ? deriveDigitalFulfillmentStatus(activeSubOrders.map(subOrder => ({
        status: subOrder.itemStatus,
        quantity: subOrder.qty,
      })))
    : masterStatus;
  const digitalMasterStepIndex = isDigitalOnlyOrder
    ? getDigitalFulfillmentStatusIndex(displayedMasterStatus)
    : -1;
  const isOrderInactive = masterStatus === "Cancelled" || masterStatus === "Draft";
  // Once an order is Cancelled it is a terminal state — no further status
  // changes or processing are allowed on it.
  const isOrderCancelled = masterStatus === "Cancelled";
  const isOrderDelivered = masterStatus === "Delivered";
  const isOrderCompleted =
    isOrderDelivered ||
    masterStatus === "Activated & Completed" ||
    masterStatus === "Completed";
  // Keep the 72-hour return action current even if the page stays open past
  // the deadline without another order/status update.
  const [, setReturnWindowTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setReturnWindowTick(value => value + 1), 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);
  const hasCancellationCutoffItem = subOrders.some(sub => {
    const digital = isDigitalDocumentProduct({
      productType: sub.commercialTerms?.productType,
      itemName: sub.itemName,
    });
    return digital
      ? hasDigitalLicenseBeenProvisioned(sub.itemStatus, sub.qty) ||
        isVendorOrderItemProvisioned(orderPOs, sub)
      : sub.itemStatus === "Shipped" || sub.itemStatus === "Delivered";
  });
  // Delivered orders normally lock Documents & Notes. A live return request
  // reopens the section for the client/owner conversation until pickup is done.
  const hasActiveReturnWorkflow = subOrders.some(
    sub => sub.itemStatus === "Return Request Raised" || sub.itemStatus === "Pickup Scheduled",
  );
  const documentsLocked = isOrderCancelled || (isOrderCompleted && !hasActiveReturnWorkflow);
  const hasPhysicalItems = subOrders.some((sub) =>
    !isDigitalDocumentProduct({
      productType: sub.commercialTerms?.productType,
      itemName: sub.itemName,
    }),
  );
  const hasConfirmedOrderPO = orderPOs.some((po) => isConfirmedPO(po));
  const [clientCancelNowMs, setClientCancelNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isClientPortalUser || isOrderCancelled) return;
    if (!isWithinClientCancellationWindow(order, clientCancelNowMs)) return;
    const timer = window.setInterval(() => {
      setClientCancelNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [isClientPortalUser, isOrderCancelled, order, clientCancelNowMs]);
  const isWithinClientCancelWindow = isWithinClientCancellationWindow(order, clientCancelNowMs);
  const canCancelOrder = isClientPortalUser
    ? isWithinClientCancelWindow &&
      !hasConfirmedOrderPO &&
      !hasCancellationCutoffItem
    : !isAssignmentPending && !isProcessingLockedForCurrentUser && canCancelOrderByPO && !hasCancellationCutoffItem;
  const cancelOrderUnavailableReason = isClientPortalUser
    ? !isWithinClientCancelWindow
      ? "Order cancellation is only available within 1 hour of placing the order."
      : hasCancellationCutoffItem
        ? "This order cannot be cancelled after an item has shipped or a digital license has been provisioned."
        : hasConfirmedOrderPO
          ? "This order cannot be cancelled because a purchase order has already been confirmed."
          : ""
    : isAssignmentPending
      ? "Complete and save Assignment for this order before performing any actions."
      : isProcessingLockedForCurrentUser
        ? processingLockMessage
      : !canCancelOrderByPO && hasCancellationCutoffItem
      ? "Active purchase orders and shipment or digital provisioning progress both block cancellation."
      : !canCancelOrderByPO
        ? "This order cannot be cancelled after a purchase order has been confirmed."
        : hasCancellationCutoffItem
          ? "This order cannot be cancelled after an item has shipped or a digital license has been provisioned."
          : "";
  const handleCancelOrder = async (reason: string) => {
    if (isOrderCancelled || !canCancelOrder) return;
    if (isClientPortalUser && !isWithinClientCancellationWindow(order)) {
      toast.error("Order cancellation is only available within 1 hour of placing the order.");
      return;
    }
    try {
      await cancelApprovalRequestsForReference(orderId, {
        userId: user?.id,
        userName: user?.name,
        userRole: user?.role,
        userType: user?.userType,
        clientId: user?.clientId,
      });
    } catch {
      // Cancellation remains safe because PO release also checks the stored
      // order status before creating any procurement records.
    }
    const activityId = `activity_order_status_${orderId}_Cancelled_${Date.now()}`;
    if (user?.id && isSupabaseUuid(user.id)) {
      try {
        await updateOrderStatusInSupabase(
          orderId,
          "Cancelled",
          reason,
          (order as { dbOrderId?: string } | undefined)?.dbOrderId,
          activityId,
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to cancel order.");
        return;
      }
    }
    cancelDraftPOsForOrder(orderId, reason);
    orderPOs.forEach((po: any) => {
      const poStatus = String(po?.status || "").trim().toLowerCase();
      if (poStatus === "draft") {
        updatePOStatus(po.poNumber, "Cancelled", {
          reason: reason || "Order cancelled",
          actor: user?.name || "System",
        });
      }
    });
    setRemoteOrder((prev) => (prev ? { ...prev, status: "Cancelled", cancelReason: reason } : prev));
    setSubOrders((prev) => prev.map((sub) => ({ ...sub, itemStatus: "Cancelled", cancelReason: reason })));
    updateOrderStatus(orderId, "Cancelled" as any, reason);
    void loadPurchaseOrdersFromSupabase(true).catch(() => null);
    setPoRefreshKey((k) => k + 1);
    toast.success("Order and draft purchase orders cancelled.");
  };
  const [subSearch, setSubSearch] = useState("");
  const filtered = subSearch
    ? subOrders.filter(s =>
        s.itemName?.toLowerCase().includes(subSearch.toLowerCase()) ||
        s.id?.toLowerCase().includes(subSearch.toLowerCase()) ||
        s.category?.toLowerCase().includes(subSearch.toLowerCase())
      )
    : subOrders;
  const [expandedItems, setExpandedItems] = useState(new Set<string>());

  // Derived maps used in the sub-orders table — built from the sub-orders list
  // so they stay in sync with any status/tracking changes without extra state.
  const createdPOs: Record<string, any> = useMemo(
    () => Object.fromEntries((poRefreshKey >= 0 ? getAllPOs() : []).filter(p => p.orderId === orderId).map(p => [p.poNumber, p])),
    [poRefreshKey, orderId]
  );
  const selectedVendors: Record<string, string> = useMemo(
    () => Object.fromEntries(subOrders.filter(s => s.selectedVendorId).map(s => [s.id, s.selectedVendorId])),
    [subOrders]
  );
  const selectedVendorMeta: Record<string, any> = useMemo(
    () => Object.fromEntries(subOrders.filter(s => s.selectedVendorId).map(s => [
      s.id,
      s.vendorSelectionMeta || { vendorId: s.selectedVendorId, vendorName: s.selectedVendorName || s.vendorName, location: "" },
    ])),
    [subOrders]
  );
  const vendorAllocations: Record<string, any[]> = useMemo(
    () => Object.fromEntries(subOrders.filter(s => s.stockAllocations?.length).map(s => [s.id, s.stockAllocations])),
    [subOrders]
  );
  const updateStatus = (subId: string, status: string, metadata: Record<string, any> = {}) => {
    if (isOrderInactive || isProcessingLockedForCurrentUser) return;
    const target = subOrders.find(s => s.id === subId);
    if (
      !target ||
      target.itemStatus === "Cancelled" ||
      (!(isClientPortalUser && status === "Return Request Raised") && isSubOrderLockedUntilPOConfirmed(target))
    ) return;
    if (
      status === "Shipped" &&
      hasOrderProcurementFlow &&
      !isVendorOrderItemDelivered(orderPOs, target)
    ) {
      toast.error("Mark this item as Delivered in Vendor Order Details before updating it to Shipped.");
      return;
    }
    if (isDigitalDocumentProduct(target)) {
      if (
        status === "Provisioned" &&
        hasOrderProcurementFlow &&
        !isVendorOrderItemProvisioned(orderPOs, target)
      ) {
        toast.error("Mark this item as Provisioned in Vendor Order Details before updating it to Provisioned.");
        return;
      }
      const currentIndex = getDigitalFulfillmentStatusIndex(target.itemStatus, target.qty);
      const nextIndex = getDigitalFulfillmentStatusIndex(status, target.qty);
      const canPartiallyProvision = Number.isInteger(Number(target.qty)) && Number(target.qty) > 1;
      const expectedNextStatus = getDigitalFulfillmentStatusSequence(target.qty)
        .slice(currentIndex >= 0 ? currentIndex + 1 : 0)
        .find(stage => stage !== "Partially Provisioned" || canPartiallyProvision);
      if (nextIndex < 0 || status !== expectedNextStatus) return;
    }
    if (
      isDigitalDocumentProduct(target)
      && status === "Provisioned"
      && !metadata.deliveryMode
      && !isClientPortalUser
    ) {
      void (async () => {
        let canonicalPO = getCanonicalPOForSubOrder(orderPOs, target);
        let poLine = canonicalPO ? findPOLineForSubOrder(canonicalPO, target.id, target) : undefined;
        if (canonicalPO?.poNumber && !poLine?.provisioningDetails) {
          try {
            if (await hasAuthenticatedSupabaseSession()) {
              const freshPO = await loadPurchaseOrderByNumberFromSupabase(canonicalPO.poNumber);
              if (freshPO) {
                canonicalPO = freshPO;
                poLine = findPOLineForSubOrder(freshPO, target.id, target);
                setPoRefreshKey(k => k + 1);
              }
            }
          } catch {
            // Use cached PO line if offline
          }
        }
        const vp = poLine?.provisioningDetails || (target as any).provisioningDetails;
        const vendorDoc = vp?.documentName
          ? canonicalPO?.documents?.find((d: any) => d.name === vp.documentName)
          : undefined;
        setProvisionedDeliveryTarget({
          subId,
          itemName: target.itemName,
          deliveryMode: target.deliveryMode || target.commercialTerms?.deliveryMode || "Email",
          deliveryEmail: target.deliveryEmail || "",
          advanceStatus: true,
          vendorMethod: vp?.method,
          vendorHowActivated: vp?.howActivated,
          vendorActivatedAt: vp?.activatedAt,
          vendorNotes: vp?.notes,
          vendorDocument: vendorDoc,
          vendorSecureDeliveryUrl: vp?.secureDeliveryUrl,
        });
      })();
      return;
    }
    if (status === "Delivered" && target.itemStatus !== "Shipped") return;
    if (status === "Delivered" && isPhysicalProduct(target) && !attachedProformaSubOrderIds.has(subId)) {
      toast.error("Generate and attach the Proforma Invoice in the Documents tab before marking this item as Delivered.");
      return;
    }
    const returnStatuses = ["Return Request Raised", "Return Request Accepted", "Pickup Scheduled", "Pickup Done"];
    const currentReturnIndex = target.itemStatus === "Return Approved" ? 1 : returnStatuses.indexOf(target.itemStatus);
    const nextReturnIndex = returnStatuses.indexOf(status);
    const validReturnTransition =
      (target.itemStatus === "Delivered" && status === "Return Request Raised")
      || (currentReturnIndex >= 0 && nextReturnIndex === currentReturnIndex + 1);
    if (nextReturnIndex >= 0 && (!validReturnTransition || (status === "Return Request Raised" && !isReturnAllowed(target)))) return;
    let savedStatus = status;
    if (isDigitalDocumentProduct(target) && status === "Partially Provisioned") {
      const totalQuantity = Number(target.qty);
      if (!Number.isInteger(totalQuantity) || totalQuantity < 2) {
        window.alert("Partial provisioning is only available when at least two licenses were ordered. For a single license, select Provisioned when it is complete.");
        return;
      }
      const enteredQuantity = window.prompt(
        `Enter the actual number of licenses provisioned (1–${Math.max(0, totalQuantity - 1)}).`,
        "",
      );
      if (enteredQuantity === null) return;
      const partialStatus = formatPartiallyProvisionedStatus(Number(enteredQuantity), totalQuantity);
      if (!partialStatus) {
        window.alert(`Enter a whole number between 1 and ${Math.max(0, totalQuantity - 1)}.`);
        return;
      }
      savedStatus = partialStatus;
    }
    const previousStatus = target.itemStatus;
    const actor = user?.name || user?.email || getActivityActor(isClientPortalUser ? "Client" : "System Owner");
    const now = new Date();
    setSubOrders(prev => prev.map(s => s.id === subId
      ? {
          ...s,
          itemStatus: savedStatus,
          statusOwner: "order-details",
          updatedOn: now.toLocaleDateString("en-IN"),
          // The return window starts when Delivered is selected in Order Details.
          // Always refresh this timestamp when the item is marked Delivered so
          // stale/legacy timestamps cannot shorten the 72-hour window.
          ...(savedStatus === "Delivered" ? { deliveredAt: now } : {}),
          ...metadata,
        }
      : s
    ));
    const noteText = `${target.itemName} status changed from ${previousStatus} to ${savedStatus}.`;
    if (
      orderSupabaseId &&
      isSupabaseUuid(orderSupabaseId) &&
      !["Return Request Raised", "Return Request Accepted", "Return Approved", "Pickup Scheduled", "Pickup Done"].includes(savedStatus)
    ) {
      void updateProcurementOrderItemStatusInSupabase({
        orderId: orderSupabaseId,
        subOrderId: subId,
        newStatus: savedStatus,
        note: noteText,
        deliveredAt: savedStatus === "Delivered" ? now.toISOString() : undefined,
      })
        .then(() => {
          setOrders(prev => prev.map(ord => {
            if (ord.id !== orderId) return ord;
            const nextCartItems = (ord.cartItems || []).map((ci, idx) =>
              getOrderSubOrderId(ord.id, ci, idx) === subId
                ? { ...ci, itemStatus: savedStatus, ...(savedStatus === "Delivered" ? { deliveredAt: now.toISOString() } : {}) }
                : ci,
            );
            const nextStatus = deriveMasterOrderFulfillmentStatus(
              nextCartItems.map(ci => ci.itemStatus || "Pending"),
              ord.status as FulfillmentStatus,
            );
            return { ...ord, status: nextStatus, cartItems: nextCartItems };
          }));
          window.dispatchEvent(new CustomEvent("orderNotesUpdated", { detail: { orderId } }));
        })
        .catch((err) => {
          setSubOrders(prev => prev.map(s => (s.id === subId ? { ...s, itemStatus: previousStatus } : s)));
          toast.error(err instanceof Error ? err.message : "Failed to persist item status update in Supabase.");
        });
    } else {
      appendOrderActivity(orderId, noteText, { actor, eventType: "status-change" });
    }
    if (savedStatus === "Activated & Completed" && isDigitalDocumentProduct(target)) {
      const assignedOperator =
        order?.assigned && order.assigned !== "Unassigned" && order.assigned !== "Assignment pending"
          ? order.assigned
          : user?.name;
      void createDraftRenewalForActivatedItem({
        clientId: orderClientId || clientInfo?.id || order?.clientId,
        clientName: order?.client || clientInfo?.name || "Client",
        orderId,
        subOrderId: subId,
        productName: target.itemName,
        licenseType: target.productType || "Digital License",
        quantity: target.qty,
        unitPrice: Number(
          target.unitPriceInclusive ??
          target.unitPriceExclGst ??
          target.clientSellingPriceExclGst ??
          target.unitPriceNum ??
          target.priceNum ??
          0,
        ),
        orderDate: order?.orderDate,
        configuration: target.configuration as Record<string, unknown> | undefined,
        assignedToName: assignedOperator || undefined,
        assignedToEmail: assignedOperator && assignedOperator === user?.name ? user?.email : undefined,
      });
    }
  };

  const provisionedClientEmails = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    const addEmail = (raw: unknown, label: string) => {
      const normalized = String(raw || "").trim().toLowerCase();
      if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || seen.has(normalized)) return;
      seen.add(normalized);
      options.push({ value: normalized, label: `${label} — ${normalized}` });
    };
    addEmail(clientInfo?.email, "Client");
    addEmail(clientInfo?.contactEmail, "Contact");
    addEmail(clientInfo?.billingEmail, "Billing");
    if (Array.isArray(clientInfo?.emails)) {
      clientInfo.emails.forEach((em: string) => addEmail(em, "Client"));
    }
    if (Array.isArray(clientInfo?.contactPersons)) {
      clientInfo.contactPersons.forEach((cp: any) => addEmail(cp?.email, cp?.name || "Contact"));
    }
    const portalClientId = orderClientId || clientInfo?.id;
    if (portalClientId) {
      getPortalUsersByClient(portalClientId).forEach(portalUser => {
        addEmail(portalUser.email, `Portal user: ${portalUser.name || "User"}`);
      });
    }
    addEmail(order?.requesterEmail, "Order Requester");
    return options;
  }, [clientInfo, orderClientId, order?.requesterEmail]);

  const saveProvisionedDelivery = async (payload: {
    method: "activated" | "key_received_via_mail";
    howActivated?: string;
    activatedAt?: string;
    notes?: string;
    recipients?: string[];
    document?: any;
    secureDeliveryUrl?: string;
  }) => {
    const target = provisionedDeliveryTarget;
    if (!target) return;

    if (payload.method === "activated") {
      const deliveryDetails = {
        deliveryMode: "Activated" as const,
        deliveryEmail: "",
        provisioningDetails: {
          method: "activated" as const,
          howActivated: payload.howActivated || "",
          activatedAt: payload.activatedAt || "",
          notes: payload.notes || "",
          savedAt: new Date().toLocaleDateString("en-IN"),
        },
      };
      if (target.advanceStatus) {
        updateStatus(target.subId, "Provisioned", deliveryDetails);
      } else {
        const updatedOn = new Date().toLocaleDateString("en-IN");
        setSubOrders(prev => prev.map(sub => sub.id === target.subId
          ? { ...sub, ...deliveryDetails, updatedOn }
          : sub
        ));
      }
      queueDocumentsAuditNote(
        `Digital Provisioning Completed (Activated)\nItem: ${target.itemName}\nHow activated: ${payload.howActivated || "—"}\nActivated on: ${payload.activatedAt || "—"}${payload.notes ? `\nDetails: ${payload.notes}` : ""}`,
        "status-change",
      );
      toast.success("Provisioning details saved.");
      setProvisionedDeliveryTarget(null);
      return;
    }

    const recipients = payload.recipients?.length
      ? payload.recipients
      : provisionedClientEmails.map(e => e.value);
    const doc = payload.document;
    const secureUrl = payload.secureDeliveryUrl;

    const dispatchRes = recipients.length > 0
      ? await dispatchPlatformEmail({
          category: "procurement_notification",
          to: recipients,
          subject: `Digital License Delivery — Order ${orderId} (${target.itemName})`,
          htmlBody: `<p>Hello ${order?.client || "Client"},</p><p>Your digital item <strong>${target.itemName}</strong> for order <strong>${orderId}</strong> has been provisioned.</p>${secureUrl ? `<p>Click the link below to download your license key file (a 6-digit OTP will be sent to the Client Admin email for verification):</p><p><a href="${secureUrl}">${secureUrl}</a></p><p><strong>Important:</strong> This link works for <strong>1-time download only</strong>. Once the file is downloaded, the link will expire and cannot be reused.</p>` : ""}<p>Notes: ${payload.notes || "—"}</p>`,
          textBody: `Digital item ${target.itemName} for order ${orderId} has been provisioned.${secureUrl ? ` Secure download link (6-digit OTP required): ${secureUrl} — Important: This link works for a 1-time download only and will expire after downloading.` : ""} Notes: ${payload.notes || "—"}`,
          referenceType: "order",
          referenceId: orderId,
        })
      : { sent: false as const, error: undefined };
    const emailResult = {
      success: dispatchRes.sent,
      data: { success: dispatchRes.sent, error: dispatchRes.error },
      error: dispatchRes.error,
    };

    const deliveryDetails = {
      deliveryMode: "Email" as const,
      deliveryEmail: recipients.join(", "),
      provisioningDetails: {
        method: "key_received_via_mail" as const,
        notes: payload.notes || "",
        recipients,
        documentName: doc?.name || "",
        secureDeliveryUrl: secureUrl || "",
        savedAt: new Date().toLocaleDateString("en-IN"),
      },
    };
    if (target.advanceStatus) {
      updateStatus(target.subId, "Provisioned", deliveryDetails);
    } else {
      const updatedOn = new Date().toLocaleDateString("en-IN");
      setSubOrders(prev => prev.map(sub => sub.id === target.subId
        ? { ...sub, ...deliveryDetails, updatedOn }
        : sub
      ));
    }

    queueDocumentsAuditNote(
      `Digital Provisioning Completed (Key received via mail)\nItem: ${target.itemName}${recipients.length > 0 ? `\nSent to: ${recipients.join(", ")}` : ""}${doc?.name ? `\nAttached Document: ${doc.name}` : ""}${payload.notes ? `\nNotes: ${payload.notes}` : ""}`,
      "status-change",
    );

    if (recipients.length > 0 && emailResult.success) {
      toast.success(`Details saved and key sent to ${recipients.join(", ")}.`);
    } else if (recipients.length > 0) {
      toast.success(`Details saved and recorded for ${recipients.join(", ")}.`);
    } else {
      toast.success("Provisioning details saved.");
    }
    setProvisionedDeliveryTarget(null);
  };

  const handleRaiseReturn = (subId: string, reason: string, details: string) => {
    const target = subOrders.find(s => s.id === subId);
    if (!isClientPortalUser) return;
    if (!target || !isPhysicalProduct(target) || !isReturnAllowed(target)) return;
    const prevStatus = target.itemStatus;
    updateStatus(subId, "Return Request Raised", {
      returnRequestedAt: new Date().toISOString(),
      returnReason: reason,
      returnDetails: details,
    });
    queueDocumentsAuditNote(
      `Return Request Raised\nItem: ${target.itemName}\nReason: ${reason}\nDetails: ${details || "No additional details provided."}`,
    );
    if (orderSupabaseId && isSupabaseUuid(orderSupabaseId)) {
      void requestItemReturnInSupabase({
        orderId: orderSupabaseId,
        items: [{ sub_order_id: subId, requested_qty: Math.max(1, Number(target.qty || 1)), reason, condition_notes: details }],
        reason,
        notes: details,
      })
        .then(() => {
          setOrders(prev => prev.map(ord => {
            if (ord.id !== orderId) return ord;
            const nextCartItems = (ord.cartItems || []).map((ci, idx) =>
              getOrderSubOrderId(ord.id, ci, idx) === subId
                ? { ...ci, itemStatus: "Return Request Raised" }
                : ci,
            );
            return { ...ord, cartItems: nextCartItems };
          }));
          window.dispatchEvent(new CustomEvent("orderNotesUpdated", { detail: { orderId } }));
          window.dispatchEvent(new Event("nidoOrdersRefreshRequested"));
          toast.success("Return request submitted to NIDO.");
        })
        .catch((err) => {
          setSubOrders(prev => prev.map(s => (s.id === subId ? { ...s, itemStatus: prevStatus } : s)));
          toast.error(err instanceof Error ? err.message : "Failed to persist return request in Supabase.");
        });
    }
  };

  const handleAcceptReturn = async (subId: string) => {
    if (isClientPortalUser || isOrderInactive) return;
    const target = subOrders.find(s => s.id === subId);
    if (!target || target.itemStatus !== "Return Request Raised") return;
    if (orderSupabaseId && isSupabaseUuid(orderSupabaseId)) {
      try {
        const requests = await loadReturnRequestsFromSupabase(orderSupabaseId);
        const matching = requests.find(r =>
          r.status === "Requested" &&
          (r.return_request_items || []).some(it => it.sub_order_id === subId),
        );
        if (!matching) {
          toast.error("No pending return request found for this item.");
          return;
        }
        await reviewReturnRequestInSupabase({
          returnRequestId: matching.id,
          decision: "Approved",
          reviewNotes: `Accepted by ${user?.name || user?.email || "NIDO Staff"}`,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to accept return request.");
        return;
      }
    }
    updateStatus(subId, "Return Request Accepted", {
      returnAcceptedAt: new Date().toISOString(),
    });
    invalidateEgressCache("procurement_orders:");
    window.dispatchEvent(new Event("nidoOrdersRefreshRequested"));
    queueDocumentsAuditNote(
      `Return Request Accepted\nItem: ${target.itemName}`,
    );
    toast.success("Return request accepted.");
  };

  const handlePickupScheduled = (subId: string, details: { pickupPersonName: string; pickupContactNumber: string; pickupDate: string; pickupTimeWindow: string }) => {
    const target = subOrders.find(s => s.id === subId);
    if (isSubOrderLockedUntilPOConfirmed(target)) return;
    updateStatus(subId, "Pickup Scheduled", {
      ...details,
      pickupScheduledAt: new Date().toISOString(),
    });
    queueDocumentsAuditNote(
      `Pickup Scheduled\nItem: ${target?.itemName || subId}\nPickup person: ${details.pickupPersonName}\nContact number: ${details.pickupContactNumber || "Not provided"}\nPickup date: ${details.pickupDate}\nPickup time/window: ${details.pickupTimeWindow}`,
    );
    if (orderSupabaseId && isSupabaseUuid(orderSupabaseId)) {
      void loadReturnRequestsFromSupabase(orderSupabaseId)
        .then((requests) => {
          const matching = requests.find(r =>
            r.status !== "Rejected" && r.status !== "Cancelled" &&
            (r.return_request_items || []).some(it => it.sub_order_id === subId),
          );
          if (!matching) return;
          return scheduleReturnPickupInSupabase({
            returnRequestId: matching.id,
            pickupScheduledAt: details.pickupDate ? new Date(details.pickupDate).toISOString() : undefined,
            pickupCarrier: details.pickupPersonName,
            pickupTrackingNumber: details.pickupContactNumber,
            note: `Window: ${details.pickupTimeWindow}`,
          });
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to schedule return pickup in Supabase.");
        });
    }
  };

  const handlePickupDone = (subId: string, details: { pickupDoneDate: string; pickupDoneTime: string }) => {
    const target = subOrders.find(s => s.id === subId);
    if (isSubOrderLockedUntilPOConfirmed(target)) return;
    updateStatus(subId, "Pickup Done", {
      ...details,
      pickupDoneAt: new Date().toISOString(),
    });
    queueDocumentsAuditNote(
      `Pickup Done\nItem: ${target?.itemName || subId}\nPickup done date: ${details.pickupDoneDate}\nPickup done time: ${details.pickupDoneTime}`,
    );
    if (orderSupabaseId && isSupabaseUuid(orderSupabaseId)) {
      void loadReturnRequestsFromSupabase(orderSupabaseId)
        .then((requests) => {
          const matching = requests.find(r =>
            r.status === "Pickup Scheduled" &&
            (r.return_request_items || []).some(it => it.sub_order_id === subId),
          );
          if (!matching) return;
          return completeReturnPickupInSupabase({
            returnRequestId: matching.id,
            note: `Pickup done on ${details.pickupDoneDate} at ${details.pickupDoneTime}`,
          });
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to complete return pickup in Supabase.");
        });
    }
  };

  const requestShipped = (subId: string) => {
    if (isOrderInactive) return;
    const target = subOrders.find(sub => sub.id === subId);
    if (!target || isDigitalDocumentProduct(target) || isSubOrderLockedUntilPOConfirmed(target)) return;
    if (hasOrderProcurementFlow && !isVendorOrderItemDelivered(orderPOs, target)) {
      toast.error("Mark this item as Delivered in Vendor Order Details before updating it to Shipped.");
      return;
    }
    setPendingShippedTarget(subId);
    setTrackingTarget(subId);
  };

  const generateProformaForSubOrder = (subId: string) => {
    const target = subOrders.find((sub) => sub.id === subId);
    if (!target) return;
    if (proformaSubOrderIds.has(subId)) return;
    if (!isPhysicalProduct(target)) {
      toast.error("Proforma invoices can be generated only for physical and hybrid products.");
      return;
    }
    if (target.itemStatus !== "Shipped" || isOrderInactive) return;
    navigate(
      `/sales/invoices/new?proforma=1&orderId=${encodeURIComponent(orderId)}&subOrderId=${encodeURIComponent(subId)}`,
    );
  };

  const saveTrackingForSubOrder = (tracking: any) => {
    if (!trackingTarget) return;
    const target = subOrders.find(sub => sub.id === trackingTarget);
    if (!target || isDigitalDocumentProduct(target) || isSubOrderLockedUntilPOConfirmed(target)) {
      setPendingShippedTarget(null);
      setTrackingTarget(null);
      return;
    }
    const updatedOn = new Date().toLocaleDateString("en-IN");
    const shouldMarkShipped =
      pendingShippedTarget === trackingTarget &&
      (!hasOrderProcurementFlow || isVendorOrderItemDelivered(orderPOs, target));
    const previousStatus = target.itemStatus;
    const actor = user?.name || user?.email || getActivityActor(isClientPortalUser ? "Client" : "System Owner");
    const resolvedTrackingNumber = String(tracking?.trackingNumber || tracking?.number || "").trim();
    const resolvedTrackingLink = String(tracking?.linkLabel || tracking?.link || tracking?.linkUrl || tracking?.url || "").trim();
    const resolvedCourierMode = String(tracking?.courierMode || "").trim();
    const resolvedService = String(tracking?.service || "").trim();
    const resolvedTrackingNote = [
      resolvedCourierMode ? `Mode: ${resolvedCourierMode}` : "",
      resolvedService ? `Service: ${resolvedService}` : "",
      String(tracking?.note || "").trim(),
    ].filter(Boolean).join(" · ");
    const normalizedTracking = {
      ...tracking,
      carrier: String(tracking?.carrier || "").trim(),
      courierMode: resolvedCourierMode,
      service: resolvedService,
      trackingNumber: resolvedTrackingNumber,
      number: resolvedTrackingNumber,
      linkLabel: resolvedTrackingLink,
      link: resolvedTrackingLink,
      note: resolvedTrackingNote,
    };
    setSubOrders(prev => prev.map(s => s.id === trackingTarget
      ? {
          ...s,
          itemStatus: shouldMarkShipped ? "Shipped" : s.itemStatus,
          statusOwner: "order-details",
          tracking: normalizedTracking,
          trackingOwner: "order-details",
          updatedOn,
        }
      : s
    ));
    if (shouldMarkShipped && previousStatus !== "Shipped") {
      appendOrderActivity(orderId, `${target.itemName} status changed from ${previousStatus} to Shipped. Tracking details were recorded.`, {
        actor,
        eventType: "status-change",
      });
      const internalEmails = new Set(
        getUsers()
          .map(u => String(u.email || "").trim().toLowerCase())
          .filter(Boolean),
      );
      if (user?.userScope === "nido_internal" && user?.email) {
        internalEmails.add(user.email.trim().toLowerCase());
      }
      const requesterEmailClean = String(order?.requesterEmail || "").trim().toLowerCase();
      const clientFallbackEmail =
        provisionedClientEmails.find(e => !internalEmails.has(e.value.trim().toLowerCase()))?.value || "";
      const recipientEmail =
        requesterEmailClean && !internalEmails.has(requesterEmailClean)
          ? requesterEmailClean
          : clientFallbackEmail;
      if (recipientEmail) {
        const { href: resolvedHref } = resolveTrackingLink(normalizedTracking);
        void sendOrderShippedEmail({
          orderNumber: orderId,
          toEmail: recipientEmail,
          recipientName: order?.requester || order?.client || "Customer",
          clientName: order?.client,
          itemName: target.itemName,
          subOrderId: target.id,
          quantity: target.qty,
          trackingNumber: resolvedTrackingNumber,
          carrier: normalizedTracking.carrier,
          courierMode: resolvedCourierMode,
          service: resolvedService,
          trackingUrl: resolvedHref || resolvedTrackingLink || undefined,
        }).then((emailRes) => {
          if (emailRes.sent) {
            toast.success(`Shipped notification sent to ${recipientEmail}.`);
          }
        }).catch(() => undefined);
      }
      if (order && isPhysicalProduct(target) && !proformaSubOrderIds.has(trackingTarget)) {
        const cartItem = (order.cartItems || []).find(
          (ci, idx) => getOrderSubOrderId(order.id, ci, idx) === trackingTarget,
        );
        if (cartItem) {
          void autoGenerateProformaInvoiceForOrderItem({
            order,
            cartItem,
            subOrderId: trackingTarget,
          })
            .then((res) => {
              if (res) {
                setInvoiceRefreshKey((k) => k + 1);
                window.dispatchEvent(new CustomEvent("nidoInvoicesUpdated"));
                if (res.created) {
                  toast.success(`Proforma Invoice ${res.invoice.invoiceNumber} generated and attached.`);
                }
              }
            })
            .catch((err) => {
              toast.error(err instanceof Error ? err.message : "Failed to auto-generate Proforma Invoice.");
            });
        }
      }
    }
    if (orderSupabaseId && isSupabaseUuid(orderSupabaseId)) {
      const nextShippedStatus = shouldMarkShipped ? "Shipped" : target.itemStatus;
      void updateProcurementOrderItemStatusInSupabase({
        orderId: orderSupabaseId,
        subOrderId: trackingTarget,
        newStatus: nextShippedStatus,
        carrier: normalizedTracking.carrier,
        trackingNumber: resolvedTrackingNumber,
        trackingLink: resolvedTrackingLink,
        note: resolvedTrackingNote,
      })
        .then(() => {
          setOrders(prev => prev.map(ord => {
            if (ord.id !== orderId) return ord;
            const nextCartItems = (ord.cartItems || []).map((ci, idx) =>
              getOrderSubOrderId(ord.id, ci, idx) === trackingTarget
                ? {
                    ...ci,
                    itemStatus: nextShippedStatus,
                    carrier: normalizedTracking.carrier,
                    trackingNumber: resolvedTrackingNumber,
                    trackingLink: resolvedTrackingLink,
                    dispatchNotes: resolvedTrackingNote,
                  }
                : ci,
            );
            const nextStatus = deriveMasterOrderFulfillmentStatus(
              nextCartItems.map(ci => ci.itemStatus || "Pending"),
              ord.status as FulfillmentStatus,
            );
            return { ...ord, status: nextStatus, cartItems: nextCartItems };
          }));
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to save item tracking in Supabase.");
        });
    }
    setPendingShippedTarget(null);
  };

  const handleCancelItem = (subId: string, reason: string) => {
    if (isOrderInactive || isProcessingLockedForCurrentUser) return;
    if (isClientPortalUser && !isWithinClientCancellationWindow(order)) {
      toast.error("Cancellation is only available within 1 hour of placing the order.");
      return;
    }
    const target = subOrders.find(s => s.id === subId);
    if (
      !target ||
      target.itemStatus === "Cancelled" ||
      target.itemStatus === "Shipped" ||
      target.itemStatus === "Delivered" ||
      (isDigitalDocumentProduct(target) &&
        (hasDigitalLicenseBeenProvisioned(target.itemStatus, target.qty) ||
          isVendorOrderItemProvisioned(orderPOs, target))) ||
      RETURN_WORKFLOW_STATUSES.includes(target.itemStatus)
    ) return;

    const relatedPOs = getAllPOs().filter(po =>
      po.orderId === orderId && (
        po.subOrderId === subId ||
        po.subOrderIds?.includes?.(subId) ||
        po.items?.some((line: any) => poLineMatchesSubOrder(line, subId, target))
      )
    );
    const targetPOs = relatedPOs.filter(po => poCoversSubOrder(po, subId, target));
    if (targetPOs.some((po) => hasPOItemShipmentStarted(po, subId, target))) return;

    // Draft POs have not committed stock; release their reservation. Once a PO
    // is confirmed, its reservation has been converted to allocated stock, so
    // restore the vendor's physical stock when cancelling before shipment.
    const confirmedPOs = targetPOs.filter(isConfirmedPO);
    if (confirmedPOs.length > 0) {
      confirmedPOs.forEach((po: any) => {
        const line = findPOLineForSubOrder(po, subId, target);
        const lineStatus = String(line?.status || "").toLowerCase();
        if (!line || lineStatus === "cancelled") return;
        const productCode = line.productCode || target.productCode;
        const quantity = Number(line.qty || target.qty || 0);
        if (po.vendorId && !isSupabaseUuid(po.vendorId) && productCode && quantity > 0) {
          restoreAllocatedPhysicalStock(
            po.vendorId,
            productCode,
            quantity,
            `Confirmed PO ${po.poNumber} item cancelled: ${subId}`,
          );
        }
      });
    } else if (target.stockAllocations?.length && !isSupabaseUuid(orderSupabaseId)) {
      // Preserve the legacy stock-engine path for older allocations that
      // include a vendor product ID; current Shop allocations use productCode.
      const legacyAllocations = target.stockAllocations.filter((allocation: any) => allocation.vendorProductId);
      if (legacyAllocations.length) releaseStock(legacyAllocations);
      for (const allocation of target.stockAllocations) {
        if (allocation.vendorProductId || !target.productCode || !allocation.vendorId || allocation.allocated <= 0) continue;
        releaseVendorReservation(
          allocation.vendorId,
          target.productCode,
          allocation.allocated,
          `Order item cancelled: ${subId}`,
        );
      }
    }

    // Update both Draft and Confirmed POs in Supabase/store: cancel only the matching
    // line item, recalculate PO totals, and cancel the PO header only if 0 active lines remain.
    targetPOs.forEach((po: any) => {
      if (po.status === "Draft" && !isSupabaseUuid(po.vendorId)) {
        removeSubOrderFromDraftPOs(orderId, subId);
        return;
      }
      const nextItems = (po.items || []).map((line: any) =>
          poLineMatchesSubOrder(line, subId, target)
            ? { ...line, status: "Cancelled", cancelReason: reason, cancelSource: "order-details" }
            : line
      );
      const activeItems = nextItems.filter((line: any) => String(line.status || "").toLowerCase() !== "cancelled");
      const documents = (po.documents || []).map((doc: any) => {
        const isSystemDocument = String(doc.uploadedBy || "").toLowerCase() === "system";
        const isGeneratedPO = isSystemDocument && (
          String(doc.type || "").toLowerCase().includes("purchase order") ||
          String(doc.name || "").toLowerCase() === `${String(po.poNumber || "").toLowerCase()}.pdf`
        );
        return isGeneratedPO ? { ...doc, dataUrl: undefined } : doc;
      });
      updatePO(po.poNumber, {
        ...getPOAggregateAfterLineCancellation(nextItems),
        documents,
        ...(activeItems.length === 0 ? { status: "Cancelled", cancelReason: reason } : {}),
      });
    });
    // If the vendor had already cancelled this PO line, keep its audit record
    // but change the source marker so a later PO cancellation cannot reopen an
    // item the customer explicitly cancelled from Order Details.
    relatedPOs
      .filter((po: any) => !targetPOs.includes(po) && po.status !== "Draft")
      .forEach((po: any) => {
        let changed = false;
        const nextItems = (po.items || []).map((line: any) => {
          if (
            !poLineMatchesSubOrder(line, subId, target) ||
            String(line.status || "").toLowerCase() !== "cancelled" ||
            line.cancelSource === "order-details"
          ) return line;
          changed = true;
          return { ...line, cancelReason: reason, cancelSource: "order-details" };
        });
        if (changed) {
          updatePO(po.poNumber, {
            ...getPOAggregateAfterLineCancellation(nextItems),
          });
        }
      });

    const nowIso = new Date().toISOString();
    const cancelledSubOrderIds = new Set([
      ...subOrders.filter((sub) => sub.itemStatus === "Cancelled").map((sub) => sub.id),
      subId,
    ]);
    const currentOrder = orders.find((candidate) => candidate.id === orderId) || order;
    if (currentOrder) {
      const pricing = calculateRemainingOrderPricing(currentOrder, cancelledSubOrderIds);
      const originalTotal = currentOrder.initialTotalAmountNum ??
        currentOrder.totalAmountNum ??
          (Number(String(currentOrder.totalAmount || "").replace(/[^0-9.-]/g, "")) || 0);
      const updatedOrders = orders.map((candidate) => {
        if (candidate.id !== orderId) return candidate;
        const nextCartItems = (candidate.cartItems || []).map((ci, idx) =>
          getOrderSubOrderId(candidate.id, ci, idx) === subId
            ? { ...ci, itemStatus: "Cancelled", cancelReason: reason, cancelledAt: nowIso }
            : ci,
        );
        const nextMasterStatus = deriveMasterOrderFulfillmentStatus(
          nextCartItems.map((ci) => ci.itemStatus || "Pending"),
          candidate.status as FulfillmentStatus,
        );
        return {
          ...candidate,
          status: nextMasterStatus as any,
          cartItems: nextCartItems,
          initialTotalAmountNum: originalTotal,
          totalAmountNum: pricing.grandTotal,
          totalAmount: formatCurrency(pricing.grandTotal),
        };
      });
      try {
        localStorage.setItem("nido_my_orders", JSON.stringify(updatedOrders));
      } catch (error) {
        console.error("Could not save the recalculated order total:", error);
      }
      setOrders(updatedOrders);
      window.dispatchEvent(new CustomEvent("orderFulfillmentStatusUpdated", { detail: { orderId } }));
    }

    const previousItemStatus = target.itemStatus;
    setSubOrders(prev => prev.map(s => s.id === subId
      ? { ...s, itemStatus: "Cancelled", cancelReason: reason, updatedOn: new Date().toLocaleDateString("en-IN") }
      : s
    ));
    const actor = isClientPortalUser
      ? formatClientNoteActor(order?.client, user?.name || user?.email, "Client")
      : (user?.name || user?.email || getActivityActor("System Owner"));
    const cancelEventId = `activity_item_cancel_${subId}_${Date.now()}`;
    if (orderSupabaseId && isSupabaseUuid(orderSupabaseId)) {
      void cancelProcurementOrderItemInSupabase({
        orderId: orderSupabaseId,
        subOrderId: subId,
        cancelReason: reason,
        eventId: cancelEventId,
      })
        .then(() => {
          window.dispatchEvent(new CustomEvent("orderNotesUpdated", { detail: { orderId } }));
          window.dispatchEvent(new CustomEvent("orderFulfillmentStatusUpdated", { detail: { orderId } }));
        })
        .catch((err) => {
          setSubOrders(prev => prev.map(s => (s.id === subId ? { ...s, itemStatus: previousItemStatus } : s)));
          toast.error(err instanceof Error ? err.message : "Failed to cancel item in Supabase.");
        });
    } else {
      appendOrderActivity(orderId, `${target.itemName} was cancelled. Reason: ${reason}`, {
        id: cancelEventId,
        actor,
        eventType: "status-change",
        visibility: "External Note",
      });
    }
    setCancelTarget(null);
    setPoRefreshKey(k => k + 1);
  };

  const handleVendorSelection = (subId: string, allocations: any[]) => {
    if (!allocations.length || isProcessingLockedForCurrentUser) return;
    const currentSubOrder = subOrders.find(sub => sub.id === subId);
    const currentPOs = getAllPOs().filter(po => po.orderId === orderId);
    const cancelledPO = getCancelledPOForSubOrder(currentPOs, subId, currentSubOrder);
    // Explicitly cancelled items and active confirmed POs stay locked. A
    // cancelled PO itself is different: its active order lines can be sourced
    // again after the cancellation is recorded.
    if (
      currentSubOrder?.itemStatus === "Cancelled" ||
      isConfirmedPO(getCanonicalPOForSubOrder(currentPOs, currentSubOrder || subId))
    ) return;

    const primary = allocations[0];
    const meta = primary.meta || {};
    const vendor = getVendorById(primary.vendorId);
    const vendorName = vendor?.name || meta.vendorName || primary.vendorId;
    const previousSubOrder = subOrders.find(sub => sub.id === subId);
    const wasCancelled = previousSubOrder?.itemStatus === "Cancelled";
    const needsReplacementPO = Boolean(cancelledPO) && !wasCancelled;

    const newClientSellingPriceExclGst =
      typeof meta.clientSellingPriceExclGst === "number" &&
      Number.isFinite(meta.clientSellingPriceExclGst) &&
      meta.clientSellingPriceExclGst > 0
        ? meta.clientSellingPriceExclGst
        : undefined;
    const existingDiscountPct = Math.max(
      0,
      Math.min(99.99, Number(currentSubOrder?.cartDiscountPct) || 0),
    );
    const newDiscountedClientExclGst =
      newClientSellingPriceExclGst !== undefined
        ? newClientSellingPriceExclGst * (1 - existingDiscountPct / 100)
        : undefined;
    const existingTaxRate =
      Number(currentSubOrder?.taxRate) ||
      getEffectiveTaxPctForCategory(currentSubOrder?.category || "");
    const newDiscountedClientInclusive =
      newDiscountedClientExclGst !== undefined
        ? newDiscountedClientExclGst * (1 + existingTaxRate / 100)
        : undefined;

    setSubOrders(prev => prev.map(sub => sub.id === subId
      ? {
          ...sub,
          selectedVendorId: primary.vendorId,
          selectedVendorName: vendorName,
          vendorName,
          vendorInitial: vendorName[0]?.toUpperCase() || "V",
          vendorSelectionMeta: meta,
          stockAllocations: allocations,
          ...(newClientSellingPriceExclGst !== undefined
            ? {
                originalUnitPriceExclGst: newClientSellingPriceExclGst,
                unitPriceExclGst: newDiscountedClientExclGst,
                unitPriceInclusive: newDiscountedClientInclusive,
              }
            : {}),
          itemStatus: wasCancelled ? "Pending" : sub.itemStatus,
          cancelReason: wasCancelled ? undefined : sub.cancelReason,
          tracking: wasCancelled ? null : sub.tracking,
          updatedOn: wasCancelled ? new Date().toLocaleDateString("en-IN") : sub.updatedOn,
        }
      : sub
    ));

    // Keep the vendor choice on the order snapshot as well as this page's
    // derived sub-order state, so a refresh does not revert the selection.
    const actor = user?.name || user?.email || getActivityActor(isClientPortalUser ? "Client" : "System Owner");
    const updatedAt = new Date().toISOString();
    setOrders(prev => prev.map(existingOrder => existingOrder.id !== orderId
      ? existingOrder
      : {
          ...existingOrder,
          updatedBy: actor,
          updatedAt,
          updateCount: (Number(existingOrder.updateCount) || 0) + 1,
          cartItems: existingOrder.cartItems?.map(item => item.subOrderId !== subId
            ? item
            : {
                ...item,
                selectedVendorId: primary.vendorId,
                selectedVendorName: vendorName,
                vendorPrice: meta.unitPrice,
                landedCost: meta.unitPrice,
                ...(newClientSellingPriceExclGst !== undefined
                  ? {
                      clientSellingPriceExclGst: newClientSellingPriceExclGst,
                      checkoutUnitPriceExclGst: newDiscountedClientExclGst,
                      checkoutUnitPriceInclusive: newDiscountedClientInclusive,
                    }
                  : {}),
                vendorAllocations: allocations,
              }
          ),
        }
    ));
    appendOrderActivity(
      orderId,
      `${previousSubOrder?.itemName || subId} was assigned to vendor ${vendorName}.`,
      { actor, eventType: "activity" },
    );

    if (needsReplacementPO && orderSupabaseId && isSupabaseUuid(orderSupabaseId) && isSupabaseUuid(primary.vendorId)) {
      void reassignProcurementItemVendorInSupabase({
        orderId: orderSupabaseId,
        subOrderId: subId,
        newVendorId: primary.vendorId,
        note: `Vendor reassigned to ${vendorName} in Order Details`,
      })
        .then(() => {
          setPoRefreshKey((k) => k + 1);
          toast.success(`Reassigned ${previousSubOrder?.itemName || subId} to ${vendorName} and created a new Draft PO.`);
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to reassign vendor in Supabase.");
        });
      setVendorTarget(null);
      return;
    }

    // A draft PO may already have been created automatically. A single-line
    // draft can be re-pointed in place. When the new vendor already has a
    // Draft PO for this order, merge the moved line into that PO and retain
    // its PO number instead of creating a second PO for the same vendor.
    const draftPO = getCanonicalPOForSubOrder(
      currentPOs.filter(po => po.status === "Draft"),
      currentSubOrder || subId,
    );
    const vendorAddressLine1 = vendor?.addressLine1 || meta.addressLine1 || vendor?.address || "";
    const vendorAddressLine2 = vendor?.addressLine2 || meta.addressLine2 || "";
    const vendorCity = vendor?.city || meta.city || "";
    const vendorState = vendor?.state || meta.state || "";
    const vendorPincode = vendor?.zipCode || meta.pincode || "";
    const vendorFields = {
      vendorId: primary.vendorId,
      vendorName,
      vendorContact: vendor?.primaryContact || meta.contact || "",
      vendorEmail: vendor?.email || meta.email || "",
      vendorPhone: vendor?.phone || meta.phone || "",
      vendorGstin: vendor?.taxId || vendor?.pan || meta.gstin || "",
      vendorAddress: [vendorAddressLine1, vendorAddressLine2, vendorCity, vendorState, vendorPincode].filter(Boolean).join(", "),
      vendorAddressLine1,
      vendorAddressLine2,
      vendorCity,
      vendorState,
      vendorPincode,
    };

    // A vendor change must update the in-app PO as well as the PDF stored on
    // that PO. Keep this async because the PDF generator may load the org logo.
    const refreshDraftPOPdf = (po: StoredPO) => {
      void getPODataUri(po)
        .then(dataUrl => {
          const latest = getAllPOs().find(current => current.poNumber === po.poNumber);
          if (!latest || latest.status !== "Draft") return;
          updatePO(po.poNumber, {
            documents: [{
              id: `doc-${po.poNumber}-pdf`,
              name: `${po.poNumber}.pdf`,
              ext: "pdf",
              type: "Purchase Order",
              uploadedBy: "System",
              uploadedOn: po.createdOnDisplay,
              dataUrl,
            }],
          });
        })
        .catch(error => console.warn("Updated PO PDF generation failed:", error));
    };

    const updateDraftPO = (po: StoredPO, changes: Partial<StoredPO>) => {
      const updatedPO = { ...po, ...changes };
      updatePO(po.poNumber, changes);
      refreshDraftPOPdf(updatedPO);
    };

    if (draftPO) {
      const line = findPOLineForSubOrder(draftPO, subId, currentSubOrder);
      if (!line) {
        console.warn(`[Order Details] Draft PO ${draftPO.poNumber} is missing a line for ${subId}; vendor change was not persisted.`);
        setVendorTarget(null);
        return;
      }
      const resolvedMetaPrice = Number(meta.unitPrice) || 0;
      const updatedUnitPrice = resolvedMetaPrice > 0
        ? resolvedMetaPrice
        : (Number(line.unitPrice) || Number(currentSubOrder?.vendorSelectionMeta?.unitPrice) || 0);
      const movedLine = {
        ...line,
        subOrderId: subId,
        unitPrice: updatedUnitPrice,
        lineSubtotal: updatedUnitPrice * line.qty,
        status: wasCancelled ? "Pending" : line.status,
        cancelReason: wasCancelled ? undefined : line.cancelReason,
        tracking: wasCancelled ? null : line.tracking,
      };

      const mergeTargetPO = currentPOs.find(po =>
        po.status === "Draft" &&
        po.poNumber !== draftPO.poNumber &&
        po.vendorId === primary.vendorId &&
        po.orderId === orderId,
      );

      if (mergeTargetPO) {
        const remainingLines = draftPO.items.filter(item => item.subOrderId !== subId);
        const mergedItems = [
          ...mergeTargetPO.items.filter(item => item.subOrderId !== subId),
          movedLine,
        ];

        updateDraftPO(mergeTargetPO, {
          ...vendorFields,
          paymentTerms: vendor?.paymentTerms || mergeTargetPO.paymentTerms,
          ...getDraftPOAggregate(mergedItems),
          notes: [...(mergeTargetPO.notes || []), {
            id: `vendor_merge_${Date.now()}`,
            author: "System",
            initials: "SY",
            color: "#6b7280",
            date: mergeTargetPO.createdOnDisplay,
            text: `Draft PO ${draftPO.poNumber} merged into ${mergeTargetPO.poNumber} after ${movedLine.item} was assigned to ${vendorName}.`,
            visibility: "Internal Note",
          }],
        });

        if (remainingLines.length === 0) {
          deleteDraftPO(draftPO.poNumber);
        } else {
          updateDraftPO(draftPO, getDraftPOAggregate(remainingLines));
        }

        setPoRefreshKey(k => k + 1);
      } else if (draftPO.items.length === 1) {
        const lineGstPct = movedLine.gstPct ?? 18;
        const lineGstHalfPct = lineGstPct / 2;
        const lineGstAmount = Math.round(
          movedLine.lineSubtotal * lineGstHalfPct / 100 * 100,
        ) / 100;
        updateDraftPO(draftPO, {
          ...vendorFields,
          paymentTerms: vendor?.paymentTerms || draftPO.paymentTerms,
          subOrderId: movedLine.subOrderId,
          subOrderIds: [movedLine.subOrderId],
          item: movedLine.item,
          sku: movedLine.sku,
          category: movedLine.category,
          hsnCode: movedLine.hsnCode,
          specs: movedLine.specs,
          referenceNumber: movedLine.referenceNumber,
          qty: movedLine.qty,
          unitPrice: movedLine.unitPrice,
          subtotal: movedLine.lineSubtotal,
          sgstPct: lineGstHalfPct,
          cgstPct: lineGstHalfPct,
          sgstAmt: lineGstAmount,
          cgstAmt: lineGstAmount,
          grandTotal: movedLine.lineSubtotal + lineGstAmount + lineGstAmount,
          items: [movedLine],
          notes: [...(draftPO.notes || []), {
            id: `vendor_change_${Date.now()}`,
            author: "System",
            initials: "SY",
            color: "#6b7280",
            date: draftPO.createdOnDisplay,
            text: `Draft PO vendor changed to ${vendorName} for ${movedLine.item}.`,
            visibility: "Internal Note",
          }],
        });
      } else {
        const remainingLines = draftPO.items.filter(item => item !== line);
        const remainingSubtotal = remainingLines.reduce((sum, item) => sum + item.lineSubtotal, 0);
        const remainingSgst = Math.round(
          remainingLines.reduce((sum, item) => sum + item.lineSubtotal * ((item.gstPct ?? 18) / 2) / 100, 0) * 100,
        ) / 100;
        const remainingPrimary = remainingLines[0];
        updateDraftPO(draftPO, {
          items: remainingLines,
          subOrderId: remainingPrimary.subOrderId,
          subOrderIds: remainingLines.map(item => item.subOrderId),
          item: remainingPrimary.item,
          sku: remainingPrimary.sku,
          category: remainingPrimary.category,
          hsnCode: remainingPrimary.hsnCode,
          specs: remainingPrimary.specs,
          qty: remainingPrimary.qty,
          unitPrice: remainingPrimary.unitPrice,
          subtotal: remainingSubtotal,
          sgstAmt: remainingSgst,
          cgstAmt: remainingSgst,
          grandTotal: remainingSubtotal + remainingSgst + remainingSgst,
        });

        const movedSubtotal = movedLine.lineSubtotal;
        const movedGst = Math.round(movedSubtotal * ((movedLine.gstPct ?? 18) / 2) / 100 * 100) / 100;
        const now = new Date();
        const displayDate = `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()}`;
        const replacementPO: StoredPO = {
          ...draftPO,
          ...vendorFields,
          poNumber: generatePoNumber(),
          subOrderId: movedLine.subOrderId,
          subOrderIds: [movedLine.subOrderId],
          items: [movedLine],
          item: movedLine.item,
          sku: movedLine.sku,
          category: movedLine.category,
          hsnCode: movedLine.hsnCode,
          specs: movedLine.specs,
          qty: movedLine.qty,
          unitPrice: movedLine.unitPrice,
          subtotal: movedSubtotal,
          sgstPct: (movedLine.gstPct ?? 18) / 2,
          cgstPct: (movedLine.gstPct ?? 18) / 2,
          sgstAmt: movedGst,
          cgstAmt: movedGst,
          grandTotal: movedSubtotal + movedGst + movedGst,
          paymentTerms: vendor?.paymentTerms || draftPO.paymentTerms,
          status: "Draft",
          createdOn: now.toISOString(),
          createdOnDisplay: displayDate,
          documents: [],
          notes: [...(draftPO.notes || []), {
            id: `vendor_change_${Date.now()}`,
            author: "System",
            initials: "SY",
            color: "#6b7280",
            date: displayDate,
            text: `Draft PO recreated after vendor change for ${movedLine.item}.`,
            visibility: "Internal Note",
          }],
        };
        savePO(replacementPO);
        refreshDraftPOPdf(replacementPO);
        setPoRefreshKey(k => k + 1);
      }
    } else if ((wasCancelled || needsReplacementPO) && previousSubOrder) {
      // A cancelled sub-order or cancelled PO is retained for audit history.
      // Create a fresh Draft PO for the replacement vendor rather than
      // changing the cancelled procurement record.
      const unitPrice = Number(
        meta.unitPrice ||
        previousSubOrder.vendorSelectionMeta?.unitPrice ||
        String(previousSubOrder.unitPrice || "").replace(/[^\d.-]/g, "") ||
        previousSubOrder.unitPriceExclGst ||
        0,
      );
      const qty = Number(previousSubOrder.qty || 0);
      const gstPct = getEffectiveTaxPctForCategory(previousSubOrder.category);
      const lineSubtotal = unitPrice * qty;
      const replacementLine: POLineItem = {
        subOrderId: subId,
        item: previousSubOrder.itemName,
        sku: previousSubOrder.sku || `${getPrefix("sku") || "SKU-"}${subId}`,
        productCode: previousSubOrder.productCode || "",
        category: previousSubOrder.category || "General",
        hsnCode: "",
        specs: Array.isArray(previousSubOrder.specs) ? previousSubOrder.specs : [],
        referenceNumber: previousSubOrder.referenceNumber || "",
        configuration: previousSubOrder.configuration,
        configurationPriceAdjustment: previousSubOrder.configurationPriceAdjustment,
        qty,
        unitPrice,
        lineSubtotal,
        gstPct,
        productType: previousSubOrder.commercialTerms?.productType,
        commercialTerms: previousSubOrder.commercialTerms,
        status: "Pending",
        tracking: null,
      };
      const now = new Date();
      const displayDate = `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()}`;
      const halfGst = gstPct / 2;
      const gstAmount = Math.round(lineSubtotal * halfGst / 100 * 100) / 100;
      const replacementPO: StoredPO = {
        poNumber: generatePoNumber(),
        orderId,
        subOrderId: subId,
        subOrderIds: [subId],
        items: [replacementLine],
        ...vendorFields,
        item: replacementLine.item,
        sku: replacementLine.sku,
        category: replacementLine.category,
        hsnCode: replacementLine.hsnCode,
        specs: replacementLine.specs,
        referenceNumber: replacementLine.referenceNumber,
        qty,
        unitPrice,
        subtotal: lineSubtotal,
        sgstPct: halfGst,
        cgstPct: halfGst,
        sgstAmt: gstAmount,
        cgstAmt: gstAmount,
        grandTotal: lineSubtotal + gstAmount + gstAmount,
        paymentTerms: order?.paymentTerms || "Net 30",
        status: "Draft",
        createdOn: now.toISOString(),
        createdOnDisplay: displayDate,
        requestedDelivery: previousSubOrder.requiredDate || "",
        documents: [],
        notes: [{
          id: `audit_replacement_${Date.now()}`,
          author: "System",
          initials: "SY",
          color: "#6b7280",
          date: displayDate,
            text: `Draft PO created after the previous vendor PO line for ${previousSubOrder.itemName} was cancelled. Replacement vendor: ${vendorName}.`,
          visibility: "Internal Note",
        }],
      };
      savePO(replacementPO);
      refreshDraftPOPdf(replacementPO);
      setPoRefreshKey(k => k + 1);
    }
    setVendorTarget(null);
  };

  const [showEditAssignment, setShowEditAssignment] = useState(false);
  const autoPromptedOrderIdRef = useRef<string | null>(null);
  const autoAssignedOrderIdRef = useRef<string | null>(null);
  const [trackingTarget, setTrackingTarget] = useState(null);
  const [pendingShippedTarget, setPendingShippedTarget] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [vendorTarget, setVendorTarget] = useState<any>(null);
  const [returnTarget, setReturnTarget] = useState<string | null>(null);
  const [pickupScheduledTarget, setPickupScheduledTarget] = useState<string | null>(null);
  const [pickupDoneTarget, setPickupDoneTarget] = useState<string | null>(null);
  const [assignment, setAssignment] = useState({
    assignedTo: order?.assigned || "Unassigned",
    role: order?.assignedRole || "—",
    assignedOn: order?.assignedOn || (order ? `${order.orderDate} ${order.orderTime}` : "—"),
    notes: order?.assignmentNotes ?? "Oversees end-to-end execution and vendor coordination for this order.",
  });

  useEffect(() => {
    if (!order) return;
    setAssignment({
      assignedTo: order.assigned || "Unassigned",
      role: order.assignedRole || "—",
      assignedOn: order.assignedOn || `${order.orderDate} ${order.orderTime}`,
      notes: order.assignmentNotes ?? "Oversees end-to-end execution and vendor coordination for this order.",
    });
  }, [order?.id, order?.assigned, order?.assignedRole, order?.assignedOn, order?.assignmentNotes, order?.orderDate, order?.orderTime]);

  const handleSaveAssignment = (nextAssignment: typeof assignment) => {
    if (!canEditOrderAssignment) {
      toast.error("You do not have Procurement Order Reassignment permission to assign or reassign orders.");
      return;
    }
    const normalizedAssignedTo = (nextAssignment.assignedTo || "").trim() || "Unassigned";
    const normalizedRole = (nextAssignment.role || "").trim() || "—";
    const normalizedAssignedOn =
      (nextAssignment.assignedOn || "").trim() || (order ? `${order.orderDate} ${order.orderTime}` : "—");
    const normalizedNotes = nextAssignment.notes ?? "";
    const updatedAssignment = {
      assignedTo: normalizedAssignedTo,
      role: normalizedRole,
      assignedOn: normalizedAssignedOn,
      notes: normalizedNotes,
    };
    setAssignment(updatedAssignment);
    if (!order) return;
    const isAssigned =
      normalizedAssignedTo !== "Unassigned" &&
      normalizedAssignedTo !== "Assignment pending" &&
      normalizedAssignedTo !== "—";
    const actor = user?.name || user?.email || getActivityActor(isClientPortalUser ? "Client" : "System Owner");
    const updatedAt = new Date().toISOString();
    setOrders(prev => prev.map(existing => existing.id !== orderId
      ? existing
      : {
          ...existing,
          assigned: normalizedAssignedTo,
          assignedRole: normalizedRole === "—" ? "" : normalizedRole,
          assignedInitial: normalizedAssignedTo.charAt(0).toUpperCase() || "U",
          assignedOn: normalizedAssignedOn,
          assignmentNotes: normalizedNotes,
          assignmentCompleted: isAssigned,
          autoAssignmentStatus: isAssigned ? "assigned" : "unassigned",
          updatedBy: actor,
          updatedAt,
          updateCount: (Number(existing.updateCount) || 0) + 1,
        }
    ));
    if (isAssigned && order.assigned !== normalizedAssignedTo) {
      const previousAssignee = String(order.assigned || "").trim();
      const wasPreviouslyAssigned = Boolean(
        previousAssignee &&
        previousAssignee !== "Unassigned" &&
        previousAssignee !== "Assignment pending" &&
        previousAssignee !== "—",
      );
      appendOrderActivity(
        orderId,
        wasPreviouslyAssigned
          ? `Order ${orderId} was reassigned from ${previousAssignee} to ${normalizedAssignedTo}${normalizedRole && normalizedRole !== "—" ? ` (${normalizedRole})` : ""} by ${actor}.`
          : `Order ${orderId} was assigned to ${normalizedAssignedTo}${normalizedRole && normalizedRole !== "—" ? ` (${normalizedRole})` : ""} by ${actor}.`,
        { actor, eventType: "activity" },
      );
    }
    const dbOrderId = (order as { dbOrderId?: string }).dbOrderId;
    if (dbOrderId || isSupabaseUuid(user?.id)) {
      void updateOrderAssignmentInSupabase(
        orderId,
        {
          assignedName: normalizedAssignedTo,
          assignedRole: normalizedRole === "—" ? "" : normalizedRole,
          assignedOn: normalizedAssignedOn,
          assignmentNotes: normalizedNotes,
          assignmentCompleted: isAssigned,
          autoAssignmentStatus: isAssigned ? "assigned" : "unassigned",
        },
        dbOrderId,
      ).catch(() => undefined);
    }
  };

  // Reset all derived state whenever the orderId changes or order first resolves from context
  useEffect(() => {
    if (!order) return;
    setSubOrders(
      order.cartItems?.length
        ? applyItemState(cartItemsToSubOrders(order.cartItems, orderId, order.orderDate, order.poNumber, getOrderSnapshotDiscountPct(order)), loadItemState())
        : []
    );
    // Run whenever orderId changes (navigation between orders) or order first resolves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, order?.id]);

  // Auto-open the Edit Assignment popup as soon as a newly placed / unassigned
  // order (physical or digital) is opened by a NIDO platform user.
  useEffect(() => {
    if (!order || isClientPortalUser || isOrderCancelled || autoAssignmentEnabled || !canEditOrderAssignment) return;
    if (autoPromptedOrderIdRef.current === order.id) return;
    autoPromptedOrderIdRef.current = order.id;
    const isUnassigned =
      !order.assigned ||
      order.assigned === "Unassigned" ||
      order.assigned === "Assignment pending" ||
      order.assigned === "—";
    if (isUnassigned || !order.assignmentCompleted) {
      setShowEditAssignment(true);
    }
  }, [order, isClientPortalUser, isOrderCancelled, autoAssignmentEnabled]);

  // When Auto Assignment Configuration is enabled and an active order is still
  // unassigned, automatically assign it using the live tier rotation rules.
  useEffect(() => {
    if (!order || isClientPortalUser || isOrderCancelled || !autoAssignmentEnabled) return;
    const isUnassigned =
      !order.assigned ||
      order.assigned === "Unassigned" ||
      order.assigned === "Assignment pending" ||
      order.assigned === "—";
    if (!isUnassigned) return;
    if (autoAssignedOrderIdRef.current === order.id) return;
    autoAssignedOrderIdRef.current = order.id;

    let cancelled = false;
    void (async () => {
      try {
        if (await hasAuthenticatedSupabaseSession()) {
          const freshRemote = await loadOrderByNumberFromSupabase(order.id).catch(() => null);
          if (cancelled) return;
          const remoteAssigned = String(freshRemote?.assigned || "").trim();
          const remoteAlreadyAssigned = Boolean(
            (remoteAssigned &&
              remoteAssigned !== "Unassigned" &&
              remoteAssigned !== "Assignment pending" &&
              remoteAssigned !== "—") ||
            freshRemote?.assignmentCompleted ||
            freshRemote?.autoAssignmentStatus === "assigned",
          );
          if (remoteAlreadyAssigned && freshRemote) {
            setRemoteOrder(freshRemote);
            setOrders((prev) =>
              prev.map((existing) =>
                existing.id !== order.id
                  ? existing
                  : {
                      ...existing,
                      assigned: freshRemote.assigned || existing.assigned,
                      assignedRole: freshRemote.assignedRole || existing.assignedRole,
                      assignedInitial: freshRemote.assignedInitial || existing.assignedInitial,
                      assignedOn: freshRemote.assignedOn || existing.assignedOn,
                      assignmentNotes: freshRemote.assignmentNotes ?? existing.assignmentNotes,
                      assignmentCompleted: true,
                      autoAssignmentStatus: "assigned",
                    },
              ),
            );
            return;
          }
          const remoteNotes = await loadOrderNotesFromSupabase(order.id).catch(() => []);
          if (cancelled) return;
          const hasRemoteAutoAssignNote = remoteNotes.some(
            (n) =>
              n.id === `activity_assignment_${order.id}` ||
              /automatically assigned to/i.test(String(n.text || "")),
          );
          if (hasRemoteAutoAssignNote) return;
        }

        const localClient = getClients().find(
          (c) => (order.clientId && c.id === order.clientId) || c.name === order.client,
        );
        let clientTier = String(localClient?.client_tier || localClient?.tier || "");
        if (!clientTier && order.clientId && isSupabaseUuid(order.clientId)) {
          const { data } = await supabase
            .from("clients")
            .select("client_tier")
            .eq("id", order.clientId)
            .maybeSingle();
          clientTier = String((data as { client_tier?: string | null } | null)?.client_tier || "");
        }

        const result = await resolveAndAssignOrderLive({ clientTier });
        if (cancelled || result.status !== "assigned" || !result.assignedEmployeeName) return;

        const assignedName = result.assignedEmployeeName;
        const assignedRole = result.assignedRole || "";
        const assignedOn = new Date().toISOString().split("T")[0];
        const updatedAt = new Date().toISOString();
        const defaultNotes = "Oversees end-to-end execution and vendor coordination for this order.";

        setAssignment({
          assignedTo: assignedName,
          role: assignedRole || "—",
          assignedOn,
          notes: order.assignmentNotes ?? defaultNotes,
        });
        setOrders((prev) =>
          prev.map((existing) =>
            existing.id !== order.id
              ? existing
              : {
                  ...existing,
                  assigned: assignedName,
                  assignedRole,
                  assignedInitial: assignedName.charAt(0).toUpperCase() || "U",
                  assignedOn,
                  assignmentCompleted: true,
                  autoAssignmentStatus: "assigned",
                  updatedAt,
                },
          ),
        );
        appendOrderActivityOnce(
          order.id,
          `activity_assignment_${order.id}`,
          `Order ${order.id} automatically assigned to ${assignedName}${assignedRole ? ` (${assignedRole})` : ""}.`,
          { actor: "Auto Assignment", eventType: "activity" },
        );

        const dbOrderId = (order as { dbOrderId?: string }).dbOrderId;
        if (dbOrderId || isSupabaseUuid(user?.id)) {
          await updateOrderAssignmentInSupabase(
            order.id,
            {
              assignedName,
              assignedRole,
              assignedOn,
              assignmentNotes: order.assignmentNotes ?? defaultNotes,
              assignmentCompleted: true,
              autoAssignmentStatus: "assigned",
            },
            dbOrderId,
          ).catch(() => undefined);
        }
      } catch {
        // Leave unassigned if auto-assignment fails
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [order, isClientPortalUser, isOrderCancelled, autoAssignmentEnabled]);

  // Auto-assignment completes asynchronously after checkout. Keep this panel
  // synchronized when MyOrdersContext receives the server assignment result.
  useEffect(() => {
    if (!order) return;
    setAssignment({
      assignedTo: order.assigned && order.assigned !== "Unassigned"
        ? order.assigned
        : order.autoAssignmentStatus === "pending"
          ? "Assignment pending"
          : "Unassigned",
      role: order.assignedRole || "—",
      assignedOn: order.assignedOn || `${order.orderDate} ${order.orderTime}`,
      notes: order.assignmentNotes ?? "Oversees end-to-end execution and vendor coordination for this order.",
    });
  }, [order?.id, order?.assigned, order?.assignedRole, order?.assignedOn, order?.assignmentNotes, order?.autoAssignmentStatus, order?.orderDate, order?.orderTime]);


  // Persist customer-facing status/tracking changes for Order Details and the
  // client portal. Vendor/PO changes use the separate PO store.
  useEffect(() => {
    if (!subOrders.length) return;
    const state: Record<string, any> = {};
    subOrders.forEach(s => {
      state[s.id] = {
        itemStatus: s.itemStatus,
        statusOwner: "order-details",
        deliveryMode: s.deliveryMode || "",
        deliveryEmail: s.deliveryEmail || "",
        selectedVendorId: s.selectedVendorId ?? null,
        selectedVendorName: s.selectedVendorName || "",
        vendorSelectionMeta: s.vendorSelectionMeta || null,
        stockAllocations: s.stockAllocations || [],
        tracking: s.tracking,
        trackingOwner: s.tracking ? "order-details" : undefined,
        updatedOn: s.updatedOn,
        deliveredAt: s.deliveredAt instanceof Date ? s.deliveredAt.toISOString() : (typeof s.deliveredAt === "string" && s.deliveredAt ? s.deliveredAt : null),
        returnRequestedAt: s.returnRequestedAt || null,
        returnReason: s.returnReason || "",
        returnDetails: s.returnDetails || "",
        pickupPersonName: s.pickupPersonName || "",
        pickupContactNumber: s.pickupContactNumber || "",
        pickupDate: s.pickupDate || "",
        pickupTimeWindow: s.pickupTimeWindow || "",
        pickupScheduledAt: s.pickupScheduledAt || null,
        pickupDoneDate: s.pickupDoneDate || "",
        pickupDoneTime: s.pickupDoneTime || "",
        pickupDoneAt: s.pickupDoneAt || null,
        referenceNumber: s.referenceNumber,
        serialNumber: s.serialNumber,
      };
    });
    localStorage.setItem(itemStateKey, JSON.stringify(state));
     syncMasterOrderFulfillmentStatus(orderId);
  }, [subOrders, itemStateKey]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== itemStateKey) return;
      let saved: Record<string, any> = {};
      try { saved = JSON.parse(e.newValue || "{}"); } catch { return; }
      setSubOrders(prev => applyItemState(prev, saved));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [itemStateKey]);

  // Same-tab equivalent of the "storage" listener above: a Cancelled/Draft
  // master status change (from this page or the order list) cascades to
  // sub-order state and clears vendor selection via MyOrdersContext, which
  // fires this event so this page picks up the change immediately without
  // needing a reload (the browser "storage" event only fires cross-tab).
  useEffect(() => {
    const onSubItemsUpdated = (e: Event) => {
      const detailOrderId = (e as CustomEvent).detail?.orderId;
      if (detailOrderId && detailOrderId !== orderId) return;
      setSubOrders(prev => applyItemState(prev, loadItemState()));
    };
    window.addEventListener("orderSubItemsUpdated", onSubItemsUpdated);
    return () => window.removeEventListener("orderSubItemsUpdated", onSubItemsUpdated);
  }, [orderId]);


  // Re-render whenever a PO is saved (same tab) or written from another tab,
  // so the Draft Purchase Orders tab badge and content stay in sync without
  // a page reload.
  useEffect(() => {
    const refresh = () => {
      setPoRefreshKey(k => k + 1);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "nido_all_purchase_orders") refresh();
    };
    window.addEventListener("poCreated", refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("poCreated", refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, [orderId]);

  const supabaseCartSyncKey = useMemo(
    () =>
      orderSupabaseId && Array.isArray(order?.cartItems)
        ? JSON.stringify(
            order.cartItems.map((ci: any, idx: number) => ({
              id: getOrderSubOrderId(orderId, ci, idx),
              s: ci.itemStatus || "",
              v: ci.selectedVendorId || "",
              vn: ci.selectedVendorName || "",
              tn: ci.trackingNumber || "",
              c: ci.carrier || "",
              d: ci.deliveredAt || "",
            })),
          )
        : "",
    [orderSupabaseId, order?.cartItems, orderId],
  );
  const lastSyncedCartKeyRef = useRef<string>("");

  // Keep subOrders synchronized with Supabase-hydrated order.cartItems when
  // RealtimeSyncManager or another tab/user updates the order.
  useEffect(() => {
    if (!orderSupabaseId || !order?.cartItems?.length) return;
    if (!supabaseCartSyncKey || supabaseCartSyncKey === lastSyncedCartKeyRef.current) return;
    lastSyncedCartKeyRef.current = supabaseCartSyncKey;
    const base = cartItemsToSubOrders(
      order.cartItems,
      orderId,
      order.orderDate,
      order.poNumber,
      getOrderSnapshotDiscountPct(order),
    );
    const hydrated = applyItemState(base, loadItemState());
    setSubOrders((prev) => {
      const byId = new Map(prev.map((s) => [s.id, s]));
      let changed = prev.length !== hydrated.length;
      const merged = hydrated.map((nextSub) => {
        const prevSub = byId.get(nextSub.id);
        const canonicalPO = getCanonicalPOForSubOrder(orderPOs, nextSub);
        const matchingLine = canonicalPO
          ? (canonicalPO.items || []).find((line: any) => poLineMatchesSubOrder(line, nextSub.id, nextSub))
          : undefined;
        const poLineCancelled = Boolean(matchingLine && String(matchingLine.status || "").toLowerCase() === "cancelled");
        const resolvedStatus =
          (nextSub.itemStatus === "Pending" || nextSub.itemStatus === "Confirmed") &&
          canonicalPO &&
          isConfirmedPO(canonicalPO) &&
          !poLineCancelled
            ? "Processing"
            : nextSub.itemStatus;
        const finalSub = resolvedStatus !== nextSub.itemStatus ? { ...nextSub, itemStatus: resolvedStatus } : nextSub;
        if (
          !prevSub ||
          prevSub.itemStatus !== finalSub.itemStatus ||
          prevSub.selectedVendorName !== finalSub.selectedVendorName ||
          prevSub.tracking?.number !== finalSub.tracking?.number ||
          prevSub.tracking?.carrier !== finalSub.tracking?.carrier
        ) {
          changed = true;
        }
        return finalSub;
      });
      return changed ? merged : prev;
    });
  }, [orderSupabaseId, supabaseCartSyncKey, orderPOs]);

  // Reconcile sub-orders whose canonical PO is already confirmed (e.g., PO-00020
  // confirmed or delivered while procurement_order_items or local cache still held Pending)
  useEffect(() => {
    if (!orderPOs.length) return;
    setSubOrders((prev) => {
      let changed = false;
      const next = prev.map((sub) => {
        if (sub.itemStatus !== "Pending" && sub.itemStatus !== "Confirmed") return sub;
        const canonicalPO = getCanonicalPOForSubOrder(orderPOs, sub);
        if (!canonicalPO || !isConfirmedPO(canonicalPO)) return sub;
        const matchingLine = (canonicalPO.items || []).find((line: any) =>
          poLineMatchesSubOrder(line, sub.id, sub),
        );
        if (matchingLine && String(matchingLine.status || "").toLowerCase() === "cancelled") {
          return sub;
        }
        changed = true;
        return { ...sub, itemStatus: "Processing" };
      });
      return changed ? next : prev;
    });
  }, [orderPOs]);

  // Hydrate authoritative POs from Supabase when opening Order Details and
  // idempotently create any missing Draft POs for active, approved orders
  // (e.g. orders placed by Client Portal users who cannot create POs directly).
  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!(await hasAuthenticatedSupabaseSession())) return;
        const loadedPOs = await loadPurchaseOrdersFromSupabase();
        if (cancelled) return;
        setPoRefreshKey(k => k + 1);

        if (
          !isClientPortalUser &&
          order &&
          order.status !== "Cancelled" &&
          order.status !== "Draft" &&
          !awaitingApproval &&
          Array.isArray(order.cartItems) &&
          order.cartItems.length > 0
        ) {
          const activeOrderPOs = loadedPOs.filter(
            (po) => po.orderId === orderId && String(po.status || "").toLowerCase() !== "cancelled",
          );
          const coveredSubIds = new Set(
            activeOrderPOs.flatMap((po) => (po.subOrderIds?.length ? po.subOrderIds : [po.subOrderId])),
          );
          const cancelledSubIds = new Set(
            loadedPOs
              .filter((po) => po.orderId === orderId)
              .flatMap((po) => {
                if (String(po.status || "").toLowerCase() === "cancelled") {
                  return po.subOrderIds?.length ? po.subOrderIds : [po.subOrderId];
                }
                return (po.items || [])
                  .filter((li) => String(li.status || "").toLowerCase() === "cancelled" && li.subOrderId)
                  .map((li) => li.subOrderId);
              }),
          );
          const hasUncoveredVendorItem = order.cartItems.some((item, idx) => {
            if (!item.selectedVendorId || !isSupabaseUuid(item.selectedVendorId)) return false;
            const subId = item.subOrderId || `SO-${orderId}-${String(idx + 1).padStart(3, "0")}`;
            return !coveredSubIds.has(subId) && !cancelledSubIds.has(subId);
          });
          if (hasUncoveredVendorItem) {
            await createDraftPOsForOrderInSupabase(orderId, order.paymentTerms || "Net 30");
            if (!cancelled) setPoRefreshKey(k => k + 1);
          }
        }
      } catch (err) {
        console.error("[OrderDetailsPage] Failed to load/sync Draft POs from Supabase:", err);
        toast.error(err instanceof Error ? err.message : "Unable to load or generate Draft POs from Supabase.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orderId, order?.id, order?.status, awaitingApproval, isClientPortalUser]);

  useEffect(() => {
    void refreshApprovalStatus();
    const refresh = () => void refreshApprovalStatus();
    window.addEventListener("approvalStoreUpdated", refresh);
    window.addEventListener("orderApprovalProcessed", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("approvalStoreUpdated", refresh);
      window.removeEventListener("orderApprovalProcessed", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [orderId, poRefreshKey]);


  // One PO per unique vendor across all selected sub-orders (handles multi-vendor splits).
  const handleCreatePurchaseOrders = (subIds: string[]) => {
    if (awaitingApproval) {
      window.alert("This client order is awaiting approval. Purchase orders can be raised after approval.");
      return;
    }
    const selectedSet = new Set(subIds);
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, "0");
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const yyyy = now.getFullYear();
    const displayDate = `${dd}/${mm}/${yyyy}`;

    // Flatten sub-orders into per-vendor line entries
    type LineEntry = { sub: any; qty: number; meta: any };
    const vendorLines = new Map<string, { meta: any; lines: LineEntry[] }>();

    for (const sub of subOrders) {
      if (!selectedSet.has(sub.id) || Object.values(createdPOs).some((po: any) => poCoversSubOrder(po, sub.id))) continue;

      // One order item maps to one selected vendor. Older records may contain
      // vendorAllocations from the retired split-vendor flow; ignore those
      // allocations and use the Shop snapshot / current single selection.
      const allocs: Array<{ vendorId: string; qty: number; meta: any }> =
        selectedVendors[sub.id] && selectedVendorMeta[sub.id]
          ? [{ vendorId: selectedVendors[sub.id], qty: sub.qty, meta: selectedVendorMeta[sub.id] }]
          : [];

      for (const alloc of allocs) {
        if (!alloc.vendorId || !alloc.meta) continue;
        if (!vendorLines.has(alloc.vendorId)) {
          vendorLines.set(alloc.vendorId, { meta: alloc.meta, lines: [] });
        }
        vendorLines.get(alloc.vendorId)!.lines.push({ sub, qty: alloc.qty, meta: alloc.meta });
      }
    }

    const newPOs: Record<string, any> = {};

    for (const [vendorId, { meta, lines }] of vendorLines.entries()) {
      const poNumber = generatePoNumber();

    const lineItems = lines.map(({ sub, qty, meta: lm }) => {
        const unitPrice = lm.unitPrice || 0;
        const lineSubtotal = unitPrice * qty;
        const taxRate = getEffectiveTaxPctForCategory(sub.category);
        return {
          subOrderId: sub.id,
          item: sub.itemName,
          sku: sub.sku,
          category: sub.category,
          hsnCode: "",
          specs: sub.specs,
          configuration: sub.configuration,
          configurationPriceAdjustment: sub.configurationPriceAdjustment,
          productType: sub.commercialTerms?.productType,
          commercialTerms: lm.commercialTerms || sub.commercialTerms,
          referenceNumber: sub.referenceNumber || "",
          qty,
          unitPrice,
          lineSubtotal,
          _taxRate: taxRate,
          status: "Pending",
          tracking: null,
        };
      });

      const subtotal = lineItems.reduce((s, li) => s + li.lineSubtotal, 0);
      const totalSgstRaw = lineItems.reduce((s, li) => s + li.lineSubtotal * (li._taxRate / 2) / 100, 0);
      const totalCgstRaw = lineItems.reduce((s, li) => s + li.lineSubtotal * (li._taxRate / 2) / 100, 0);
      const sgstAmt = Math.round(totalSgstRaw * 100) / 100;
      const cgstAmt = Math.round(totalCgstRaw * 100) / 100;
      const grandTotal = subtotal + sgstAmt + cgstAmt;

      const primaryTaxRate = lineItems[0]?._taxRate ?? 18;
      const sgstPct = primaryTaxRate / 2;
      const cgstPct = primaryTaxRate / 2;

      const primarySub = lines[0].sub;
      const primaryLine = lineItems[0];

      const po: StoredPO = {
        poNumber,
        orderId,
        subOrderId: primarySub.id,
        subOrderIds: lines.map(l => l.sub.id),
        items: lineItems,
        vendorId,
        vendorName: meta.vendorName,
        vendorContact: meta.contact,
        vendorEmail: meta.email,
        vendorPhone: meta.phone,
        vendorGstin: meta.gstin,
        vendorAddress: [meta.addressLine1, meta.addressLine2, meta.city, meta.state, meta.pincode].filter(Boolean).join(", "),
        vendorAddressLine1: meta.addressLine1,
        vendorAddressLine2: meta.addressLine2,
        vendorCity: meta.city,
        vendorState: meta.state,
        vendorPincode: meta.pincode,
        item: primarySub.itemName,
        sku: primarySub.sku,
        category: primarySub.category,
        hsnCode: "",
        specs: primarySub.specs,
        referenceNumber: primarySub.referenceNumber || "",
        qty: primaryLine.qty,
        unitPrice: primaryLine.unitPrice,
        subtotal,
        sgstPct,
        cgstPct,
        sgstAmt,
        cgstAmt,
        grandTotal,
        paymentTerms: "Net 30",
        status: "Draft",
        createdOn: now.toISOString(),
        createdOnDisplay: displayDate,
        requestedDelivery: primarySub.requiredDate,
        documents: [],
        notes: [{
          id: `activity_po_generated_${poNumber}`,
          author: getActivityActor("System"),
          initials: getActivityActor("System").split(/\s+/).map(part => part[0]).join("").slice(0, 2).toUpperCase() || "SY",
          color: "#6b7280",
          date: `${now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} ${now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`,
          text: `Purchase Order ${poNumber} was generated for vendor ${meta.vendorName}. Status: Draft.`,
          visibility: "Internal Note",
          kind: "activity",
        }],
      };

      savePO(po);
      if (isSupabaseUuid(vendorId)) {
        void savePOToSupabase(po).catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to save Draft PO to Supabase.");
        });
      }
      appendOrderActivity(
        orderId,
        `Purchase Order ${poNumber} was generated for vendor ${meta.vendorName}. Status: Draft.`,
        { actor: getActivityActor("System"), eventType: "activity", id: `activity_po_generated_${poNumber}` },
      );

      // Reduce vendor currentStock and reservedStock now that a PO has been raised.
      // This is the only point where physical stock is actually consumed.
      consumeStockForPO(
        lines.map(({ sub, qty }) => ({
          vendorId,
          masterProductCode: sub.productCode,
          qty,
        }))
      );

      for (const { sub } of lines) {
        const li = lineItems.find(x => x.subOrderId === sub.id)!;
        newPOs[sub.id] = { vendorId, vendorName: meta.vendorName, poNumber, item: sub.itemName, qty: li.qty, unitPrice: li.unitPrice, grandTotal, total: grandTotal, subOrderId: sub.id };
      }
    }

    if (Object.keys(newPOs).length > 0) {
      setCreatedPOs(prev => ({ ...prev, ...newPOs }));
    }
  };

  const handleCancelPO = (subId: string) => {
    // PO state is read from the shared store; cancelling a PO is handled from
    // its detail page. Refresh this view after that action instead of trying
    // to mutate derived vendor maps that no longer have their own state.
    setPoRefreshKey(k => k + 1);
  };

  const handleRejectDraftPO = async (po: StoredPO) => {
    if (isProcessingLockedForCurrentUser) {
      toast.error(processingLockMessage);
      return;
    }
    const currentPO = getAllPOs().find(candidate => candidate.poNumber === po.poNumber);
    if (!currentPO || currentPO.status !== "Draft") return;

    const reason = "Rejected by admin";
    const cancelledLines = (currentPO.items || []).map((line) =>
      String(line.status || "").toLowerCase() === "cancelled"
        ? line
        : { ...line, status: "Cancelled", cancelReason: reason, cancelSource: "vendor-po" as const },
    );
    const rejectedSubOrderIds = new Set<string>(
      (currentPO.items || [])
        .filter((line) => String(line.status || "").toLowerCase() !== "cancelled")
        .map((line, index) => line.subOrderId || currentPO.subOrderIds?.[index] || currentPO.subOrderId)
        .filter(Boolean) as string[],
    );

    try {
      if (isSupabaseUuid(currentPO.vendorId)) {
        await updatePOAndPersist(currentPO.poNumber, {
          ...getPOAggregateAfterLineCancellation(cancelledLines),
          status: "Cancelled",
          cancelReason: reason,
        });
      } else {
        (currentPO.items || []).forEach((line, index) => {
          if (String(line.status || "").toLowerCase() === "cancelled") return;
          const subOrderId = line.subOrderId || currentPO.subOrderIds?.[index] || currentPO.subOrderId;
          const subOrder = subOrders.find(item => item.id === subOrderId);
          const productCode = line.productCode || subOrder?.productCode;
          const quantity = Number(line.qty || subOrder?.qty || 0);
          if (currentPO.vendorId && productCode && quantity > 0) {
            releaseVendorReservation(
              currentPO.vendorId,
              productCode,
              quantity,
              `Draft PO ${currentPO.poNumber} rejected`,
            );
          }
        });
        updatePO(currentPO.poNumber, {
          ...getPOAggregateAfterLineCancellation(cancelledLines),
          status: "Cancelled",
          cancelReason: reason,
        });
      }

      if (rejectedSubOrderIds.size > 0) {
        setSubOrders((prev) =>
          prev.map((sub) =>
            rejectedSubOrderIds.has(sub.id) && sub.itemStatus !== "Cancelled"
              ? {
                  ...sub,
                  selectedVendorId: "",
                  selectedVendorName: "",
                  vendorName: "",
                  vendorInitial: "",
                  vendorSelectionMeta: undefined,
                  stockAllocations: [],
                }
              : sub,
          ),
        );
        setOrders((prev) =>
          prev.map((ord) =>
            ord.id !== currentPO.orderId
              ? ord
              : {
                  ...ord,
                  cartItems: (ord.cartItems || []).map((ci, idx) => {
                    const subId = getOrderSubOrderId(ord.id, ci, idx);
                    return rejectedSubOrderIds.has(subId)
                      ? {
                          ...ci,
                          selectedVendorId: undefined,
                          selectedVendorName: undefined,
                          vendorAllocations: [],
                        }
                      : ci;
                  }),
                },
          ),
        );
      }

      const actor = getActivityActor("System Owner");
      const activity = createActivityNote(
        `Purchase Order ${currentPO.poNumber} status changed from ${currentPO.status} to Cancelled. Reason: ${reason}.`,
        { actor, eventType: "status-change", id: `activity_po_rejected_${currentPO.poNumber}_${Date.now()}` },
      );
      appendOrderActivity(currentPO.orderId, activity.text, {
        actor,
        eventType: "status-change",
        id: activity.id,
      });
      setPoRefreshKey(k => k + 1);
      toast.success(`Draft PO ${currentPO.poNumber} rejected. You can now select a different vendor.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Unable to reject Draft PO ${currentPO.poNumber}.`);
    }
  };

  const card: any = { background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, padding: 20 };
  const topInfoCard: any = { ...card, borderRadius: 9, padding: 10, minWidth: 0, boxSizing: "border-box" };

  // poRefreshKey is updated by the poCreated/storage listeners above so this
  // expression re-runs whenever POs are added or changed.
  const draftPOCount = (poRefreshKey >= 0 ? getAllPOs() : []).filter(po => po.orderId === orderId && po.status === "Draft").length;

  // Client portal: no PO number or vendor-selection columns — it's a
  // read-only, vendor-agnostic view of the sub-orders.
  const hasDigitalSubOrders = subOrders.some((sub) => isDigitalDocumentProduct({
    productType: sub.commercialTerms?.productType,
    itemName: sub.itemName,
  }));
  const hasPhysicalSubOrders = subOrders.some((sub) => !isDigitalDocumentProduct({
    productType: sub.commercialTerms?.productType,
    itemName: sub.itemName,
  }));
  const isDigitalOrder = hasDigitalSubOrders && !hasPhysicalSubOrders;
  const isMixedOrder = hasDigitalSubOrders && hasPhysicalSubOrders;
  const subOrdersColumns = isDigitalOrder
    ? (isClientPortalUser
      ? ["#", "SUB ORDER ID", "PRODUCT NAME & DESCRIPTION", "TYPE", "QTY", "UNIT PRICE (₹)", "TOTAL PRICE (₹)", "DELIVERY MODE", "STATUS", "ACTIONS"]
      : ["#", "SUB ORDER ID", "PRODUCT NAME & DESCRIPTION", "Vendor/VO Number", "TYPE", "QTY", "UNIT PRICE (₹)", "TOTAL PRICE (₹)", "DELIVERY MODE", "STATUS", "ACTIONS"])
    : (isClientPortalUser
      ? ["#", "SUB ORDER ID", "ITEM DETAILS", "QTY", "UNIT PRICE", "TOTAL", "ITEM STATUS", "TRACKING INFO", "ACTIONS"]
      : ["#", "SUB ORDER ID", "ITEM DETAILS", "VO NUMBER", "QTY", "UNIT PRICE", "TOTAL", "ITEM STATUS", "TRACKING INFO", "VENDOR", "ACTIONS"]);
  if (!isDigitalOrder && isMixedOrder) {
    const insertAt = subOrdersColumns.indexOf("TOTAL");
    subOrdersColumns.splice(insertAt, 0, DIGITAL_PRODUCT_HEADERS.provisioning);
  }
  // Keep Status compact, reserve a readable width for the GST-exclusive total,
  // and use the freed space to balance item, tracking, and vendor details.
  const subOrdersColTemplateBase = isDigitalOrder
    ? (isClientPortalUser
      ? "28px 100px minmax(0,2fr) minmax(0,.9fr) 42px minmax(0,.95fr) minmax(0,1fr) minmax(0,.95fr) minmax(0,.9fr) 68px"
      : "28px 100px minmax(0,1.9fr) minmax(0,1.1fr) minmax(0,.85fr) 38px minmax(0,.9fr) minmax(0,1fr) minmax(0,.95fr) minmax(0,.9fr) 68px")
    : isClientPortalUser
      ? (isMixedOrder
        ? "28px 100px minmax(0,2fr) 44px minmax(0,.78fr) minmax(0,.85fr) minmax(0,1fr) minmax(0,1.2fr) minmax(0,1.05fr) 88px"
        : "28px 100px minmax(0,2.2fr) 44px minmax(0,.78fr) minmax(0,1.2fr) 82px minmax(0,1.2fr) 88px")
      : (isMixedOrder
        ? "28px 105px minmax(0,1.85fr) 72px 38px minmax(0,.8fr) minmax(0,.8fr) minmax(0,1fr) 112px 82px minmax(0,1fr) 80px"
        : "28px 105px minmax(0,2fr) 72px 44px minmax(0,.8fr) 112px 82px minmax(0,1.05fr) minmax(0,1.05fr) 80px");
  const subOrdersColTemplate = subOrdersColTemplateBase;
  const subOrdersColGap = 6;

  const billingAddress = [
    clientInfo?.billing_address || clientInfo?.billingAddress,
    clientInfo?.billing_city || clientInfo?.billingCity,
    clientInfo?.billing_state || clientInfo?.billingState,
    clientInfo?.billing_country || clientInfo?.billingCountry,
    clientInfo?.billing_pincode || clientInfo?.billingPincode,
  ].filter(Boolean).join(", ") || "—";
  const shippingAddress = deliveryInfo.line1
    ? [
        deliveryInfo.line1,
        deliveryInfo.line2,
        [deliveryInfo.city, deliveryInfo.state, deliveryInfo.country, deliveryInfo.zip].filter(Boolean).join(", "),
      ].filter(Boolean).join("\n")
    : deliveryInfo.address || "—";
  // Requested By is always the authenticated person who placed the order.
  // Ordered For is the option selected in Shop's Ordered By dropdown. Older
  // orders stored the selected person's resolved name, so preserve that as a
  // backward-compatible fallback instead of showing the client name.
  const requesterName = useMemo(() => {
    const rawRequester = (order?.requester || "").trim();
    if (rawRequester && !rawRequester.includes("@")) return rawRequester;
    const lookupEmail = (order?.requesterEmail || (rawRequester.includes("@") ? rawRequester : "")).trim().toLowerCase();
    const requesterId = order?.requesterId;
    if (
      user?.name &&
      !user.name.includes("@") &&
      ((requesterId && user.id === requesterId) || (lookupEmail && user.email?.toLowerCase() === lookupEmail))
    ) {
      return user.name;
    }
    const portalMatch = getPortalUsersByClient(order?.clientId).find(
      pu =>
        (requesterId && (pu.id === requesterId || (pu as { authUserId?: string }).authUserId === requesterId)) ||
        (lookupEmail && pu.email?.toLowerCase() === lookupEmail),
    );
    if (portalMatch?.name && !portalMatch.name.includes("@")) return portalMatch.name;
    const nidoMatch = getUsers().find(
      u =>
        (requesterId && (u.id === requesterId || (u as { authUserId?: string }).authUserId === requesterId)) ||
        (lookupEmail && u.email?.toLowerCase() === lookupEmail),
    );
    if (nidoMatch?.name && !nidoMatch.name.includes("@")) return nidoMatch.name;
    return rawRequester || user?.name || "—";
  }, [order?.requester, order?.requesterEmail, order?.requesterId, order?.clientId, user?.id, user?.email, user?.name]);
  const orderedFor = order?.orderedFor || "Ordered by self";
  const requesterRole = order?.requesterRole
    || user?.role
    || "—";

  // ── Order not found ───────────────────────────────────────────────────────────
  if (!order) {
    return (
      <div className="bg-background text-foreground min-h-screen flex items-center justify-center" style={{ fontFamily: "'Inter','Segoe UI',sans-serif" }}>
        <div style={{ textAlign: "center", padding: 40 }}>
          <div style={{ fontSize: 52, marginBottom: 16 }}>📋</div>
          <h2 className="text-foreground text-xl font-bold mb-2">Order Not Found</h2>
          <p className="text-muted-foreground text-sm mb-6">
            {orderId ? `Order "${orderId}" doesn't exist or hasn't been placed yet.` : "No order ID provided."}
          </p>
          <button
            onClick={() => navigate(location.pathname.startsWith("/portal/") ? "/portal/orders" : "/orders")}
            style={{ padding: "10px 28px", border: "none", borderRadius: 8, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 14, fontFamily: "inherit" }}
          >
            Back to Orders
          </button>
        </div>
      </div>
    );
  }

  const slaTiers = getClientSLA();
  const standardSla = slaTiers.find(t => t.name === "Standard") ?? slaTiers[0];
  const slaTargetHours = standardSla?.orderProcessingTime ?? 24;
  const orderSla = computeSLAStatus(
    `${order.orderDate} ${order.orderTime || ""}`,
    slaTargetHours,
    masterStatus === "Delivered" || masterStatus === "Cancelled",
  );

  return (
    <div className="bg-background text-foreground min-h-screen" style={{ fontFamily: "'Inter','Segoe UI',sans-serif", minHeight: "100vh" }}>
      {/* No maxWidth cap here — on wide monitors a fixed cap left visible
          empty gutters on both sides of the page. The content now stretches
          to fill whatever width AppLayout's <main> actually gives it. */}
      <div style={{ width: "100%", margin: "0 auto", padding: "28px 24px 48px", boxSizing: "border-box" }}>

        {/* Header */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <button
                onClick={() => navigate(-1)}
                style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: "none", cursor: "pointer", color: "#6b7280", fontSize: 13, fontFamily: "inherit", marginBottom: 12, padding: 0 }}
              >
                ← Back to Orders
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
                <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}><span style={{ color: "#374151" }}>{orderId}</span></h1>
              </div>
              <div style={{ fontSize: 13, color: "#6b7280", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span>Master Order</span><span style={{ color: "#d1d5db" }}>•</span>
                <span>Created on <b style={{ color: "#374151" }}>{order ? `${order.orderDate} ${order.orderTime}` : "—"}</b></span>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", justifyContent: "flex-start", gap: 8, flexShrink: 0 }}>
            {/* Cancel Order is available before PO creation and after all POs are cancelled (and for clients within 1 hour). */}
            {isOrderCancelled ? (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, flexShrink: 0 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 16px", borderRadius: 8, background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>
                    ✕ Order Cancelled
                  </span>
                  {order?.cancelReason && (
                    <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: "8px 14px", maxWidth: 280, textAlign: "right" }}>
                      <div style={{ fontSize: 10, fontWeight: 700, color: "#991b1b", marginBottom: 2, textTransform: "uppercase", letterSpacing: 0.4 }}>Cancellation Reason</div>
                      <div style={{ fontSize: 12.5, color: "#374151", lineHeight: 1.4 }}>{order.cancelReason}</div>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 5, flexShrink: 0 }}>
                  <button
                    onClick={() => setPendingCancelStatus(true)}
                    disabled={!canCancelOrder}
                    title={canCancelOrder ? "Cancel this order" : cancelOrderUnavailableReason}
                    style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "10px 18px", border: canCancelOrder ? "1px solid #ef4444" : "1px solid #d1d5db", borderRadius: 8, background: canCancelOrder ? "#fef2f2" : "#f3f4f6", color: canCancelOrder ? "#b91c1c" : "#6b7280", cursor: canCancelOrder ? "pointer" : "not-allowed", fontWeight: 700, fontSize: 13.5, fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0, transition: "background 0.15s" }}
                    onMouseEnter={e => { if (canCancelOrder) e.currentTarget.style.background = "#fee2e2"; }}
                    onMouseLeave={e => { if (canCancelOrder) e.currentTarget.style.background = "#fef2f2"; }}
                  >
                    <span aria-hidden="true">{canCancelOrder ? "✕" : "🔒"}</span> Cancel Order
                  </button>
                  {!canCancelOrder && (
                    <span style={{ maxWidth: 280, textAlign: "right", color: "#6b7280", fontSize: 11, lineHeight: 1.35 }}>
                      {cancelOrderUnavailableReason}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Assignment Gate Banner */}
        {isAssignmentPending && (
          <div
            role="alert"
            style={{ background: "#fffbeb", border: "1px solid #fcd34d", borderRadius: 10, padding: "12px 16px", marginBottom: 16, color: "#92400e", fontSize: 13, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
          >
            <div>
              <b>Order Assignment Required:</b> Complete and save Assignment for this order before using Order Details or Vendor Order Details.
            </div>
            {canEditOrderAssignment && (
              <button
                type="button"
                onClick={() => setShowEditAssignment(true)}
                style={{ padding: "7px 14px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 12.5, fontFamily: "inherit", whiteSpace: "nowrap" }}
              >
                Assign Order
              </button>
            )}
          </div>
        )}
        {!isClientPortalUser && (() => {
          const pendingReturnItems = subOrders.filter(s => s.itemStatus === "Return Request Raised");
          if (pendingReturnItems.length === 0) return null;
          return (
            <div
              role="alert"
              style={{
                background: "#f5f3ff",
                border: "1px solid #c4b5fd",
                borderRadius: 10,
                padding: "12px 16px",
                marginBottom: 16,
                color: "#4c1d95",
                fontSize: 13,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 3 }}>
                  ↩ Return Request Raised ({pendingReturnItems.length} item{pendingReturnItems.length > 1 ? "s" : ""})
                </div>
                <div style={{ fontSize: 12.5, color: "#5b21b6" }}>
                  {pendingReturnItems.map(item => (
                    <div key={item.id}>
                      <strong>{item.itemName}</strong> ({item.id})
                      {item.returnReason ? ` — Reason: ${item.returnReason}` : ""}
                    </div>
                  ))}
                </div>
              </div>
              {!isOrderInactive && !isProcessingLockedForCurrentUser && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {pendingReturnItems.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleAcceptReturn(item.id)}
                      style={{
                        padding: "7px 14px",
                        border: "1px solid #7c3aed",
                        borderRadius: 7,
                        background: "#7c3aed",
                        color: "#fff",
                        cursor: "pointer",
                        fontWeight: 600,
                        fontSize: 12.5,
                        fontFamily: "inherit",
                        whiteSpace: "nowrap",
                      }}
                    >
                      Accept Return ({item.id})
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
        {isProcessingLockedForCurrentUser && (
          <div
            role="status"
            style={{ background: "#f8fafc", border: "1px solid #cbd5e1", borderRadius: 10, padding: "12px 16px", marginBottom: 16, color: "#334155", fontSize: 13, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
          >
            <div>
              <b>Read-Only Access:</b> {processingLockMessage}
              {canEditOrderAssignment && isAssignedNamePresent && (
                <span> If {currentAssignedName} is unavailable, you can reassign this order to an available user.</span>
              )}
            </div>
            {canEditOrderAssignment && (
              <button
                type="button"
                onClick={() => setShowEditAssignment(true)}
                style={{ padding: "7px 14px", border: "1px solid #2563eb", borderRadius: 7, background: "#eff6ff", color: "#1d4ed8", cursor: "pointer", fontWeight: 600, fontSize: 12.5, fontFamily: "inherit", whiteSpace: "nowrap" }}
              >
                Reassign Order
              </button>
            )}
          </div>
        )}

        {/* Client Portal 1-Hour Cancellation Window Notice */}
        {isClientPortalUser && !isOrderCancelled && (
          (() => {
            const createdMs = getOrderCreatedTimestampMs(order);
            const remainingMins =
              createdMs !== null
                ? Math.max(
                    1,
                    Math.ceil(
                      (createdMs + CLIENT_PHYSICAL_ORDER_CANCEL_WINDOW_MS - clientCancelNowMs) /
                        60000,
                    ),
                  )
                : 60;
            return isWithinClientCancelWindow ? (
              <div
                role="status"
                style={{
                  background: "#fffbeb",
                  border: "1px solid #fcd34d",
                  borderRadius: 10,
                  padding: "11px 16px",
                  marginBottom: 16,
                  color: "#92400e",
                  fontSize: 13,
                }}
              >
                <b>⏳ 1-Hour Cancellation Window Active ({remainingMins}m remaining):</b> You have 1 hour from placing this order to cancel the entire order or cancel any individual item in it.
              </div>
            ) : (
              <div
                role="status"
                style={{
                  background: "#f8fafc",
                  border: "1px solid #cbd5e1",
                  borderRadius: 10,
                  padding: "10px 16px",
                  marginBottom: 16,
                  color: "#475569",
                  fontSize: 12.5,
                }}
              >
                🔒 The 1-hour cancellation window for this order has ended.
              </div>
            );
          })()
        )}

        {/* SLA Status Panel */}
        {awaitingApproval && (
          <div style={{ background: "#fffbeb", border: "1px solid #fcd34d", borderRadius: 10, padding: "12px 16px", marginBottom: 16, color: "#92400e", fontSize: 13 }}>
            <b>Approval required:</b> This order is waiting for its approval workflow to complete. Purchase orders will be created after final approval.
          </div>
        )}
        {approvalStatus === "Rejected" && orderPOs.length === 0 && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "12px 16px", marginBottom: 16, color: "#991b1b", fontSize: 13 }}>
            <b>Approval rejected:</b> This order did not pass its approval workflow. No purchase orders were created.
          </div>
        )}
        {/* Top information cards — matched to the compact reference layout */}
        <style>{`
          .order-details-top-info-grid {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 10px;
            margin-bottom: 16px;
          }
          @media (max-width: 680px) {
            .order-details-top-info-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          }
          @media (max-width: 440px) {
            .order-details-top-info-grid { grid-template-columns: minmax(0, 1fr); }
          }
        `}</style>
        <div className="order-details-top-info-grid">
          <div style={topInfoCard}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13.5, color: "#344054", marginBottom: 10 }}>
              <Building2 size={14} color="#667085" /> Billing Information
            </div>
            <Field label="Client" value={clientInfo?.name || order?.client || "—"} />
            <Field label="Billing Address" value={billingAddress} />
            <div style={{ display: "flex", alignItems: "flex-start", gap: 6, marginTop: 5, color: "#667085", fontSize: 11.5, lineHeight: 1.4, overflowWrap: "anywhere" }}>
              <Mail size={12} style={{ marginTop: 2, flexShrink: 0 }} />
              <span>{clientInfo?.email || "—"}</span>
            </div>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 6, marginTop: 4, color: "#667085", fontSize: 11.5, lineHeight: 1.4, overflowWrap: "anywhere" }}>
              <Phone size={12} style={{ marginTop: 2, flexShrink: 0 }} />
              <span>{clientInfo?.billing_phone || clientInfo?.billingPhone || clientInfo?.phone || clientInfo?.mobile || "—"}</span>
            </div>
          </div>
          <div style={topInfoCard}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13.5, color: "#344054", marginBottom: 10 }}>
              <Truck size={14} color="#667085" /> Shipping Information
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 10 }}>
              <Field label="Attention" value={deliveryInfo.attentionName || "—"} />
              <Field label="Address Label" value={deliveryInfo.label || "—"} />
            </div>
            <Field label="Shipping Address" value={shippingAddress} />
            <Field label="Phone" value={deliveryInfo.phone || "—"} />
            <Field label="Delivery Instructions" value={deliveryInfo.instructions || "No delivery instructions provided"} />
          </div>
          <div style={topInfoCard}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13.5, color: "#344054", marginBottom: 10 }}>
              <UserRound size={14} color="#667085" /> Requester Information
            </div>
            <Field label="Requested By" value={requesterName} />
            <Field label="Ordered For" value={orderedFor} />
            <Field label="Role" value={requesterRole} />
            <Field label="Order Notes" value={order?.orderNotes?.trim() || "—"} />
          </div>
          <OrderDetailsSummaryCard order={order} subOrders={subOrders} />
        </div>

        {/* Stepper + Assignment */}
        <div style={{ display: "grid", gridTemplateColumns: isClientPortalUser ? "1fr" : "1fr 300px", gap: 16, marginBottom: 20 }}>
          <div style={card}>
            <div style={{ display: "flex", gap: 18, alignItems: "flex-start" }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 12, flexShrink: 0 }}>
                <div style={{ width: 42, height: 42, borderRadius: "50%", background: "#eff6ff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>🚚</div>
                <div><div style={{ fontSize: 11, color: "#6b7280", marginBottom: 2 }}>Master Fulfillment Status</div><div style={{ fontSize: 17, fontWeight: 700 }}>{displayedMasterStatus}</div><div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>{subOrders.length} sub-order{subOrders.length !== 1 ? "s" : ""} in this order</div></div>
              </div>
              {isDigitalOnlyOrder ? (
                <div style={{ flex: 1, display: "grid", gridTemplateColumns: `repeat(${getDigitalFulfillmentStatusSequence().length}, minmax(0, 1fr))`, gap: 6 }}>
                  {getDigitalFulfillmentStatusSequence().map((stage, index) => (
                    <div key={stage} style={{ minWidth: 0, textAlign: "center" }}>
                      <div style={{ height: 4, borderRadius: 4, marginBottom: 6, background: index <= digitalMasterStepIndex ? "#2563eb" : "#e5e7eb" }} />
                      <span style={{ display: "block", fontSize: 9.5, lineHeight: 1.25, color: index === digitalMasterStepIndex ? "#1d4ed8" : "#6b7280", fontWeight: index === digitalMasterStepIndex ? 700 : 500 }}>{stage}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <Stepper currentStatus={masterStatus} orderDate={order?.orderDate} />
              )}
            </div>
            {!isClientPortalUser && (
              <div style={{ marginTop: 14, marginBottom: 12, fontSize: 12.5, color: "#6b7280", fontStyle: "italic" }}>
                  Approval and billing are separate from fulfillment. Status updates from the saved sub-order and PO line progress.
              </div>
            )}
            <div style={{ borderTop: "1px solid #e5e7eb", marginTop: isClientPortalUser ? 14 : 0, paddingTop: 12 }}>
              <OrderSlaNotice sla={orderSla} />
            </div>
          </div>
          {!isClientPortalUser && (
            <div style={card}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 13.5 }}>Assignment</span>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {autoAssignmentEnabled && (
                    <span style={{ fontSize: 11.5, color: "#059669", fontWeight: 600 }}>Auto Assignment Active</span>
                  )}
                  {canEditOrderAssignment && (
                    <button onClick={() => setShowEditAssignment(true)} style={{ background: "none", border: "none", color: "#2563eb", cursor: "pointer", fontSize: 13, fontWeight: 600, fontFamily: "inherit" }}>
                      ✎ {isAssignedNamePresent ? "Reassign" : "Edit"}
                    </button>
                  )}
                </div>
              </div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 6 }}>Assigned To</div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                <Avatar initial={assignment.assignedTo.split(" ").map(w => w[0]).join("").slice(0, 2)} color="#2563eb" size={36} />
                <div><div style={{ fontWeight: 700, fontSize: 14 }}>{assignment.assignedTo}</div><div style={{ fontSize: 12, color: "#6b7280" }}>{assignment.role}</div></div>
              </div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 2 }}>Assigned On</div>
              <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 14 }}>{assignment.assignedOn}</div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 4 }}>Notes</div>
              <div style={{ fontSize: 13, color: "#374151", lineHeight: 1.55 }}>{assignment.notes}</div>
            </div>
          )}
        </div>

        {/* Tabs section */}
        {/* overflow left as "visible" (not "hidden") so the per-row Actions
            menu and its "Update Status" flyout are never clipped */}
        <div
          aria-disabled={isAssignmentPending || undefined}
          style={{
            background: "#fff",
            border: "1px solid #e5e7eb",
            borderRadius: 10,
            overflow: "visible",
            marginBottom: 20,
            ...(isAssignmentPending ? { opacity: 0.55, pointerEvents: "none", userSelect: "none" } : {}),
          }}
        >
          {/* Tab bar */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid #f3f4f6", padding: "0 20px" }}>
          <div style={{ display: "flex" }}>
              {TABS.map(tab => {
                let label = tab;
                if (tab === "Sub Orders / Items") label = `Sub Orders / Items (${subOrders.length})`;
                if (tab === "Draft Purchase Orders") {
                  const draftCount = getUniqueDraftPOs(orderPOs).length;
                  label = draftCount > 0 ? `Draft Purchase Orders (${draftCount})` : "Draft Purchase Orders";
                }
                return (
                  <button key={tab} onClick={() => setActiveTab(tab)}
                    style={{ padding: "14px 0", marginRight: 28, border: "none", background: "none", cursor: "pointer", fontSize: 14, fontWeight: activeTab === tab ? 700 : 400, color: activeTab === tab ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))", borderBottom: activeTab === tab ? "2px solid hsl(var(--primary))" : "2px solid transparent", marginBottom: -1, fontFamily: "inherit", whiteSpace: "nowrap" }}>
                    {label}
                  </button>
                );
              })}
            </div>
            {activeTab === "Sub Orders / Items" && (
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <div style={{ position: "relative" }}>
                  <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "#9ca3af", fontSize: 14 }}>🔍</span>
                  <input value={subSearch} onChange={e => setSubSearch(e.target.value)} placeholder="Search items..." style={{ padding: "7px 12px 7px 30px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 13, fontFamily: "inherit", outline: "none", width: 200 }} />
                </div>
              </div>
            )}
          </div>

          {/* Sub Orders / Items tab */}
          {activeTab === "Sub Orders / Items" && (
            <>
              <style>{`
                .order-details-suborders-grid > * {
                  align-self: stretch;
                  box-sizing: border-box;
                  border-right: 1px solid #e5e7eb;
                  padding-right: 6px;
                  min-width: 0;
                }
                .order-details-suborders-header > * {
                  padding-top: 10px;
                  padding-bottom: 10px;
                }
                .order-details-suborders-row > * {
                  padding-top: 16px;
                  padding-bottom: 16px;
                }
                .order-details-suborders-grid > *:last-child {
                  border-right: none;
                }
              `}</style>
              {/* Keep the table fluid so it fits the page without a horizontal
                  scrollbar. Long content wraps inside its own grid track. */}
              <div style={{ width: "100%", overflow: "visible" }}>
                <div className="order-details-suborders-grid order-details-suborders-header" style={{ width: "100%", display: "grid", gridTemplateColumns: subOrdersColTemplate, columnGap: subOrdersColGap, padding: "0 20px", boxSizing: "border-box", background: "#f9fafb", borderBottom: "1px solid #f3f4f6", fontSize: 10.5, fontWeight: 700, color: "#6b7280", letterSpacing: 0.4 }}>
                  {subOrdersColumns.map((h, headerIndex) => (
                    <div
                      key={h}
                      title={h === "TOTAL" ? "Total excluding GST" : undefined}
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        textAlign: headerIndex === subOrdersColumns.length - 1 ? "right" : "left",
                      }}
                    >
                      {h === "TOTAL" ? (
                        <>
                          <span>TOTAL</span>
                          <span style={{ display: "block", fontSize: 8, letterSpacing: 0 }}>EXCL. GST</span>
                        </>
                      ) : h}
                    </div>
                  ))}
                </div>
                {filtered.map((sub, idx) => {
                  const expanded = expandedItems.has(sub.id), returnOk = isReturnAllowed(sub);
                  const subIsDigital = isDigitalDocumentProduct({
                    productType: sub.commercialTerms?.productType,
                    itemName: sub.itemName,
                  });
                  const subPresentation = getDocumentProductPresentation(sub, { quantity: sub.qty });
                  const isSubOrderCancelled = sub.itemStatus === "Cancelled";
                  const allOrderPOs = Object.values(createdPOs) as any[];
                  const digitalCancellationLocked = subIsDigital && (
                    hasDigitalLicenseBeenProvisioned(sub.itemStatus, sub.qty) ||
                    isVendorOrderItemProvisioned(allOrderPOs, sub)
                  );
                  // A cancelled sub-order is fully inactive in this view. Do
                  // not expose stale PO/vendor projections or action handlers.
                    const hasShipmentStarted = allOrderPOs.some((po: any) =>
                      hasPOItemShipmentStarted(po, sub.id, sub),
                    );
                    const cancelledPO = getCancelledPOForSubOrder(allOrderPOs, sub.id, sub);
                    const canonicalPO = getCanonicalPOForSubOrder(allOrderPOs, sub);
                    const poMatchingLine = canonicalPO ? findPOLineForSubOrder(canonicalPO, sub.id, sub) : undefined;
                    const displayReferenceNumber = String(
                      sub.referenceNumber ||
                      poMatchingLine?.referenceNumber ||
                      (!poMatchingLine && canonicalPO?.items?.length === 1 ? canonicalPO.referenceNumber : "") ||
                      "",
                    ).trim();
                    const displaySerialNumber = String(
                      sub.serialNumber ||
                      poMatchingLine?.serialNumber ||
                      (!poMatchingLine && canonicalPO?.items?.length === 1 ? canonicalPO.serialNumber : "") ||
                      "",
                    ).trim();
                    const itemCancelled = isSubOrderCancelled;
                    const unitPriceExclGst = Math.max(0, Number(sub.unitPriceExclGst) || 0);
                    const discountPct = Math.max(0, Math.min(99.99, Number(sub.cartDiscountPct) || 0));
                    const originalUnitPriceExclGst = Math.max(
                      0,
                      Number(sub.originalUnitPriceExclGst) ||
                        (discountPct > 0 ? unitPriceExclGst / (1 - discountPct / 100) : unitPriceExclGst),
                    );
                    const lineQuantity = Math.max(0, Number(sub.qty) || 0);
                    const lineTotal = unitPriceExclGst * lineQuantity;
                    const hasDiscount = discountPct > 0 && originalUnitPriceExclGst > unitPriceExclGst;
                    const subPOs = canonicalPO ? [canonicalPO] : [];
                    const hasPO = subPOs.length > 0;
                    const displayPO = cancelledPO || subPOs[0] || null;
                    const previousVendorName = String(
                      cancelledPO?.vendorName || subPOs[0]?.vendorName || sub.selectedVendorName || "",
                    ).trim();
                    const hasConfirmedPO = subPOs.some(isConfirmedPO);
                    const cancelledPONeedsResolution = Boolean(cancelledPO) && !hasPO && !itemCancelled;
                  const selVendorId = selectedVendors[sub.id];
                  const selMeta = selectedVendorMeta[sub.id] || null;
                  const selVendor = selMeta ? { id: selMeta.vendorId, name: selMeta.vendorName, color: "#2563eb", location: selMeta.location } : null;
                  const subAllocs = vendorAllocations?.[sub.id];
                  const isMultiVendor = subAllocs && subAllocs.length > 1;
                  const unitPriceContent = hasDiscount ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ color: "#15803d", fontWeight: 700 }}>
                        {formatCurrency(unitPriceExclGst)} <span style={{ fontSize: 10.5 }}>({Number(discountPct.toFixed(2))}% off)</span>
                      </span>
                      <del style={{ color: "#9ca3af", fontSize: 11.5 }}>{formatCurrency(originalUnitPriceExclGst)}</del>
                    </div>
                  ) : formatCurrency(unitPriceExclGst);
                  const digitalDeliveryMode = sub.deliveryMode || sub.commercialTerms?.deliveryMode || "Email";
                  const digitalDeliveryEmail = String(sub.deliveryEmail || "").trim();
                  const digitalDeliveryTiming = subPresentation.provisioningTime.split(" · ")[0] || "Instant";
                  return (
                    <div className="order-details-suborders-grid order-details-suborders-row" key={sub.id} style={{ width: "100%", display: "grid", gridTemplateColumns: subOrdersColTemplate, columnGap: subOrdersColGap, padding: "0 20px", boxSizing: "border-box", alignItems: "stretch", borderBottom: idx < filtered.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
                      <div style={{ color: "#6b7280", fontSize: 12.5, paddingTop: 3, minWidth: 0 }}>{sub.num}</div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "#374151", overflowWrap: "break-word" }}>{sub.id}</div>
                        {!isClientPortalUser && !itemCancelled && hasConfirmedPO && <div style={{ marginTop: 4 }}><span style={{ fontSize: 10, background: "#dbeafe", color: "#1d4ed8", padding: "2px 6px", borderRadius: 8, fontWeight: 600, whiteSpace: "nowrap" }}>PO Created</span></div>}
                        {!isClientPortalUser && itemCancelled && <div style={{ marginTop: 4 }}><span style={{ fontSize: 10, background: "#fee2e2", color: "#991b1b", padding: "2px 6px", borderRadius: 8, fontWeight: 600, whiteSpace: "nowrap" }}>PO Cancelled</span></div>}
                        {!isClientPortalUser && !itemCancelled && selectedVendors[sub.id] && !hasPO && <div style={{ marginTop: 4 }}><span style={{ fontSize: 10, background: "#f0fdf4", color: "#166534", padding: "2px 6px", borderRadius: 8, fontWeight: 600, whiteSpace: "nowrap" }}>Vendor Selected</span></div>}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                          <div style={{ width: 42, height: 42, background: "#f3f4f6", borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0, overflow: "hidden" }}>
                            {sub.image ? (
                              <img src={sub.image} alt={sub.itemName} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                            ) : "📦"}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 13, whiteSpace: "normal", overflowWrap: "break-word", wordBreak: "break-word" }}>{sub.itemName}</div>
                            {sub.description && <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3, whiteSpace: "normal", overflowWrap: "break-word" }}>{sub.description}</div>}
                            {sub.category && <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3 }}>Category: {sub.category}</div>}
                            {sub.productCode && <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>Product code: {sub.productCode}</div>}
                            {Array.isArray(sub.specs) && sub.specs.filter(Boolean).map((spec: string) => (
                              <div key={spec} style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>• {spec}</div>
                            ))}
                            <ProductConfigurationSummary
                              configuration={sub.configuration}
                              priceAdjustment={sub.configurationPriceAdjustment}
                            />
                            {!subIsDigital && displayReferenceNumber && <div style={{ fontSize: 11.5, color: "#6b7280", marginTop: 3, whiteSpace: "normal", overflowWrap: "break-word", wordBreak: "break-word" }}>Reference No: {displayReferenceNumber}</div>}
                            {!subIsDigital && displaySerialNumber && <div style={{ fontSize: 11.5, color: "#6b7280", marginTop: 3, whiteSpace: "normal", overflowWrap: "break-word", wordBreak: "break-word" }}>Serial No: {displaySerialNumber}</div>}
                          </div>
                        </div>
                      </div>
                      {!isClientPortalUser && (
                        <div style={{ minWidth: 0 }}>
                          {isDigitalOrder ? (
                            itemCancelled ? (
                              <div>
                                {previousVendorName && <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", overflowWrap: "break-word" }}>{previousVendorName}</div>}
                                {displayPO?.poNumber ? (
                                  canViewVendorOrders ? (
                                    <button onClick={() => navigate(`/vendor-orders/${displayPO.poNumber}`)} style={{ color: "#b91c1c", background: "none", border: "none", cursor: "pointer", fontSize: 11, padding: 0, fontFamily: "inherit", textAlign: "left", overflowWrap: "break-word" }}>
                                      {formatVendorOrderNumber(displayPO.poNumber)} ↗
                                    </button>
                                  ) : (
                                    <span style={{ color: "#b91c1c", fontSize: 11 }}>{formatVendorOrderNumber(displayPO.poNumber)}</span>
                                  )
                                ) : <span style={{ fontSize: 12, color: "#9ca3af" }}>—</span>}
                                {cancelledPO && <div style={{ fontSize: 10, color: "#991b1b", marginTop: 3 }}>{String(cancelledPO.status || "").toLowerCase() === "cancelled" ? "PO Cancelled" : "PO Item Cancelled"}</div>}
                                <div style={{ marginTop: 6, fontSize: 10.5, color: "#991b1b" }}>This item is inactive and cannot be changed.</div>
                              </div>
                            ) : cancelledPONeedsResolution ? (
                              <div>
                                {previousVendorName && <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", overflowWrap: "break-word" }}>{previousVendorName}</div>}
                                {canViewVendorOrders ? (
                                  <button onClick={() => navigate(`/vendor-orders/${cancelledPO.poNumber}`)} style={{ color: "#b91c1c", background: "none", border: "none", cursor: "pointer", fontSize: 11, padding: 0, fontFamily: "inherit", textAlign: "left", overflowWrap: "break-word" }}>
                                    {formatVendorOrderNumber(cancelledPO.poNumber)} · {String(cancelledPO.status || "").toLowerCase() === "cancelled" ? "Cancelled" : "Item Cancelled"} ↗
                                  </button>
                                ) : (
                                  <span style={{ color: "#b91c1c", fontSize: 11 }}>
                                    {formatVendorOrderNumber(cancelledPO.poNumber)} · {String(cancelledPO.status || "").toLowerCase() === "cancelled" ? "Cancelled" : "Item Cancelled"}
                                  </span>
                                )}
                                <div style={{ marginTop: 6, fontSize: 10.5, color: "#6b7280" }}>Select a different vendor or cancel this item from Order Details.</div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
                                  {!isProcessingLockedForCurrentUser && (
                                    <>
                                      <button onClick={() => setVendorTarget({ ...sub, previousVendorId: cancelledPO.vendorId })} style={{ padding: "4px 7px", border: "1px solid #bfdbfe", borderRadius: 5, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}>Select Vendor</button>
                                      <button onClick={() => setCancelTarget(sub.id)} style={{ padding: "4px 7px", border: "1px solid #fca5a5", borderRadius: 5, background: "#fff", color: "#dc2626", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}>Cancel Item</button>
                                    </>
                                  )}
                                </div>
                              </div>
                            ) : hasPO ? (
                              <div>
                                {subPOs.map((po: any) => (
                                  <div key={po.poNumber} style={{ marginBottom: 5, minWidth: 0 }}>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: "#111827", overflowWrap: "break-word" }}>{po.vendorName || "Vendor"}</div>
                                    {canViewVendorOrders ? (
                                      <button onClick={() => navigate(`/vendor-orders/${po.poNumber}`)} style={{ color: "#2563eb", background: "none", border: "none", cursor: "pointer", fontSize: 10.5, padding: 0, fontFamily: "inherit", textAlign: "left", overflowWrap: "break-word" }}>
                                        {formatVendorOrderNumber(po.poNumber)} ↗
                                      </button>
                                    ) : (
                                      <span style={{ color: "#374151", fontSize: 10.5 }}>{formatVendorOrderNumber(po.poNumber)}</span>
                                    )}
                                    <div style={{ fontSize: 10, color: "#9ca3af" }}>{isConfirmedPO(po) ? "PO Issued" : "PO Pending"}</div>
                                  </div>
                                ))}
                                {!hasConfirmedPO && !isProcessingLockedForCurrentUser && <button onClick={() => setVendorTarget(sub)} style={{ marginTop: 2, padding: "4px 8px", border: "1px solid #bfdbfe", borderRadius: 5, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}>Change Vendor</button>}
                              </div>
                            ) : sub.selectedVendorName ? (
                              <div>
                                <div style={{ fontSize: 12, fontWeight: 600, color: "#111827", overflowWrap: "break-word" }}>{sub.selectedVendorName}</div>
                                <div style={{ fontSize: 10, color: "#9ca3af" }}>Selected at order</div>
                                {!hasConfirmedPO && !isProcessingLockedForCurrentUser && <button onClick={() => setVendorTarget(sub)} style={{ marginTop: 5, padding: "4px 8px", border: "1px solid #bfdbfe", borderRadius: 5, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}>Change Vendor</button>}
                              </div>
                            ) : !isProcessingLockedForCurrentUser ? (
                              <button onClick={() => setVendorTarget(sub)} style={{ padding: "5px 9px", border: "1px solid #d1d5db", borderRadius: 6, background: "#fff", color: "#374151", cursor: "pointer", fontSize: 11.5, fontWeight: 600, fontFamily: "inherit" }}>Select Vendor</button>
                            ) : (
                              <span style={{ fontSize: 12, color: "#9ca3af" }}>—</span>
                            )
                          ) : itemCancelled ? (
                            <div>
                              {displayPO?.poNumber ? (
                                canViewVendorOrders ? (
                                  <button onClick={() => navigate(`/vendor-orders/${displayPO.poNumber}`)} style={{ color: "#b91c1c", background: "none", border: "none", cursor: "pointer", fontSize: 11.5, padding: 0, fontFamily: "inherit", textAlign: "left", overflowWrap: "break-word" }}>
                                    {formatVendorOrderNumber(displayPO.poNumber)} ↗
                                  </button>
                                ) : (
                                  <span style={{ color: "#b91c1c", fontSize: 11.5 }}>{formatVendorOrderNumber(displayPO.poNumber)}</span>
                                )
                              ) : <span style={{ fontSize: 12, color: "#9ca3af" }}>—</span>}
                              {cancelledPO && <div style={{ fontSize: 10, color: "#991b1b", marginTop: 3 }}>{String(cancelledPO.status || "").toLowerCase() === "cancelled" ? "PO Cancelled" : "PO Item Cancelled"}</div>}
                              <div style={{ marginTop: 6, fontSize: 10.5, color: "#991b1b" }}>This item is inactive and cannot be changed.</div>
                            </div>
                          ) : cancelledPONeedsResolution ? (
                            <div>
                              {canViewVendorOrders ? (
                                <button onClick={() => navigate(`/vendor-orders/${cancelledPO.poNumber}`)} style={{ color: "#b91c1c", background: "none", border: "none", cursor: "pointer", fontSize: 11.5, padding: 0, fontFamily: "inherit", textAlign: "left", overflowWrap: "break-word" }}>
                                  {formatVendorOrderNumber(cancelledPO.poNumber)} · {String(cancelledPO.status || "").toLowerCase() === "cancelled" ? "Cancelled" : "Item Cancelled"} ↗
                                </button>
                              ) : (
                                <span style={{ color: "#b91c1c", fontSize: 11.5 }}>
                                  {formatVendorOrderNumber(cancelledPO.poNumber)} · {String(cancelledPO.status || "").toLowerCase() === "cancelled" ? "Cancelled" : "Item Cancelled"}
                                </span>
                              )}
                              <div style={{ marginTop: 6, fontSize: 10.5, color: "#6b7280" }}>Select a different vendor or cancel this item from Order Details.</div>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
                                {!isProcessingLockedForCurrentUser && (
                                  <>
                                    <button onClick={() => setVendorTarget({ ...sub, previousVendorId: cancelledPO.vendorId })} style={{ padding: "4px 7px", border: "1px solid #bfdbfe", borderRadius: 5, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}>Select Vendor</button>
                                    <button onClick={() => setCancelTarget(sub.id)} style={{ padding: "4px 7px", border: "1px solid #fca5a5", borderRadius: 5, background: "#fff", color: "#dc2626", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}>Cancel Item</button>
                                  </>
                                )}
                              </div>
                            </div>
                          ) : hasPO ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                              {subPOs.map((po: any) => (
                                canViewVendorOrders ? (
                                  <button key={po.poNumber} onClick={() => navigate(`/vendor-orders/${po.poNumber}`)} style={{ color: "#2563eb", background: "none", border: "none", cursor: "pointer", fontSize: 12, padding: 0, fontFamily: "inherit", textAlign: "left", overflowWrap: "break-word" }}>
                                    {formatVendorOrderNumber(po.poNumber)} ↗
                                  </button>
                                ) : (
                                  <span key={po.poNumber} style={{ color: "#374151", fontSize: 12 }}>{formatVendorOrderNumber(po.poNumber)}</span>
                                )
                              ))}
                            </div>
                          ) : <span style={{ fontSize: 12, color: "#d1d5db" }}>—</span>}
                        </div>
                      )}
                      {isDigitalOrder && (
                        <>
                          <div style={{ minWidth: 0 }}>
                            <span style={{ display: "inline-block", padding: "3px 7px", borderRadius: 6, background: subPresentation.type.toLowerCase().includes("cloud") ? "#eff6ff" : "#f3e8ff", color: subPresentation.type.toLowerCase().includes("cloud") ? "#1d4ed8" : "#6b21a8", fontSize: 10.5, fontWeight: 600, lineHeight: 1.3, overflowWrap: "anywhere" }}>{subPresentation.type}</span>
                          </div>
                          <div style={{ fontSize: 12.5, fontWeight: 500, minWidth: 0 }}>{sub.qty}</div>
                          <div style={{ fontSize: 12.5, minWidth: 0, overflowWrap: "break-word" }}>{unitPriceContent}</div>
                        </>
                      )}
                       {!isDigitalOrder && (
                         <>
                           <div style={{ fontSize: 12.5, fontWeight: 500, minWidth: 0 }}>
                             {isMixedOrder && subIsDigital ? "—" : sub.qty}
                           </div>
                           <div style={{ fontSize: 12.5, minWidth: 0, overflowWrap: "break-word" }}>
                             {isMixedOrder && subIsDigital
                               ? "—"
                               : hasDiscount ? (
                                 <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                                   <span style={{ color: "#15803d", fontWeight: 700 }}>
                                     {formatCurrency(unitPriceExclGst)} <span style={{ fontSize: 10.5 }}>({Number(discountPct.toFixed(2))}% off)</span>
                                   </span>
                                   <del style={{ color: "#9ca3af", fontSize: 11.5 }}>{formatCurrency(originalUnitPriceExclGst)}</del>
                                 </div>
                               ) : formatCurrency(unitPriceExclGst)}
                           </div>
                         </>
                       )}
                       {isMixedOrder && (
                         <div style={{ fontSize: 12.5, minWidth: 0, overflowWrap: "break-word" }}>
                           {subIsDigital ? subPresentation.provisioningTime : "—"}
                         </div>
                       )}
                      <div style={{ fontSize: 12.5, fontWeight: 600, minWidth: 0, overflowWrap: "break-word" }}>
                        {hasDiscount ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <span style={{ color: "#15803d", fontWeight: 700 }}>
                              {formatCurrency(lineTotal)}{" "}
                              <span style={{ fontSize: 10.5 }}>({Number(discountPct.toFixed(2))}% off)</span>
                            </span>
                            <del style={{ color: "#9ca3af", fontSize: 11.5, fontWeight: 400 }}>
                              {formatCurrency(originalUnitPriceExclGst * lineQuantity)}
                            </del>
                          </div>
                        ) : (
                          formatCurrency(lineTotal)
                        )}
                      </div>
                      {isDigitalOrder && (
                        <div style={{ display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0, fontSize: 11.5, lineHeight: 1.4, overflowWrap: "break-word" }}>
                          <Mail size={13} color="#2563eb" style={{ flexShrink: 0, marginTop: 1 }} />
                          <span>
                            {digitalDeliveryMode}
                            {digitalDeliveryMode === "Email" && digitalDeliveryEmail && (
                              <><br /><span style={{ color: "#374151", overflowWrap: "anywhere" }}>{digitalDeliveryEmail}</span></>
                            )}
                            {digitalDeliveryMode !== "Activated" && <><br /><span style={{ color: "#6b7280" }}>({digitalDeliveryTiming})</span></>}
                          </span>
                        </div>
                      )}
                      <div style={{ minWidth: 0, overflow: "hidden" }}>
                        {!isClientPortalUser && isDigitalOrder && sub.itemStatus === "Provisioned" && !isOrderInactive && !itemCancelled && !isSubOrderLockedUntilPOConfirmed(sub) ? (
                          <button
                            type="button"
                            title="Update digital delivery details"
                            aria-label={`Edit delivery details for ${sub.itemName}`}
                            onClick={() => {
                              const poLine = canonicalPO ? findPOLineForSubOrder(canonicalPO, sub.id, sub) : undefined;
                              const vp = poLine?.provisioningDetails || (sub as any).provisioningDetails;
                              const vendorDoc = vp?.documentName
                                ? canonicalPO?.documents?.find((d: any) => d.name === vp.documentName)
                                : undefined;
                              setProvisionedDeliveryTarget({
                                subId: sub.id,
                                itemName: sub.itemName,
                                deliveryMode: sub.deliveryMode || sub.commercialTerms?.deliveryMode || "Email",
                                deliveryEmail: sub.deliveryEmail || "",
                                advanceStatus: false,
                                vendorMethod: vp?.method,
                                vendorHowActivated: vp?.howActivated,
                                vendorActivatedAt: vp?.activatedAt,
                                vendorNotes: vp?.notes,
                                vendorDocument: vendorDoc,
                                vendorSecureDeliveryUrl: vp?.secureDeliveryUrl,
                              });
                            }}
                            style={{ display: "inline-flex", padding: 0, border: 0, background: "transparent", cursor: "pointer" }}
                          >
                            <StatusPill status={sub.itemStatus} compact />
                          </button>
                        ) : isClientPortalUser && sub.itemStatus === "Return Request Raised" ? (
                          <>
                            <StatusPill status="Delivered" compact />
                            <div style={{ fontSize: 11, fontWeight: 600, color: "#6d28d9", marginTop: 4 }}>
                              Return Request Raised
                            </div>
                          </>
                        ) : (
                          <StatusPill status={sub.itemStatus === "Return Approved" ? "Return Request Accepted" : sub.itemStatus} compact />
                        )}
                        <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 4 }}>Updated on {sub.updatedOn}</div>
                        {subIsDigital && (() => {
                          const poLine = canonicalPO ? findPOLineForSubOrder(canonicalPO, sub.id, sub) : undefined;
                          const vp = (sub as any).provisioningDetails || poLine?.provisioningDetails;
                          if (!vp) return null;
                          const matchedVendorDoc = vp.documentName
                            ? canonicalPO?.documents?.find((d: any) => d.name === vp.documentName)
                            : undefined;
                          return (
                            <div style={{ marginTop: 5 }}>
                              <button
                                type="button"
                                onClick={() =>
                                  setViewingProvisionDetails({
                                    subId: sub.id,
                                    qty: sub.qty || 1,
                                    itemName: sub.itemName,
                                    details: {
                                      ...vp,
                                      documentDataUrl: matchedVendorDoc?.dataUrl,
                                    },
                                  })
                                }
                                style={{
                                  padding: "2px 8px",
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: "#2563eb",
                                  background: "#eff6ff",
                                  border: "1px solid #bfdbfe",
                                  borderRadius: 5,
                                  cursor: "pointer",
                                  fontFamily: "inherit",
                                }}
                              >
                                Provisioned Details
                              </button>
                            </div>
                          );
                        })()}
                        {(sub as any).cancelReason && (
                          <div style={{ fontSize: 10.5, color: "#991b1b", marginTop: 3, fontStyle: "italic", lineHeight: 1.4 }}>Reason: {(sub as any).cancelReason}</div>
                        )}
                        {sub.returnReason && (
                          <div style={{ marginTop: 7, padding: "7px 8px", borderRadius: 6, background: "#faf5ff", border: "1px solid #e9d5ff", fontSize: 10.5, color: "#5b21b6", lineHeight: 1.45 }}>
                            <div><b>Return reason:</b> {sub.returnReason}</div>
                            {sub.returnDetails && <div><b>Details:</b> {sub.returnDetails}</div>}
                          </div>
                        )}
                        {sub.pickupPersonName && (
                          <div style={{ marginTop: 7, padding: "7px 8px", borderRadius: 6, background: "#eff6ff", border: "1px solid #bfdbfe", fontSize: 10.5, color: "#1e40af", lineHeight: 1.45 }}>
                            <div><b>Pickup person:</b> {sub.pickupPersonName} · {sub.pickupContactNumber}</div>
                            <div><b>Scheduled:</b> {sub.pickupDate} · {sub.pickupTimeWindow}</div>
                            {sub.pickupDoneDate && <div><b>Completed:</b> {sub.pickupDoneDate} · {sub.pickupDoneTime}</div>}
                          </div>
                        )}
                      </div>
                      {!isDigitalOrder && (
                        <div style={{ fontSize: 11.5, color: "#374151", lineHeight: 1.6, minWidth: 0, overflowWrap: "break-word" }}>
                          {subIsDigital ? (
                            <span style={{ color: "#d1d5db" }}>—</span>
                          ) : sub.tracking ? (
                            <>
                              {(sub.tracking.trackingNumber || sub.tracking.number) && (
                                <div style={{ fontWeight: 600, fontSize: 12, color: "#111827" }}>
                                  #{sub.tracking.trackingNumber || sub.tracking.number}
                                </div>
                              )}
                              {sub.tracking.carrier && (
                                <div style={{ color: "#374151", fontWeight: 500 }}>
                                  Courier: {sub.tracking.carrier}
                                  {sub.tracking.courierMode ? ` (${sub.tracking.courierMode})` : ""}
                                </div>
                              )}
                              {!sub.tracking.carrier && sub.tracking.courierMode && (
                                <div style={{ color: "#6b7280" }}>Mode: {sub.tracking.courierMode}</div>
                              )}
                              {sub.tracking.service ? (
                                <div style={{ color: "#6b7280" }}>Service: {sub.tracking.service}</div>
                              ) : sub.tracking.note && !/status changed from/i.test(String(sub.tracking.note)) ? (
                                <div style={{ color: "#6b7280" }}>{sub.tracking.note}</div>
                              ) : null}
                              {(() => {
                                const { href, label } = resolveTrackingLink(sub.tracking);
                                return href ? (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ color: "#2563eb", textDecoration: "underline", fontSize: 11.5, wordBreak: "break-all" }}
                                  >
                                    {href}
                                  </a>
                                ) : label && label !== "Track Package" ? (
                                  <span style={{ color: "#6b7280", fontSize: 11.5 }}>{label}</span>
                                ) : null;
                              })()}
                            </>
                          ) : <span style={{ color: "#d1d5db" }}>-</span>}
                        </div>
                      )}
                      {!isClientPortalUser && !isDigitalOrder && (
                        <div style={{ minWidth: 0 }}>
                          {itemCancelled || cancelledPONeedsResolution ? (
                            <div>
                              {previousVendorName ? (
                                <div style={{ display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0 }}>
                                  <div style={{ width: 20, height: 20, borderRadius: "50%", background: "#9ca3af", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                                    {previousVendorName[0].toUpperCase()}
                                  </div>
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", overflowWrap: "break-word" }}>
                                      {previousVendorName}
                                    </div>
                                    <div style={{ fontSize: 10, color: "#9ca3af" }}>Previous vendor</div>
                                  </div>
                                </div>
                              ) : (
                                <span style={{ fontSize: 12, color: "#9ca3af" }}>—</span>
                              )}
                              {cancelledPONeedsResolution && !itemCancelled && !isProcessingLockedForCurrentUser && (
                                <button
                                  type="button"
                                  onClick={() => setVendorTarget({ ...sub, previousVendorId: cancelledPO.vendorId })}
                                  style={{ marginTop: 6, padding: "5px 9px", border: "1px solid #bfdbfe", borderRadius: 6, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 11, fontWeight: 600, fontFamily: "inherit" }}
                                >
                                  Select Vendor
                                </button>
                              )}
                            </div>
                          ) : hasPO ? (
                            // Show every vendor covered by this PO. Draft POs
                            // can still be redirected before procurement
                            // confirmation; confirmed POs remain locked.
                            <div>
                              {subPOs.map((po: any, pi: number) => (
                                <div key={po.poNumber} style={{ display: "flex", alignItems: "flex-start", gap: 6, marginBottom: 3, minWidth: 0 }}>
                                  <div style={{ width: 20, height: 20, borderRadius: "50%", background: pi === 0 ? "#2563eb" : "#16a34a", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                                    {(po.vendorName?.[0] || "V").toUpperCase()}
                                  </div>
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: "#111827", overflowWrap: "break-word" }}>{po.vendorName}</div>
                                    <div style={{ fontSize: 10, color: "#9ca3af" }}>{isConfirmedPO(po) ? "PO Issued" : "PO Pending"}</div>
                                  </div>
                                </div>
                              ))}
                              {!hasConfirmedPO && !isProcessingLockedForCurrentUser && (
                                <button
                                  onClick={() => setVendorTarget(sub)}
                                  style={{ marginTop: 4, padding: "4px 8px", border: "1px solid #bfdbfe", borderRadius: 5, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}
                                >
                                  Change Vendor
                                </button>
                              )}
                            </div>
                           ) : sub.selectedVendorName ? (
                            // Vendor was locked at cart add-to-cart time — display only
                            <div>
                              <div style={{ display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0 }}>
                                <div style={{ width: 20, height: 20, borderRadius: "50%", background: "#2563eb", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, flexShrink: 0 }}>
                                  {(sub.selectedVendorName[0] || "V").toUpperCase()}
                                </div>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontSize: 12, fontWeight: 600, color: "#111827", overflowWrap: "break-word" }}>{sub.selectedVendorName}</div>
                                  <div style={{ fontSize: 10, color: "#9ca3af" }}>Selected at order</div>
                                </div>
                              </div>
                              {!hasConfirmedPO && !isProcessingLockedForCurrentUser && (
                                <button
                                  onClick={() => setVendorTarget(sub)}
                                  style={{ marginTop: 6, padding: "4px 8px", border: "1px solid #bfdbfe", borderRadius: 5, background: "#eff6ff", color: "#2563eb", cursor: "pointer", fontSize: 10.5, fontWeight: 600, fontFamily: "inherit" }}
                                >
                                  Change Vendor
                                </button>
                              )}
                            </div>
                          ) : !isProcessingLockedForCurrentUser ? (
                            <button
                              onClick={() => setVendorTarget(sub)}
                              style={{ padding: "5px 9px", border: "1px solid #d1d5db", borderRadius: 6, background: "#fff", color: "#374151", cursor: "pointer", fontSize: 11.5, fontWeight: 600, fontFamily: "inherit" }}
                            >
                              Select Vendor
                            </button>
                          ) : (
                            <span style={{ fontSize: 12, color: "#9ca3af" }}>—</span>
                          )}
                        </div>
                      )}
                       {isOrderInactive || itemCancelled ? (
                        <span style={{ fontSize: 12, color: "#d1d5db", minWidth: 0 }}>—</span>
                       ) : isClientPortalUser ? (
                        <div style={{ minWidth: 0, display: "flex", justifyContent: "flex-end" }}>
                          <ThreeDotMenu
                            sub={sub}
                            hideStatusUpdate
                            onUpdateStatus={s => updateStatus(sub.id, s)}
                            onCancel={() => setCancelTarget(sub.id)}
                            canRaiseReturn={isPhysicalProduct(sub)}
                            cancelEnabled={
                              !isOrderInactive &&
                              !itemCancelled &&
                              isWithinClientCancelWindow &&
                              !hasShipmentStarted &&
                              !digitalCancellationLocked &&
                              !["Partially Shipped", "Shipped", "Partially Delivered", "Delivered", ...RETURN_WORKFLOW_STATUSES].includes(sub.itemStatus)
                            }
                            cancelLockReason={
                              !isWithinClientCancelWindow
                                ? "Cancellation is only available within 1 hour of placing the order."
                                : digitalCancellationLocked
                                  ? "Cancellation unavailable after a license is provisioned."
                                  : hasShipmentStarted || ["Partially Shipped", "Shipped", "Partially Delivered", "Delivered", ...RETURN_WORKFLOW_STATUSES].includes(sub.itemStatus)
                                    ? (subIsDigital ? "Cancellation unavailable after a license is provisioned." : "Cancellation unavailable after shipment.")
                                    : undefined
                            }
                            onRaiseReturn={() => setReturnTarget(sub.id)}
                            returnAllowed={returnOk}
                            statusUpdatesEnabled={false}
                          />
                        </div>
                      ) : (
                        <div style={{ minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, textAlign: "right" }}>
                          {sub.itemStatus === "Shipped" && isPhysicalProduct(sub) && (() => {
                            const proformaGenerated = proformaSubOrderIds.has(sub.id);
                            return (
                              <button
                                type="button"
                                disabled={proformaGenerated}
                                title={proformaGenerated ? "Proforma invoice already generated (available in Documents tab)" : "Generate Proforma Invoice"}
                                onClick={() => {
                                  if (!proformaGenerated) generateProformaForSubOrder(sub.id);
                                }}
                                style={{
                                  maxWidth: "100%",
                                  padding: "6px 8px",
                                  border: proformaGenerated ? "1px solid #d1d5db" : "1px solid #c4b5fd",
                                  borderRadius: 6,
                                  background: proformaGenerated ? "#f3f4f6" : "#faf5ff",
                                  color: proformaGenerated ? "#9ca3af" : "#6d28d9",
                                  cursor: proformaGenerated ? "not-allowed" : "pointer",
                                  opacity: proformaGenerated ? 0.75 : 1,
                                  fontWeight: 700,
                                  fontSize: 11,
                                  fontFamily: "inherit",
                                  whiteSpace: "normal",
                                  overflowWrap: "anywhere",
                                  textAlign: "right",
                                }}
                              >
                                Generate Proforma Invoice
                              </button>
                            );
                          })()}
                          {!isClientPortalUser && sub.itemStatus === "Return Request Raised" && !isOrderInactive && !itemCancelled && (
                            <button
                              type="button"
                              onClick={() => void handleAcceptReturn(sub.id)}
                              style={{
                                maxWidth: "100%",
                                padding: "6px 8px",
                                border: "1px solid #a7f3d0",
                                borderRadius: 6,
                                background: "#ecfdf5",
                                color: "#047857",
                                cursor: "pointer",
                                fontWeight: 700,
                                fontSize: 11,
                                fontFamily: "inherit",
                                whiteSpace: "normal",
                                overflowWrap: "anywhere",
                                textAlign: "right",
                              }}
                            >
                              Accept Return Request
                            </button>
                          )}
                          <ThreeDotMenu
                            sub={sub}
                            onUpdateStatus={s => updateStatus(sub.id, s)}
                            onRequestShipped={() => requestShipped(sub.id)}
                            onRequestDelivered={() => setPendingItemDelivered(sub.id)}
                            onCancel={() => setCancelTarget(sub.id)}
                            onAcceptReturn={() => void handleAcceptReturn(sub.id)}
                            canRaiseReturn={false}
                            cancelEnabled={!isOrderInactive && !itemCancelled && !isProcessingLockedForCurrentUser && !hasShipmentStarted && !digitalCancellationLocked && !["Shipped", "Delivered", ...RETURN_WORKFLOW_STATUSES].includes(sub.itemStatus)}
                            cancelLockReason={isProcessingLockedForCurrentUser ? processingLockMessage : undefined}
                            onRaiseReturn={() => setReturnTarget(sub.id)}
                            returnAllowed={returnOk}
                             onRequestPickupScheduled={() => setPickupScheduledTarget(sub.id)}
                             onRequestPickupDone={() => setPickupDoneTarget(sub.id)}
                            statusUpdatesEnabled={!isOrderInactive && !itemCancelled && !isProcessingLockedForCurrentUser && !isSubOrderLockedUntilPOConfirmed(sub)}
                            statusLockReason={
                              isProcessingLockedForCurrentUser
                                ? processingLockMessage
                                : isSubOrderLockedUntilPOConfirmed(sub)
                                  ? getItemStatusLockReason(sub)
                                  : undefined
                            }
                            shippedLockReason={
                              hasOrderProcurementFlow && !isVendorOrderItemDelivered(orderPOs, sub)
                                ? "Mark this item as Delivered in Vendor Order Details before updating it to Shipped."
                                : undefined
                            }
                            deliveredLockReason={
                              isPhysicalProduct(sub) && !attachedProformaSubOrderIds.has(sub.id)
                                ? "Generate and attach the Proforma Invoice in the Documents tab before marking this item as Delivered."
                                : undefined
                            }
                            provisionedLockReason={
                              subIsDigital && hasOrderProcurementFlow && !isVendorOrderItemProvisioned(orderPOs, sub)
                                ? "Mark this item as Provisioned in Vendor Order Details before updating it to Provisioned."
                                : undefined
                            }
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div style={{ padding: "10px 20px", borderTop: "1px solid #f3f4f6", fontSize: 13, color: "#6b7280" }}>Showing 1 to {filtered.length} of {subOrders.length} sub orders</div>
            </>
          )}

          {/* Draft Purchase Orders tab */}
          {activeTab === "Draft Purchase Orders" && (() => {
            const orderPurchaseOrders = getAllPOs().filter(po => po.orderId === orderId);
            const draftPOs = getUniqueDraftPOs(orderPurchaseOrders);
            const visiblePOs = draftPOs;
            return (
              <div style={{ padding: 20 }}>
                {pdfRetryPoNumber && (
                  <div style={{ marginBottom: 14, padding: "10px 18px", border: "1px solid #fecaca", borderRadius: 8, background: "#fef2f2", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ fontSize: 12, color: "#991b1b" }}>PDF attachment failed for {pdfRetryPoNumber}. Stock and confirmation are already saved.</span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await attachPOPdfToPO(pdfRetryPoNumber);
                          setPdfRetryPoNumber(null);
                          toast.success(`PO PDF attached to ${pdfRetryPoNumber}.`);
                        } catch (err: any) {
                          toast.error(err?.message || "Retry PDF attachment failed.");
                        }
                      }}
                      style={{ padding: "5px 12px", border: "1px solid #fca5a5", borderRadius: 6, background: "#fff", color: "#dc2626", cursor: "pointer", fontWeight: 600, fontSize: 11.5 }}
                    >
                      Retry PDF Attachment
                    </button>
                  </div>
                )}
                {visiblePOs.length === 0 ? (
                  <div style={{ padding: "40px 20px", textAlign: "center", color: "#9ca3af" }}>
                    <div style={{ fontSize: 36, marginBottom: 12 }}>📋</div>
                    <p style={{ fontSize: 14, fontWeight: 600, color: "#374151" }}>No Draft Purchase Orders</p>
                    <p style={{ fontSize: 12, marginTop: 6, maxWidth: 380, margin: "8px auto 0" }}>
                      {awaitingApproval
                        ? "This order is waiting for approval. Draft POs will be created automatically after final approval."
                        : "Draft POs are created automatically when an order is placed with vendor-selected items. Each vendor gets their own Draft PO for review."}
                    </p>
                  </div>
                ) : (
                  <>
                    <p style={{ fontSize: 12, color: "#6b7280", marginBottom: 16 }}>
                      {draftPOs.length > 0
                        ? `${draftPOs.length} Draft PO${draftPOs.length !== 1 ? "s" : ""} pending your confirmation. Confirm to lock the vendor and send; Reject to cancel this PO.`
                      : "Confirmed and historical POs for this order are shown below."}
                    </p>
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      {visiblePOs.map(po => {
                        const isCancelledPO = po.status === "Cancelled";
                        const isDraftPO = po.status === "Draft";
                        const badgeLabel = isDraftPO ? "Pending" : po.status === "Confirmed" ? "Processing" : po.status;
                        return (
                        <div key={po.poNumber} style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden" }}>
                          {/* PO header */}
                          <div style={{ padding: "12px 18px", background: "#f9fafb", borderBottom: "1px solid #f3f4f6", display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 8 }}>
                            <div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span style={{ fontWeight: 700, fontSize: 14 }}>{po.poNumber}</span>
                                <span style={{ fontSize: 10, background: isCancelledPO ? "#fef2f2" : isDraftPO ? "#fef9c3" : "#dcfce7", color: isCancelledPO ? "#991b1b" : isDraftPO ? "#92400e" : "#166534", padding: "2px 8px", borderRadius: 6, fontWeight: 700 }}>{badgeLabel}</span>
                              </div>
                              <div style={{ fontSize: 12, color: "#6b7280", marginTop: 3 }}>
                                <span style={{ fontWeight: 600 }}>Vendor:</span> {po.vendorName}
                              </div>
                              {po.vendorEmail && <div style={{ fontSize: 11, color: "#9ca3af" }}>{po.vendorEmail}</div>}
                              <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>Created: {po.createdOnDisplay}</div>
                            </div>
                            <div style={{ textAlign: "right" }}>
                              <div style={{ fontSize: 18, fontWeight: 800, color: "#111827" }}>
                                ₹{po.grandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                              </div>
                              <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2 }}>
                                {po.items.length} item{po.items.length !== 1 ? "s" : ""}
                              </div>
                            </div>
                          </div>

                          {/* Line items */}
                          <div style={{ padding: "0 18px" }}>
                            {po.items.map((li, i) => (
                              <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", padding: "10px 0", borderBottom: i < po.items.length - 1 ? "1px solid #f3f4f6" : "none" }}>
                                <div style={{ flex: 1, minWidth: 0, paddingRight: 12 }}>
                                  <div style={{ fontWeight: 600, fontSize: 13, color: "#111827" }}>{li.item}</div>
                                  {li.sku && <div style={{ fontSize: 10.5, color: "#9ca3af", marginTop: 1 }}>SKU: {li.sku}</div>}
                                  {li.hsnCode && <div style={{ fontSize: 10.5, color: "#9ca3af" }}>HSN: {li.hsnCode} · GST {li.gstPct ?? 18}%</div>}
                                  <ProductConfigurationSummary
                                    configuration={li.configuration}
                                    priceAdjustment={li.configurationPriceAdjustment}
                                    className="rounded-md bg-violet-50 px-2 py-1"
                                  />
                                  {li.commercialTerms && (
                                    <div style={{ marginTop: 6, display: "grid", gridTemplateColumns: "1fr 1fr", gap: "2px 12px", fontSize: 10.5, color: "#6b7280" }}>
                                      <span>Pricing Model: <strong style={{ color: "#374151" }}>{li.commercialTerms.pricingModel}</strong></span>
                                      <span>MOQ / Min Qty: <strong style={{ color: "#374151" }}>{li.commercialTerms.moqLabel}</strong></span>
                                      <span>Lead Time / SLA: <strong style={{ color: "#374151" }}>{li.commercialTerms.leadTimePrimary}{li.commercialTerms.leadTimeSecondary ? ` · ${li.commercialTerms.leadTimeSecondary}` : ""}</strong></span>
                                      <span>Availability: <strong style={{ color: li.commercialTerms.availabilityStatus === "Out of Stock" ? "#dc2626" : "#059669" }}>{getAvailabilityLabel(li.commercialTerms)}</strong></span>
                                    </div>
                                  )}
                                </div>
                                <div style={{ textAlign: "right", flexShrink: 0 }}>
                                  <div style={{ fontSize: 11.5, color: "#6b7280" }}>{li.qty} × ₹{li.unitPrice.toLocaleString("en-IN")}</div>
                                  <div style={{ fontWeight: 700, fontSize: 13, color: "#111827" }}>₹{li.lineSubtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</div>
                                </div>
                              </div>
                            ))}
                            <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", fontSize: 12, color: "#6b7280", borderTop: "1px solid #f3f4f6" }}>
                              <span>Subtotal</span>
                              <span>₹{po.subtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", fontSize: 12, color: "#6b7280" }}>
                              <span>SGST ({po.sgstPct}%) + CGST ({po.cgstPct}%)</span>
                              <span>₹{(po.sgstAmt + po.cgstAmt).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0 12px", fontWeight: 700, fontSize: 13, borderTop: "1px solid #e5e7eb", marginTop: 4 }}>
                              <span>Grand Total</span>
                              <span>₹{po.grandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</span>
                            </div>
                          </div>

                          {/* Actions */}
                          {!isOrderInactive && !isCancelledPO && !isProcessingLockedForCurrentUser && (
                            <div style={{ padding: "10px 18px 14px", borderTop: "1px solid #f3f4f6", display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center" }}>
                              <button
                                onClick={() => handleRejectDraftPO(po)}
                                style={{ padding: "7px 16px", border: "1px solid #fca5a5", borderRadius: 7, background: "#fff", color: "#dc2626", cursor: "pointer", fontWeight: 600, fontSize: 12, fontFamily: "inherit" }}
                              >
                                Reject
                              </button>
                            </div>
                          )}
                          {pdfRetryPoNumber === po.poNumber && (
                            <div style={{ padding: "10px 18px", borderTop: "1px solid #fecaca", background: "#fef2f2", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                              <span style={{ fontSize: 12, color: "#991b1b" }}>PDF attachment failed for {po.poNumber}. Stock and confirmation are already saved.</span>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await attachPOPdfToPO(po.poNumber);
                                    setPdfRetryPoNumber(null);
                                    toast.success(`PO PDF attached to ${po.poNumber}.`);
                                  } catch (err: any) {
                                    toast.error(err?.message || "Retry PDF attachment failed.");
                                  }
                                }}
                                style={{ padding: "5px 12px", border: "1px solid #fca5a5", borderRadius: 6, background: "#fff", color: "#dc2626", cursor: "pointer", fontWeight: 600, fontSize: 11.5 }}
                              >
                                Retry PDF Attachment
                              </button>
                            </div>
                          )}
                          {isCancelledPO && (
                            <div style={{ padding: "10px 18px 14px", borderTop: "1px solid #f3f4f6", color: "#991b1b", fontSize: 12.5, fontStyle: "italic" }}>
                              This purchase order is cancelled and can no longer be edited or confirmed.
                              {po.cancelReason ? ` Reason: ${po.cancelReason}` : ""}
                              <div style={{ marginTop: 5, color: "#6b7280", fontStyle: "normal" }}>
                                Re-source affected items or cancel them from the Sub Orders / Items tab.
                              </div>
                            </div>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  </>
                )}
                {approvalError && (
                  <div style={{ marginTop: 14, padding: "10px 12px", borderRadius: 7, background: "#fffbeb", border: "1px solid #fcd34d", color: "#92400e", fontSize: 12.5 }}>
                    {approvalError}
                  </div>
                )}
              </div>
            );
          })()}

        </div>

        {/* Documents & Notes — standalone section, visible to both owner and
            client portal. Notes act as a messenger between the two; documents
            are visible to the client but only the owner platform can upload
            or remove them. */}
        <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginTop: 20 }}>
            <DocumentsNotesTab
              orderId={orderId}
              locked={documentsLocked}
              auditNote={documentsAuditNote}
              licenseUploadRequest={licenseUploadRequest}
              onDocumentActivity={(text) => queueDocumentsAuditNote(text, "activity", "Internal Note")}
            />
        </div>
      </div>


      {showEditAssignment && canEditOrderAssignment && <EditAssignmentModal data={assignment} onSave={handleSaveAssignment} onClose={() => setShowEditAssignment(false)} />}
      {trackingTarget && <AddTrackingModal current={subOrders.find(s => s.id === trackingTarget)?.tracking || null} onSave={saveTrackingForSubOrder} onClose={() => setTrackingTarget(null)} />}
      {cancelTarget && <CancelItemModal itemName={subOrders.find(s => s.id === cancelTarget)?.itemName || ""} onConfirm={(reason) => handleCancelItem(cancelTarget, reason)} onClose={() => setCancelTarget(null)} />}
      {vendorTarget && (
        <VendorSelectionModal
          sub={vendorTarget}
          clientId={orderClientId || clientInfo?.id || ""}
          selectedVendorId={vendorTarget.selectedVendorId}
          excludedVendorIds={vendorTarget.previousVendorId ? [vendorTarget.previousVendorId] : []}
          onSelect={handleVendorSelection}
          onClose={() => setVendorTarget(null)}
        />
      )}
      {provisionedDeliveryTarget && (
        <ProvisionedDeliveryModal
          itemName={provisionedDeliveryTarget.itemName}
          initialMode={provisionedDeliveryTarget.deliveryMode}
          initialEmail={provisionedDeliveryTarget.deliveryEmail}
          clientEmails={provisionedClientEmails}
          vendorMethod={provisionedDeliveryTarget.vendorMethod}
          vendorHowActivated={provisionedDeliveryTarget.vendorHowActivated}
          vendorActivatedAt={provisionedDeliveryTarget.vendorActivatedAt}
          vendorNotes={provisionedDeliveryTarget.vendorNotes}
          vendorDocument={provisionedDeliveryTarget.vendorDocument}
          vendorSecureDeliveryUrl={provisionedDeliveryTarget.vendorSecureDeliveryUrl}
          onSave={saveProvisionedDelivery}
          onClose={() => setProvisionedDeliveryTarget(null)}
        />
      )}
      {viewingProvisionDetails && (
        <Overlay onClose={() => setViewingProvisionDetails(null)} closeOnBackdrop={false}>
          <ModalBox title="Provisioning Details" onClose={() => setViewingProvisionDetails(null)} width={520}>
            <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
              <div style={{ fontSize: 13, color: "#4b5563" }}>
                Item: <strong style={{ color: "#111827" }}>{viewingProvisionDetails.itemName}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", paddingBottom: 10, borderBottom: "1px solid #f3f4f6" }}>
                <span style={{ color: "#6b7280", fontWeight: 500 }}>Provisioning Method</span>
                <span style={{ fontWeight: 600, color: "#1d4ed8" }}>
                  {viewingProvisionDetails.details.method === "activated" ? "Activated" : "Key received via mail"}
                </span>
              </div>
              {viewingProvisionDetails.details.method === "activated" ? (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                    <span style={{ color: "#6b7280", fontWeight: 500 }}>How was it activated?</span>
                    <span style={{ fontWeight: 600, color: "#111827", textAlign: "right" }}>
                      {viewingProvisionDetails.details.howActivated || "—"}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                    <span style={{ color: "#6b7280", fontWeight: 500 }}>When was it done?</span>
                    <span style={{ fontWeight: 600, color: "#111827" }}>
                      {viewingProvisionDetails.details.activatedAt || "—"}
                    </span>
                  </div>
                  <div>
                    <div style={{ color: "#6b7280", fontWeight: 500, marginBottom: 4 }}>Activation Details / Notes</div>
                    <div style={{ padding: "10px 12px", borderRadius: 8, background: "#f9fafb", border: "1px solid #e5e7eb", color: "#111827", whiteSpace: "pre-wrap", lineHeight: 1.5 }}>
                      {viewingProvisionDetails.details.notes || "—"}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  {viewingProvisionDetails.details.recipients && viewingProvisionDetails.details.recipients.length > 0 && (
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                      <span style={{ color: "#6b7280", fontWeight: 500 }}>Sent To</span>
                      <span style={{ fontWeight: 600, color: "#111827", textAlign: "right" }}>
                        {viewingProvisionDetails.details.recipients.join(", ")}
                      </span>
                    </div>
                  )}
                  <div>
                    <div style={{ color: "#6b7280", fontWeight: 500, marginBottom: 4 }}>Key / Mail Details</div>
                    <div style={{ padding: "10px 12px", borderRadius: 8, background: "#f9fafb", border: "1px solid #e5e7eb", color: "#111827", whiteSpace: "pre-wrap", lineHeight: 1.5 }}>
                      {viewingProvisionDetails.details.notes || "—"}
                    </div>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                    <span style={{ color: "#6b7280", fontWeight: 500 }}>Uploaded File</span>
                    {(() => {
                      const docName = viewingProvisionDetails.details.documentName;
                      let dataUrl = viewingProvisionDetails.details.documentDataUrl;
                      if (!dataUrl && docName) {
                        try {
                          const orderDocs = JSON.parse(localStorage.getItem(`nido_order_docs_${orderId}`) || "[]");
                          const found = Array.isArray(orderDocs) ? orderDocs.find((d: any) => d.name === docName) : undefined;
                          dataUrl = found?.dataUrl;
                        } catch {
                          // ignore storage errors
                        }
                      }
                      return (
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ fontWeight: 600, color: "#111827" }}>{docName || "—"}</span>
                          {dataUrl && docName && (
                            <button
                              type="button"
                              onClick={() => {
                                const link = document.createElement("a");
                                link.href = dataUrl!;
                                link.download = docName;
                                document.body.appendChild(link);
                                link.click();
                                link.remove();
                                queueDocumentsAuditNote(
                                  `Downloaded provisioning key file "${docName}" for ${viewingProvisionDetails.itemName}.`,
                                  "activity",
                                );
                              }}
                              style={{
                                padding: "4px 10px",
                                borderRadius: 6,
                                border: "1px solid #bfdbfe",
                                background: "#eff6ff",
                                color: "#2563eb",
                                fontSize: 11.5,
                                fontWeight: 600,
                                cursor: "pointer",
                                fontFamily: "inherit",
                              }}
                            >
                              Download
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </>
              )}
              {viewingProvisionDetails.details.secureDeliveryUrl && (
                <div style={{ padding: "10px 12px", borderRadius: 8, background: "#eff6ff", border: "1px solid #bfdbfe" }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "#1e40af", marginBottom: 4 }}>OTP-Protected Download Link</div>
                  <a
                    href={viewingProvisionDetails.details.secureDeliveryUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: 12, color: "#2563eb", wordBreak: "break-all", textDecoration: "underline" }}
                  >
                    {viewingProvisionDetails.details.secureDeliveryUrl}
                  </a>
                </div>
              )}
              {viewingProvisionDetails.details.savedAt && (
                <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 10, borderTop: "1px solid #f3f4f6", fontSize: 12 }}>
                  <span style={{ color: "#6b7280" }}>Saved On</span>
                  <span style={{ color: "#374151", fontWeight: 500 }}>{viewingProvisionDetails.details.savedAt}</span>
                </div>
              )}
            </div>
            <div style={{ padding: "12px 22px", borderTop: "1px solid #f3f4f6", display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, background: "#f9fafb" }}>
              <button
                type="button"
                onClick={() => setViewingProvisionDetails(null)}
                style={{ padding: "7px 18px", borderRadius: 7, border: "1px solid #d1d5db", background: "#fff", color: "#374151", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}
              >
                Close
              </button>
            </div>
          </ModalBox>
        </Overlay>
      )}
      {pendingCancelStatus && <CancelOrderStatusModal onConfirm={handleCancelOrder} onClose={() => setPendingCancelStatus(false)} />}
      {pendingItemDelivered && (
        <DeliveredConfirmationModal
          subject={`item ${subOrders.find(sub => sub.id === pendingItemDelivered)?.itemName || ""}`}
          onConfirm={() => {
            updateStatus(pendingItemDelivered, "Delivered");
            setPendingItemDelivered(null);
          }}
          onClose={() => setPendingItemDelivered(null)}
        />
      )}
      {returnTarget && (
        <RaiseReturnModal
          itemName={subOrders.find(s => s.id === returnTarget)?.itemName || ""}
          onSubmit={(reason, details) => {
            handleRaiseReturn(returnTarget, reason, details);
          }}
          onClose={() => setReturnTarget(null)}
        />
      )}
      {pickupScheduledTarget && (
        <PickupScheduledModal
          itemName={subOrders.find(s => s.id === pickupScheduledTarget)?.itemName || ""}
          onSubmit={details => handlePickupScheduled(pickupScheduledTarget, details)}
          onClose={() => setPickupScheduledTarget(null)}
        />
      )}
      {pickupDoneTarget && (
        <PickupDoneModal
          itemName={subOrders.find(s => s.id === pickupDoneTarget)?.itemName || ""}
          onSubmit={details => handlePickupDone(pickupDoneTarget, details)}
          onClose={() => setPickupDoneTarget(null)}
        />
      )}
      {provisionedUploadPrompt && (
        <div
          role="presentation"
          onClick={() => setProvisionedUploadPrompt(null)}
          style={{ position: "fixed", inset: 0, zIndex: 1300, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="provisioned-upload-title"
            aria-describedby="provisioned-upload-description"
            onClick={event => event.stopPropagation()}
            style={{ width: "100%", maxWidth: 440, background: "#fff", borderRadius: 12, boxShadow: "0 16px 48px rgba(0,0,0,0.24)", overflow: "hidden" }}
          >
            <div style={{ padding: "20px 22px 14px" }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#111827" }} id="provisioned-upload-title">
                Upload the licence / key file
              </div>
              <div id="provisioned-upload-description" style={{ marginTop: 8, fontSize: 13.5, lineHeight: 1.5, color: "#4b5563" }}>
                <strong>{provisionedUploadPrompt.itemName}</strong> is now marked Provisioned. Upload the licence or product-key file so it is saved with this order.
              </div>
            </div>
            <div style={{ padding: "12px 22px 18px", display: "flex", justifyContent: "flex-end", gap: 8, borderTop: "1px solid #f3f4f6", background: "#fafafa" }}>
              <button
                type="button"
                onClick={() => setProvisionedUploadPrompt(null)}
                style={{ padding: "9px 14px", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", color: "#374151", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => {
                  setLicenseUploadRequest({ id: Date.now(), itemName: provisionedUploadPrompt.itemName });
                  setProvisionedUploadPrompt(null);
                }}
                style={{ padding: "9px 14px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}
              >
                Upload licence / key
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
