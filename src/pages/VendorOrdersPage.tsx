import { useState, useEffect, useRef, useMemo } from "react";
import { countWords, enforceMaxWords, MAX_CANCELLATION_REASON_WORDS } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { POLink, OrderLink } from "@/components/shared/IdLinks";
import { getAllPOs, getPODisplayStatus, getPOByNumber, updatePOAndPersist, formatVendorOrderNumber, type StoredPO } from "@/lib/purchaseOrderStore";
import {
  loadPurchaseOrdersPageFromSupabase,
  loadPurchaseOrderStatusCountsFromSupabase,
} from "@/lib/purchaseOrdersApi";
import { derivePOFulfillmentStatus } from "@/lib/orderFulfillmentStatus";
import { getProcurementSLA, hydrateSlaEngineFromSupabase } from "@/lib/slaEngine";
import { computeSLAStatus } from "@/lib/slaUtils";
import SLABadge from "@/components/shared/SLABadge";
import { useOrderStatusConfig } from "@/lib/orderStatusStore";
import { belongsToVendor, hasVendorScope, type VendorScope } from "@/lib/vendorScope";
import { buildVendorOrdersCsv } from "@/lib/orderCsvExport";
import { getVendors } from "@/lib/vendorDataStore";
import type { MyOrder } from "@/contexts/MyOrdersContext";
import OrderExportDialog, { type OrderExportOption } from "@/components/shared/OrderExportDialog";
import { filterOrdersForExport, type OrderExportFilters } from "@/lib/orderExportFilters";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/contexts/PermissionsContext";

type OrderStatus = string;

interface Order {
  id: string;
  orderId: string;
  vendor: string;
  date: string;
  createdAtIso: string;
  dateStr: string;
  status: OrderStatus;
  amount: number;
  amountStr: string;
  client: string;
  clientId: string;
  delivery: string;
  assignedTo: string;
  items: string;
}

const LEGACY_PO_STATUSES: OrderStatus[] = [
  "Pending", "Processing", "Pending Shipping", "Provisioning", "Partially Provisioned", "Provisioned",
  "Validated", "Activated", "Completed", "Partially Shipped", "Shipped", "Partially Delivered", "Delivered", "Closed", "Cancelled",
];
const PAGE_SIZE = 10;

const badgeStyles: Record<string, { bg: string; color: string; border: string }> = {
  Processing: { bg: "#eff6ff", color: "#185fa5", border: "#b5d4f4" },
  "Pending Shipping": { bg: "#fff7ed", color: "#c2410c", border: "#fed7aa" },
  "Partially Shipped": { bg: "#eff6ff", color: "#1d4ed8", border: "#93c5fd" },
  Pending: { bg: "#fafafa", color: "#777", border: "#ddd" },
  Confirmed: { bg: "#eaf3de", color: "#3b6d11", border: "#c0dd97" },
  Shipped: { bg: "#f3f4f6", color: "#555", border: "#d1d5db" },
  "Partially Delivered": { bg: "#f0fdfa", color: "#0f766e", border: "#99f6e4" },
  Delivered: { bg: "#e1f5ee", color: "#0f6e56", border: "#9fe1cb" },
  Provisioning: { bg: "#eff6ff", color: "#1d4ed8", border: "#bfdbfe" },
  "Partially Provisioned": { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
  Provisioned: { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
  Validated: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Activated: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Completed: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Draft: { bg: "#fafafa", color: "#777", border: "#ddd" },
  Closed: { bg: "#fbeaf0", color: "#993556", border: "#f4c0d1" },
  Cancelled: { bg: "#fff1f0", color: "#a32d2d", border: "#f7c1c1" },
};

function Badge({ status }: { status: OrderStatus }) {
  const s = badgeStyles[status] || { bg: "#f3f4f6", color: "#4b5563", border: "#d1d5db" };
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", padding: "3px 11px", borderRadius: 20, fontSize: 12, fontWeight: 500, background: s.bg, color: s.color, border: `1px solid ${s.border}`, lineHeight: 1.25 }}>
      <span>{status}</span>
      {status === "Validated" && (
        <span style={{ fontSize: 10, fontWeight: 400 }}>(Ready to move for clients)</span>
      )}
    </span>
  );
}

// ─── Toast ───────────────────────────────────────────────────────────────────
function useToast() {
  const [msg, setMsg] = useState("");
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (m: string) => {
    setMsg(m); setVisible(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(false), 2800);
  };
  return { msg, visible, show };
}

// ── Map a StoredPO → the Order shape used by this list ───────────────────────
function storedPOToOrder(po: StoredPO): Order {
  const createdDate = new Date(po.createdOn);
  const hasValidDate = !Number.isNaN(createdDate.getTime());
  const fmtINR = (n: number) =>
    "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const assignmentMeta =
    po.metadata && typeof po.metadata === "object" && typeof (po.metadata as { assignment?: unknown }).assignment === "object"
      ? (po.metadata as { assignment?: { assignedTo?: string } }).assignment
      : undefined;
  const assignedTo = String(assignmentMeta?.assignedTo || "").trim() || "Unassigned";
  return {
    id: po.poNumber,
    orderId: po.orderId,
    vendor: po.vendorName,
    date: hasValidDate ? createdDate.toISOString().split("T")[0] : "",
    createdAtIso: hasValidDate ? createdDate.toISOString() : "",
    dateStr: hasValidDate ? createdDate.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : po.createdOnDisplay || "—",
    status: derivePOFulfillmentStatus(po),
    amount: po.grandTotal,
    amountStr: fmtINR(po.grandTotal),
    client: "",
    clientId: "",
    delivery: po.requestedDelivery || "Within 30 days",
    assignedTo,
    items: (po.items?.length ? po.items.map(item => item.item).filter(Boolean) : [po.item]).filter(Boolean).join(", ") || "—",
  };
}

function getSavedMasterOrders(): MyOrder[] {
  try {
    const value = localStorage.getItem("nido_my_orders");
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? parsed as MyOrder[] : [];
  } catch {
    return [];
  }
}

// ─── Bulk Notes Modal ─────────────────────────────────────────────────────────
function BulkNotesModal({ selectedCount, onApply, onClose }: {
  selectedCount: number;
  onApply: (note: string, visibility: string) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState("");
  const [visibility, setVisibility] = useState("Internal Note");
  const visibilityOptions = [
    { label: "Internal Note", icon: "🔒", sub: "Only visible to internal users" },
    { label: "External Note", icon: "🌐", sub: "Visible to the client on the portal" },
  ];
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.35)" }} onClick={onClose} />
      <div style={{
        position: "relative", background: "hsl(var(--card))", borderRadius: 14, padding: "28px 32px",
        width: 560, boxShadow: "0 8px 40px rgba(0,0,0,0.22)", fontFamily: "inherit",
        border: "1px solid hsl(var(--border))",
      }}>
        <h2 style={{ margin: "0 0 6px", fontSize: 18, fontWeight: 700, color: "hsl(var(--foreground))" }}>Bulk Update Notes</h2>
        <p style={{ margin: "0 0 20px", fontSize: 13.5, color: "hsl(var(--muted-foreground))" }}>
          Add a note to <strong style={{ color: "hsl(var(--foreground))" }}>{selectedCount} selected order{selectedCount !== 1 ? "s" : ""}</strong>.
        </p>

        {/* Note composer */}
        <div style={{ border: "1px solid hsl(var(--border))", borderRadius: 10, overflow: "hidden", marginBottom: 24 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 210px" }}>
            {/* Left: textarea */}
            <div style={{ padding: "14px 16px", borderRight: "1px solid hsl(var(--border))" }}>
              <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 8, color: "hsl(var(--foreground))" }}>Add Note</div>
              <textarea
                value={note}
                onChange={e => { if (e.target.value.length <= 500) setNote(e.target.value); }}
                placeholder="Write your note here..."
                rows={4}
                style={{ width: "100%", border: "none", outline: "none", resize: "none", fontSize: 13.5, fontFamily: "inherit", color: "hsl(var(--foreground))", boxSizing: "border-box", background: "transparent", lineHeight: 1.5 }}
              />
              <div style={{ fontSize: 12, color: "hsl(var(--muted-foreground))", marginTop: 4 }}>{note.length} / 500</div>
            </div>

            {/* Right: visibility */}
            <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column" }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: "hsl(var(--foreground))", marginBottom: 12 }}>Visibility</div>
              {visibilityOptions.map(({ label, icon, sub }) => (
                <div key={label} onClick={() => setVisibility(label)} style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 14, cursor: "pointer" }}>
                  <div style={{ width: 16, height: 16, borderRadius: "50%", border: `2px solid ${visibility === label ? "#2563eb" : "hsl(var(--border))"}`, background: visibility === label ? "#2563eb" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", marginTop: 2, flexShrink: 0 }}>
                    {visibility === label && <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#fff" }} />}
                  </div>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 500, color: "hsl(var(--foreground))", display: "flex", alignItems: "center", gap: 5 }}>{icon} {label}</div>
                    <div style={{ fontSize: 11.5, color: "hsl(var(--muted-foreground))", marginTop: 1 }}>{sub}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 10 }}>
          <button onClick={onClose} style={{
            flex: 1, padding: "10px 0", border: "1px solid hsl(var(--border))", borderRadius: 8,
            background: "hsl(var(--card))", color: "hsl(var(--foreground))", cursor: "pointer", fontWeight: 600, fontSize: 14, fontFamily: "inherit",
          }}>Cancel</button>
          <button
            onClick={() => { if (note.trim()) { onApply(note.trim(), visibility); onClose(); } }}
            disabled={!note.trim()}
            style={{
              flex: 1, padding: "10px 0", border: "none", borderRadius: 8,
              background: note.trim() ? "#2563eb" : "#93c5fd", color: "#fff",
              cursor: note.trim() ? "pointer" : "not-allowed",
              fontWeight: 600, fontSize: 14, fontFamily: "inherit",
            }}>Save Note</button>
        </div>
      </div>
    </div>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────
export default function VendorOrderList(scope: VendorScope = {}) {
  const navigate = useNavigate();
  const orderStatusConfig = useOrderStatusConfig();
  const { authContext } = useAuth();
  const { hasPermission, getModulePermissions, isSuperAdmin } = usePermissions();
  const hasExplicitVendorOrdersPerm =
    Object.keys(getModulePermissions("platform_vendors_orders")).length > 0;
  const canViewVendorOrders =
    !authContext ||
    isSuperAdmin ||
    (hasExplicitVendorOrdersPerm
      ? hasPermission("platform_vendors_orders", "view")
      : hasPermission("purchase_orders", "view") || hasPermission("vendors", "view"));

  const mapPOsToOrders = (pos: StoredPO[]) => {
    const ordersById = new Map(getSavedMasterOrders().map(order => [order.id, order]));
    return pos
      .map(po => {
        const masterOrder = ordersById.get(po.orderId);
        return {
          ...storedPOToOrder(po),
          client: masterOrder?.client || "",
          clientId: masterOrder?.clientId || masterOrder?.cartItems?.find(item => item.clientId)?.clientId || "",
        };
      })
      .filter(order => !hasVendorScope(scope) || belongsToVendor(order, scope));
  };

  const [orders, setOrders] = useState<Order[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serverPoCounts, setServerPoCounts] = useState<{ total: number; byStatus: Record<string, number> } | null>(null);
  const poStatusOptions = Array.from(new Set([
    ...orderStatusConfig.statuses
      .filter(status => status.category === "Purchase Orders" && status.visible)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(status => getPODisplayStatus(status.name)),
    ...LEGACY_PO_STATUSES,
    ...orders.map(order => getPODisplayStatus(order.status)),
  ]));
  const poTabs: (OrderStatus | "All")[] = ["All", ...poStatusOptions];
  const [activeTab, setActiveTab] = useState<OrderStatus | "All">("All");
  const [vendorFilter, setVendorFilter] = useState("All Vendors");
  const [dateRange, setDateRange] = useState("All Dates");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const syncOrdersFromSupabase = async (force = false) => {
    setLoadError(null);
    try {
      const scopedVendorId = hasVendorScope(scope) ? scope.vendorId : undefined;
      const [res, countsRes] = await Promise.all([
        loadPurchaseOrdersPageFromSupabase({
          page,
          pageSize,
          search: search.trim().replace(/^vo-/i, "PO-"),
          status: activeTab === "All" ? "all" : activeTab,
          vendorId: scopedVendorId,
          vendorName: vendorFilter !== "All Vendors" ? vendorFilter : undefined,
          force,
        }),
        loadPurchaseOrderStatusCountsFromSupabase(scopedVendorId, force).catch(() => null),
      ]);
      setOrders(mapPOsToOrders(res.rows));
      setTotalCount(res.totalCount);
      if (countsRes) setServerPoCounts(countsRes);
    } catch (err) {
      setOrders([]);
      setTotalCount(0);
      setLoadError(err instanceof Error ? err.message : "Unable to load vendor purchase orders from Supabase.");
    }
  };

  // Load paginated POs from Supabase when filters/page change.
  useEffect(() => {
    void syncOrdersFromSupabase(false);
    const refreshFromStore = () => void syncOrdersFromSupabase(true);
    window.addEventListener("poCreated", refreshFromStore);
    window.addEventListener("poActivityUpdated", refreshFromStore);
    return () => {
      window.removeEventListener("poCreated", refreshFromStore);
      window.removeEventListener("poActivityUpdated", refreshFromStore);
    };
  }, [page, pageSize, search, activeTab, vendorFilter, scope.vendorId, scope.vendorName]);
  const [sortCol, setSortCol] = useState<keyof Order | "">("");
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [statusModal, setStatusModal] = useState(false);
  const [notesModal, setNotesModal] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [bulkStatus, setBulkStatus] = useState<OrderStatus | "">("");
  const [bulkNote, setBulkNote] = useState("");
  const [confirmBulkCancel, setConfirmBulkCancel] = useState(false);
  const [bulkCancelReason, setBulkCancelReason] = useState("");
  const [, setSlaVersion] = useState(0);
  const toast = useToast();

  // Hydrate SLA engine from Supabase and refresh on SLA updates
  useEffect(() => {
    void hydrateSlaEngineFromSupabase().catch(() => { });
    const onSlaUpdated = () => setSlaVersion(v => v + 1);
    window.addEventListener("slaEngineUpdated", onSlaUpdated);
    return () => window.removeEventListener("slaEngineUpdated", onSlaUpdated);
  }, []);

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = () => setOpenDropdown(null);
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, []);

  const displayedOrders = useMemo(
    () => orders.map(o => ({
      ...o,
      status: getPODisplayStatus(o.status),
    })),
    [orders]
  );
  const exportStatusOptions = useMemo<OrderExportOption[]>(() =>
    [...new Set(displayedOrders.map(order => order.status))]
      .sort((a, b) => a.localeCompare(b))
      .map(status => ({ value: status, label: status })),
    [displayedOrders]);
  const exportVendorOptions = useMemo<OrderExportOption[]>(() =>
    getVendors()
      .filter(vendor =>
        !vendor.archived &&
        (!hasVendorScope(scope) ||
          vendor.id === scope.vendorId ||
          vendor.name === scope.vendorName)
      )
      .map(vendor => ({ value: vendor.name, label: vendor.name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [scope.vendorId, scope.vendorName]);

  const getFiltered = (): Order[] => {
    let rows = [...displayedOrders];
    if (activeTab !== "All") rows = rows.filter(r => r.status === activeTab);
    if (vendorFilter !== "All Vendors") rows = rows.filter(r => r.vendor === vendorFilter);
    if (search) rows = rows.filter(r =>
      r.id.toLowerCase().includes(search) ||
      r.vendor.toLowerCase().includes(search) ||
      r.orderId.toLowerCase().includes(search) ||
      r.items.toLowerCase().includes(search)
    );
    if (dateRange !== "All Dates") {
      const today = new Date();
      today.setHours(23, 59, 59, 999);
      const start = new Date(today);
      if (dateRange === "This Month") {
        start.setDate(1);
        start.setHours(0, 0, 0, 0);
      } else {
        start.setDate(start.getDate() - (dateRange === "Last 7 Days" ? 6 : 29));
        start.setHours(0, 0, 0, 0);
      }
      rows = rows.filter(row => {
        const rowDate = new Date(`${row.date}T00:00:00`);
        return Boolean(row.date) && !Number.isNaN(rowDate.getTime()) && rowDate >= start && rowDate <= today;
      });
    }
    if (sortCol) {
      rows.sort((a, b) => {
        const va = a[sortCol as keyof Order];
        const vb = b[sortCol as keyof Order];
        return (typeof va === "number" ? (va as number) - (vb as number) : String(va).localeCompare(String(vb))) * sortDir;
      });
    } else {
      rows.sort((a, b) => b.date.localeCompare(a.date));
    }
    return rows;
  };

  const filtered = getFiltered();
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const currentPage = Math.min(page, totalPages);
  const listedOrders = filtered;
  const pageRows = listedOrders;
  const vendorOptions = ["All Vendors", ...Array.from(new Set(displayedOrders.map(order => order.vendor))).sort()];

  const tabCount = (t: OrderStatus | "All") =>
    serverPoCounts
      ? (t === "All" ? serverPoCounts.total : (serverPoCounts.byStatus[t] || 0))
      : (t === "All" ? displayedOrders.length : displayedOrders.filter(r => r.status === t).length);

  const handleSort = (col: keyof Order) => {
    setPage(1);
    if (sortCol === col) setSortDir(d => (d === 1 ? -1 : 1));
    else { setSortCol(col); setSortDir(1); }
  };

  const toggleRow = (id: string) => {
    setSelected(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });
  };

  const toggleAll = () => {
    const allSel = listedOrders.length > 0 && listedOrders.every(r => selected.has(r.id));
    setSelected(allSel ? new Set() : new Set(listedOrders.map(r => r.id)));
  };

  const applyBulkStatus = () => {
    if (!bulkStatus) { toast.show("Please select a status"); return; }
    if (selected.size === 0) { toast.show("Select at least one order first"); return; }
    if (bulkStatus === "Cancelled") {
      // Cancelling is a terminal action — confirm before applying.
      setStatusModal(false);
      setConfirmBulkCancel(true);
      return;
    }
    performBulkStatusUpdate(bulkStatus as OrderStatus);
  };

  const performBulkStatusUpdate = async (status: OrderStatus, cancelReason?: string) => {
    // Cancellation is terminal; delivered and already-cancelled POs cannot
    // be cancelled again.
    const eligible = [...selected].filter(id => {
      const po = getPOByNumber(id);
      return po && po.status !== "Cancelled" && po.status !== "Delivered";
    });
    if (status !== "Cancelled") {
      toast.show("Use each purchase order's details to update its fulfillment status.");
      return;
    }
    const reason = cancelReason || "Cancelled from Vendor Orders";
    let succeeded = 0;
    let failed = 0;
    for (const id of eligible) {
      const po = getPOByNumber(id);
      if (!po) continue;
      const updatedLines = (po.items || []).map((li) =>
        String(li.status || "").toLowerCase() === "cancelled"
          ? li
          : { ...li, status: "Cancelled", cancelReason: reason, cancelSource: "vendor-po" as const },
      );
      try {
        await updatePOAndPersist(id, { status: "Cancelled", cancelReason: reason, items: updatedLines });
        succeeded++;
      } catch {
        failed++;
      }
    }
    await syncOrdersFromSupabase();
    const skipped = selected.size - eligible.length;
    if (failed > 0) {
      toast.show(`${succeeded} PO(s) cancelled, ${failed} failed to sync with Supabase.`);
    } else {
      toast.show(
        skipped > 0
          ? `${succeeded} PO(s) cancelled. ${skipped} delivered or already-cancelled PO(s) were skipped.`
          : `${succeeded} PO(s) cancelled.`
      );
    }
    setStatusModal(false); setBulkStatus(""); setConfirmBulkCancel(false); setBulkCancelReason("");
    setSelected(new Set());
  };

  const applyBulkNotes = async (note: string, visibility: string) => {
    if (selected.size === 0) { toast.show("Select at least one order first"); return; }
    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      + " " + now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const newNote = {
      id: "n" + Date.now(),
      author: "System Owner",
      initials: "SO",
      color: "#2563eb",
      date: dateStr,
      text: note,
      visibility,
    };
    let persisted = 0;
    let failed = 0;
    for (const poNumber of [...selected]) {
      const po = getPOByNumber(poNumber);
      if (!po) continue;
      try {
        await updatePOAndPersist(poNumber, { notes: [newNote, ...(po.notes || [])] });
        persisted++;
      } catch {
        failed++;
      }
    }
    await syncOrdersFromSupabase();
    toast.show(
      failed > 0
        ? `Added note to ${persisted} order(s), ${failed} failed.`
        : persisted > 0
          ? `Note added to ${persisted} order(s)`
          : `No matching orders updated.`
    );
    setNotesModal(false); setBulkNote("");
  };

  const doExport = (exportFilters: OrderExportFilters) => {
    const ordersToExport = filterOrdersForExport(filtered, exportFilters, {
      getDate: order => order.date,
      getStatus: order => order.status,
      getClient: order => order.vendor,
    });
    const poByNumber = new Map(getAllPOs().map((po) => [po.poNumber, po]));
    const exportablePOs = ordersToExport
      .map((order) => poByNumber.get(order.id))
      .filter((po): po is StoredPO => Boolean(po));
    if (exportablePOs.length === 0) {
      toast.show("No vendor orders match the selected export filters.");
      return false;
    }
    const csv = buildVendorOrdersCsv(exportablePOs, {
      hideInternal: hasVendorScope(scope),
      reportFrom: exportFilters.fromDate,
      reportTo: exportFilters.toDate,
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vendor_orders_full_export_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    toast.show(`Exported ${exportablePOs.length} vendor order${exportablePOs.length === 1 ? "" : "s"} using the workbook export format.`);
    setOpenDropdown(null);
    return true;
  };

  // ── Styles ─────────────────────────────────────────────────────────────────
  const bg = "hsl(var(--background))";
  const card = "hsl(var(--card))";
  const fg = "hsl(var(--foreground))";
  const muted = "hsl(var(--muted-foreground))";
  const bdr = "hsl(var(--border))";
  const mutedBg = "hsl(var(--muted))";

  const s = {
    page: { padding: "28px 36px", background: bg, minHeight: "100vh", fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif", fontSize: 14, color: fg } as React.CSSProperties,
    card: { background: card, border: `1px solid ${bdr}`, borderRadius: 12, overflow: "hidden" } as React.CSSProperties,
    th: { fontSize: 11, fontWeight: 600, color: muted, textTransform: "uppercase" as const, letterSpacing: ".05em", padding: "11px 14px", borderBottom: `1px solid ${bdr}`, textAlign: "left" as const, background: mutedBg, whiteSpace: "nowrap" as const },
    td: { padding: "13px 14px", borderBottom: `1px solid ${bdr}`, fontSize: 13, verticalAlign: "middle" as const, color: fg },
    link: { color: "#4a6cf7", textDecoration: "none", fontWeight: 500, cursor: "pointer", fontFamily: "inherit" } as React.CSSProperties,
    orderLink: { color: "#4a6cf7", textDecoration: "none", fontWeight: 500, cursor: "pointer", fontFamily: "monospace", fontSize: 13, background: "none", border: "none", padding: 0 } as React.CSSProperties,
    btn: { display: "flex", alignItems: "center", gap: 5, padding: "8px 14px", border: `1px solid ${bdr}`, borderRadius: 8, fontSize: 13, background: card, color: fg, cursor: "pointer", whiteSpace: "nowrap" as const },
    ddItem: { display: "flex", alignItems: "center", gap: 8, padding: "9px 16px", fontSize: 13, color: fg, cursor: "pointer", textDecoration: "none", background: "none", border: "none", width: "100%", textAlign: "left" as const },
    pgBtn: (active: boolean): React.CSSProperties => ({ minWidth: 30, height: 30, display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 6, border: `1px solid ${bdr}`, fontSize: 13, cursor: "pointer", background: active ? "#4a6cf7" : card, color: active ? "#fff" : fg }),
    cb: (checked: boolean, indeterminate?: boolean): React.CSSProperties => ({ width: 16, height: 16, borderRadius: 4, border: `1.5px solid ${checked || indeterminate ? "#4a6cf7" : bdr}`, background: checked || indeterminate ? "#4a6cf7" : card, display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0 }),
  };

  const Dropdown = ({ id, children }: { id: string; children: React.ReactNode }) => (
    <div style={{ display: openDropdown === id ? "block" : "none", position: "absolute", right: 0, top: "calc(100% + 6px)", background: card, border: `1px solid ${bdr}`, borderRadius: 10, minWidth: 180, zIndex: 100, boxShadow: "0 8px 24px rgba(0,0,0,.15)", overflow: "hidden" }}>
      {children}
    </div>
  );

  const SortIcon = ({ col }: { col: keyof Order }) => (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 1, marginLeft: 3 }}>
      <span style={{ display: "block", width: 0, height: 0, borderLeft: "3px solid transparent", borderRight: "3px solid transparent", borderBottom: `3px solid ${sortCol === col && sortDir === 1 ? "#4a6cf7" : "#ccc"}` }} />
      <span style={{ display: "block", width: 0, height: 0, borderLeft: "3px solid transparent", borderRight: "3px solid transparent", borderTop: `3px solid ${sortCol === col && sortDir === -1 ? "#4a6cf7" : "#ccc"}` }} />
    </span>
  );

  const Checkbox = ({ checked, indeterminate, onClick }: { checked: boolean; indeterminate?: boolean; onClick: () => void }) => (
    <div style={s.cb(checked, indeterminate)} onClick={onClick}>
      {(checked || indeterminate) && (
        indeterminate
          ? <span style={{ display: "block", width: 8, height: 2, background: "#fff", borderRadius: 1 }} />
          : <span style={{ display: "block", width: 9, height: 5, borderLeft: "2px solid #fff", borderBottom: "2px solid #fff", transform: "rotate(-45deg) translateY(-1px)" }} />
      )}
    </div>
  );

  const Modal = ({ open, title, onClose, onApply, children }: { open: boolean; title: string; onClose: () => void; onApply: () => void; children: React.ReactNode }) => {
    if (!open) return null;
    const _c = "hsl(var(--card))"; const _b = "hsl(var(--border))"; const _f = "hsl(var(--foreground))";
    return (
      <div onClick={e => { if (e.target === e.currentTarget) onClose(); }} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ background: _c, borderRadius: 14, padding: 24, width: 340, boxShadow: "0 16px 48px rgba(0,0,0,.2)", border: `1px solid ${_b}` }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, color: _f }}>{title}</h3>
          {children}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button onClick={onClose} style={{ padding: "8px 18px", borderRadius: 8, fontSize: 13, cursor: "pointer", border: `1px solid ${_b}`, background: _c, color: _f }}>Cancel</button>
            <button onClick={onApply} style={{ padding: "8px 18px", borderRadius: 8, fontSize: 13, cursor: "pointer", border: "1px solid #4a6cf7", background: "#4a6cf7", color: "#fff" }}>Apply</button>
          </div>
        </div>
      </div>
    );
  };

  const allSelected = listedOrders.length > 0 && listedOrders.every(r => selected.has(r.id));
  const someSelected = selected.size > 0 && !allSelected;

  useEffect(() => {
    const listedIds = new Set(listedOrders.map(order => order.id));
    setSelected(current => {
      const next = new Set([...current].filter(id => listedIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [listedOrders.map(order => order.id).join("|")]);

  if (!canViewVendorOrders && !hasVendorScope(scope)) {
    return (
      <div style={{ fontFamily: "'Inter','Segoe UI',sans-serif", background: "#ffffff", minHeight: "100vh", color: "#111827", padding: "48px 24px" }}>
        <div style={{ maxWidth: 680, margin: "0 auto", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "36px 24px", textAlign: "center" }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: "#991b1b", marginBottom: 8 }}>Access Restricted</div>
          <div style={{ fontSize: 13.5, color: "#6b7280", marginBottom: 18 }}>
            You do not have permission to view Vendor Orders / Purchase Orders.
          </div>
          <button
            type="button"
            onClick={() => navigate(-1)}
            style={{ padding: "8px 16px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontSize: 13, fontWeight: 600, fontFamily: "inherit" }}
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={s.page}>
      <OrderExportDialog
        open={showExportDialog}
        onOpenChange={setShowExportDialog}
        statuses={exportStatusOptions}
        clients={exportVendorOptions}
        clientLabel="Vendor"
        onExport={doExport}
      />
      {/* Toast */}
      {toast.visible && (
        <div style={{ position: "fixed", bottom: 24, right: 24, background: "#1a1a2e", color: "#fff", padding: "10px 18px", borderRadius: 8, fontSize: 13, zIndex: 999 }}>
          {toast.msg}
        </div>
      )}

      {loadError && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16, padding: "12px 16px", borderRadius: 10, border: "1px solid #fecaca", background: "#fef2f2", color: "#991b1b", fontSize: 13 }}>
          <span>Failed to load purchase orders from Supabase: {loadError}</span>
          <button
            onClick={() => void syncOrdersFromSupabase()}
            style={{ padding: "6px 12px", borderRadius: 6, border: "1px solid #fca5a5", background: "#fff", color: "#b91c1c", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Modals */}
      <Modal open={statusModal} title={`Cancel ${selected.size} selected PO${selected.size === 1 ? "" : "s"}?`} onClose={() => setStatusModal(false)} onApply={applyBulkStatus}>
        <p style={{ fontSize: 13, lineHeight: 1.5, color: fg, margin: "0 0 16px" }}>
          Cancellation is permanent. Fulfillment status changes are managed from each PO's details so item, stock, and tracking data stay in sync.
        </p>
      </Modal>
      {notesModal && (
        <BulkNotesModal
          selectedCount={selected.size}
          onApply={(note, visibility) => applyBulkNotes(note, visibility)}
          onClose={() => { setNotesModal(false); setBulkNote(""); }}
        />
      )}

      {confirmBulkCancel && (
        <div onClick={e => { if (e.target === e.currentTarget) { setConfirmBulkCancel(false); setBulkCancelReason(""); } }} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ background: card, borderRadius: 14, padding: 24, width: 420, boxShadow: "0 16px 48px rgba(0,0,0,.2)", border: `1px solid ${bdr}` }}>
            <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 10, color: "#dc2626" }}>Cancel {selected.size} order{selected.size !== 1 ? "s" : ""}?</h3>
            <p style={{ fontSize: 13, color: fg, marginBottom: 12, lineHeight: 1.5 }}>
              This action cannot be undone. Once cancelled, these orders can no longer be edited, have their status changed, or be processed further.
            </p>
            <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: fg, marginBottom: 5 }}>
              Reason for Cancellation <span style={{ color: "#dc2626" }}>*</span>
            </label>
            <textarea
              value={bulkCancelReason}
              onChange={e => setBulkCancelReason(enforceMaxWords(e.target.value))}
              rows={3}
              placeholder="Enter reason for cancellation..."
              style={{ width: "100%", padding: "8px 10px", border: `1px solid ${bulkCancelReason.trim() ? bdr : "#fca5a5"}`, borderRadius: 7, fontSize: 13, fontFamily: "inherit", resize: "vertical", boxSizing: "border-box", outline: "none", marginBottom: 4, background: card, color: fg }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              {!bulkCancelReason.trim() ? <div style={{ fontSize: 11.5, color: "#dc2626" }}>Reason is required before confirming cancellation.</div> : <span />}
              <span style={{ fontSize: 11, color: countWords(bulkCancelReason) >= MAX_CANCELLATION_REASON_WORDS ? "#dc2626" : "#6b7280" }}>
                {countWords(bulkCancelReason)} / {MAX_CANCELLATION_REASON_WORDS} words
              </span>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button onClick={() => { setConfirmBulkCancel(false); setBulkCancelReason(""); }} style={{ padding: "8px 18px", borderRadius: 8, fontSize: 13, cursor: "pointer", border: `1px solid ${bdr}`, background: card, color: fg }}>Keep Orders</button>
              <button onClick={() => { if (!bulkCancelReason.trim()) return; performBulkStatusUpdate("Cancelled", bulkCancelReason.trim()); }} style={{ padding: "8px 18px", borderRadius: 8, fontSize: 13, cursor: bulkCancelReason.trim() ? "pointer" : "not-allowed", border: "1px solid #dc2626", background: bulkCancelReason.trim() ? "#dc2626" : "#fca5a5", color: "#fff", transition: "background 0.15s" }}>Yes, Cancel</button>
            </div>
          </div>
        </div>
      )}

      <h1 style={{ fontSize: 24, fontWeight: 600, color: fg, marginBottom: 4 }}>Vendor Orders</h1>
      <p style={{ fontSize: 13, color: muted, marginBottom: 24 }}>Live purchase orders from the shared procurement store</p>

      {/* Toolbar */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 20 }}>
        <div style={{ position: "relative", flex: "0 0 300px" }}>
          <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: muted, fontSize: 15 }}>🔍</span>
          <input value={search} onChange={e => { setPage(1); setSearch(e.target.value.toLowerCase().trimStart()); }}
            placeholder="Search PO, order, vendor, or item..."
            style={{ width: "100%", padding: "8px 10px 8px 34px", border: `1px solid ${bdr}`, borderRadius: 8, fontSize: 13, background: card, color: fg, outline: "none" }} />
        </div>

        {/* Vendor filter */}
        <div style={{ position: "relative" }} onClick={e => e.stopPropagation()}>
          <button style={s.btn} onClick={() => setOpenDropdown(openDropdown === "vendor" ? null : "vendor")}>
            Vendor ▾
          </button>
          <Dropdown id="vendor">
            {vendorOptions.map(v => (
              <button key={v} style={s.ddItem} onClick={() => { setPage(1); setVendorFilter(v); setOpenDropdown(null); }}>{v}</button>
            ))}
          </Dropdown>
        </div>

        <div style={{ position: "relative" }} onClick={e => e.stopPropagation()}>
          <button style={s.btn} onClick={() => setOpenDropdown(openDropdown === "date" ? null : "date")}>{dateRange} ▾</button>
          <Dropdown id="date">
            {["All Dates", "Last 7 Days", "Last 30 Days", "This Month"].map(option => (
              <button key={option} style={s.ddItem} onClick={() => { setPage(1); setDateRange(option); setOpenDropdown(null); }}>{option}</button>
            ))}
          </Dropdown>
        </div>

        {/* More menu */}
        <div style={{ marginLeft: "auto", position: "relative" }} onClick={e => e.stopPropagation()}>
          <button style={{ ...s.btn, padding: "8px 11px" }} onClick={() => setOpenDropdown(openDropdown === "more" ? null : "more")}>⋯</button>
          <Dropdown id="more">
            <button style={s.ddItem} onClick={() => { setShowExportDialog(true); setOpenDropdown(null); }}>📥 Export</button>
            <hr style={{ border: "none", borderTop: `1px solid ${bdr}`, margin: "4px 0" }} />
            <button style={s.ddItem} disabled={selected.size === 0} onClick={() => { setBulkStatus("Cancelled"); setStatusModal(true); setOpenDropdown(null); }}>Cancel Selected POs</button>
            <button style={s.ddItem} disabled={selected.size === 0} onClick={() => { setNotesModal(true); setOpenDropdown(null); }}>📝 Bulk Update Notes</button>
          </Dropdown>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", borderBottom: `1.5px solid ${bdr}`, gap: 0, overflowX: "auto" }}>
        {poTabs.map(t => (
          <div key={t} onClick={() => { setPage(1); setActiveTab(t); }}
            style={{ padding: "10px 18px", fontSize: 13, color: activeTab === t ? "#4a6cf7" : muted, cursor: "pointer", borderBottom: activeTab === t ? "2.5px solid #4a6cf7" : "2.5px solid transparent", marginBottom: -1.5, whiteSpace: "nowrap", fontWeight: activeTab === t ? 500 : 400 }}>
            {t === "All" ? "All Orders" : t} ({tabCount(t)})
          </div>
        ))}
      </div>

      {/* Table */}
      <div style={s.card}>
        {/* Selection bar */}
        {selected.size > 0 ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 16px", fontSize: 13, color: fg, borderBottom: `1px solid ${bdr}`, background: mutedBg }}>
            <Checkbox checked={allSelected} indeterminate={someSelected} onClick={toggleAll} />
            <span>{selected.size} of {listedOrders.length} listed selected &nbsp;|&nbsp;
              <button onClick={() => setSelected(new Set())} style={{ color: "#4a6cf7", background: "none", border: "none", cursor: "pointer", fontSize: 13, fontWeight: 500, padding: 0 }}>Clear</button>
            </span>
          </div>
        ) : (
          <div style={{ padding: "10px 16px", borderBottom: `1px solid ${bdr}`, background: mutedBg, display: "flex", alignItems: "center" }}>
            <Checkbox checked={false} onClick={toggleAll} />
          </div>
        )}

        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 960 }}>
            <thead>
              <tr>
                <th style={{ ...s.th, width: 48, paddingLeft: 16 }}></th>
                {([["id", "VO Number"], ["vendor", "Vendor"], ["date", "Order Date"], ["items", "Items"], ["orderId", "Order ID"], ["status", "Status"], ["amount", "Total Amount"], ["assignedTo", "Assigned To"]] as [keyof Order, string][]).map(([col, label]) => (
                  <th key={col} style={s.th}>
                    <span onClick={() => handleSort(col)} style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer", userSelect: "none" }}>
                      {label} <SortIcon col={col} />
                    </span>
                  </th>
                ))}
                <th style={s.th}>SLA</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.length === 0 ? (
                <tr><td colSpan={10} style={{ ...s.td, textAlign: "center", color: muted, padding: 32 }}>No live purchase orders match these filters.</td></tr>
              ) : pageRows.map(row => (
                <tr
                  key={row.id}
                  onClick={() => navigate(`/vendor-orders/${row.id}`)}
                  style={{ background: selected.has(row.id) ? "hsl(var(--primary)/0.08)" : "transparent", cursor: "pointer" }}
                  onMouseEnter={e => { if (!(e.target as HTMLElement).closest('button')) (e.currentTarget as HTMLElement).style.background = "hsl(var(--muted))"; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = selected.has(row.id) ? "hsl(var(--primary)/0.08)" : "transparent"; }}
                >
                  <td style={{ ...s.td, paddingLeft: 16 }} onClick={e => e.stopPropagation()}><Checkbox checked={selected.has(row.id)} onClick={() => toggleRow(row.id)} /></td>
                  <td style={s.td}><POLink id={row.id} label={formatVendorOrderNumber(row.id)} /></td>
                  <td style={s.td}>{row.vendor}</td>
                  <td style={s.td}>{row.dateStr}</td>
                  <td style={{ ...s.td, maxWidth: 220 }}>{row.items}</td>
                  <td style={s.td} onClick={e => e.stopPropagation()}>
                    <OrderLink id={row.orderId} />
                  </td>
                  <td style={s.td}><Badge status={row.status} /></td>
                  <td style={s.td}>{row.amountStr}</td>
                  <td style={s.td}>
                    <span style={{ color: row.assignedTo === "Unassigned" ? muted : "inherit", fontWeight: row.assignedTo === "Unassigned" ? 400 : 500 }}>
                      {row.assignedTo}
                    </span>
                  </td>
                  <td style={s.td} onClick={e => e.stopPropagation()}>
                    {(() => {
                      if (row.status === "Cancelled" || !row.createdAtIso) {
                        return <span style={{ color: muted }}>—</span>;
                      }
                      const stages = getProcurementSLA();
                      const stageMap: Record<string, string> = {
                        "Draft": "Purchase Order Creation",
                        "Pending": "Purchase Order Approval",
                        "Processing": "Vendor Confirmation",
                        "Confirmed": "Vendor Confirmation",
                        "Pending Shipping": "Goods Dispatch",
                        "Partially Shipped": "Goods Dispatch",
                        "Shipped": "Goods Dispatch",
                        "Partially Delivered": "Goods Receipt",
                        "Delivered": "Payment Processing",
                        "Closed": "Payment Processing",
                      };
                      const stageName = stageMap[row.status];
                      const stage = stageName ? stages.find(s => s.stage === stageName) : undefined;
                      if (!stage || !stage.enabled || !Number.isFinite(stage.targetTimeHrs) || stage.targetTimeHrs <= 0) {
                        return <span style={{ color: muted }}>—</span>;
                      }
                      const done = row.status === "Delivered" || row.status === "Closed";
                      const sla = computeSLAStatus(row.createdAtIso, stage.targetTimeHrs, done);
                      return <SLABadge sla={sla} compact />;
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "14px 16px", fontSize: 13, color: muted, borderTop: `1px solid ${bdr}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span>{totalCount === 0
              ? "No live purchase orders match these filters."
              : `Showing ${(currentPage - 1) * pageSize + 1}–${Math.min(currentPage * pageSize, totalCount)} of ${totalCount} live purchase orders`}</span>
            <select
              value={pageSize}
              onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}
              style={{ ...s.btn, padding: "4px 8px", fontSize: 12 }}
            >
              {[20, 30, 50].map(sz => <option key={sz} value={sz}>{sz} / page</option>)}
            </select>
          </div>
          {totalCount > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button style={{ ...s.btn, padding: "6px 11px" }} onClick={() => setPage(p => Math.max(1, p - 1))} disabled={currentPage <= 1}>Previous</button>
              <span>Page {currentPage} of {totalPages} · {pageSize} per page</span>
              <button style={{ ...s.btn, padding: "6px 11px" }} onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={currentPage >= totalPages}>Next</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}