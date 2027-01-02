import { useState, useRef, useEffect, useMemo } from "react";
import { countWords, enforceMaxWords, MAX_CANCELLATION_REASON_WORDS, resolveTrackingLink } from "@/lib/utils";
import { useParams, useNavigate } from "react-router-dom";
import { getUsers, NIDO_USERS_EVENT, type NidoUser } from "@/lib/nidoUsersStore";
import { loadNidoUsersFromSupabase } from "@/lib/nidoUsersApi";
import { sortByDropdownLabel } from "@/lib/alphabeticalDropdowns";
import { getPODisplayStatus, getPOByNumber, updatePO, updatePOAndPersist, appendPOActivity, deletePONote, getPOAggregateAfterLineCancellation, isPOConfirmed, reopenSubOrderForVendorSelection, formatVendorOrderNumber, type StoredPO, type POLineItem, type PONote } from "@/lib/purchaseOrderStore";
import {
  loadPurchaseOrderByNumberFromSupabase,
  loadPurchaseOrderDocumentsFromSupabase,
  loadPurchaseOrderHistoryFromSupabase,
  raisePOAndConsumeStockInSupabase,
} from "@/lib/purchaseOrdersApi";
import {
  CLIENT_PHYSICAL_ORDER_CANCEL_WINDOW_MS,
  getOrderCreatedTimestampMs,
  isWithinClientCancellationWindow,
} from "@/lib/orderCancellationEligibility";
import { generateBillPdf } from "@/lib/billPdf";
import { downloadPaymentMadePdf } from "@/lib/paymentMadePdf";
import { getAvailabilityLabel } from "@/lib/productCommercialTerms";
import { DIGITAL_PRODUCT_HEADERS, getDocumentProductPresentation, isDigitalDocumentProduct } from "@/lib/productDocumentRules";
import {
  formatPartiallyProvisionedStatus,
  deriveVendorDigitalFulfillmentStatus,
  getVendorDigitalFulfillmentStatusIndex,
  getVendorDigitalFulfillmentStatusSequence,
  hasDigitalLicenseBeenProvisioned,
} from "@/lib/digitalFulfillmentStatuses";
import { getAllVendorProducts, updateVendorProduct, convertReservedToAllocated, releaseVendorReservation, restoreAllocatedPhysicalStock } from "@/lib/vendorStore";
import { attachPOPdfToPO, downloadPOPdf } from "@/lib/generatePO";
import { dispatchPlatformEmail } from "@/lib/emailDispatchApi";
import { derivePOFulfillmentStatus, promoteOrderSubItemsToProcessingForPO } from "@/lib/orderFulfillmentStatus";
import ProductConfigurationSummary from "@/components/shared/ProductConfigurationSummary";
import { getProductSpecLines } from "@/lib/productConfiguration";
import { getCatalogProducts, isCatalogHydrated, normalizeCatalogProductName } from "@/lib/catalogStore";
import { hydrateMasterCatalogueFromSupabase } from "@/lib/masterCatalogueApi";
import { useMyOrders, isOrderAssignmentCompleted } from "@/contexts/MyOrdersContext";
import { appendOrderActivity, createActivityNote, getActivityActor } from "@/lib/orderActivityStore";
import { toast } from "sonner";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import { createDigitalKeyDeliveryInSupabase } from "@/lib/digitalKeyDeliveryApi";
import { recordDeliveryTrackingUpdateInSupabase } from "@/lib/deliveryTrackingApi";
import { recordPartialDispatchInSupabase } from "@/lib/itemLifecycleApi";
import { useAuth } from "@/contexts/AuthContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import {
  loadReturnRequestsFromSupabase,
  loadReturnedInventoryMovementsFromSupabase,
  returnStockToVendorInSupabase,
} from "@/lib/returnsApi";
import { loadVendorProductsFromSupabase } from "@/lib/vendorProductsApi";
import { loadGoodsReceiptsFromSupabase, processGoodsReceiptInSupabase } from "@/lib/goodsReceiptsApi";
import { getPODocumentSignedUrl } from "@/lib/purchaseOrdersApi";
import { hasAuthenticatedSupabaseSession } from "@/lib/financeApi";
import {
  appendOrderNoteInSupabase,
  loadOrderByNumberFromSupabase,
  loadOrderNotesFromSupabase,
} from "@/lib/ordersApi";
import { GrnInspectionModal } from "@/components/procurement/GrnInspectionModal";
import { getClients } from "@/lib/clientStore";
import { supabase } from "@/lib/supabase";
import { getNotePresentation, isProvisionedOrDeliveredStatusNote, sortNotesSequentially } from "@/lib/notePresentation";
import {
  getLivePOAssignmentConfig,
  hydrateLivePOAssignmentConfigFromSupabase,
  PO_LIVE_ASSIGNMENT_UPDATED_EVENT,
  resolveAndAssignPurchaseOrderLive,
} from "@/lib/liveAssignmentStore";

// ── Mock Data ─────────────────────────────────────────────────────────────────
const PO_DATA: Record<string, any> = {
  default: {
    poNumber: "PO-10034",
    status: "Shipped",
    createdOn: "Apr 16, 2026 12:35 PM",
    vendorName: "TechHub Solutions",
    linkedMasterOrder: "ORD-24815779",
    totalItems: 8,
    totalAmount: "$1,192.00",
    orderDate: "Apr 16, 2026 12:35 PM",
    vendor: {
      name: "TechHub Solutions",
      contactPerson: "Rohit Mehta",
      email: "sales@techhub.com",
      phone: "+1 (408) 555-0198",
    },
    shipping: {
      address: "1235 Ave, San, CA 94821",
      deliveryMethod: "Direct Delivery",
      requestedDelivery: "Apr 28, 2026",
    },
    billing: {
      address: "1235 Ave, San, CA 94821",
      paymentTerms: "Net 30",
      paymentMethod: "Bank Transfer",
    },
    assignment: {
      assignedTo: "Anita Kapoor",
      initials: "AK",
      role: "Procurement Manager",
      assignedOn: "Apr 16, 2026 12:35 PM",
      notes: "Oversight on vendor coordination and delivery tracking.",
    },
    items: [
      {
        id: "i1", num: 1, name: "Mechanical Keyboard", image: "⌨️",
        referenceNumber: "",
        specs: ["USB Wired", "Black | Ergonomic Design"],
        qty: 8, unitPrice: "$149.00", total: "$1,192.00",
        status: "Shipped", expectedDelivery: "Apr 28, 2026",
        tracking: { number: "1Z999AA1234567890", carrier: "UPS", note: "Shipped on Apr 17, 2026", link: "Track Package" },
      },
      {
        id: "i2", num: 2, name: "Filing Cabinet", image: "🗄️",
        referenceNumber: "",
        specs: ["3 Drawers", "Metal | Lockable"],
        qty: 2, unitPrice: "$299.00", total: "$598.00",
        status: "Confirmed", expectedDelivery: "Apr 28, 2026",
        tracking: null,
      },
    ],
    documents: [
      { id: "d1", name: "PO-10034_Confirmation.pdf", ext: "pdf", type: "Order Confirmation", uploadedBy: "Anita Kapoor", uploadedOn: "Apr 16, 2026 01:05 PM" },
    ],
    notes: [
      { id: "n1", author: "Anita Kapoor", initials: "AK", color: "#2563eb", date: "Apr 16, 2026 01:10 PM", text: "Confirmed shipment details with TechHub. Items will be dispatched by Apr 17, 2026.", visibility: "Internal Note" },
    ],
  },
};

const ORDER_FULFILLMENT_STATUSES = [
  "Processing",
  "Pending Shipping",
  "Partially Shipped",
  "Shipped",
  "Partially Delivered",
  "Delivered",
];
const ITEM_STATUS_SEQUENCE = [
  "Pending",
  "Confirmed",
  ...ORDER_FULFILLMENT_STATUSES,
];

const STATUS_STYLE: Record<string, { bg: string; color: string; border: string }> = {
  Pending: { bg: "#f9fafb", color: "#6b7280", border: "#e5e7eb" },
  Confirmed: { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
  Processing: { bg: "#faf5ff", color: "#6b21a8", border: "#d8b4fe" },
  "Pending Shipping": { bg: "#fff7ed", color: "#c2410c", border: "#fed7aa" },
  "Partially Shipped": { bg: "#eff6ff", color: "#1d4ed8", border: "#93c5fd" },
  Shipped: { bg: "#eff6ff", color: "#1e40af", border: "#bfdbfe" },
  "Partially Delivered": { bg: "#f0fdfa", color: "#0f766e", border: "#99f6e4" },
  Delivered: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Provisioning: { bg: "#eff6ff", color: "#1d4ed8", border: "#bfdbfe" },
  "Partially Provisioned": { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
  Provisioned: { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
  Validated: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Activated: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Completed: { bg: "#f0fdf4", color: "#166534", border: "#bbf7d0" },
  Cancelled: { bg: "#fef2f2", color: "#991b1b", border: "#fca5a5" },
};

const STEPPER_STEPS = ORDER_FULFILLMENT_STATUSES;

// ── Helpers ───────────────────────────────────────────────────────────────────
function StatusPill({ status }: { status: string }) {
  const baseStatus = String(status || "").replace(/\s+\([^)]*\)$/, "");
  const s = STATUS_STYLE[status] || STATUS_STYLE[baseStatus] || STATUS_STYLE["Pending"];
  return (
    <span style={{ padding: "4px 11px", borderRadius: 14, fontSize: 12.5, fontWeight: 500, background: s.bg, color: s.color, border: `1px solid ${s.border}`, whiteSpace: "nowrap", display: "inline-block" }}>
      {status}
    </span>
  );
}

function isCustomerSubOrderLocked(po: any, subOrderId?: string): boolean {
  if (!po?.orderId || !subOrderId || typeof window === "undefined") return false;
  try {
    const saved = JSON.parse(localStorage.getItem(`nido_subitems_${po.orderId}`) || "{}");
    const status = saved?.[subOrderId]?.itemStatus;
    return status === "Shipped" || status === "Delivered";
  } catch {
    return false;
  }
}

function Avatar({ initials, color, size = 32 }: { initials: string; color: string; size?: number }) {
  return (
    <div style={{ width: size, height: size, borderRadius: "50%", background: color, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: size * 0.35, fontWeight: 700, flexShrink: 0 }}>
      {initials}
    </div>
  );
}

function makePOActivity(
  text: string,
  eventType: "activity" | "status-change",
  id?: string,
): PONote {
  const note = createActivityNote(text, {
    actor: getActivityActor("System"),
    eventType,
    id,
  });
  return {
    ...note,
    initials: note.initials || "SY",
    color: note.color || (eventType === "status-change" ? "#d97706" : "#6b7280"),
  };
}

function InfoCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, padding: "18px 20px" }}>
      <div style={{ fontWeight: 700, fontSize: 13.5, color: "#111827", marginBottom: 14 }}>{title}</div>
      {children}
    </div>
  );
}

function Field({ label, value, accent }: { label: string; value: React.ReactNode; accent?: boolean }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 11.5, color: "#6b7280", marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13, fontWeight: 500, color: accent ? "#2563eb" : "#111827" }}>{value}</div>
    </div>
  );
}

function DocIcon({ ext }: { ext: string }) {
  const map: Record<string, { bg: string; color: string; label: string }> = {
    pdf: { bg: "#fee2e2", color: "#dc2626", label: "PDF" },
    xlsx: { bg: "#d1fae5", color: "#059669", label: "XLS" },
    docx: { bg: "#dbeafe", color: "#2563eb", label: "DOC" },
    png: { bg: "#fef9c3", color: "#ca8a04", label: "IMG" },
    jpg: { bg: "#fef9c3", color: "#ca8a04", label: "IMG" },
  };
  const ic = map[ext?.toLowerCase()] || { bg: "#f3f4f6", color: "#6b7280", label: ext?.toUpperCase() || "FILE" };
  return (
    <div style={{ width: 36, height: 36, borderRadius: 6, background: ic.bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, color: ic.color, flexShrink: 0 }}>
      {ic.label}
    </div>
  );
}

// ── Update Tracking Modal ─────────────────────────────────────────────────────
function UpdateTrackingModal({
  itemName,
  tracking,
  referenceNumber,
  serialNumber,
  onSave,
  onClose,
}: {
  itemName: string;
  tracking: any;
  referenceNumber: string;
  serialNumber: string;
  onSave: (shipment: any) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    number: tracking?.number || "",
    carrier: tracking?.carrier || "",
    note: tracking?.note || "",
    link: tracking?.link || "Track Package",
    referenceNumber: referenceNumber || "",
    serialNumber: serialNumber || "",
  });
  const canSave = Boolean(
    form.referenceNumber.trim() &&
    form.serialNumber.trim() &&
    (form.number.trim() || form.carrier.trim()),
  );
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 460, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>Complete Shipment Details</div>
            <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>{itemName}</div>
            <div style={{ fontSize: 11, color: "#6b7280", marginTop: 4 }}>
              Reference No., Serial No., and a tracking number or carrier are required.
            </div>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 14 }}>
          {([
            ["referenceNumber", "Reference No"],
            ["serialNumber", "Serial No"],
          ] as const).map(([key, label]) => (
            <div key={key}>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>{label} *</label>
              <input
                value={form[key]}
                onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                placeholder={`Enter ${label.toLowerCase()}`}
                required
                style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box" }}
              />
            </div>
          ))}
          {([
            ["number", "Tracking Number", "e.g. 1Z999AA1234567890"],
            ["carrier", "Carrier", "e.g. UPS, FedEx, DHL"],
            ["note", "Note", "e.g. Shipped on Apr 17, 2026"],
            ["link", "Link Label / URL", "e.g. https://... or Track Package"],
          ] as [string, string, string][]).map(([key, label, placeholder]) => (
            <div key={key}>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>{label}</label>
              <input
                value={form[key as keyof typeof form]}
                onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                placeholder={placeholder}
                style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box" }}
              />
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Cancel</button>
          <button
            onClick={() => {
              if (!canSave) return;
              onSave({ ...form, link: form.link || "Track Package" });
              onClose();
            }}
            disabled={!canSave}
            data-confirmation-skip=""
            style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: canSave ? "#2563eb" : "#93c5fd", color: "#fff", cursor: canSave ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}
          >
            Save &amp; Mark Shipped
          </button>
        </div>
      </div>
    </div>
  );
}

function DeliveredConfirmationModal({ subject, onConfirm, onClose }: { subject: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 700, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 420, boxShadow: "0 12px 44px rgba(0,0,0,0.22)", overflow: "hidden" }}>
        <div style={{ padding: "18px 22px", borderBottom: "1px solid #f3f4f6", fontSize: 15, fontWeight: 700 }}>
          Mark {subject} as Delivered?
        </div>
        <div style={{ padding: "20px 22px 8px" }}>
          <div style={{ fontSize: 14, color: "#374151", marginBottom: 10 }}>
            Are you sure you want to mark this {subject} as <b>Delivered</b>?
          </div>
          <div style={{ background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: 7, padding: "10px 14px", fontSize: 13, color: "#9a3412" }}>
            Delivered is a final status and cannot be replaced. Documents and Notes become read-only, but existing files and conversation history remain available.
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "20px 22px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Keep Open</button>
          <button onClick={() => { onConfirm(); onClose(); }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: "#16a34a", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Confirm Delivered</button>
        </div>
      </div>
    </div>
  );
}

// ── Doc Actions Menu ──────────────────────────────────────────────────────────
function DocActionsMenu({ onDownload, onDelete }: { onDownload: () => void; onDelete?: () => void }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        btnRef.current && !btnRef.current.contains(e.target as Node) &&
        menuRef.current && !menuRef.current.contains(e.target as Node)
      ) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleOpen = () => {
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, left: r.right - 150 });
    }
    setOpen(v => !v);
  };

  return (
    <>
      <button
        ref={btnRef}
        onClick={handleOpen}
        style={{ background: "none", border: "none", cursor: "pointer", padding: "4px 8px", borderRadius: 6, color: "#6b7280", fontSize: 20, lineHeight: 1, display: "flex", alignItems: "center" }}
      >
        ⋮
      </button>
      {open && (
        <div
          ref={menuRef}
          style={{ position: "fixed", top: pos.top, left: pos.left, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 9, boxShadow: "0 4px 20px rgba(0,0,0,0.14)", zIndex: 9999, minWidth: 150, overflow: "hidden" }}
        >
          <button onClick={() => { onDownload(); setOpen(false); }} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", padding: "10px 16px", border: "none", background: "none", textAlign: "left", cursor: "pointer", fontSize: 13.5, fontFamily: "inherit", color: "#374151" }}>
            ⬇ Download
          </button>
          {onDelete && (
            <button onClick={() => { onDelete(); setOpen(false); }} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", padding: "10px 16px", border: "none", background: "none", textAlign: "left", cursor: "pointer", fontSize: 13.5, fontFamily: "inherit", color: "#dc2626" }}>
              🗑 Delete
            </button>
          )}
        </div>
      )}
    </>
  );
}

// ── Upload Document Modal ─────────────────────────────────────────────────────
function UploadDocumentModal({ onSave, onClose }: { onSave: (doc: any) => void; onClose: () => void }) {
  const [form, setForm] = useState({ name: "", type: "Order Confirmation", uploadedBy: "", file: null as File | null });
  const fileRef = useRef<HTMLInputElement>(null);

  const DOC_TYPES = ["Order Confirmation", "Invoice", "Packing Slip", "Delivery Note", "Contract", "Other"];

  const handleSubmit = () => {
    const fileName = form.file ? form.file.name : form.name.trim();
    if (!fileName || !form.uploadedBy.trim()) return;
    const ext = fileName.split(".").pop()?.toLowerCase() || "file";
    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " " +
      now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    onSave({ id: "d" + Date.now(), name: fileName, ext, type: form.type, uploadedBy: form.uploadedBy.trim(), uploadedOn: dateStr });
    onClose();
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 480, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <span style={{ fontSize: 15, fontWeight: 700 }}>Upload Document</span>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 14 }}>
          {/* File picker */}
          <div>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>File</label>
            <div
              onClick={() => fileRef.current?.click()}
              style={{ border: "2px dashed #d1d5db", borderRadius: 8, padding: "20px", textAlign: "center", cursor: "pointer", background: "#f9fafb" }}
            >
              {form.file ? (
                <div style={{ fontSize: 13.5, fontWeight: 500, color: "#374151" }}>📄 {form.file.name}</div>
              ) : (
                <>
                  <div style={{ fontSize: 22, marginBottom: 4 }}>📁</div>
                  <div style={{ fontSize: 13, color: "#6b7280" }}>Click to choose a file</div>
                </>
              )}
              <input
                ref={fileRef}
                type="file"
                style={{ display: "none" }}
                onChange={e => {
                  const f = e.target.files?.[0] || null;
                  setForm(prev => ({ ...prev, file: f, name: f?.name || prev.name }));
                }}
              />
            </div>
          </div>
          {/* Document type */}
          <div>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Document Type</label>
            <select
              value={form.type}
              onChange={e => setForm(f => ({ ...f, type: e.target.value }))}
              style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit" }}
            >
              {DOC_TYPES.map(t => <option key={t}>{t}</option>)}
            </select>
          </div>
          {/* Uploaded By */}
          <div>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Uploaded By</label>
            <input
              value={form.uploadedBy}
              onChange={e => setForm(f => ({ ...f, uploadedBy: e.target.value }))}
              placeholder="Your name"
              style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box" }}
            />
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Cancel</button>
          <button
            onClick={handleSubmit}
            disabled={!form.file && !form.name.trim()}
            style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: (!form.file && !form.name.trim()) ? "#93c5fd" : "#2563eb", color: "#fff", cursor: (!form.file && !form.name.trim()) ? "not-allowed" : "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}
          >
            Upload
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Provisioned Details Modal ────────────────────────────────────────────────
function ProvisionedDetailsModal({
  itemName,
  uploadedBy,
  onSave,
  onClose,
}: {
  itemName: string;
  uploadedBy: string;
  onSave: (payload: {
    provisioningDetails: {
      method: "activated" | "key_received_via_mail";
      howActivated?: string;
      activatedAt?: string;
      notes?: string;
      documentName?: string;
      savedAt: string;
    };
    document?: any;
  }) => void;
  onClose: () => void;
}) {
  const [method, setMethod] = useState<"activated" | "key_received_via_mail">("activated");
  const [howActivated, setHowActivated] = useState("");
  const [activatedAt, setActivatedAt] = useState(() => new Date().toISOString().split("T")[0]);
  const [activationNotes, setActivationNotes] = useState("");
  const [mailDetails, setMailDetails] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileDataUrl, setFileDataUrl] = useState<string>("");
  const [validationError, setValidationError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (selected: File | null) => {
    setValidationError("");
    setFile(selected);
    setFileDataUrl("");
    if (!selected) return;
    if (selected.size > 4 * 1024 * 1024) {
      const msg = "Selected file exceeds 4 MB. Please upload a smaller file (under 4 MB) so it can be saved.";
      setValidationError(msg);
      toast.error(msg);
      setFile(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setFileDataUrl(reader.result);
      }
    };
    reader.onerror = () => {
      const msg = "Could not read the selected file. Please choose another file.";
      setValidationError(msg);
      toast.error(msg);
    };
    reader.readAsDataURL(selected);
  };

  const handleSubmit = () => {
    if (method === "activated") {
      if (!howActivated.trim()) {
        const msg = "Please enter how the product was activated (How was it activated? *).";
        setValidationError(msg);
        toast.error(msg);
        return;
      }
      if (!activatedAt.trim()) {
        const msg = "Please select the activation date (When was it done? *).";
        setValidationError(msg);
        toast.error(msg);
        return;
      }
    } else {
      if (!mailDetails.trim()) {
        const msg = "Please enter Key / Mail Details * before saving.";
        setValidationError(msg);
        toast.error(msg);
        return;
      }
      if (!file) {
        const msg = "Please upload the license / key file (Upload File *) before saving.";
        setValidationError(msg);
        toast.error(msg);
        return;
      }
      if (!fileDataUrl) {
        const msg = "File is still loading or could not be read. Please wait a moment or re-select the file.";
        setValidationError(msg);
        toast.error(msg);
        return;
      }
    }
    setValidationError("");

    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " " +
      now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });

    if (method === "activated") {
      onSave({
        provisioningDetails: {
          method: "activated",
          howActivated: howActivated.trim(),
          activatedAt: activatedAt.trim(),
          notes: activationNotes.trim() || undefined,
          savedAt: dateStr,
        },
      });
      return;
    }

    const fileName = file!.name;
    const ext = fileName.split(".").pop()?.toLowerCase() || "file";
    onSave({
      provisioningDetails: {
        method: "key_received_via_mail",
        notes: mailDetails.trim(),
        documentName: fileName,
        savedAt: dateStr,
      },
      document: {
        id: "d" + Date.now(),
        name: fileName,
        ext,
        type: "License / Activation Key",
        uploadedBy: uploadedBy.trim() || "Vendor",
        uploadedOn: dateStr,
        dataUrl: fileDataUrl,
      },
    });
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 550, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 520, maxWidth: "100%", boxShadow: "0 8px 40px rgba(0,0,0,0.2)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#111827" }}>Provisioning Details</div>
            <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>{itemName}</div>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>

        <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 16 }}>
          {/* 2 Options */}
          <div>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 8 }}>Select Provisioning Method *</label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <button
                type="button"
                onClick={() => { setMethod("activated"); setValidationError(""); }}
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: method === "activated" ? "2px solid #2563eb" : "1px solid #d1d5db",
                  background: method === "activated" ? "#eff6ff" : "#fff",
                  color: method === "activated" ? "#1d4ed8" : "#374151",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  textAlign: "left",
                }}
              >
                <div>Activated</div>
                <div style={{ fontSize: 11, fontWeight: 400, color: "#6b7280", marginTop: 2 }}>Enter activation method &amp; date</div>
              </button>
              <button
                type="button"
                onClick={() => { setMethod("key_received_via_mail"); setValidationError(""); }}
                style={{
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: method === "key_received_via_mail" ? "2px solid #2563eb" : "1px solid #d1d5db",
                  background: method === "key_received_via_mail" ? "#eff6ff" : "#fff",
                  color: method === "key_received_via_mail" ? "#1d4ed8" : "#374151",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  textAlign: "left",
                }}
              >
                <div>Key received via mail</div>
                <div style={{ fontSize: 11, fontWeight: 400, color: "#6b7280", marginTop: 2 }}>Enter details &amp; upload key file</div>
              </button>
            </div>
          </div>

          {method === "activated" ? (
            <>
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>How was it activated? *</label>
                <input
                  value={howActivated}
                  onChange={e => { setHowActivated(e.target.value); setValidationError(""); }}
                  placeholder="e.g. Vendor Admin Portal, Tenant Assignment, SSO..."
                  style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box" }}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>When was it done? *</label>
                <input
                  type="date"
                  value={activatedAt}
                  onChange={e => { setActivatedAt(e.target.value); setValidationError(""); }}
                  style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box" }}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Activation Details / Notes</label>
                <textarea
                  rows={3}
                  value={activationNotes}
                  onChange={e => setActivationNotes(e.target.value)}
                  placeholder="Enter any additional activation details, tenant ID, or confirmation reference..."
                  style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box", resize: "vertical" }}
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Key / Mail Details *</label>
                <textarea
                  rows={3}
                  value={mailDetails}
                  onChange={e => { setMailDetails(e.target.value); setValidationError(""); }}
                  placeholder="Enter key details, sender email, license notes, or instructions..."
                  style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", boxSizing: "border-box", resize: "vertical" }}
                />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Upload File *</label>
                <div
                  onClick={() => fileRef.current?.click()}
                  style={{ border: "2px dashed #d1d5db", borderRadius: 8, padding: "18px", textAlign: "center", cursor: "pointer", background: "#f9fafb" }}
                >
                  {file ? (
                    <div style={{ fontSize: 13, fontWeight: 500, color: "#15803d" }}>📄 {file.name}</div>
                  ) : (
                    <>
                      <div style={{ fontSize: 20, marginBottom: 4 }}>📁</div>
                      <div style={{ fontSize: 13, color: "#6b7280" }}>Click to choose a file to attach to Documents</div>
                    </>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    style={{ display: "none" }}
                    onChange={e => handleFileChange(e.target.files?.[0] || null)}
                  />
                </div>
              </div>
            </>
          )}
          {validationError && (
            <div style={{ padding: "10px 12px", borderRadius: 7, background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", fontSize: 12.5, fontWeight: 600 }}>
              {validationError}
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px", borderTop: "1px solid #f3f4f6" }}>
          <button type="button" onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>
            Cancel
          </button>
          <button
            type="button"
            data-confirmation-skip
            onClick={handleSubmit}
            style={{
              flex: 1,
              padding: "9px 0",
              border: "none",
              borderRadius: 7,
              background: "#2563eb",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: 13,
              fontFamily: "inherit",
            }}
          >
            Save Details
          </button>
        </div>
      </div>
    </div>
  );
}
function StatusDropdown({ status, onChange, disabled, allowCancel = true, digital = false, quantity, blockDelivered = false }: { status: string; onChange: (s: string) => void; disabled?: boolean; allowCancel?: boolean; digital?: boolean; quantity?: number | string; blockDelivered?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const baseStatus = String(status || "").replace(/\s+\([^)]*\)$/, "");
  const s = STATUS_STYLE[status] || STATUS_STYLE[baseStatus] || STATUS_STYLE["Pending"];
  const statusSequence = digital
    ? getVendorDigitalFulfillmentStatusSequence(quantity)
    : ITEM_STATUS_SEQUENCE;
  const canPartiallyProvision = Number.isInteger(Number(quantity)) && Number(quantity) > 1;
  const physicalNextStatus: Record<string, string> = {
    Pending: "Processing",
    Confirmed: "Processing",
    Processing: "Pending Shipping",
    "Pending Shipping": "Shipped",
    "Partially Shipped": "Shipped",
    Shipped: "Delivered",
    "Partially Delivered": "Delivered",
  };
  const currentStatusIndex = digital
    ? getVendorDigitalFulfillmentStatusIndex(status, quantity)
    : ITEM_STATUS_SEQUENCE.indexOf(baseStatus);
  const nextStatus = digital
    ? currentStatusIndex >= 0
      ? statusSequence.slice(currentStatusIndex + 1).find(stage =>
        stage !== "Partially Provisioned" || canPartiallyProvision
      )
      : statusSequence[0]
    : physicalNextStatus[baseStatus];
  const itemStatuses = Array.from(new Set([
    ...(nextStatus ? [nextStatus] : []),
    ...(digital && baseStatus === "Provisioning" && canPartiallyProvision ? ["Provisioned"] : []),
    status,
    ...(allowCancel ? ["Cancelled"] : []),
  ])).filter(option =>
    (option !== "Cancelled" || allowCancel) &&
    option !== "Partially Shipped" &&
    option !== "Partially Delivered"
  );

  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const hasActionableOption = itemStatuses.some(opt => opt !== status);

  if (disabled || !hasActionableOption) {
    return (
      <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-start", gap: 1, padding: "4px 10px", borderRadius: 14, fontSize: 12.5, fontWeight: 500, background: s.bg, color: s.color, border: `1px solid ${s.border}`, opacity: 0.7 }}>
        <span>{status}</span>
        {digital && status === "Validated" && (
          <span style={{ fontSize: 10, fontWeight: 400, opacity: 0.9 }}>(Ready to move for clients)</span>
        )}
      </span>
    );
  }

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button
        onClick={() => setOpen(v => !v)}
        style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 10px", borderRadius: 14, fontSize: 12.5, fontWeight: 500, background: s.bg, color: s.color, border: `1px solid ${s.border}`, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}
      >
        <span style={{ display: "inline-flex", flexDirection: "column", lineHeight: 1.2 }}>
          <span>{status}</span>
          {digital && status === "Validated" && (
            <span style={{ fontSize: 10, fontWeight: 400 }}>(Ready to move for clients)</span>
          )}
        </span>
        <span>▾</span>
      </button>
      {open && (
        <div style={{ position: "absolute", left: 0, top: "calc(100% + 4px)", background: "#fff", border: "1px solid #e5e7eb", borderRadius: 9, boxShadow: "0 4px 16px rgba(0,0,0,0.12)", zIndex: 200, minWidth: 190, overflow: "hidden" }}>
          {itemStatuses.map(opt => {
            const isCurrent = opt === status;
            return (
              <button
                key={opt}
                type="button"
                disabled={isCurrent}
                onClick={() => {
                  if (isCurrent) return;
                  onChange(opt);
                  setOpen(false);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  width: "100%",
                  padding: "9px 14px",
                  border: "none",
                  background: isCurrent ? "#f9fafb" : "none",
                  textAlign: "left",
                  cursor: isCurrent ? "not-allowed" : "pointer",
                  opacity: isCurrent ? 0.55 : 1,
                  fontSize: 13,
                  fontFamily: "inherit",
                  color: isCurrent ? "#9ca3af" : "#374151",
                  fontWeight: isCurrent ? 600 : 400,
                }}
              >
                <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.25 }}>
                  <span>{opt}</span>
                  {digital && opt === "Validated" && (
                    <span style={{ fontSize: 10.5, fontWeight: 400, color: isCurrent ? "#9ca3af" : "#6b7280" }}>
                      (Ready to move for clients)
                    </span>
                  )}
                </span>
                {isCurrent && <span>✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Assign / Reassign Purchase Order Modal ───────────────────────────────────
function ReassignPOModal({ data, onSave, onClose }: { data: any; onSave: (d: any) => void; onClose: () => void }) {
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
        // Fallback to local users store when offline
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
  const wasAssigned = !isPlaceholderAssignee(data?.assignedTo);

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
    const initials = (selectedName || "U")
      .split(" ")
      .filter(Boolean)
      .map(w => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";
    setForm(f => ({
      ...f,
      assignedTo: selectedName,
      initials,
      role: matchedUser ? (matchedUser.role || "") : (selectedName ? f.role : ""),
    }));
  };

  const handleSave = () => {
    const assignedTo = (form.assignedTo || "").trim() || "Unassigned";
    const initials = assignedTo
      .split(" ")
      .filter(Boolean)
      .map((w: string) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";
    onSave({
      ...form,
      assignedTo,
      initials,
      role: (form.role || "").trim() || "—",
    });
    onClose();
  };

  const fieldInputSt: React.CSSProperties = {
    width: "100%",
    padding: "8px 10px",
    border: "1px solid #d1d5db",
    borderRadius: 7,
    fontSize: 13,
    fontFamily: "inherit",
    boxSizing: "border-box",
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 440, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <span style={{ fontSize: 15, fontWeight: 700 }}>{wasAssigned ? "Reassign Purchase Order" : "Assign Purchase Order"}</span>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <label htmlFor="po-assignment-user" style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Assigned To</label>
            <select
              id="po-assignment-user"
              value={form.assignedTo}
              onChange={e => handleAssignedToChange(e.target.value)}
              style={{ ...fieldInputSt, background: "#fff", cursor: "pointer" }}
            >
              <option value="">Select user</option>
              {userOptions.map(u => (
                <option key={u.id} value={u.name}>
                  {u.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="po-assignment-role" style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Role</label>
            <input
              id="po-assignment-role"
              value={form.role}
              onChange={e => setForm(f => ({ ...f, role: e.target.value }))}
              style={fieldInputSt}
            />
          </div>
          <div>
            <label htmlFor="po-assignment-notes" style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Notes</label>
            <textarea
              id="po-assignment-notes"
              value={form.notes}
              onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
              rows={3}
              style={{ ...fieldInputSt, resize: "vertical" }}
            />
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Cancel</button>
          <button onClick={handleSave} data-confirmation-skip="" style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>{wasAssigned ? "Save Reassignment" : "Assign PO"}</button>
        </div>
      </div>
    </div>
  );
}

interface EligibleRtvOption {
  returnRequestId: string;
  returnNumber: string;
  returnRequestItemId: string;
  subOrderId: string;
  productName: string;
  resellableQty: number;
  damagedQty: number;
  alreadyRtvQty: number;
  availableQty: number;
}

function ReturnToVendorModal({
  itemName,
  options,
  isSubmitting,
  onConfirm,
  onClose,
}: {
  itemName: string;
  options: EligibleRtvOption[];
  isSubmitting: boolean;
  onConfirm: (payload: { returnRequestItemId: string; qty: number; reason: string; idempotencyKey: string }) => void;
  onClose: () => void;
}) {
  const [selectedItemId, setSelectedItemId] = useState<string>(options[0]?.returnRequestItemId || "");
  const selected = options.find((o) => o.returnRequestItemId === selectedItemId) || options[0];
  const [qtyInput, setQtyInput] = useState<string>(String(selected?.availableQty || 1));
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submissionKey] = useState(() => `rtv_ui_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

  const parsedQty = Number(qtyInput);
  const maxQty = selected?.availableQty || 0;
  const qtyValid = Number.isInteger(parsedQty) && parsedQty >= 1 && parsedQty <= maxQty;
  const ok = Boolean(selected && maxQty > 0 && qtyValid && reason.trim().length > 0 && confirmed && !isSubmitting);

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 550, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
      onClick={isSubmitting ? undefined : onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: "#fff", borderRadius: 12, width: 460, maxWidth: "100%", boxShadow: "0 8px 40px rgba(0,0,0,0.2)", overflow: "hidden" }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: "#111827" }}>Return to Vendor (RTV)</span>
          <button type="button" disabled={isSubmitting} onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 13, color: "#4b5563" }}>
            Item: <strong>{itemName}</strong>
          </div>
          {options.length > 1 && (
            <div>
              <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 4 }}>
                Inspected Return Item
              </label>
              <select
                value={selected?.returnRequestItemId || ""}
                onChange={(e) => {
                  const next = options.find((o) => o.returnRequestItemId === e.target.value);
                  setSelectedItemId(e.target.value);
                  if (next) setQtyInput(String(next.availableQty));
                }}
                style={{ width: "100%", border: "1px solid #d1d5db", borderRadius: 7, padding: "8px 10px", fontSize: 13 }}
              >
                {options.map((opt) => (
                  <option key={opt.returnRequestItemId} value={opt.returnRequestItemId}>
                    {opt.returnNumber} — {opt.availableQty} available ({opt.resellableQty} resellable, {opt.damagedQty} damaged)
                  </option>
                ))}
              </select>
            </div>
          )}
          {selected && (
            <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: "10px 12px", fontSize: 12.5, color: "#334155" }}>
              <div>Return Ref: <strong>{selected.returnNumber}</strong></div>
              <div>Available Inspected Qty: <strong>{selected.availableQty}</strong> (Resellable: {selected.resellableQty}, Damaged: {selected.damagedQty}, Already RTV: {selected.alreadyRtvQty})</div>
            </div>
          )}
          <div>
            <label htmlFor="rtv-qty-input" style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 4 }}>
              Return Quantity *
            </label>
            <input
              id="rtv-qty-input"
              type="number"
              min={1}
              max={maxQty}
              step={1}
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              style={{ width: "100%", border: `1px solid ${qtyValid ? "#d1d5db" : "#ef4444"}`, borderRadius: 7, padding: "8px 10px", fontSize: 13, boxSizing: "border-box" }}
            />
            {!qtyValid && (
              <div style={{ fontSize: 11.5, color: "#dc2626", marginTop: 4 }}>
                Enter a whole number between 1 and {maxQty}.
              </div>
            )}
          </div>
          <div>
            <label htmlFor="rtv-reason-input" style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 4 }}>
              RTV Reason *
            </label>
            <textarea
              id="rtv-reason-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Enter reason for returning inspected goods to vendor..."
              rows={3}
              style={{ width: "100%", border: "1px solid #d1d5db", borderRadius: 7, padding: "8px 10px", fontSize: 13, resize: "vertical", boxSizing: "border-box" }}
            />
          </div>
          <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, color: "#374151", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span>I confirm returning these inspected units to the vendor and updating vendor stock.</span>
          </label>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "14px 22px", borderTop: "1px solid #f3f4f6" }}>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13 }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!ok}
            onClick={() => {
              if (!ok || !selected) return;
              onConfirm({
                returnRequestItemId: selected.returnRequestItemId,
                qty: parsedQty,
                reason: reason.trim(),
                idempotencyKey: `${submissionKey}_${selected.returnRequestItemId}`,
              });
            }}
            style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: ok ? "#2563eb" : "#93c5fd", color: "#fff", cursor: ok ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13 }}
          >
            {isSubmitting ? "Submitting..." : "Confirm Return to Vendor"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Cancel Item Status Modal ──────────────────────────────────────────────────
function CancelItemStatusModal({ itemName, onConfirm, onClose }: { itemName: string; onConfirm: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const ok = reason.trim().length > 0;
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 440, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: "#dc2626" }}>Cancel Item</span>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "20px 22px" }}>
          <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.6, marginBottom: 16 }}>
            Are you sure you want to mark <strong>{itemName}</strong> as cancelled? Once cancelled, this item's status cannot be changed further.
          </div>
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
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Keep Item</button>
          <button onClick={() => { if (!ok) return; onConfirm(reason.trim()); onClose(); }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: ok ? "#dc2626" : "#fca5a5", color: "#fff", cursor: ok ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit", transition: "background 0.15s" }}>Yes, Cancel Item</button>
        </div>
      </div>
    </div>
  );
}

// ── Cancel PO Modal ───────────────────────────────────────────────────────────
function CancelPOModal({ poNumber, onConfirm, onClose }: { poNumber: string; onConfirm: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const ok = reason.trim().length > 0;
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 440, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: "#dc2626" }}>Cancel Purchase Order</span>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "20px 22px" }}>
          <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.6, marginBottom: 16 }}>
            Are you sure you want to cancel <strong>{poNumber}</strong>? This action cannot be undone and the vendor will be notified.
          </div>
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
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Keep PO</button>
          <button onClick={() => { if (!ok) return; onConfirm(reason.trim()); onClose(); }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: ok ? "#dc2626" : "#fca5a5", color: "#fff", cursor: ok ? "pointer" : "not-allowed", fontWeight: 600, fontSize: 13, fontFamily: "inherit", transition: "background 0.15s" }}>Cancel PO</button>
        </div>
      </div>
    </div>
  );
}

// ── Add Note Modal ────────────────────────────────────────────────────────────
function AddNoteModal({ onSave, onClose }: { onSave: (text: string, vis: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [vis, setVis] = useState("Internal Note");
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#fff", borderRadius: 12, width: 480, boxShadow: "0 8px 40px rgba(0,0,0,0.18)", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 22px", borderBottom: "1px solid #f3f4f6" }}>
          <span style={{ fontSize: 15, fontWeight: 700 }}>Add Note</span>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}>×</button>
        </div>
        <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Note</label>
            <textarea value={text} onChange={e => setText(e.target.value)} rows={4} placeholder="Enter your note..." style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit", resize: "vertical", boxSizing: "border-box" }} />
          </div>
          <div>
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#374151", marginBottom: 5 }}>Visibility</label>
            <select value={vis} onChange={e => setVis(e.target.value)} style={{ width: "100%", padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 7, fontSize: 13, fontFamily: "inherit" }}>
              <option>Internal Note</option>
              <option>Vendor Visible</option>
            </select>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "12px 22px 20px" }}>
          <button onClick={onClose} style={{ flex: 1, padding: "9px 0", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Cancel</button>
          <button onClick={() => { if (text.trim()) { onSave(text.trim(), vis); onClose(); } }} style={{ flex: 1, padding: "9px 0", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>Save Note</button>
        </div>
      </div>
    </div>
  );
}

// ── Stepper ───────────────────────────────────────────────────────────────────
function Stepper({ currentStatus }: { currentStatus: string }) {
  const steps = STEPPER_STEPS;
  const currentIdx = currentStatus === "Pending" ? -1 : Math.max(0, steps.indexOf(currentStatus));
  const dates: Record<string, string> = {};

  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 0, flex: 1 }}>
      {steps.map((step, i) => {
        const done = i < currentIdx;
        const active = i === currentIdx;
        return (
          <div key={step} style={{ display: "flex", alignItems: "flex-start", flex: 1 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", width: "100%" }}>
                {i > 0 && <div style={{ flex: 1, height: 2, background: done || active ? "#22c55e" : "#e5e7eb", marginTop: 0 }} />}
                <div style={{ width: 32, height: 32, borderRadius: "50%", background: done ? "#22c55e" : active ? "#3b82f6" : "#e5e7eb", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 14 }}>
                  {done ? <span style={{ color: "#fff", fontSize: 14 }}>✓</span> : active ? <span style={{ fontSize: 16 }}>🚚</span> : <span style={{ fontSize: 14 }}>🔔</span>}
                </div>
                {i < steps.length - 1 && <div style={{ flex: 1, height: 2, background: done ? "#22c55e" : "#e5e7eb" }} />}
              </div>
              <div style={{ marginTop: 6, textAlign: "center" }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: done || active ? "#111827" : "#9ca3af" }}>{step}</div>
                <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 1 }}>{dates[step]}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Update Status Dropdown ────────────────────────────────────────────────────
function UpdateStatusDropdown({ current, onChange }: { current: string; onChange: (s: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const opts = Array.from(new Set([
    ...ORDER_FULFILLMENT_STATUSES,
    current,
  ])).filter(status =>
    status !== "Delivered" ||
    current === "Shipped" ||
    current === "Partially Delivered" ||
    current === "Delivered"
  );

  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button onClick={() => setOpen(v => !v)} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 18px", border: "1px solid #2563eb", borderRadius: 8, background: "#fff", color: "#2563eb", cursor: "pointer", fontWeight: 600, fontSize: 13.5, fontFamily: "inherit" }}>
        Update Status ▾
      </button>
      {open && (
        <div style={{ position: "absolute", bottom: 44, right: 0, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 9, boxShadow: "0 4px 16px rgba(0,0,0,0.12)", zIndex: 100, minWidth: 180, overflow: "hidden" }}>
          {opts.map(opt => (
            <button key={opt} onClick={() => { onChange(opt); setOpen(false); }} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", padding: "10px 16px", border: "none", background: opt === current ? "#eff6ff" : "none", textAlign: "left", cursor: "pointer", fontSize: 13.5, fontFamily: "inherit", color: opt === current ? "#2563eb" : "#374151", fontWeight: opt === current ? 600 : 400 }}>
              {opt} {opt === current && <span>✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Convert StoredPO → detail page shape ──────────────────────────────────────
function storedPOToDetail(po: StoredPO, masterOrder?: { cartItems?: any[] } | null) {
  const fmtINR = (n: number) =>
    "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dateObj = new Date(po.createdOn);
  const dateDisp =
    dateObj.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) +
    " " +
    dateObj.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  return {
    poNumber: po.poNumber,
    // Procurement lifecycle (Draft/Confirmed) remains stored separately.
    // The visible order status is always derived from line-item fulfillment.
    status: derivePOFulfillmentStatus(po),
    lifecycleStatus: po.status,
    createdOn: dateDisp,
    vendorName: po.vendorName,
    linkedMasterOrder: po.orderId,
    totalItems: 1,
    totalAmount: fmtINR(po.grandTotal),
    orderDate: dateDisp,
    vendor: {
      name: po.vendorName,
      contactPerson: po.vendorContact || "—",
      email: po.vendorEmail || "—",
      phone: po.vendorPhone || "—",
    },
    shipping: {
      address: [po.vendorAddressLine1, po.vendorCity, po.vendorState].filter(Boolean).join(", ") || "—",
      deliveryMethod: "Direct Delivery",
      requestedDelivery: po.requestedDelivery || "Within 30 days",
    },
    billing: {
      address: "No. 41/1, 2nd Floor, 10th Cross, Bangalore 560027",
      paymentTerms: po.paymentTerms,
      paymentMethod: "Bank Transfer",
    },
    assignment: (() => {
      const savedAssignment = (po.metadata as Record<string, any> | undefined)?.assignment;
      if (savedAssignment && typeof savedAssignment === "object" && savedAssignment.assignedTo) {
        const name = String(savedAssignment.assignedTo);
        return {
          assignedTo: name,
          initials: String(savedAssignment.initials || name.split(/\s+/).map((p: string) => p[0] || "").join("").slice(0, 2).toUpperCase() || "UN"),
          role: String(savedAssignment.role || "—"),
          assignedOn: String(savedAssignment.assignedOn || dateDisp),
          notes: String(savedAssignment.notes || "Handles vendor coordination and purchase order fulfillment."),
        };
      }
      return {
        assignedTo: "Unassigned",
        initials: "UN",
        role: "—",
        assignedOn: dateDisp,
        notes: "Awaiting purchase order assignment.",
      };
    })(),
    items:
      po.items && po.items.length > 0
        ? po.items.map((li, i) => {
          const orderItemMatch = (masterOrder?.cartItems || []).find(
            (ci) =>
              (li.subOrderId && ci.subOrderId === li.subOrderId) ||
              (li.productCode && (ci.skuCode === li.productCode || ci.masterProductCode === li.productCode)) ||
              normalizeCatalogProductName(ci.name) === normalizeCatalogProductName(li.item),
          );
          const catalogProducts = getCatalogProducts();
          const catalogMatch = catalogProducts.find(
            (cp) =>
              (li.productCode && (cp.skuCode === li.productCode || cp.masterProductCode === li.productCode)) ||
              normalizeCatalogProductName(cp.productName) === normalizeCatalogProductName(li.item),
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
          const mergedSpecs =
            Array.isArray(li.specs) && li.specs.length > 0
              ? li.specs
              : Array.isArray(orderItemMatch?.specs) && orderItemMatch.specs.length > 0
                ? orderItemMatch.specs
                : catalogSpecs;
          const mergedConfig =
            li.configuration && Object.keys(li.configuration).length > 0
              ? li.configuration
              : (orderItemMatch?.configuration || {});
          return {
            id: `i${i + 1}`,
            num: i + 1,
            subOrderId: li.subOrderId,
            name: li.item,
            image: "📦",
            category: (li as any).category || orderItemMatch?.category || catalogMatch?.category || "",
            productCode: li.productCode || orderItemMatch?.masterProductCode || orderItemMatch?.skuCode || catalogMatch?.masterProductCode || catalogMatch?.skuCode || "",
            description: (li as any).description || orderItemMatch?.description || catalogMatch?.description || "",
            referenceNumber: li.referenceNumber || "",
            serialNumber: li.serialNumber || "",
            specs: mergedSpecs,
            configuration: mergedConfig,
            configurationPriceAdjustment: li.configurationPriceAdjustment || orderItemMatch?.configurationPriceAdjustment || 0,
            productType: li.productType,
            physicalType: (li as any).physicalType,
            commercialTerms: li.commercialTerms,
            qty: li.qty,
            unitPrice: fmtINR(li.unitPrice),
            total: fmtINR(li.lineSubtotal),
            status: po.status === "Cancelled"
              ? "Cancelled"
              : (po.status === "Draft"
                ? "Pending"
                : ((!li.status || li.status === "Pending" || li.status === "Confirmed")
                  ? "Processing"
                  : (li.status || getPODisplayStatus(po.status)))),
            expectedDelivery: po.requestedDelivery || "Within 30 days",
            tracking: li.tracking || null,
            cancelReason: li.cancelReason,
            provisioningDetails: li.provisioningDetails,
          };
        })
        : [
          {
            id: "i1",
            num: 1,
            subOrderId: po.subOrderId,
            name: po.item,
            image: "📦",
            referenceNumber: po.referenceNumber || "",
            serialNumber: po.serialNumber || "",
            specs: po.specs || [],
            commercialTerms: undefined,
            qty: po.qty,
            unitPrice: fmtINR(po.unitPrice),
            total: fmtINR(po.subtotal),
            status: po.status === "Cancelled" ? "Cancelled" : getPODisplayStatus(po.status),
            expectedDelivery: po.requestedDelivery || "Within 30 days",
            tracking: null,
          },
        ],
    documents: po.documents || [],
    notes: po.notes || [],
    // keep subtotal rows for the footer
    _subtotal: po.subtotal,
    _sgstAmt: po.sgstAmt,
    _cgstAmt: po.cgstAmt,
    _grandTotal: po.grandTotal,
    _sgstPct: po.sgstPct,
    _cgstPct: po.cgstPct,
  };
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function VendorOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { orders: masterOrders, setOrders } = useMyOrders();

  const poKey = (id || "PO-10034").replace(/^vo-/i, "PO-");

  const [poLoadState, setPoLoadState] = useState<"loading" | "loaded" | "missing" | "error">(() =>
    getPOByNumber(poKey) ? "loaded" : "loading",
  );
  const [poLoadError, setPoLoadError] = useState("");
  const [poReloadNonce, setPoReloadNonce] = useState(0);
  const [isSavingPO, setIsSavingPO] = useState(false);

  const realPO: StoredPO | undefined = getPOByNumber(poKey);
  const linkedMasterOrder = masterOrders.find(order =>
    order.id === (realPO?.orderId || PO_DATA.default.linkedMasterOrder),
  );
  const initialData = realPO
    ? storedPOToDetail(realPO, linkedMasterOrder)
    : { ...PO_DATA.default, poNumber: poKey };
  const [hydratedMasterOrder, setHydratedMasterOrder] = useState<any | null>(null);
  const [catalogVersion, setCatalogVersion] = useState(0);

  useEffect(() => {
    const onCatalogUpdate = () => setCatalogVersion((v) => v + 1);
    window.addEventListener("catalogUpdated", onCatalogUpdate);
    if (!isCatalogHydrated()) {
      void hydrateMasterCatalogueFromSupabase()
        .then(() => setCatalogVersion((v) => v + 1))
        .catch(() => {});
    }
    return () => window.removeEventListener("catalogUpdated", onCatalogUpdate);
  }, []);
  const [confirmingPO, setConfirmingPO] = useState(false);
  const [confirmNowMs, setConfirmNowMs] = useState(() => Date.now());
  const effectiveMasterOrder = linkedMasterOrder || hydratedMasterOrder;
  const isMasterOrderCancelled = effectiveMasterOrder?.status === "Cancelled";

  const [orderStatus, setOrderStatus] = useState(initialData.status);
  const [items, setItems] = useState(initialData.items);
  const [documents, setDocuments] = useState(initialData.documents);
  const [notes, setNotes] = useState(initialData.notes);
  const [assignment, setAssignment] = useState(initialData.assignment);
  const [search, setSearch] = useState("");
  const [showCancelPO, setShowCancelPO] = useState(false);
  const [grnModalOpen, setGrnModalOpen] = useState(false);
  const [grnRecordedSubOrderIds, setGrnRecordedSubOrderIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!initialData.poNumber || !(await hasAuthenticatedSupabaseSession())) return;
        const grns = await loadGoodsReceiptsFromSupabase(initialData.poNumber);
        if (!active) return;
        const recorded = new Set<string>();
        for (const grn of grns) {
          if (grn.status === "Cancelled") continue;
          for (const gi of grn.goods_receipt_items ?? []) {
            if ((Number(gi.accepted_qty) || 0) + (Number(gi.rejected_qty) || 0) > 0) {
              recorded.add(gi.sub_order_id);
            }
          }
        }
        setGrnRecordedSubOrderIds(recorded);
      } catch {
        // Ignore when offline
      }
    })();
    return () => { active = false; };
  }, [initialData.poNumber]);
  const [showEditAssignment, setShowEditAssignment] = useState(false);
  const [poAutoAssignmentEnabled, setPoAutoAssignmentEnabled] = useState<boolean>(() =>
    Boolean(getLivePOAssignmentConfig()?.enabled),
  );
  const autoAssignedPoRef = useRef<string | null>(null);

  useEffect(() => {
    const sync = () => setPoAutoAssignmentEnabled(Boolean(getLivePOAssignmentConfig()?.enabled));
    sync();
    void hydrateLivePOAssignmentConfigFromSupabase()
      .then((cfg) => {
        if (cfg) setPoAutoAssignmentEnabled(Boolean(cfg.enabled));
      })
      .catch(() => undefined);
    window.addEventListener(PO_LIVE_ASSIGNMENT_UPDATED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PO_LIVE_ASSIGNMENT_UPDATED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const [noteText, setNoteText] = useState("");
  const [noteVisibility, setNoteVisibility] = useState("Internal Note");
  const [cancelled, setCancelled] = useState(false);
  const [poCancelReason, setPoCancelReason] = useState<string>(() => getPOByNumber(poKey)?.cancelReason || "");
  const [viewingProvisionDetails, setViewingProvisionDetails] = useState<{
    itemName: string;
    status: string;
    details: {
      method: "activated" | "key_received_via_mail";
      howActivated?: string;
      activatedAt?: string;
      notes?: string;
      documentName?: string;
      savedAt?: string;
    };
  } | null>(null);
  const [updateTrackingItem, setUpdateTrackingItem] = useState<{
    id: string;
    name: string;
    tracking: any;
    referenceNumber: string;
    serialNumber: string;
  } | null>(null);
  const [showUploadDocument, setShowUploadDocument] = useState(false);
  const [docsDropdownOpen, setDocsDropdownOpen] = useState(false);
  const [notesDropdownOpen, setNotesDropdownOpen] = useState(false);
  const [pendingItemCancel, setPendingItemCancel] = useState<{ id: string; name: string } | null>(null);
  const [pendingProvisionItem, setPendingProvisionItem] = useState<{ id: string; name: string } | null>(null);
  const [eligibleRtvBySubOrder, setEligibleRtvBySubOrder] = useState<Map<string, EligibleRtvOption[]>>(new Map());
  const [pendingRtvTarget, setPendingRtvTarget] = useState<{ subOrderId: string; itemName: string; options: EligibleRtvOption[] } | null>(null);
  const [isSubmittingRtv, setIsSubmittingRtv] = useState(false);

  const { authContext, user } = useAuth();
  const { hasPermission, getModulePermissions, isSuperAdmin } = usePermissions();
  const hasExplicitVendorOrdersPerm =
    Object.keys(getModulePermissions("platform_vendors_orders")).length > 0;
  const canViewVendorOrders =
    !authContext ||
    isSuperAdmin ||
    (hasExplicitVendorOrdersPerm
      ? hasPermission("platform_vendors_orders", "view")
      : hasPermission("purchase_orders", "view") || hasPermission("vendors", "view"));
  const canEditVendorOrdersRaw =
    !authContext ||
    isSuperAdmin ||
    (hasExplicitVendorOrdersPerm
      ? hasPermission("platform_vendors_orders", "edit")
      : hasPermission("purchase_orders", "edit") ||
      hasPermission("vendors", "edit"));
  const normalizedCurrentRole = String(user?.role || "").trim().toLowerCase();
  const canEditPOAssignment = Boolean(
    isSuperAdmin ||
    normalizedCurrentRole === "platform admin" ||
    normalizedCurrentRole === "system owner" ||
    normalizedCurrentRole === "super admin" ||
    user?.userType === "system_owner" ||
    hasPermission("vendor_order_reassignment", "edit") ||
    hasPermission("vendor_order_reassignment", "create") ||
    hasPermission("vendor_order_reassignment", "approve"),
  );

  const refreshEligibleRtvItems = async (targetOrderId?: string) => {
    const resolvedOrderId = targetOrderId || realPO?.orderId;
    if (!resolvedOrderId || !isSupabaseUuid(resolvedOrderId)) {
      setEligibleRtvBySubOrder(new Map());
      return;
    }
    try {
      const [returnRequests, movements] = await Promise.all([
        loadReturnRequestsFromSupabase(resolvedOrderId),
        loadReturnedInventoryMovementsFromSupabase(),
      ]);
      const rtvQtyByItemId = new Map<string, number>();
      for (const mv of movements) {
        if (mv.movement_type === "vendor_rtv") {
          rtvQtyByItemId.set(mv.return_request_item_id, (rtvQtyByItemId.get(mv.return_request_item_id) || 0) + Number(mv.quantity || 0));
        }
      }
      const nextMap = new Map<string, EligibleRtvOption[]>();
      for (const rr of returnRequests) {
        for (const rri of rr.return_request_items || []) {
          const inspectedTotal = Number(rri.accepted_resellable_qty || 0) + Number(rri.damaged_qty || 0);
          const alreadyRtvQty = rtvQtyByItemId.get(rri.id) || 0;
          const availableQty = Math.max(0, inspectedTotal - alreadyRtvQty);
          if (availableQty <= 0) continue;
          const list = nextMap.get(rri.sub_order_id) || [];
          list.push({
            returnRequestId: rr.id,
            returnNumber: rr.return_number,
            returnRequestItemId: rri.id,
            subOrderId: rri.sub_order_id,
            productName: rri.product_name,
            resellableQty: Number(rri.accepted_resellable_qty || 0),
            damagedQty: Number(rri.damaged_qty || 0),
            alreadyRtvQty,
            availableQty,
          });
          nextMap.set(rri.sub_order_id, list);
        }
      }
      setEligibleRtvBySubOrder(nextMap);
    } catch {
      // Non-fatal; RTV button remains hidden when return records cannot be loaded
    }
  };

  useEffect(() => {
    void refreshEligibleRtvItems(realPO?.orderId);
  }, [realPO?.orderId]);

  // A cancelled PO is a terminal state: no further status changes, item
  // edits, vendor/reference updates, or tracking changes are allowed. Derive
  // from orderStatus (single source of truth) rather than only the local
  // `cancelled` flag, so a PO cancelled elsewhere (e.g. bulk status update
  // on the orders list) is also locked here.
  const lifecycleStatus = realPO?.status || initialData.lifecycleStatus || initialData.status;
  const isDraft = lifecycleStatus === "Draft";
  const isPOCancelled = lifecycleStatus === "Cancelled" || orderStatus === "Cancelled" || cancelled;
  const isCancelled = isPOCancelled || isMasterOrderCancelled;
  const isDelivered = orderStatus === "Delivered";
  const isOrderCompletedOrDelivered =
    isDelivered ||
    orderStatus === "Activated & Completed" ||
    orderStatus === "Completed" ||
    effectiveMasterOrder?.status === "Activated & Completed" ||
    effectiveMasterOrder?.status === "Completed" ||
    effectiveMasterOrder?.status === "Delivered";
  const isCancelPODisabled =
    isDraft ||
    items.some(
      (item) =>
        (!isDigitalDocumentProduct(item) &&
          (item.status === "Shipped" || item.status === "Delivered")) ||
        (isDigitalDocumentProduct(item) &&
          hasDigitalLicenseBeenProvisioned(item.status, item.qty)),
    ) ||
    ["Shipped", "Partially Shipped", "Partially Delivered", "Delivered"].includes(orderStatus);
  const isAssignmentPending = Boolean(
    isDraft &&
    effectiveMasterOrder &&
    effectiveMasterOrder.status !== "Cancelled" &&
    !isOrderAssignmentCompleted(effectiveMasterOrder),
  );
  const orderForCancelWindow =
    effectiveMasterOrder || (realPO?.createdOn ? { createdAt: realPO.createdOn } : null);
  const orderCreatedTimestampMs = getOrderCreatedTimestampMs(orderForCancelWindow);
  const isWithinOneHourCancelWindow = isWithinClientCancellationWindow(
    orderForCancelWindow,
    confirmNowMs,
  );
  const remainingUnlockMinutes =
    orderCreatedTimestampMs !== null
      ? Math.max(
        1,
        Math.ceil(
          (orderCreatedTimestampMs + CLIENT_PHYSICAL_ORDER_CANCEL_WINDOW_MS - confirmNowMs) /
          60000,
        ),
      )
      : 60;
  const isConfirmPODisabled =
    isAssignmentPending || isWithinOneHourCancelWindow || confirmingPO;
  const currentAssignedName = String(assignment.assignedTo || "").trim();
  const isPoAssignedNamePresent = Boolean(
    currentAssignedName &&
    currentAssignedName !== "Unassigned" &&
    currentAssignedName !== "Assignment pending" &&
    currentAssignedName !== "—",
  );
  const currentUserNameLower = String(user?.name || "").trim().toLowerCase();
  const currentUserEmailLower = String(user?.email || "").trim().toLowerCase();
  const currentAssignedLower = currentAssignedName.toLowerCase();
  const isPoAssignedToCurrentUser = Boolean(
    isPoAssignedNamePresent &&
    ((currentUserNameLower && currentAssignedLower === currentUserNameLower) ||
      (currentUserEmailLower && currentAssignedLower === currentUserEmailLower)),
  );
  const isPoProcessingLockedForCurrentUser = Boolean(
    !isCancelled &&
    !isDraft &&
    !isAssignmentPending &&
    !isPoAssignedToCurrentUser,
  );
  const poProcessingLockMessage = isPoAssignedNamePresent
    ? `Only ${currentAssignedName} (the assigned user) can operate or process this purchase order.`
    : "Assign this purchase order to a user before processing it.";
  const canEditVendorOrders = canEditVendorOrdersRaw && !isPoProcessingLockedForCurrentUser;
  const canPerformRtv =
    canEditVendorOrders &&
    (!authContext ||
      Boolean(
        authContext.role?.is_system_owner ||
        authContext.effective_admin_scope ||
        authContext.permissions?.purchase_orders?.edit ||
        authContext.permissions?.platform_vendors_orders?.edit,
      ));
  const linkedOrderId = String(
    realPO?.orderId ||
    effectiveMasterOrder?.id ||
    initialData.orderId ||
    (realPO ? initialData.linkedMasterOrder : "") ||
    "",
  ).trim();
  const syncActivityToOrderNotes = (note: {
    id?: string;
    author?: string;
    text: string;
    visibility?: string;
    kind?: "activity" | "status-change";
  }) => {
    if (!linkedOrderId || !note.text?.trim()) return;
    void appendOrderNoteInSupabase({
      orderIdOrNumber: linkedOrderId,
      eventId: note.id,
      eventType: note.kind || "activity",
      noteText: `[${initialData.poNumber}] ${note.text.trim()}`,
      visibility: note.visibility === "Internal Note" ? "Internal Note" : "External Note",
      actorName: note.author || getActivityActor("System"),
    }).catch(() => undefined);
  };
  const recordPOActivity = (activity: PONote) => {
    const isAssignmentEvent =
      String(activity.id || "").startsWith("activity_assignment_") ||
      String(activity.id || "").startsWith("activity_po_auto_assign_");
    const resolvedAuthor =
      !isAssignmentEvent &&
        activity.author &&
        activity.author !== "Auto Assignment" &&
        activity.author !== "System" &&
        isPoAssignedNamePresent
        ? currentAssignedName
        : activity.author;
    const resolvedInitials =
      resolvedAuthor && resolvedAuthor !== activity.author
        ? resolvedAuthor.split(/\s+/).filter(Boolean).map(p => p[0]).join("").slice(0, 2).toUpperCase() || activity.initials
        : activity.initials;
    const normalizedActivity = resolvedAuthor !== activity.author
      ? { ...activity, author: resolvedAuthor, initials: resolvedInitials }
      : activity;
    setNotes(prev => sortNotesSequentially([...prev, normalizedActivity]));
    appendPOActivity(poKey, normalizedActivity);
    if (isProvisionedOrDeliveredStatusNote(normalizedActivity)) {
      syncActivityToOrderNotes(normalizedActivity);
    }
  };

  useEffect(() => {
    if (poLoadState !== "loaded" || cancelled || !poAutoAssignmentEnabled) return;
    const isUnassigned =
      !assignment.assignedTo ||
      assignment.assignedTo === "Unassigned" ||
      assignment.assignedTo === "Assignment pending" ||
      assignment.assignedTo === "—";
    if (!isUnassigned) return;
    if (autoAssignedPoRef.current === poKey) return;
    autoAssignedPoRef.current = poKey;

    let active = true;
    void (async () => {
      try {
        const localClient = getClients().find(
          (c) =>
            (linkedMasterOrder?.clientId && c.id === linkedMasterOrder.clientId) ||
            (linkedMasterOrder?.client && c.name === linkedMasterOrder.client),
        );
        let clientTier = String(localClient?.client_tier || localClient?.tier || "");
        if (!clientTier && linkedMasterOrder?.clientId && isSupabaseUuid(linkedMasterOrder.clientId)) {
          const { data } = await supabase
            .from("client_organizations")
            .select("tier")
            .eq("id", linkedMasterOrder.clientId)
            .maybeSingle();
          clientTier = String((data as { tier?: string | null } | null)?.tier || "");
        }
        const result = await resolveAndAssignPurchaseOrderLive({ clientTier: clientTier || "Standard" });
        if (!active || result.status !== "assigned" || !result.assignedEmployeeName) return;

        const assignedName = result.assignedEmployeeName;
        const assignedRole = result.assignedRole || "—";
        const initials = assignedName
          .split(/\s+/)
          .filter(Boolean)
          .map((part) => part[0])
          .join("")
          .slice(0, 2)
          .toUpperCase() || "PO";
        const assignedOn = new Date().toISOString().split("T")[0];
        const nextAssignment = {
          assignedTo: assignedName,
          initials,
          role: assignedRole,
          assignedOn,
          notes: "Handles vendor coordination and purchase order fulfillment.",
        };
        setAssignment(nextAssignment);
        const existingPO = getPOByNumber(poKey);
        void updatePOAndPersist(poKey, {
          metadata: {
            ...(existingPO?.metadata || {}),
            assignment: nextAssignment,
          },
        }).catch(() => undefined);
        const actNote = createActivityNote(
          `Purchase Order ${poKey} automatically assigned to ${assignedName}${assignedRole && assignedRole !== "—" ? ` (${assignedRole})` : ""}.`,
          { actor: "Auto Assignment", eventType: "activity", id: `activity_po_auto_assign_${poKey}` },
        );
        recordPOActivity({
          ...actNote,
          initials: actNote.initials || "AA",
          color: actNote.color || "#059669",
        });
      } catch {
        // Leave unassigned if PO auto-assignment fails
      }
    })();

    return () => {
      active = false;
    };
  }, [poLoadState, cancelled, poAutoAssignmentEnabled, assignment.assignedTo, poKey, linkedMasterOrder?.clientId, linkedMasterOrder?.client]);

  useEffect(() => {
    if (isDelivered || isCancelled) setShowUploadDocument(false);
  }, [isDelivered, isCancelled]);

  // Hydrate the exact PO from Supabase when opening the detail page so direct
  // navigation and reloads never render stale or static mock data.
  useEffect(() => {
    let active = true;
    const applyLoadedPO = (po: StoredPO | undefined | null) => {
      if (!active) return;
      if (!po) {
        setPoLoadState("missing");
        return;
      }
      const data = storedPOToDetail(po, effectiveMasterOrder);
      setOrderStatus(data.status);
      setItems(data.items);
      setDocuments(data.documents);
      setNotes(data.notes);
      setAssignment(data.assignment);
      setCancelled(po.status === "Cancelled");
      setPoCancelReason(po.cancelReason || "");
      setPoLoadError("");
      setPoLoadState("loaded");
    };

    const existing = getPOByNumber(poKey);
    if (existing) {
      applyLoadedPO(existing);
    } else {
      setPoLoadState("loading");
      setPoLoadError("");
    }

    void (async () => {
      try {
        const authed = await hasAuthenticatedSupabaseSession();
        if (!active) return;
        if (!authed) {
          applyLoadedPO(getPOByNumber(poKey));
          return;
        }
        const fetched = await loadPurchaseOrderByNumberFromSupabase(poKey);
        applyLoadedPO(fetched);
      } catch (err) {
        if (!active) return;
        setPoLoadError(err instanceof Error ? err.message : `Unable to load Purchase Order ${poKey} from Supabase.`);
        if (!getPOByNumber(poKey)) {
          setPoLoadState("error");
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [poKey, poReloadNonce]);

  useEffect(() => {
    const orderRef = String(realPO?.orderId || initialData.linkedMasterOrder || "").trim();
    if (!orderRef || linkedMasterOrder) {
      setHydratedMasterOrder(null);
      return;
    }
    let active = true;
    void loadOrderByNumberFromSupabase(orderRef)
      .then((loaded) => {
        if (active && loaded) setHydratedMasterOrder(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [realPO?.orderId, initialData.linkedMasterOrder, linkedMasterOrder]);

  useEffect(() => {
    if (!isDraft || isCancelled) return;
    setConfirmNowMs(Date.now());
    const timer = window.setInterval(() => {
      setConfirmNowMs(Date.now());
    }, 30000);
    return () => window.clearInterval(timer);
  }, [isDraft, isCancelled]);

  useEffect(() => {
    const po = getPOByNumber(poKey) as (StoredPO & { dbPoId?: string }) | undefined;
    const dbPoId = po?.dbPoId;
    if (dbPoId && docsDropdownOpen && documents.length === 0) {
      void loadPurchaseOrderDocumentsFromSupabase(dbPoId)
        .then((docs) => {
          if (docs.length > 0) setDocuments(docs);
        })
        .catch(() => undefined);
    }

    const orderRef = String(
      po?.orderId || effectiveMasterOrder?.id || (po ? initialData.linkedMasterOrder : "") || "",
    ).trim();
    if (!dbPoId && !orderRef) return;

    const poNumberUpper = poKey.toUpperCase();
    const voNumberUpper = formatVendorOrderNumber(poKey).toUpperCase();

    const syncNotes = () => {
      const loadHistory = dbPoId
        ? loadPurchaseOrderHistoryFromSupabase(dbPoId).catch(() => [] as PONote[])
        : Promise.resolve([] as PONote[]);
      const loadOrderNotes = orderRef
        ? loadOrderNotesFromSupabase(orderRef).catch(() => [])
        : Promise.resolve([]);
      void Promise.all([loadHistory, loadOrderNotes]).then(([history, orderNotes]) => {
        const scopedOrderNotes = (orderNotes as any[]).filter((note: any) => {
          const text = String(note?.text || "");
          const tagMatch = text.match(/^\s*\[((?:PO|VO)-[A-Za-z0-9_-]+)\]/i);
          if (!tagMatch) return false;
          const tagUpper = tagMatch[1].toUpperCase();
          return tagUpper === poNumberUpper || tagUpper === voNumberUpper;
        });
        const mappedOrderNotes: PONote[] = scopedOrderNotes.map((note: any) => ({
          id: String(note.id || ""),
          author: String(note.author || "System"),
          initials:
            String(note.author || "SY")
              .split(/\s+/)
              .filter(Boolean)
              .map((part: string) => part[0])
              .join("")
              .slice(0, 2)
              .toUpperCase() || "SY",
          color: note.visibility === "Internal Note" ? "#4f46e5" : "#2563eb",
          date: String(note.date || ""),
          text: String(note.text || ""),
          visibility: note.visibility === "External Note" ? "External Note" : "Internal Note",
          kind: note.kind === "status-change" ? "status-change" : "activity",
        }));
        const mergedIncoming = [...mappedOrderNotes, ...history].filter((n) => n.id && n.text);
        if (mergedIncoming.length === 0) return;
        setNotes((prev) => sortNotesSequentially([...prev, ...mergedIncoming]));
      });
    };

    syncNotes();

    const onOrderNotesUpdated = (event: Event) => {
      const detailOrderId = String((event as CustomEvent)?.detail?.orderId || "").trim();
      if (detailOrderId && orderRef && detailOrderId !== orderRef) return;
      syncNotes();
    };
    window.addEventListener("orderNotesUpdated", onOrderNotesUpdated);

    const intervalId = notesDropdownOpen
      ? window.setInterval(syncNotes, 15000)
      : null;

    const channel =
      orderRef && typeof (supabase as { channel?: unknown })?.channel === "function"
        ? supabase
          .channel(`po-order-notes-sync-${poKey}-${orderRef}`)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "order_status_history",
            },
            () => {
              syncNotes();
            },
          )
          .subscribe()
        : null;

    return () => {
      window.removeEventListener("orderNotesUpdated", onOrderNotesUpdated);
      if (intervalId !== null) window.clearInterval(intervalId);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [poKey, docsDropdownOpen, notesDropdownOpen, documents.length, initialData.linkedMasterOrder, effectiveMasterOrder?.id, realPO?.orderId, realPO?.dbPoId]);

  // Keep an already-open PO detail page in sync when the master-order page
  // updates a line's tracking or cancellation reason in the shared store.
  useEffect(() => {
    const refreshFromStore = () => {
      const latest = getPOByNumber(poKey);
      if (!latest) return;
      const data = storedPOToDetail(latest, effectiveMasterOrder);
      setOrderStatus(data.status);
      setItems(data.items);
      if (data.documents.length > 0) setDocuments(data.documents);
      if (data.notes.length > 0) setNotes(data.notes);
      setCancelled(latest.status === "Cancelled");
      setPoCancelReason(latest.cancelReason || "");
      setPoLoadState("loaded");
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === "nido_all_purchase_orders") refreshFromStore();
    };
    window.addEventListener("poCreated", refreshFromStore);
    window.addEventListener("poActivityUpdated", refreshFromStore);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("poCreated", refreshFromStore);
      window.removeEventListener("poActivityUpdated", refreshFromStore);
      window.removeEventListener("storage", onStorage);
    };
  }, [poKey]);

  const enrichedItems = useMemo(() => {
    const catalogProducts = getCatalogProducts();
    const orderItems = effectiveMasterOrder?.cartItems || [];
    return items.map((it) => {
      const orderItemMatch = orderItems.find(
        (ci: any) =>
          (it.subOrderId && ci.subOrderId === it.subOrderId) ||
          (it.productCode && (ci.skuCode === it.productCode || ci.masterProductCode === it.productCode)) ||
          normalizeCatalogProductName(ci.name) === normalizeCatalogProductName(it.name),
      );
      const catalogMatch = catalogProducts.find(
        (cp) =>
          (it.productCode && (cp.skuCode === it.productCode || cp.masterProductCode === it.productCode)) ||
          normalizeCatalogProductName(cp.productName) === normalizeCatalogProductName(it.name),
      );
      const catalogSpecs = [
        ...(catalogMatch?.specifications || []).map((s) => {
          const label = String(s.specification || "").trim();
          const val = [s.value, s.unit].filter(Boolean).join(" ").trim();
          return label && val ? `${label}: ${val}` : val || label;
        }),
        ...(catalogMatch?.generalSpecs || []).map((s) => {
          const label = String(s.category || "").trim();
          const val = String(s.attributeValue || "").trim();
          return label && val ? `${label}: ${val}` : val || label;
        }),
      ].filter(Boolean);
      const specs =
        Array.isArray(it.specs) && it.specs.length > 0
          ? it.specs
          : Array.isArray(orderItemMatch?.specs) && orderItemMatch.specs.length > 0
            ? orderItemMatch.specs
            : catalogSpecs;
      const configuration =
        it.configuration && Object.keys(it.configuration).length > 0
          ? it.configuration
          : orderItemMatch?.configuration || {};
      return {
        ...it,
        category: it.category || orderItemMatch?.category || catalogMatch?.category || "",
        productCode:
          it.productCode ||
          orderItemMatch?.masterProductCode ||
          orderItemMatch?.skuCode ||
          catalogMatch?.masterProductCode ||
          catalogMatch?.skuCode ||
          "",
        description: it.description || orderItemMatch?.description || catalogMatch?.description || "",
        specs,
        configuration,
        configurationPriceAdjustment:
          it.configurationPriceAdjustment || orderItemMatch?.configurationPriceAdjustment || 0,
      };
    });
  }, [items, effectiveMasterOrder, catalogVersion]);

  const filteredItems = enrichedItems.filter(it =>
    it.name.toLowerCase().includes(search.toLowerCase()) ||
    (it.referenceNumber || "").toLowerCase().includes(search.toLowerCase())
  );
  const hasDigitalItems = items.some((item) => isDigitalDocumentProduct({
    productType: item.commercialTerms?.productType || item.productType || item.physicalType,
    itemName: item.name,
  }));
  const hasPhysicalItems = items.some((item) => !isDigitalDocumentProduct({
    productType: item.commercialTerms?.productType || item.productType || item.physicalType,
    itemName: item.name,
  }));
  const isDigitalOrder = hasDigitalItems && !hasPhysicalItems;
  const isMixedOrder = hasDigitalItems && hasPhysicalItems;
  const activeDigitalItems = items.filter(item => String(item.status || "").toLowerCase() !== "cancelled");
  const vendorDisplayStatus = isCancelled
    ? "Cancelled"
    : isDigitalOrder
      ? activeDigitalItems.length === 0
        ? "Cancelled"
        : deriveVendorDigitalFulfillmentStatus(activeDigitalItems.map(item => ({
          status: item.status || "Pending",
          quantity: item.qty,
        })))
      : orderStatus;
  const digitalStageIndex = isDigitalOrder
    ? getVendorDigitalFulfillmentStatusIndex(vendorDisplayStatus)
    : -1;
  const itemTableGridTemplate = isDigitalOrder
    ? "40px 1fr 160px 140px 160px 180px 100px"
    : "40px 1fr 160px 60px 110px 110px 140px 160px 180px 100px";

  const handleItemStatusChange = (id: string, status: string) => {
    if (isDraft || isCancelled || isAssignmentPending || !canEditVendorOrders) return; // Draft/cancelled PO, assignment pending, or view-only
    const currentItem = items.find(item => item.id === id);
    if (
      !currentItem ||
      currentItem.status === status ||
      currentItem.status === "Delivered" ||
      currentItem.status === "Validated" ||
      currentItem.status === "Cancelled"
    ) return;
    const digital = Boolean(currentItem && isDigitalDocumentProduct(currentItem));
    if (digital && (status === "Shipped" || status === "Delivered")) return;
    if (!digital && status === "Delivered") {
      const subId = currentItem?.subOrderId || currentItem?.id || id;
      if (!grnRecordedSubOrderIds.has(subId)) {
        toast.error("Record Goods Receipt & Inspection for this item before marking it Delivered.");
        return;
      }
    }
    const currentIndex = currentItem
      ? digital
        ? getVendorDigitalFulfillmentStatusIndex(currentItem.status, currentItem.qty)
        : ITEM_STATUS_SEQUENCE.indexOf(currentItem.status)
      : -1;
    const nextIndex = digital
      ? getVendorDigitalFulfillmentStatusIndex(status, currentItem?.qty)
      : ITEM_STATUS_SEQUENCE.indexOf(status);
    if (
      currentIndex >= 0 &&
      nextIndex >= 0 &&
      nextIndex < currentIndex
    ) {
      return;
    }
    if (status === "Cancelled") {
      const it = currentItem;
      if (it && (
        it.status === "Shipped" ||
        it.status === "Partially Delivered" ||
        it.status === "Delivered" ||
        (digital && hasDigitalLicenseBeenProvisioned(it.status, it.qty))
      )) return;
      setPendingItemCancel({ id, name: it?.name || "this item" });
      return;
    }
    if (!digital && status === "Delivered") {
      setGrnModalOpen(true);
      return;
    }
    if (status === "Shipped") {
      const it = currentItem;
      if (!it) return;
      setUpdateTrackingItem({
        id: it.id,
        name: it.name,
        tracking: it.tracking,
        referenceNumber: it.referenceNumber || "",
        serialNumber: it.serialNumber || "",
      });
      return;
    }
    if (status === "Provisioned") {
      const it = currentItem;
      if (!it) return;
      setPendingProvisionItem({ id, name: it.name || "this item" });
      return;
    }
    let savedStatus = status;
    if (digital && status === "Partially Provisioned") {
      const totalQuantity = Number(currentItem?.qty);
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
    setItems(prev => prev.map(it => it.id === id ? { ...it, status: savedStatus } : it));
    const po = getPOByNumber(poKey);
    const itemIndex = items.findIndex(it => it.id === id);
    if (po && itemIndex >= 0) {
      const previousStatus = po.items[itemIndex]?.status || currentItem?.status || "Pending";
      const updatedLines = po.items.map((line, index) => index === itemIndex ? { ...line, status: savedStatus } : line);
      const derivedStatus = derivePOFulfillmentStatus({ ...po, items: updatedLines });
      if (isSupabaseUuid(po.vendorId)) {
        if (digital) {
          void updatePOAndPersist(poKey, {
            items: updatedLines,
            ...(po.status !== "Draft"
              ? { status: derivedStatus as StoredPO["status"] }
              : {}),
          })
            .then((persistedPO) => {
              const reconciled = storedPOToDetail(persistedPO, effectiveMasterOrder);
              setItems(reconciled.items);
              setOrderStatus(reconciled.status);
            })
            .catch((err) => {
              setItems(prev => prev.map(it => it.id === id ? { ...it, status: previousStatus } : it));
              setOrderStatus(derivePOFulfillmentStatus(po));
              toast.error(err instanceof Error ? err.message : "Failed to update PO item status in Supabase.");
            });
        } else {
          void updatePOAndPersist(poKey, {
            items: updatedLines,
            ...(po.status !== "Draft"
              ? { status: derivedStatus as StoredPO["status"] }
              : {}),
          }).catch((err) => {
            toast.error(err instanceof Error ? err.message : "Failed to update PO item status in Supabase.");
          });
        }
      } else {
        updatePO(poKey, {
          items: updatedLines,
          ...(po.status !== "Draft"
            ? { status: derivedStatus as StoredPO["status"] }
            : {}),
        });
      }
      setOrderStatus(derivedStatus);
      const text = `${currentItem?.name || "Item"} status changed from ${previousStatus} to ${savedStatus}.`;
      const activity = makePOActivity(text, "status-change", `activity_item_status_${poKey}_${id}_${savedStatus}_${Date.now()}`);
      recordPOActivity(activity);

      if (
        po.orderId &&
        ((!digital && savedStatus === "Delivered") || (digital && savedStatus === "Validated"))
      ) {
        const subId = po.items[itemIndex]?.subOrderId || po.subOrderIds?.[itemIndex] || po.subOrderId || "";
        if (!digital && savedStatus === "Delivered" && isSupabaseUuid(po.vendorId) && subId) {
          const deliveredQty = Number(po.items[itemIndex]?.qty || currentItem?.qty || 1);
          void processGoodsReceiptInSupabase({
            poNumber: po.poNumber,
            receivedBy: getActivityActor("Warehouse Team"),
            items: [{ sub_order_id: subId, received_qty: deliveredQty, accepted_qty: deliveredQty }],
            idempotencyKey: `grn_${po.poNumber}_${subId}_${savedStatus}`,
          }).catch(() => { });
          void recordDeliveryTrackingUpdateInSupabase({
            poNumber: po.poNumber,
            deliveryStatus: derivedStatus === "Delivered" ? "Delivered" : "Partially Delivered",
            receivedBy: getActivityActor("Warehouse Team"),
            deliveryNotes: `Item ${currentItem?.name || subId} delivered.`,
          }).catch(() => { });
        }
        const itemLabel = currentItem?.name || "Product";
        const vendorLabel = po.vendorName || initialData.vendor?.name || initialData.vendorName || "Vendor";
        const orderNoteText =
          `${itemLabel}${subId ? ` (${subId})` : ""} against PO ${po.poNumber} is ${savedStatus} at NIDO platform, please update and move it to the client in My Order Details.`;
        appendOrderActivity(po.orderId, orderNoteText, {
          actor: getActivityActor(vendorLabel),
          eventType: "status-change",
          visibility: "Internal Note",
          bold: true,
          id: `vendor_received_${po.orderId}_${poKey}_${id}_${savedStatus}_${Date.now()}`,
        });
      }
    }
  };
  const confirmItemCancel = async (reason: string) => {
    if (!pendingItemCancel || isDraft || isAssignmentPending || isSavingPO) return;
    const itemIndex = items.findIndex(it => it.id === pendingItemCancel.id);
    const itemToCancel = items[itemIndex];
    if (
      !itemToCancel ||
      itemToCancel.status === "Cancelled" ||
      itemToCancel.status === "Shipped" ||
      itemToCancel.status === "Delivered" ||
      (isDigitalDocumentProduct(itemToCancel) &&
        hasDigitalLicenseBeenProvisioned(itemToCancel.status, itemToCancel.qty))
    ) return;

    const po = getPOByNumber(poKey);
    if (!po || itemIndex < 0) return;

    const targetItemId = pendingItemCancel.id;
    const targetItemName = pendingItemCancel.name;
    const currentLine = po.items[itemIndex];
    const previousStatus = currentLine?.status || itemToCancel.status || "Pending";
    const updatedLines = po.items.map((line, index) => index === itemIndex
      ? { ...line, status: "Cancelled", cancelReason: reason, cancelSource: "vendor-po" as const }
      : line);
    const activeLines = updatedLines.filter(line => String(line.status || "").toLowerCase() !== "cancelled");
    const poWasConfirmed = isPOConfirmed(po);
    const poWasDraft = String(po.status || "").toLowerCase() === "draft";

    setIsSavingPO(true);
    try {
      const persistedPO = await updatePOAndPersist(poKey, {
        ...getPOAggregateAfterLineCancellation(updatedLines),
        ...(activeLines.length === 0 ? { status: "Cancelled" as const, cancelReason: reason } : {}),
      });

      const reconciled = storedPOToDetail(persistedPO, effectiveMasterOrder);
      setItems(reconciled.items);
      setOrderStatus(reconciled.status);
      setCancelled(persistedPO.status === "Cancelled");
      setPoCancelReason(persistedPO.cancelReason || "");

      if (currentLine?.productCode && po.vendorId && !isSupabaseUuid(po.vendorId) && currentLine.qty > 0) {
        if (poWasConfirmed) {
          restoreAllocatedPhysicalStock(
            po.vendorId,
            currentLine.productCode,
            currentLine.qty,
            `Vendor cancelled PO ${po.poNumber} item`,
          );
        } else if (poWasDraft) {
          releaseVendorReservation(
            po.vendorId,
            currentLine.productCode,
            currentLine.qty,
            `Vendor cancelled Draft PO ${po.poNumber} item`,
          );
        }
      }

      const subOrderId = currentLine?.subOrderId || po.subOrderIds?.[itemIndex] || po.subOrderId;
      if (subOrderId) {
        setOrders(prev => prev.map(order => order.id !== po.orderId
          ? order
          : {
            ...order,
            cartItems: order.cartItems?.map(cartItem => cartItem.subOrderId !== subOrderId
              ? cartItem
              : {
                ...cartItem,
                selectedVendorId: null,
                selectedVendorName: null,
                vendorAllocations: [],
                vendorPrice: undefined,
                landedCost: undefined,
              }),
          }
        ));
        reopenSubOrderForVendorSelection(po.orderId, subOrderId);
      }

      const text = `${targetItemName} PO line changed from ${previousStatus} to Cancelled by the vendor. Reason: ${reason}`;
      const activity = makePOActivity(text, "status-change", `activity_item_cancel_${poKey}_${targetItemId}_${Date.now()}`);
      recordPOActivity(activity);
      setPendingItemCancel(null);
      toast.success(activeLines.length === 0 ? `Purchase Order ${po.poNumber} cancelled.` : `Cancelled ${targetItemName}.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to cancel PO item in Supabase.";
      toast.error(message);
    } finally {
      setIsSavingPO(false);
    }
  };
  const confirmItemProvisioned = async (payload: {
    provisioningDetails: {
      method: "activated" | "key_received_via_mail";
      howActivated?: string;
      activatedAt?: string;
      notes?: string;
      documentName?: string;
      secureDeliveryToken?: string;
      secureDeliveryUrl?: string;
      savedAt: string;
    };
    document?: any;
  }) => {
    if (!pendingProvisionItem) {
      toast.error("No item selected for provisioning. Please re-open the Provisioning Details popup.");
      return;
    }
    if (isCancelled) {
      toast.error("This Purchase Order is cancelled, so provisioning details cannot be saved.");
      return;
    }
    if (isAssignmentPending) {
      toast.error("Order assignment is pending. Complete the order assignment before saving provisioning details.");
      return;
    }
    const { id, name } = pendingProvisionItem;
    const po = getPOByNumber(poKey);
    const itemIndex = items.findIndex(it => it.id === id);
    const previousStatus = (itemIndex >= 0 ? po?.items[itemIndex]?.status || items[itemIndex]?.status : undefined) || "Pending";
    try {
      let nextProvisioningDetails = { ...payload.provisioningDetails };
      if (
        nextProvisioningDetails.method === "key_received_via_mail" &&
        payload.document?.dataUrl &&
        po &&
        itemIndex >= 0
      ) {
        const subOrderId = po.items[itemIndex]?.subOrderId || po.subOrderIds?.[itemIndex] || po.subOrderId || id;
        const createdDelivery = await createDigitalKeyDeliveryInSupabase({
          orderNumber: po.orderId || "",
          subOrderId,
          poNumber: po.poNumber,
          itemName: name,
          notes: nextProvisioningDetails.notes,
          fileName: payload.document.name || nextProvisioningDetails.documentName || "license-key",
          fileMimeType: payload.document.ext,
          fileDataUrl: payload.document.dataUrl,
        });
        nextProvisioningDetails = {
          ...nextProvisioningDetails,
          secureDeliveryToken: createdDelivery.token,
          secureDeliveryUrl: createdDelivery.url,
        };
      }
      if (payload.document) {
        handleUploadDocument(payload.document);
      }
      setItems(prev => prev.map(it => it.id === id
        ? { ...it, status: "Provisioned", provisioningDetails: nextProvisioningDetails }
        : it));
      if (po && itemIndex >= 0) {
        const updatedLines = po.items.map((line, index) => index === itemIndex
          ? { ...line, status: "Provisioned", provisioningDetails: nextProvisioningDetails }
          : line);
        const derivedStatus = derivePOFulfillmentStatus({ ...po, items: updatedLines });
        if (isSupabaseUuid(po.vendorId)) {
          const persistedPO = await updatePOAndPersist(poKey, {
            items: updatedLines,
            ...(po.status !== "Draft"
              ? { status: derivedStatus as StoredPO["status"] }
              : {}),
          });
          const reconciled = storedPOToDetail(persistedPO, effectiveMasterOrder);
          setItems(reconciled.items);
          setOrderStatus(reconciled.status);
        } else {
          updatePO(poKey, {
            items: updatedLines,
            ...(po.status !== "Draft"
              ? { status: derivedStatus as StoredPO["status"] }
              : {}),
          });
          setOrderStatus(derivedStatus);
        }
        const detailText = nextProvisioningDetails.method === "activated"
          ? `Method: Activated (${nextProvisioningDetails.howActivated || "—"} on ${nextProvisioningDetails.activatedAt || "—"})`
          : `Method: Key received via mail${nextProvisioningDetails.documentName ? ` · Document: ${nextProvisioningDetails.documentName}` : ""}`;
        const text = `${name} status changed from ${previousStatus} to Provisioned. ${detailText}`;
        const activity = makePOActivity(text, "status-change", `activity_item_provisioned_${poKey}_${id}_${Date.now()}`);
        recordPOActivity(activity);
      }
      toast.success(
        nextProvisioningDetails.secureDeliveryUrl
          ? "Provisioning details saved, status updated to Provisioned, and OTP-protected download link generated."
          : "Provisioning details saved and status updated to Provisioned.",
      );
      setPendingProvisionItem(null);
    } catch (err) {
      setItems(prev => prev.map(it => it.id === id ? { ...it, status: previousStatus } : it));
      if (po) setOrderStatus(derivePOFulfillmentStatus(po));
      const reason = err instanceof Error ? err.message : "Could not save provisioning details.";
      toast.error(`Details were not saved (${reason}).`);
    }
  };
  const handleDeleteItem = (id: string) => {
    if (isCancelled) return;
    setItems(prev => prev.filter(it => it.id !== id));
  };
  const handleUpdateTracking = (id: string, shipment: any) => {
    if (isDraft || isCancelled) return;
    const currentItem = items.find(item => item.id === id);
    if (!currentItem || isDigitalDocumentProduct(currentItem)) return;
    const referenceNumber = String(shipment?.referenceNumber || "").trim();
    const serialNumber = String(shipment?.serialNumber || "").trim();
    const trackingDetails = {
      number: String(shipment?.number || "").trim(),
      carrier: String(shipment?.carrier || "").trim(),
      note: String(shipment?.note || "").trim(),
      link: shipment?.link || "Track Package",
    };
    if (
      !referenceNumber ||
      !serialNumber ||
      (!trackingDetails.number && !trackingDetails.carrier)
    ) return;
    const normalizedTracking = trackingDetails;
    const itemIndex = items.findIndex(it => it.id === id);
    const updatedItems = items.map(it => it.id === id
      ? { ...it, referenceNumber, serialNumber, tracking: normalizedTracking, status: "Shipped" }
      : it);
    setItems(updatedItems);

    const po = getPOByNumber(poKey);
    if (!po || itemIndex < 0) return;
    const updatedLines = po.items.map((line, index) => index === itemIndex
      ? { ...line, referenceNumber, serialNumber, tracking: normalizedTracking, status: "Shipped" }
      : line);
    const activeLines = updatedLines.filter(line => line.status !== "Cancelled");
    const trackedCount = activeLines.filter(line => Boolean(line.tracking?.number?.trim() || line.tracking?.carrier?.trim())).length;
    const shipmentStatus = trackedCount === 0
      ? (po.status === "Draft" ? "Draft" : "Processing")
      : trackedCount === activeLines.length ? "Shipped" : "Partially Shipped";
    updatePO(poKey, { items: updatedLines, status: shipmentStatus as StoredPO["status"] });
    void updatePOAndPersist(poKey, { items: updatedLines, status: shipmentStatus as StoredPO["status"] }).catch(() => undefined);
    const subOrderId = updatedLines[itemIndex]?.subOrderId || po.subOrderIds?.[itemIndex] || po.subOrderId;
    if (isSupabaseUuid(po.vendorId) && subOrderId && (referenceNumber || serialNumber)) {
      void supabase
        .from("procurement_order_items")
        .update({
          ...(referenceNumber ? { reference_number: referenceNumber } : {}),
          ...(serialNumber ? { serial_numbers: [serialNumber] } : {}),
        })
        .eq("sub_order_id", subOrderId)
        .then(() => undefined, () => undefined);
    }
    if (isSupabaseUuid(po.vendorId)) {
      if (subOrderId && normalizedTracking) {
        void recordPartialDispatchInSupabase({
          poNumber: po.poNumber,
          subOrderId,
          dispatchQty: Math.max(1, Number(updatedLines[itemIndex]?.qty || currentItem.qty || 1)),
          carrier: normalizedTracking.carrier,
          trackingNumber: normalizedTracking.number,
          trackingLink: normalizedTracking.link,
          deliveryNotes: normalizedTracking.note,
          serialNumbers: serialNumber ? [serialNumber] : [],
        }).catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to record dispatch in Supabase.");
        });
      } else {
        void recordDeliveryTrackingUpdateInSupabase({
          poNumber: po.poNumber,
          deliveryStatus: shipmentStatus as "Shipped" | "Partially Shipped",
          carrier: normalizedTracking?.carrier,
          trackingNumber: normalizedTracking?.number,
          trackingLink: normalizedTracking?.link,
          deliveryNotes: normalizedTracking?.note,
        }).catch((err) => {
          toast.error(err instanceof Error ? err.message : "Failed to record delivery tracking in Supabase.");
        });
      }
    }
    setOrderStatus(derivePOFulfillmentStatus({ ...po, items: updatedLines }));
    const previousStatus = currentItem.status;
    const activity = makePOActivity(
      `${currentItem.name} status changed from ${previousStatus} to ${normalizedTracking ? "Shipped" : previousStatus}. Tracking details were ${normalizedTracking ? "recorded" : "cleared"}.`,
      normalizedTracking && previousStatus !== "Shipped" ? "status-change" : "activity",
      `activity_tracking_${poKey}_${id}_${Date.now()}`,
    );
    recordPOActivity(activity);

  };
  const recordDocumentActivity = (action: "uploaded" | "downloaded" | "deleted", doc: any) => {
    const activity = makePOActivity(
      `Document ${action}: ${doc.name || "Untitled document"} (${doc.type || "Document"}).`,
      "activity",
      `activity_document_${action}_${poKey}_${doc.id || Date.now()}${action === "downloaded" ? `_${Date.now()}` : ""}`,
    );
    recordPOActivity(activity);
  };
  const handleUploadDocument = (doc: any) => {
    if (isDraft || isDelivered || isCancelled || isAssignmentPending) return;
    const nextDocuments = [...documents, doc];
    if (getPOByNumber(poKey)) updatePO(poKey, { documents: nextDocuments });
    setDocuments(nextDocuments);
    recordDocumentActivity("uploaded", doc);
  };
  const handleDownloadDocument = (doc: any) => {
    if (doc?.billId || doc?.type === "Bill") {
      try {
        const storedBills = JSON.parse(localStorage.getItem("nido_purchase_bills_v1") || "[]");
        const linkedBill = Array.isArray(storedBills)
          ? storedBills.find((b: any) => (doc?.billId && b.id === doc.billId) || `Bill-${b.billNumber}.pdf` === doc?.name)
          : null;
        if (linkedBill) {
          void generateBillPdf(linkedBill)
            .then(() => recordDocumentActivity("downloaded", doc))
            .catch(console.warn);
          return;
        }
      } catch {
        // Fall through to dataUrl download
      }
    }
    if (doc?.paymentMadeId || doc?.type === "Payment Made") {
      try {
        const storedPayments = JSON.parse(localStorage.getItem("nido_purchase_payments_made_v1") || "[]");
        const linkedPayment = Array.isArray(storedPayments)
          ? storedPayments.find((p: any) => (doc?.paymentMadeId && p.id === doc.paymentMadeId) || `Payment-${p.paymentNumber}.pdf` === doc?.name)
          : null;
        if (linkedPayment) {
          void downloadPaymentMadePdf(linkedPayment)
            .then(() => recordDocumentActivity("downloaded", doc))
            .catch(console.warn);
          return;
        }
      } catch {
        // Fall through to dataUrl download
      }
    }
    if (doc?.storageBucket && doc?.storagePath) {
      void getPODocumentSignedUrl(doc.storageBucket, doc.storagePath)
        .then((signedUrl) => {
          const link = document.createElement("a");
          link.href = signedUrl;
          link.download = doc.name || "document";
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          document.body.appendChild(link);
          link.click();
          link.remove();
          recordDocumentActivity("downloaded", doc);
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : "Unable to download PO document.");
        });
      return;
    }
    if (doc?.dataUrl) {
      const link = document.createElement("a");
      link.href = doc.dataUrl;
      link.download = doc.name || "document";
      document.body.appendChild(link);
      link.click();
      link.remove();
      recordDocumentActivity("downloaded", doc);
    } else {
      const currentPO = getPOByNumber(poKey);
      if (!currentPO) {
        alert(`Downloading: ${doc.name}`);
        return;
      }
      void downloadPOPdf(currentPO)
        .then(() => recordDocumentActivity("downloaded", doc))
        .catch(console.warn);
    }
  };
  const handleDeleteDoc = (id: string) => {
    if (isDraft || isDelivered || isCancelled || isAssignmentPending) return;
    const deletedDoc = documents.find(doc => doc.id === id);
    const nextDocuments = documents.filter(doc => doc.id !== id);
    if (getPOByNumber(poKey)) updatePO(poKey, { documents: nextDocuments });
    setDocuments(nextDocuments);
    if (deletedDoc) recordDocumentActivity("deleted", deletedDoc);
  };
  const handleDeleteNote = (id: string) => {
    if (isDraft || isDelivered || isCancelled || isAssignmentPending) return;
    const nextNotes = notes.filter(n => n.id !== id);
    deletePONote(poKey, id);
    setNotes(nextNotes);
  };
  const handleAddNote = () => {
    if (isOrderCompletedOrDelivered || isCancelled || !canEditVendorOrders || !noteText.trim()) return;
    const now = new Date();
    const dateStr = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " " + now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const actor = getActivityActor("System Owner");
    const newNote: PONote = {
      id: "n" + Date.now(),
      author: actor,
      initials: actor.split(/\s+/).filter(Boolean).map(part => part[0]).join("").slice(0, 2).toUpperCase() || "SO",
      color: "#0f766e",
      date: dateStr,
      text: noteText.trim(),
      visibility: noteVisibility,
    };
    recordPOActivity(newNote);
    setNoteText("");
    setNoteVisibility("Internal Note");
  };

  const card: any = { background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, padding: "18px 20px" };

  // ── Confirm Draft PO ──────────────────────────────────────────────────────────
  const handleConfirmPO = async () => {
    if (isAssignmentPending || isWithinOneHourCancelWindow || confirmingPO) return;
    const po = getPOByNumber(poKey);
    if (!po || po.status !== "Draft") return;

    setConfirmingPO(true);
    try {
      // 1. Convert reserved stock → allocated in Supabase (or local fallback)
      if (isSupabaseUuid(po.vendorId)) {
        try {
          await raisePOAndConsumeStockInSupabase(po.poNumber);
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : `Could not confirm ${po.poNumber}. Please retry.`,
          );
          return;
        }
      } else {
        for (const li of po.items) {
          if (
            li.productCode &&
            po.vendorId &&
            li.qty > 0 &&
            String(li.status || "").toLowerCase() !== "cancelled"
          ) {
            convertReservedToAllocated(po.vendorId, li.productCode, li.qty, po.poNumber);
          }
        }
      }

      // 2. Create audit log note inside the PO
      const now = new Date();
      const dateStr =
        now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
        " " +
        now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
      const auditNote: PONote = {
        id: "audit_confirm_" + Date.now(),
        author: getActivityActor("System"),
        initials: getActivityActor("System").split(/\s+/).map(part => part[0]).join("").slice(0, 2).toUpperCase() || "SY",
        color: "#d97706",
        date: dateStr,
        text: `Purchase Order ${po.poNumber} confirmed. Status changed from Draft to Confirmed. Reserved stock converted to allocated. Vendor notification and email dispatched to ${po.vendorName} (${po.vendorEmail || "—"}).`,
        visibility: "Internal Note",
        kind: "status-change",
      };
      const updatedNotes = [auditNote, ...(po.notes || [])];

      // 3. Update PO status to Confirmed, mark active items Processing + persist audit note
      const updatedLineItems = (po.items || []).map(li =>
        String(li.status || "").toLowerCase() === "cancelled"
          ? li
          : { ...li, status: "Processing" }
      );
      updatePO(poKey, { status: "Confirmed", items: updatedLineItems, notes: updatedNotes });
      syncActivityToOrderNotes(auditNote);
      setItems(prev => prev.map(it =>
        String(it.status || "").toLowerCase() === "cancelled"
          ? it
          : { ...it, status: "Processing" }
      ));
      setOrderStatus("Processing");
      setNotes(updatedNotes);
      void attachPOPdfToPO(po.poNumber)
        .then((nextDocuments) => {
          if (nextDocuments.length > 0) setDocuments(nextDocuments);
          const latestConfirmedPO = getPOByNumber(po.poNumber) || { ...po, status: "Confirmed" as const, items: updatedLineItems };
          return downloadPOPdf(latestConfirmedPO);
        })
        .catch((err) => console.warn("Confirmed PO PDF generation failed:", err));
      const nextMasterStatus = promoteOrderSubItemsToProcessingForPO({ ...po, items: updatedLineItems });
      if (po.orderId && nextMasterStatus) {
        setOrders(prev => prev.map(order =>
          order.id === po.orderId && order.status !== nextMasterStatus
            ? { ...order, status: nextMasterStatus as any }
            : order
        ));
      }
      // 4. Send vendor email notification via server-side Resend Edge Function
      if (po.vendorEmail) {
        void dispatchPlatformEmail({
          category: "purchase_order_notification",
          to: [po.vendorEmail],
          subject: `Purchase Order Confirmed: ${po.poNumber}`,
          htmlBody: `<p>Hello ${po.vendorName},</p><p>Purchase Order <strong>${po.poNumber}</strong> (Order ${po.orderId}) has been confirmed.</p><p>Total: ₹${Number(po.grandTotal || 0).toLocaleString("en-IN")} | Payment Terms: ${po.paymentTerms || "—"}</p>`,
          textBody: `Purchase Order ${po.poNumber} (Order ${po.orderId}) has been confirmed. Total: INR ${po.grandTotal}.`,
          dedupeKey: `po_confirm_${po.poNumber}`,
          referenceType: "purchase_order",
          referenceId: po.poNumber,
        }).then((res) => {
          if (!res.sent && !res.deduplicated) {
            console.warn(`[PO Confirm] Email to ${po.vendorEmail} was not delivered: ${res.error || "provider error"}`);
          }
        });
      }

      // 5. Dispatch vendor notification event (for in-app notification listeners)
      try {
        window.dispatchEvent(
          new CustomEvent("vendorNotified", {
            detail: {
              poNumber: po.poNumber,
              vendorId: po.vendorId,
              vendorName: po.vendorName,
              orderId: po.orderId,
            },
          })
        );
      } catch {
        /* SSR safe */
      }
      toast.success(`Purchase Order ${po.poNumber} confirmed.`);
    } finally {
      setConfirmingPO(false);
    }
  };

  // ── Inline-edit qty / unit price on Draft items ───────────────────────────────
  const handleDraftItemQtyChange = (itemId: string, newQty: number) => {
    if (!isDraft || isCancelled) return;
    const currentItem = items.find(it => it.id === itemId);
    if (!currentItem || String(currentItem.status || "").toLowerCase() === "cancelled") return;
    const oldQty = Number(currentItem.qty);
    setItems(prev => {
      if (prev.some(it => it.id === itemId && String(it.status || "").toLowerCase() === "cancelled")) return prev;
      const updated = prev.map(it => {
        if (it.id !== itemId) return it;
        const po = getPOByNumber(poKey);
        if (!po) return it;
        const fmt = (n: number) => "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const unitNum = po.items[prev.indexOf(it)]?.unitPrice ?? 0;
        return { ...it, qty: newQty, total: fmt(unitNum * newQty) };
      });
      // Persist to StoredPO
      const po = getPOByNumber(poKey);
      if (po) {
        const updatedLineItems: POLineItem[] = po.items.map((li, i) => {
          if (updated[i]?.id !== itemId) return li;
          return { ...li, qty: newQty, lineSubtotal: li.unitPrice * newQty };
        });
        const activeLineItems = updatedLineItems.filter((li) => String(li.status || "").toLowerCase() !== "cancelled");
        const newSubtotal = activeLineItems.reduce((s, li) => s + li.lineSubtotal, 0);
        const sgstAmt = Math.round(activeLineItems.reduce((s, li) => s + li.lineSubtotal * ((li.gstPct ?? 18) / 2) / 100, 0) * 100) / 100;
        updatePO(poKey, { items: updatedLineItems, subtotal: newSubtotal, sgstAmt, cgstAmt: sgstAmt, grandTotal: newSubtotal + sgstAmt * 2 });
      }
      return updated;
    });
    if (oldQty !== newQty) {
      recordPOActivity(
        makePOActivity(
          `${currentItem.name} quantity updated from ${oldQty} to ${newQty}.`,
          "activity",
          `activity_qty_${poKey}_${itemId}_${newQty}_${Date.now()}`,
        ),
      );
    }
  };

  const handleDraftItemPriceChange = (itemId: string, newPrice: number) => {
    if (!isDraft || isCancelled) return;
    const currentItem = items.find(it => it.id === itemId);
    if (!currentItem || String(currentItem.status || "").toLowerCase() === "cancelled") return;
    const poSnapshot = getPOByNumber(poKey);
    const currentIdx = items.findIndex(it => it.id === itemId);
    const oldPrice = poSnapshot?.items[currentIdx]?.unitPrice;
    setItems(prev => {
      if (prev.some(it => it.id === itemId && String(it.status || "").toLowerCase() === "cancelled")) return prev;
      const updated = prev.map(it => {
        if (it.id !== itemId) return it;
        const fmt = (n: number) => "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return { ...it, unitPrice: fmt(newPrice), total: fmt(newPrice * it.qty) };
      });
      // Persist to StoredPO
      const po = getPOByNumber(poKey);
      if (po) {
        const updatedLineItems: POLineItem[] = po.items.map((li, i) => {
          if (updated[i]?.id !== itemId) return li;
          return { ...li, unitPrice: newPrice, lineSubtotal: newPrice * li.qty };
        });
        const activeLineItems = updatedLineItems.filter((li) => String(li.status || "").toLowerCase() !== "cancelled");
        const newSubtotal = activeLineItems.reduce((s, li) => s + li.lineSubtotal, 0);
        const sgstAmt = Math.round(activeLineItems.reduce((s, li) => s + li.lineSubtotal * ((li.gstPct ?? 18) / 2) / 100, 0) * 100) / 100;
        updatePO(poKey, { items: updatedLineItems, subtotal: newSubtotal, sgstAmt, cgstAmt: sgstAmt, grandTotal: newSubtotal + sgstAmt * 2 });
      }
      return updated;
    });
    if (oldPrice !== newPrice) {
      const fmtPrice = (n: number) => "₹ " + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      recordPOActivity(
        makePOActivity(
          `${currentItem.name} unit price updated from ${oldPrice !== undefined ? fmtPrice(oldPrice) : currentItem.unitPrice} to ${fmtPrice(newPrice)}.`,
          "activity",
          `activity_price_${poKey}_${itemId}_${newPrice}_${Date.now()}`,
        ),
      );
    }
  };

  if (!canViewVendorOrders) {
    return (
      <div style={{ fontFamily: "'Inter','Segoe UI',sans-serif", background: "#ffffff", minHeight: "100vh", color: "#111827" }}>
        <div style={{ maxWidth: 1360, margin: "0 auto", padding: "48px 24px" }}>
          <button onClick={() => navigate(-1)} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: "none", color: "#4b5563", cursor: "pointer", fontSize: 13.5, fontWeight: 500, padding: 0, marginBottom: 18, fontFamily: "inherit" }}>
            ← Back
          </button>
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "40px 24px", textAlign: "center" }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#991b1b", marginBottom: 8 }}>
              Access Restricted
            </div>
            <div style={{ fontSize: 13.5, color: "#6b7280", marginBottom: 18 }}>
              You do not have permission to view Purchase Order / Vendor Order details.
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
      </div>
    );
  }

  if (!realPO && poLoadState === "loading") {
    return (
      <div style={{ fontFamily: "'Inter','Segoe UI',sans-serif", background: "#ffffff", minHeight: "100vh", color: "#111827" }}>
        <div style={{ maxWidth: 1360, margin: "0 auto", padding: "48px 24px" }}>
          <button onClick={() => navigate("/vendor-orders")} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: "none", color: "#4b5563", cursor: "pointer", fontSize: 13.5, fontWeight: 500, padding: 0, marginBottom: 18, fontFamily: "inherit" }}>
            ← Back to Vendor Orders
          </button>
          <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, padding: "40px 24px", textAlign: "center", color: "#6b7280", fontSize: 14 }}>
            Loading Purchase Order {poKey}...
          </div>
        </div>
      </div>
    );
  }

  if (!realPO && (poLoadState === "error" || poLoadState === "missing")) {
    return (
      <div style={{ fontFamily: "'Inter','Segoe UI',sans-serif", background: "#ffffff", minHeight: "100vh", color: "#111827" }}>
        <div style={{ maxWidth: 1360, margin: "0 auto", padding: "48px 24px" }}>
          <button onClick={() => navigate("/vendor-orders")} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: "none", color: "#4b5563", cursor: "pointer", fontSize: 13.5, fontWeight: 500, padding: 0, marginBottom: 18, fontFamily: "inherit" }}>
            ← Back to Vendor Orders
          </button>
          <div style={{ background: poLoadState === "error" ? "#fef2f2" : "#fff", border: `1px solid ${poLoadState === "error" ? "#fecaca" : "#e5e7eb"}`, borderRadius: 10, padding: "40px 24px", textAlign: "center" }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: poLoadState === "error" ? "#991b1b" : "#111827", marginBottom: 8 }}>
              {poLoadState === "error" ? `Unable to load Purchase Order ${poKey}` : `Purchase Order ${poKey} not found`}
            </div>
            <div style={{ fontSize: 13.5, color: "#6b7280", marginBottom: 18 }}>
              {poLoadState === "error" ? poLoadError : "This purchase order does not exist or you do not have access to view it."}
            </div>
            <div style={{ display: "inline-flex", gap: 10 }}>
              <button
                type="button"
                onClick={() => setPoReloadNonce((n) => n + 1)}
                style={{ padding: "8px 16px", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", color: "#374151", cursor: "pointer", fontSize: 13, fontWeight: 600, fontFamily: "inherit" }}
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => navigate("/vendor-orders")}
                style={{ padding: "8px 16px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontSize: 13, fontWeight: 600, fontFamily: "inherit" }}
              >
                Back to Vendor Orders
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ fontFamily: "'Inter','Segoe UI',sans-serif", background: "#ffffff", minHeight: "100vh", color: "#111827" }}>
      <div style={{ maxWidth: 1360, margin: "0 auto", padding: "28px 24px 60px" }}>

        {/* Back */}
        <button onClick={() => navigate(-1)} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: "none", cursor: "pointer", color: "#6b7280", fontSize: 13, fontFamily: "inherit", marginBottom: 12, padding: 0 }}>
          ← Back
        </button>

        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 6 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>
                <span style={{ color: "#374151" }}>{formatVendorOrderNumber(initialData.poNumber)}</span>
              </h1>
              <StatusPill status={vendorDisplayStatus} />
              {isPOCancelled && <span style={{ padding: "4px 11px", borderRadius: 14, fontSize: 12.5, fontWeight: 500, background: "#fef2f2", color: "#991b1b", border: "1px solid #fca5a5" }}>PO Cancelled</span>}
              {isMasterOrderCancelled && <span style={{ padding: "4px 11px", borderRadius: 14, fontSize: 12.5, fontWeight: 600, background: "#fef2f2", color: "#991b1b", border: "1px solid #fca5a5" }}>Order Cancelled</span>}
            </div>
            <div style={{ fontSize: 13, color: "#6b7280", marginTop: 5, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span>Vendor Order</span>
              <span style={{ color: "#d1d5db" }}>•</span>
              <span>Created on <b style={{ color: "#374151" }}>{initialData.createdOn}</b></span>
              <span style={{ color: "#d1d5db" }}>•</span>
              <span>From <b style={{ color: "#374151" }}>{initialData.vendorName}</b></span>
            </div>
          </div>
          {!isCancelled && !isAssignmentPending && canEditVendorOrders && (
            <div style={{ display: "flex", gap: 10, flexShrink: 0 }}>
              {isDraft && (
                <button
                  type="button"
                  disabled={isConfirmPODisabled}
                  onClick={() => {
                    void handleConfirmPO();
                  }}
                  title={
                    isWithinOneHourCancelWindow
                      ? `PO confirmation is locked for 1 hour after order placement (${remainingUnlockMinutes}m remaining)`
                      : "Confirm this Purchase Order and notify the vendor"
                  }
                  style={{
                    padding: "9px 16px",
                    border: "none",
                    borderRadius: 8,
                    background: isConfirmPODisabled ? "#9ca3af" : "#16a34a",
                    color: "#fff",
                    cursor: isConfirmPODisabled ? "not-allowed" : "pointer",
                    fontWeight: 600,
                    fontSize: 13.5,
                    fontFamily: "inherit",
                    opacity: isConfirmPODisabled ? 0.75 : 1,
                  }}
                >
                  {confirmingPO
                    ? "Confirming..."
                    : isWithinOneHourCancelWindow
                      ? `Confirm PO (${remainingUnlockMinutes}m)`
                      : "Confirm PO"}
                </button>
              )}
              {!isDraft && !isDigitalOrder && (
                <button
                  type="button"
                  onClick={() => setGrnModalOpen(true)}
                  style={{ padding: "9px 16px", border: "1px solid #bfdbfe", borderRadius: 8, background: "#eff6ff", color: "#1d4ed8", cursor: "pointer", fontWeight: 600, fontSize: 13.5, fontFamily: "inherit" }}
                >
                  Record GRN / Inspect
                </button>
              )}
              <button
                type="button"
                disabled={isCancelPODisabled}
                title={
                  isDraft
                    ? "Confirm this Purchase Order before performing any actions"
                    : isCancelPODisabled
                      ? (isDigitalOrder
                        ? "Cannot cancel PO once digital items are provisioned"
                        : "Cannot cancel PO once physical items are shipped")
                      : undefined
                }
                onClick={() => { if (!isCancelPODisabled) setShowCancelPO(true); }}
                style={{
                  padding: "9px 20px",
                  border: isCancelPODisabled ? "1px solid #d1d5db" : "1px solid #fca5a5",
                  borderRadius: 8,
                  background: isCancelPODisabled ? "#f3f4f6" : "#fef2f2",
                  color: isCancelPODisabled ? "#9ca3af" : "#dc2626",
                  cursor: isCancelPODisabled ? "not-allowed" : "pointer",
                  opacity: isCancelPODisabled ? 0.7 : 1,
                  fontWeight: 600,
                  fontSize: 13.5,
                  fontFamily: "inherit",
                }}
              >
                Cancel PO
              </button>
            </div>
          )}
        </div>

        {isDraft && !isCancelled && (
          <div
            style={{
              background: isWithinOneHourCancelWindow ? "#fffbeb" : "#f0fdf4",
              border: `1px solid ${isWithinOneHourCancelWindow ? "#fcd34d" : "#bbf7d0"}`,
              borderRadius: 10,
              padding: "12px 16px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              color: isWithinOneHourCancelWindow ? "#92400e" : "#166534",
              marginBottom: 16,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 16 }}>{isWithinOneHourCancelWindow ? "⏳" : "✅"}</span>
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                {isWithinOneHourCancelWindow
                  ? `Draft Purchase Order — PO confirmation is disabled for 1 hour from order placement (${remainingUnlockMinutes}m remaining while client cancellation window is open).`
                  : "Draft Purchase Order — The 1-hour client cancellation window has ended. You can now confirm this Purchase Order."}
              </div>
            </div>
            {!isAssignmentPending && canEditVendorOrders && (
              <button
                type="button"
                disabled={isConfirmPODisabled}
                onClick={() => {
                  void handleConfirmPO();
                }}
                style={{
                  padding: "7px 14px",
                  border: "none",
                  borderRadius: 8,
                  background: isConfirmPODisabled ? "#d1d5db" : "#16a34a",
                  color: isConfirmPODisabled ? "#4b5563" : "#fff",
                  cursor: isConfirmPODisabled ? "not-allowed" : "pointer",
                  fontWeight: 600,
                  fontSize: 12.5,
                  fontFamily: "inherit",
                }}
              >
                {confirmingPO ? "Confirming..." : "Confirm PO"}
              </button>
            )}
          </div>
        )}

        {/* Cancellation Reason Banner */}
        {!isDigitalOrder && (
          <GrnInspectionModal
            open={grnModalOpen}
            onOpenChange={setGrnModalOpen}
            poNumber={initialData.poNumber}
            vendorName={initialData.vendorName}
            receivedBy="Warehouse Team"
            isDigital={false}
            lines={items
              .filter((it) => String(it.status || "").toLowerCase() !== "cancelled")
              .map((it) => ({
                subOrderId: it.subOrderId || it.id,
                itemName: it.name,
                orderedQty: Math.max(1, Number(it.qty) || 1),
              }))}
            onSuccess={(grn, recordedSubOrderIds) => {
              const grnLabel = (grn as { grn_number?: string })?.grn_number || "GRN";
              recordPOActivity(
                makePOActivity(
                  `Recorded Goods Receipt / Inspection (${grnLabel}) for ${(recordedSubOrderIds?.length || 1)} item(s).`,
                  "activity",
                  `activity_grn_${poKey}_${Date.now()}`,
                ),
              );
              setGrnRecordedSubOrderIds((prev) => {
                const next = new Set(prev);
                for (const subId of recordedSubOrderIds ?? []) {
                  if (subId) next.add(subId);
                }
                for (const gi of grn.goods_receipt_items ?? []) {
                  if ((Number(gi.accepted_qty) || 0) + (Number(gi.rejected_qty) || 0) > 0) {
                    next.add(gi.sub_order_id);
                  }
                }
                return next;
              });
              void loadGoodsReceiptsFromSupabase(initialData.poNumber)
                .then((grns) => {
                  const recorded = new Set<string>(recordedSubOrderIds ?? []);
                  for (const row of grns) {
                    if (row.status === "Cancelled") continue;
                    for (const gi of row.goods_receipt_items ?? []) {
                      if ((Number(gi.accepted_qty) || 0) + (Number(gi.rejected_qty) || 0) > 0) {
                        recorded.add(gi.sub_order_id);
                      }
                    }
                  }
                  setGrnRecordedSubOrderIds(recorded);
                })
                .catch(() => undefined);
              const previousItems = items;
              void loadPurchaseOrderByNumberFromSupabase(poKey)
                .then((fetched) => {
                  if (!fetched) return;
                  const reconciled = storedPOToDetail(fetched, effectiveMasterOrder);
                  setItems(reconciled.items);
                  setOrderStatus(reconciled.status);
                  reconciled.items.forEach((nextItem, idx) => {
                    const prevItem =
                      previousItems.find(
                        (it) =>
                          (nextItem.subOrderId && it.subOrderId === nextItem.subOrderId) ||
                          it.id === nextItem.id,
                      ) || previousItems[idx];
                    if (prevItem && prevItem.status !== nextItem.status) {
                      const text = `${nextItem.name || "Item"} status changed from ${prevItem.status} to ${nextItem.status}.`;
                      recordPOActivity(
                        makePOActivity(
                          text,
                          "status-change",
                          `activity_item_status_${poKey}_${nextItem.id}_${nextItem.status}_${Date.now()}`,
                        ),
                      );
                    }
                  });
                })
                .catch(() => undefined);
            }}
          />
        )}
        {isMasterOrderCancelled && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 9, padding: "12px 18px", marginTop: 14, marginBottom: 4, display: "flex", alignItems: "flex-start", gap: 10 }}>
            <span style={{ color: "#dc2626", fontSize: 16, flexShrink: 0, marginTop: 1 }}>ℹ</span>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#991b1b", marginBottom: 3, textTransform: "uppercase", letterSpacing: 0.5 }}>Master Order Cancelled</div>
              <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.5 }}>
                The linked order was cancelled, so this purchase order is also cancelled and cannot be edited or updated.
                {linkedMasterOrder?.cancelReason ? ` Reason: ${linkedMasterOrder.cancelReason}` : ""}
              </div>
            </div>
          </div>
        )}
        {isPOCancelled && !isMasterOrderCancelled && poCancelReason && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 9, padding: "12px 18px", marginTop: 14, marginBottom: 4, display: "flex", alignItems: "flex-start", gap: 10 }}>
            <span style={{ color: "#dc2626", fontSize: 16, flexShrink: 0, marginTop: 1 }}>ℹ</span>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#991b1b", marginBottom: 3, textTransform: "uppercase", letterSpacing: 0.5 }}>Cancellation Reason</div>
              <div style={{ fontSize: 13.5, color: "#374151", lineHeight: 1.5 }}>{poCancelReason}</div>
            </div>
          </div>
        )}

        {isAssignmentPending && linkedMasterOrder && (
          <div
            role="alert"
            style={{ background: "#fffbeb", border: "1px solid #fcd34d", borderRadius: 9, padding: "12px 18px", marginTop: 14, marginBottom: 4, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", color: "#92400e" }}
          >
            <div style={{ fontSize: 13.5, lineHeight: 1.5 }}>
              <b>Order Assignment Required:</b> Complete and save Assignment on Order <b>{linkedMasterOrder.id}</b> in My Orders before working on this Vendor Order.
            </div>
            <button
              type="button"
              onClick={() => navigate(`/orders/${linkedMasterOrder.id}`)}
              style={{ padding: "7px 14px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 12.5, fontFamily: "inherit", whiteSpace: "nowrap" }}
            >
              Go to Order {linkedMasterOrder.id}
            </button>
          </div>
        )}

        {isPoProcessingLockedForCurrentUser && (
          <div
            role="status"
            style={{ background: "#f8fafc", border: "1px solid #cbd5e1", borderRadius: 9, padding: "12px 18px", marginTop: 14, marginBottom: 4, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", color: "#334155", fontSize: 13 }}
          >
            <div>
              <b>Read-Only Access:</b> {poProcessingLockMessage}
              {canEditPOAssignment && isPoAssignedNamePresent && (
                <span> If {currentAssignedName} is unavailable, you can reassign this purchase order to an available user.</span>
              )}
            </div>
            {canEditPOAssignment && (
              <button
                type="button"
                onClick={() => setShowEditAssignment(true)}
                style={{ padding: "7px 14px", border: "none", borderRadius: 7, background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600, fontSize: 12.5, fontFamily: "inherit", whiteSpace: "nowrap" }}
              >
                {isPoAssignedNamePresent ? "Reassign PO" : "Assign PO"}
              </button>
            )}
          </div>
        )}

        <div
          aria-disabled={isAssignmentPending || undefined}
          style={isAssignmentPending ? { opacity: 0.55, pointerEvents: "none", userSelect: "none" } : undefined}
        >
          {/* Info Cards */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 16, marginTop: 20, marginBottom: 20 }}>
            <InfoCard title="Vendor Information">
              <Field label="Vendor Name" value={initialData.vendor.name} />
              <Field label="Contact Person" value={initialData.vendor.contactPerson} />
              <Field label="Email" value={initialData.vendor.email} />
              <Field label="Phone" value={initialData.vendor.phone} />
            </InfoCard>
            <InfoCard title="Shipping Information">
              <Field label="Shipping Address" value={initialData.shipping.address} />
              <Field label="Delivery Method" value={initialData.shipping.deliveryMethod} />
              <Field label="Requested Delivery" value={initialData.shipping.requestedDelivery} />
            </InfoCard>
            <InfoCard title="Billing Information">
              <Field label="Billing Address" value={initialData.billing.address} />
              <Field label="Payment Terms" value={initialData.billing.paymentTerms} />
              <Field label="Payment Method" value={initialData.billing.paymentMethod} />
            </InfoCard>
            <InfoCard title="Vendor Order Summary">
              {[
                ["VO Number", formatVendorOrderNumber(initialData.poNumber)],
                ["Linked Master Order", initialData.linkedMasterOrder],
                ["Order Status", isMasterOrderCancelled ? "Cancelled" : "Active"],
                ["Total Items", initialData.totalItems],
                ["Total Amount", initialData.totalAmount],
                ["Order Date", initialData.orderDate],
              ].map(([l, v]) => (
                <div key={l as string} style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                  <span style={{ fontSize: 12.5, color: "#6b7280" }}>{l as string}</span>
                  <span style={{ fontSize: 13, fontWeight: l === "Linked Master Order" || l === "Order Status" ? 600 : 500, color: l === "Linked Master Order" ? "#2563eb" : l === "Order Status" && isMasterOrderCancelled ? "#991b1b" : "#111827", cursor: l === "Linked Master Order" ? "pointer" : "default" }}
                    onClick={() => l === "Linked Master Order" && navigate(`/orders/${v}`)}
                  >{v as string}</span>
                </div>
              ))}
            </InfoCard>
          </div>

          {/* Stepper + Assignment */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 300px", gap: 16, marginBottom: 20 }}>
            <div style={card}>
              <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 24 }}>
                <div style={{ width: 42, height: 42, borderRadius: "50%", background: "#f0fdf4", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>🚚</div>
                <div>
                  <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 1 }}>Supplier Fulfillment Progress</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{vendorDisplayStatus}</div>
                  <div style={{ fontSize: 12, color: "#6b7280" }}>Driven by the saved fulfillment status of the PO lines.</div>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(155px, 1fr))", gap: 10, marginBottom: 16 }}>
                <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: "10px 12px" }}>
                  <div style={{ fontSize: 11, color: "#6b7280" }}>Internal PO lifecycle</div>
                  <div style={{ marginTop: 3, fontSize: 13, fontWeight: 700 }}>
                    {isCancelled ? "Cancelled" : isDraft ? "Draft" : "Confirmed"}
                  </div>
                </div>
                <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: "10px 12px" }}>
                  <div style={{ fontSize: 11, color: "#6b7280" }}>Fulfillment scope</div>
                  <div style={{ marginTop: 3, fontSize: 13, fontWeight: 700 }}>
                    {items.length} line{items.length === 1 ? "" : "s"} · {items.reduce((sum, item) => sum + (Number(item.qty) || 0), 0)} ordered units
                  </div>
                </div>
                <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: "10px 12px" }}>
                  <div style={{ fontSize: 11, color: "#6b7280" }}>Next action</div>
                  <div style={{ marginTop: 3, fontSize: 12, lineHeight: 1.45, fontWeight: 600 }}>
                    {isCancelled
                      ? "No further fulfillment updates."
                      : isDraft
                        ? "Review the vendor, quantities and terms before confirming."
                        : isDigitalOrder
                          ? "Record actual provider quantities; activation depends on the product terms."
                          : orderStatus === "Pending Shipping"
                            ? "Record dispatch tracking before marking items shipped."
                            : orderStatus === "Shipped" || orderStatus === "Partially Shipped"
                              ? "Capture proof of delivery and delivered quantities."
                              : orderStatus === "Delivered" || orderStatus === "Partially Delivered"
                                ? "Complete acceptance under the applicable client terms."
                                : "Advance each line only after its required work is complete."}
                  </div>
                </div>
              </div>
              {isDigitalOrder ? (
                <div>
                  <div style={{ marginBottom: 8, fontSize: 11, fontWeight: 600, color: "#6b7280" }}>Digital fulfillment stages</div>
                  <div style={{ display: "grid", gridTemplateColumns: `repeat(${getVendorDigitalFulfillmentStatusSequence().length}, minmax(0, 1fr))`, gap: 5 }}>
                    {getVendorDigitalFulfillmentStatusSequence().map((stage, index) => {
                      const done = digitalStageIndex > index;
                      const current = digitalStageIndex === index;
                      return (
                        <div key={stage} style={{ minWidth: 0, textAlign: "center" }}>
                          <div style={{ height: 4, borderRadius: 4, marginBottom: 6, background: done || current ? "#2563eb" : "#e5e7eb" }} />
                          <span style={{ display: "block", fontSize: 9.5, lineHeight: 1.25, color: current ? "#1d4ed8" : "#6b7280", fontWeight: current ? 700 : 500 }}>
                            {stage}
                          </span>
                          {stage === "Validated" && (
                            <span style={{ display: "block", fontSize: 8.5, lineHeight: 1.2, color: current ? "#1d4ed8" : "#9ca3af", fontWeight: 500 }}>
                              (Ready to move for clients)
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <Stepper currentStatus={orderStatus} />
              )}
              <div style={{ marginTop: 12, fontSize: 11.5, color: "#6b7280" }}>
                Invoice, payment, credit and refund states are tracked separately from fulfillment.
                {isDigitalOrder ? " Digital provisioning counts are recorded per line; no fixed percentage is assumed." : ""}
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 20, flexWrap: "wrap" }}>
                {isCancelled ? (
                  <span style={{ fontSize: 12.5, color: "#9ca3af", fontStyle: "italic" }}>This PO is cancelled and can no longer be updated.</span>
                ) : isAssignmentPending ? (
                  <span style={{ fontSize: 12.5, color: "#92400e", fontStyle: "italic" }}>Complete Assignment on the master order before confirming or updating this PO.</span>
                ) : isDraft ? (
                  <span style={{ fontSize: 12.5, color: "#92400e", background: "#fffbeb", border: "1px solid #fcd34d", borderRadius: 7, padding: "6px 12px", fontWeight: 500 }}>
                    Draft – Confirm this PO from NIDO Order Details to send to vendor
                  </span>
                ) : isDelivered ? (
                  <span style={{ fontSize: 12.5, color: "#166534", fontStyle: "italic" }}>This PO is Delivered and can no longer be updated.</span>
                ) : (
                  <span style={{ fontSize: 12.5, color: "#6b7280", fontStyle: "italic" }}>
                    Status updates automatically from item fulfillment progress.
                  </span>
                )}
              </div>
            </div>

            <div style={card}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 13.5 }}>Assignment</span>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {poAutoAssignmentEnabled && (
                    <span style={{ fontSize: 11.5, color: "#059669", fontWeight: 600 }}>Auto Assignment Active</span>
                  )}
                  {!isCancelled && canEditPOAssignment && (
                    <button onClick={() => setShowEditAssignment(true)} style={{ background: "none", border: "none", color: "#2563eb", cursor: "pointer", fontSize: 13, fontWeight: 600, fontFamily: "inherit" }}>
                      ✎ {isPoAssignedNamePresent ? "Reassign" : "Assign"}
                    </button>
                  )}
                </div>
              </div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 6 }}>Assigned To</div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                <Avatar initials={assignment.initials} color="#2563eb" size={36} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{assignment.assignedTo}</div>
                  <div style={{ fontSize: 12, color: "#6b7280" }}>{assignment.role}</div>
                </div>
              </div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 2 }}>Assigned On</div>
              <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 14 }}>{assignment.assignedOn}</div>
              <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 4 }}>Notes</div>
              <div style={{ fontSize: 13, color: "#374151", lineHeight: 1.55 }}>{assignment.notes}</div>
            </div>
          </div>

          {/* Items Section */}
          <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginBottom: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid #f3f4f6", padding: "0 20px" }}>
              <div style={{ padding: "14px 0", fontSize: 14, fontWeight: 700, color: "#111827" }}>
                Items ({items.length})
              </div>
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "#9ca3af", fontSize: 14 }}>🔍</span>
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search items..." style={{ padding: "7px 12px 7px 30px", border: "1px solid #e5e7eb", borderRadius: 7, fontSize: 13, fontFamily: "inherit", outline: "none", width: 200 }} />
              </div>
            </div>
            <style>{`
            .vendor-po-items-grid > * {
              align-self: stretch;
              box-sizing: border-box;
              border-right: 1px solid #e5e7eb;
              padding: 14px 10px;
            }
            .vendor-po-items-grid.vendor-po-items-header > * {
              padding: 10px 10px;
            }
            .vendor-po-items-grid > *:first-child {
              padding-left: 0;
            }
            .vendor-po-items-grid > *:last-child {
              border-right: none;
              padding-right: 0;
            }
          `}</style>
            <div className="vendor-po-items-grid vendor-po-items-header" style={{ display: "grid", gridTemplateColumns: itemTableGridTemplate, padding: "0 20px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.5 }}>
              {(isDigitalOrder
                ? ["#", "ITEM DETAILS", "SKU / DESCRIPTION", "TOTAL", "STATUS", DIGITAL_PRODUCT_HEADERS.provisioning, "ACTIONS"]
                : isMixedOrder
                  ? ["#", "ITEM DETAILS", "SKU / DESCRIPTION", "QTY", "UNIT PRICE", "TOTAL", "STATUS", "DELIVERY / PROVISIONING", "TRACKING INFO", "ACTIONS"]
                  : ["#", "ITEM DETAILS", "SKU / DESCRIPTION", "QTY", "UNIT PRICE", "TOTAL", "STATUS", "EXPECTED DELIVERY", "TRACKING INFO", "ACTIONS"]
              ).map(h => <div key={h}>{h}</div>)}
            </div>
            {filteredItems.length === 0 && (
              <div style={{ padding: "40px", textAlign: "center", color: "#9ca3af", fontSize: 14 }}>No items found.</div>
            )}
            {filteredItems.map((item, idx) => (
              <div className="vendor-po-items-grid" key={item.id} style={{ display: "grid", gridTemplateColumns: itemTableGridTemplate, padding: "0 20px", alignItems: "stretch", borderBottom: idx < filteredItems.length - 1 ? "1px solid #e5e7eb" : "none", background: "#fff" }}>
                <div style={{ color: "#6b7280", fontSize: 13, paddingTop: 3 }}>{item.num}</div>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ width: 40, height: 40, background: "#f3f4f6", borderRadius: 7, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>{item.image}</div>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>{item.name}</div>
                      {(item.category || item.productCode) && (
                        <div style={{ marginTop: 2, fontSize: 11, color: "#6b7280" }}>
                          {item.category ? `Category: ${item.category}` : ""}
                          {item.category && item.productCode ? " · " : ""}
                          {item.productCode ? `Product code: ${item.productCode}` : ""}
                        </div>
                      )}
                      {item.description && (
                        <div style={{ marginTop: 3, fontSize: 11, color: "#6b7280", lineHeight: 1.35 }}>
                          {item.description}
                        </div>
                      )}
                      {(() => {
                        const keyFeatures = getProductSpecLines(item.specs, item.configuration);
                        return keyFeatures.length > 0 ? (
                          <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 2 }}>
                            {keyFeatures.map((feature, fIdx) => (
                              <div key={fIdx} style={{ fontSize: 11, color: "#6b7280", lineHeight: 1.35 }}>
                                • {feature}
                              </div>
                            ))}
                          </div>
                        ) : null;
                      })()}
                      <ProductConfigurationSummary
                        configuration={item.configuration}
                        priceAdjustment={item.configurationPriceAdjustment}
                      />
                      {!isDigitalOrder && !isDigitalDocumentProduct(item) && (
                        <div style={{ marginTop: 6, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, maxWidth: 260 }}>
                          <div style={{ fontSize: 10.5, color: "#6b7280" }}>
                            Reference No
                            <div style={{ marginTop: 2, fontSize: 11.5, color: "#374151", overflowWrap: "anywhere" }}>
                              {String(item.referenceNumber || "").trim() || "—"}
                            </div>
                          </div>
                          <div style={{ fontSize: 10.5, color: "#6b7280" }}>
                            Serial No
                            <div style={{ marginTop: 2, fontSize: 11.5, color: "#374151", overflowWrap: "anywhere" }}>
                              {String(item.serialNumber || "").trim() || "—"}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <div>
                  {getProductSpecLines(item.specs, item.configuration).map(s => <div key={s} style={{ fontSize: 11.5, color: "#6b7280" }}>• {s}</div>)}
                  <ProductConfigurationSummary
                    configuration={item.configuration}
                    priceAdjustment={item.configurationPriceAdjustment}
                  />
                </div>
                {!isDigitalOrder && (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>
                      {isMixedOrder && isDigitalDocumentProduct(item) ? "—" : item.qty}
                    </div>
                    <div style={{ fontSize: 13 }}>
                      {isMixedOrder && isDigitalDocumentProduct(item) ? "—" : item.unitPrice}
                    </div>
                  </>
                )}
                <div style={{ fontSize: 13, fontWeight: 600 }}>{item.total}</div>
                <div>
                  <StatusDropdown
                    status={item.status}
                    onChange={s => handleItemStatusChange(item.id, s)}
                    disabled={isDraft || isCancelled || !canEditVendorOrders || item.status === "Cancelled" || (isDigitalDocumentProduct(item) && item.status === "Provisioned") || item.status === "Validated" || item.status === "Delivered"}
                    allowCancel={false}
                    digital={isDigitalDocumentProduct(item)}
                    quantity={item.qty}
                    blockDelivered={!isDigitalDocumentProduct(item) && !grnRecordedSubOrderIds.has(item.subOrderId || item.id)}
                  />
                  {!isDigitalDocumentProduct(item) && item.status === "Shipped" && !grnRecordedSubOrderIds.has(item.subOrderId || item.id) && (
                    <div style={{ fontSize: 10.5, color: "#92400e", marginTop: 4 }}>
                      Record GRN / Inspect to unlock Delivered
                    </div>
                  )}
                  {item.status === "Cancelled" && (item as any).cancelReason && (
                    <div style={{ fontSize: 11, color: "#991b1b", marginTop: 5, lineHeight: 1.4, fontStyle: "italic" }}>
                      Reason: {(item as any).cancelReason}
                    </div>
                  )}
                  {isDigitalDocumentProduct(item) && (item as any).provisioningDetails && (
                    <div style={{ marginTop: 5 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setViewingProvisionDetails({
                            itemName: item.name,
                            status: item.status,
                            details: (item as any).provisioningDetails,
                          })
                        }
                        style={{
                          padding: "2px 8px",
                          fontSize: 11,
                          fontWeight: 600,
                          color: "#0f766e",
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
                  )}
                </div>
                <div style={{ fontSize: 12.5, color: "#374151" }}>{isDigitalDocumentProduct(item) ? getDocumentProductPresentation(item, { quantity: item.qty }).provisioningTime : item.expectedDelivery}</div>
                {!isDigitalOrder && (
                  <div style={{ fontSize: 12, color: "#374151", lineHeight: 1.65 }}>
                    {isDigitalDocumentProduct(item) ? (
                      <span style={{ color: "#d1d5db" }}>—</span>
                    ) : item.tracking ? (
                      <>
                        <div style={{ fontWeight: 600, fontSize: 12.5 }}>{item.tracking.number}</div>
                        <div style={{ color: "#6b7280" }}>{item.tracking.carrier}</div>
                        <div style={{ color: "#6b7280" }}>{item.tracking.note}</div>
                        {(() => {
                          const { href, label } = resolveTrackingLink(item.tracking);
                          return href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ color: "#2563eb", textDecoration: "underline", fontSize: 12, wordBreak: "break-all" }}
                            >
                              {label}
                            </a>
                          ) : (
                            <span style={{ color: "#6b7280", fontSize: 12 }}>{label}</span>
                          );
                        })()}
                      </>
                    ) : <span style={{ color: "#d1d5db" }}>—</span>}
                    {!isDigitalDocumentProduct(item) && !isDraft && !isCancelled && canEditVendorOrders && item.status === "Shipped" && (
                      <div style={{ marginTop: 7 }}>
                        <button
                          onClick={() => setUpdateTrackingItem({
                            id: item.id,
                            name: item.name,
                            tracking: item.tracking,
                            referenceNumber: item.referenceNumber || "",
                            serialNumber: item.serialNumber || "",
                          })}
                          style={{ padding: "3px 10px", border: "1px solid #d1d5db", borderRadius: 5, background: "#f9fafb", color: "#374151", cursor: "pointer", fontSize: 11.5, fontWeight: 600, fontFamily: "inherit" }}
                        >
                          Update
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div style={{ minWidth: 0 }}>
                  {item.status === "Cancelled" ? (
                    <span style={{ fontSize: 12, color: "#991b1b", fontWeight: 600 }}>Cancelled</span>
                  ) : !canEditVendorOrders || item.status === "Shipped" || item.status === "Partially Delivered" || item.status === "Delivered" || isDraft ||
                    (isDigitalDocumentProduct(item) && hasDigitalLicenseBeenProvisioned(item.status, item.qty)) ? (
                    <button
                      type="button"
                      disabled
                      title={!canEditVendorOrders
                        ? "View-only permission: you do not have edit access for this module."
                        : isDraft
                          ? "Confirm this PO from NIDO Order Details before performing actions"
                          : isDigitalDocumentProduct(item)
                            ? "Items cannot be cancelled after a license has been provisioned"
                            : "Shipped and delivered items cannot be cancelled here"}
                      style={{ padding: "5px 12px", border: "1px solid #e5e7eb", borderRadius: 6, background: "#f9fafb", color: "#9ca3af", cursor: "not-allowed", opacity: 0.7, fontSize: 11.5, fontWeight: 600, fontFamily: "inherit" }}
                    >
                      Cancel
                    </button>
                  ) : isCancelled ? (
                    <span style={{ fontSize: 12, color: "#d1d5db" }}>—</span>
                  ) : (
                    <button
                      onClick={() => setPendingItemCancel({ id: item.id, name: item.name })}
                      style={{ padding: "5px 12px", border: "1px solid #fca5a5", borderRadius: 6, background: "#fff", color: "#dc2626", cursor: "pointer", fontSize: 11.5, fontWeight: 600, fontFamily: "inherit" }}
                    >
                      Cancel
                    </button>
                  )}
                  {(() => {
                    const poLine = realPO?.items?.find((li) => li.id === item.id || li.name === item.name);
                    const subId = poLine?.subOrderId || realPO?.subOrderId || item.id;
                    const rtvOptions = eligibleRtvBySubOrder.get(subId) || [];
                    if (rtvOptions.length === 0) return null;
                    return (
                      <button
                        type="button"
                        disabled={!canPerformRtv || isSubmittingRtv}
                        title={canPerformRtv ? "Return inspected goods to vendor" : "Procurement edit permission required for RTV"}
                        onClick={() => setPendingRtvTarget({ subOrderId: subId, itemName: item.name, options: rtvOptions })}
                        style={{
                          marginTop: 6,
                          padding: "5px 10px",
                          border: "1px solid #bfdbfe",
                          borderRadius: 6,
                          background: canPerformRtv ? "#eff6ff" : "#f9fafb",
                          color: canPerformRtv ? "#1d4ed8" : "#9ca3af",
                          cursor: canPerformRtv && !isSubmittingRtv ? "pointer" : "not-allowed",
                          fontSize: 11.5,
                          fontWeight: 600,
                          fontFamily: "inherit",
                          display: "block",
                        }}
                      >
                        Return to Vendor
                      </button>
                    );
                  })()}
                </div>
              </div>
            ))}
            {/* Totals */}
            <div style={{ padding: "16px 20px", borderTop: "1px solid #f3f4f6", display: "flex", justifyContent: "flex-end" }}>
              <div style={{ width: 280 }}>
                {realPO ? (
                  <>
                    {[
                      ["Sub-total", "₹ " + realPO.subtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })],
                      [`SGST (${realPO.sgstPct}%)`, "₹ " + realPO.sgstAmt.toLocaleString("en-IN", { minimumFractionDigits: 2 })],
                      [`CGST (${realPO.cgstPct}%)`, "₹ " + realPO.cgstAmt.toLocaleString("en-IN", { minimumFractionDigits: 2 })],
                    ].map(([l, v]) => (
                      <div key={l} style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                        <span style={{ fontSize: 13.5, color: "#6b7280" }}>{l}</span>
                        <span style={{ fontSize: 13.5, fontWeight: 500 }}>{v}</span>
                      </div>
                    ))}
                  </>
                ) : (
                  [["Sub-total", "$1,790.00"], ["Tax (10%)", "$222.00"]].map(([l, v]) => (
                    <div key={l} style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                      <span style={{ fontSize: 13.5, color: "#6b7280" }}>{l}</span>
                      <span style={{ fontSize: 13.5, fontWeight: 500 }}>{v}</span>
                    </div>
                  ))
                )}
                <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #e5e7eb", paddingTop: 10 }}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>Total Order Amount</span>
                  <span style={{ fontSize: 15, fontWeight: 800 }}>{initialData.totalAmount}</span>
                </div>
              </div>
            </div>
            <div style={{ padding: "10px 20px", borderTop: "1px solid #f3f4f6", fontSize: 13, color: "#6b7280" }}>
              Showing 1 to {filteredItems.length} of {items.length} items
            </div>
          </div>

          {isCancelled && (
            <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "28px 24px", textAlign: "center", color: "#6b7280", marginBottom: 16 }}>
              <div style={{ fontSize: 26, marginBottom: 8 }}>🔒</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: "#991b1b" }}>Purchase Order is Cancelled</div>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>This purchase order and its linked order are inactive and can no longer be edited or updated.</div>
            </div>
          )}
          <>
            {isDelivered && !isCancelled && (
              <div style={{ background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 10, padding: "12px 16px", display: "flex", alignItems: "flex-start", gap: 10, color: "#6b7280", marginBottom: 16 }}>
                <div style={{ fontSize: 17, lineHeight: 1.2 }}>🔒</div>
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#374151" }}>Documents & Notes are read-only</div>
                  <div style={{ fontSize: 12.5, marginTop: 3 }}>This PO is Delivered. Previously uploaded documents and conversation history remain available for review and download.</div>
                </div>
              </div>
            )}
            {/* Documents Section */}
            <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginBottom: 16 }}>
              <div
                onClick={() => setDocsDropdownOpen(prev => !prev)}
                role="button"
                tabIndex={0}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDocsDropdownOpen(prev => !prev); } }}
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: docsDropdownOpen ? "1px solid #f3f4f6" : "none", padding: "14px 20px", cursor: "pointer", background: docsDropdownOpen ? "#f9fafb" : "#fff" }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 12, color: "#6b7280", transition: "transform 0.15s", display: "inline-block", transform: docsDropdownOpen ? "rotate(90deg)" : "rotate(0deg)" }}>▶</span>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#111827" }}>Documents ({documents.length})</div>
                </div>
                {!isDelivered && !isDraft && !isCancelled && canEditVendorOrders && (
                  <button onClick={(e) => { e.stopPropagation(); setDocsDropdownOpen(true); setShowUploadDocument(true); }} style={{ padding: "7px 16px", border: "1px solid #d1d5db", borderRadius: 7, background: "#fff", color: "#374151", cursor: "pointer", fontWeight: 600, fontSize: 13, fontFamily: "inherit" }}>+ Upload Document</button>
                )}
              </div>
              {docsDropdownOpen && (
                <div style={{ padding: "20px 24px" }}>
                  {documents.length === 0 ? (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "48px", textAlign: "center", color: "#9ca3af" }}>
                      <div style={{ fontSize: 28, marginBottom: 8 }}>📄</div>
                      <div style={{ fontSize: 14, fontWeight: 600, color: "#374151" }}>No documents</div>
                    </div>
                  ) : (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden" }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 160px 160px 180px 60px", padding: "10px 16px", background: "#f9fafb", borderBottom: "1px solid #e5e7eb", fontSize: 11, fontWeight: 700, color: "#6b7280", letterSpacing: 0.5 }}>
                        {["DOCUMENT NAME", "TYPE", "UPLOADED BY", "UPLOADED ON", "ACTIONS"].map(h => <div key={h}>{h}</div>)}
                      </div>
                      {documents.map((doc, idx) => (
                        <div key={doc.id} style={{ display: "grid", gridTemplateColumns: "1fr 160px 160px 180px 60px", padding: "14px 16px", alignItems: "center", borderBottom: idx < documents.length - 1 ? "1px solid #f3f4f6" : "none", background: "#fff" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <DocIcon ext={doc.ext} />
                            <span style={{ fontSize: 13.5, fontWeight: 500 }}>{doc.name}</span>
                          </div>
                          <div style={{ fontSize: 13, color: "#374151" }}>{doc.type}</div>
                          <div style={{ fontSize: 13, color: "#374151" }}>{doc.uploadedBy}</div>
                          <div style={{ fontSize: 12.5, color: "#6b7280" }}>{doc.uploadedOn}</div>
                          <DocActionsMenu
                            onDownload={() => handleDownloadDocument(doc)}
                            onDelete={isDelivered || isDraft || isCancelled || !canEditVendorOrders ? undefined : () => handleDeleteDoc(doc.id)}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Notes Section */}
            <div style={{ background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden" }}>
              <div
                onClick={() => setNotesDropdownOpen(prev => !prev)}
                role="button"
                tabIndex={0}
                onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setNotesDropdownOpen(prev => !prev); } }}
                style={{ display: "flex", alignItems: "center", gap: 10, borderBottom: notesDropdownOpen ? "1px solid #f3f4f6" : "none", padding: "14px 20px", cursor: "pointer", background: notesDropdownOpen ? "#f9fafb" : "#fff" }}
              >
                <span style={{ fontSize: 12, color: "#6b7280", transition: "transform 0.15s", display: "inline-block", transform: notesDropdownOpen ? "rotate(90deg)" : "rotate(0deg)" }}>▶</span>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#111827" }}>Notes</div>
                  <div style={{ fontSize: 12.5, color: "#6b7280", marginTop: 2 }}>{notes.length} note{notes.length !== 1 ? "s" : ""}</div>
                </div>
              </div>
              {notesDropdownOpen && (
                <div style={{ padding: "20px 24px 28px" }}>
                  {/* Inline Add Note composer */}
                  {isCancelled ? (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "14px 16px", marginBottom: 18, background: "#f9fafb", color: "#6b7280", fontSize: 13 }}>
                      🔒 Notes are read-only because this purchase order is cancelled. Existing conversation history is preserved for viewing.
                    </div>
                  ) : !canEditVendorOrders ? (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "14px 16px", marginBottom: 18, background: "#f9fafb", color: "#6b7280", fontSize: 13 }}>
                      🔒 Notes are read-only because your role has view-only access. Existing conversation history is preserved for viewing.
                    </div>
                  ) : isOrderCompletedOrDelivered ? (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, padding: "14px 16px", marginBottom: 18, background: "#f9fafb", color: "#6b7280", fontSize: 13 }}>
                      🔒 Notes are read-only because this order is completed/delivered. Existing conversation history is preserved for viewing.
                    </div>
                  ) : (
                    <div style={{ border: "1px solid #e5e7eb", borderRadius: 10, overflow: "hidden", marginBottom: 18 }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 220px" }}>
                        <div style={{ padding: "14px 16px", borderRight: "1px solid #e5e7eb" }}>
                          <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 8, color: "#111827" }}>Add Note</div>
                          <textarea
                            value={noteText}
                            onChange={e => { if (e.target.value.length <= 500) setNoteText(e.target.value); }}
                            placeholder="Write your note here..."
                            rows={4}
                            style={{ width: "100%", border: "none", outline: "none", resize: "none", fontSize: 13.5, fontFamily: "inherit", color: "#374151", boxSizing: "border-box", background: "transparent" }}
                          />
                          <div style={{ fontSize: 12, color: "#9ca3af", textAlign: "right", marginTop: 4 }}>{noteText.length} / 500</div>
                        </div>
                        <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 13, color: "#374151", marginBottom: 12 }}>Visibility</div>
                            {([["Internal Note", "🔒", "Only visible to internal users"], ["External Note", "🌐", "Visible to vendors and other external users"]] as [string, string, string][]).map(([label, icon, sub]) => (
                              <div key={label} onClick={() => setNoteVisibility(label)} style={{ display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 14, cursor: "pointer" }}>
                                <div style={{ width: 16, height: 16, borderRadius: "50%", border: `2px solid ${noteVisibility === label ? "#2563eb" : "#d1d5db"}`, background: noteVisibility === label ? "#2563eb" : "#fff", display: "flex", alignItems: "center", justifyContent: "center", marginTop: 2, flexShrink: 0 }}>
                                  {noteVisibility === label && <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#fff" }} />}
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
                  {/* Note list */}
                  {sortNotesSequentially(notes).map((note, i, arr) => {
                    const isAssignmentEvent =
                      String(note.id || "").startsWith("activity_assignment_") ||
                      String(note.id || "").startsWith("activity_po_auto_assign_") ||
                      /reassigned\b|assigned to\b/i.test(String(note.text || ""));
                    const displayAuthor =
                      !isAssignmentEvent &&
                        isPoAssignedNamePresent &&
                        (!note.author || note.author === "System Owner")
                        ? currentAssignedName
                        : note.author;
                    const displayInitials =
                      displayAuthor !== note.author
                        ? displayAuthor.split(/\s+/).filter(Boolean).map(p => p[0]).join("").slice(0, 2).toUpperCase() || "PO"
                        : note.initials || note.author?.charAt(0) || "U";
                    const notePres = getNotePresentation(
                      { ...note, author: displayAuthor },
                      getUsers(),
                      displayAuthor === user?.name ? user?.role : undefined,
                    );
                    return (
                      <div key={note.id} style={{ display: "flex", gap: 12, marginBottom: 14, padding: note.kind ? "10px 12px 14px" : "8px 12px 14px", borderBottom: i < arr.length - 1 ? "1px solid #f3f4f6" : "none", borderLeft: `3px solid ${notePres.color}`, background: note.kind === "status-change" ? "#fffbeb" : note.kind ? "#f8fafc" : "transparent", borderRadius: 7 }}>
                        <Avatar initials={displayInitials} color={notePres.color} size={32} />
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" }}>
                            <span style={{ fontWeight: 700, fontSize: 13.5, color: "#111827" }}>{notePres.displayAuthorWithRole}</span>
                            <span style={{ fontSize: 11, background: notePres.badgeBg, color: notePres.badgeText, border: `1px solid ${notePres.badgeBorder}`, padding: "1px 8px", borderRadius: 10, fontWeight: 600 }}>
                              {notePres.label}
                            </span>
                            <span style={{ fontSize: 12, color: "#9ca3af" }}>{note.date}</span>
                            <span style={{ fontSize: 11, background: note.visibility === "Internal Note" ? "#eff6ff" : "#faf5ff", color: note.visibility === "Internal Note" ? "#1d4ed8" : "#7c3aed", padding: "2px 8px", borderRadius: 10, fontWeight: 500 }}>
                              {note.visibility === "Internal Note" ? "🔒 Internal" : "🌐 External"}
                            </span>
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

          </>
        </div>

      </div>

      {/* Modals */}
      {showCancelPO && (
        <CancelPOModal
          poNumber={initialData.poNumber}
          onConfirm={async (reason) => {
            if (isSavingPO) return;
            const po = getPOByNumber(poKey);
            if (!po) return;
            setIsSavingPO(true);
            try {
              const updatedLines = (po.items || []).map((li) =>
                String(li.status || "").toLowerCase() === "cancelled"
                  ? li
                  : {
                    ...li,
                    status: "Cancelled",
                    cancelReason: reason,
                    cancelSource: "vendor-po" as const,
                  },
              );
              const persistedPO = await updatePOAndPersist(poKey, {
                ...getPOAggregateAfterLineCancellation(updatedLines),
                status: "Cancelled",
                cancelReason: reason,
              });
              const storeMap = getAllVendorProducts();
              const vendorProducts = storeMap[po.vendorId] || [];
              for (const li of (po.items || [])) {
                if (!li.productCode || String(li.status || "").toLowerCase() === "cancelled") continue;
                const match = vendorProducts.find(
                  p => p.masterProductCode === li.productCode && p.status === 'Active'
                );
                if (match) {
                  const current = parseInt(match.stock) || 0;
                  updateVendorProduct(po.vendorId, match.id, { stock: String(current + li.qty) });
                }
              }
              const activity = makePOActivity(`Purchase Order ${po.poNumber} status changed from ${po.status} to Cancelled. Reason: ${reason}`, "status-change", `activity_po_cancelled_${po.poNumber}_${Date.now()}`);
              const reconciled = storedPOToDetail(persistedPO, effectiveMasterOrder);
              const hasServerCancelNote = reconciled.notes.some(
                (n) => n.kind === "status-change" && /cancelled/i.test(n.text || ""),
              );
              setItems(reconciled.items);
              setCancelled(true);
              setOrderStatus("Cancelled");
              setPoCancelReason(persistedPO.cancelReason || reason);
              if (hasServerCancelNote) {
                setNotes(reconciled.notes);
                syncActivityToOrderNotes(activity);
              } else {
                recordPOActivity(activity);
              }
              toast.success(`Purchase Order ${po.poNumber} cancelled.`);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Unable to cancel Purchase Order in Supabase.");
            } finally {
              setIsSavingPO(false);
            }
          }}
          onClose={() => setShowCancelPO(false)}
        />
      )}
      {pendingItemCancel && (
        <CancelItemStatusModal
          itemName={pendingItemCancel.name}
          onConfirm={confirmItemCancel}
          onClose={() => setPendingItemCancel(null)}
        />
      )}
      {pendingRtvTarget && (
        <ReturnToVendorModal
          itemName={pendingRtvTarget.itemName}
          options={pendingRtvTarget.options}
          isSubmitting={isSubmittingRtv}
          onConfirm={async (payload) => {
            if (isSubmittingRtv) return;
            if (!canPerformRtv) {
              toast.error("Forbidden: Procurement edit permission required for Return to Vendor.");
              return;
            }
            setIsSubmittingRtv(true);
            try {
              await returnStockToVendorInSupabase(payload);
              await Promise.all([
                refreshEligibleRtvItems(realPO?.orderId),
                loadVendorProductsFromSupabase().catch(() => []),
              ]);
              recordPOActivity(
                makePOActivity(
                  `Returned ${payload.qty} unit(s) of ${pendingRtvTarget.itemName} to vendor (${payload.reason}).`,
                  "activity",
                  `rtv_${poKey}_${payload.returnRequestItemId}_${Date.now()}`,
                ),
              );
              toast.success(`Returned ${payload.qty} unit(s) to vendor and updated vendor stock.`);
              setPendingRtvTarget(null);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Failed to complete Return to Vendor.");
            } finally {
              setIsSubmittingRtv(false);
            }
          }}
          onClose={() => setPendingRtvTarget(null)}
        />
      )}
      {pendingProvisionItem && (
        <ProvisionedDetailsModal
          itemName={pendingProvisionItem.name}
          uploadedBy={initialData.vendor?.name || initialData.vendorName || "Vendor"}
          onSave={confirmItemProvisioned}
          onClose={() => setPendingProvisionItem(null)}
        />
      )}
      {viewingProvisionDetails && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 550, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onClick={() => setViewingProvisionDetails(null)}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: "#fff", borderRadius: 12, width: 480, maxWidth: "100%", boxShadow: "0 8px 40px rgba(0,0,0,0.2)", overflow: "hidden" }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 22px", borderBottom: "1px solid #f3f4f6" }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: "#111827" }}>Provisioning Details</div>
                <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>{viewingProvisionDetails.itemName}</div>
              </div>
              <button
                type="button"
                onClick={() => setViewingProvisionDetails(null)}
                style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#9ca3af" }}
              >
                ×
              </button>
            </div>

            <div style={{ padding: "18px 22px", display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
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
                      const matchedDoc = docName ? documents.find(d => d.name === docName) : undefined;
                      return (
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ fontWeight: 600, color: "#111827" }}>{docName || "—"}</span>
                          {matchedDoc?.dataUrl && docName && !viewingProvisionDetails.details.secureDeliveryUrl && (
                            <button
                              type="button"
                              onClick={() => {
                                const link = document.createElement("a");
                                link.href = matchedDoc.dataUrl!;
                                link.download = docName;
                                document.body.appendChild(link);
                                link.click();
                                link.remove();
                                const activity = makePOActivity(
                                  `Downloaded provisioning key file "${docName}" for ${viewingProvisionDetails.itemName}.`,
                                  "activity",
                                  `activity_doc_download_${poKey}_${Date.now()}`,
                                );
                                recordPOActivity(activity);
                                setNotes(prev => [activity, ...prev]);
                              }}
                              style={{
                                padding: "4px 10px",
                                borderRadius: 6,
                                border: "1px solid #bfdbfe",
                                background: "#eff6ff",
                                color: "#0f766e",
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

            <div style={{ padding: "12px 22px", borderTop: "1px solid #f3f4f6", display: "flex", justifyContent: "flex-end", background: "#f9fafb" }}>
              <button
                type="button"
                onClick={() => setViewingProvisionDetails(null)}
                style={{ padding: "7px 18px", borderRadius: 7, border: "1px solid #d1d5db", background: "#fff", color: "#374151", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {showEditAssignment && canEditPOAssignment && (
        <ReassignPOModal
          data={assignment}
          onSave={d => {
            if (!canEditPOAssignment) {
              toast.error("You do not have Vendor Order Reassignment permission to assign or reassign purchase orders.");
              return;
            }
            const prevAssigned = assignment.assignedTo;
            setAssignment(d);
            const existingPO = getPOByNumber(poKey);
            void updatePOAndPersist(poKey, {
              metadata: {
                ...(existingPO?.metadata || {}),
                assignment: d,
              },
            }).catch(() => undefined);
            if (d.assignedTo !== prevAssigned || d.role !== assignment.role || d.notes !== assignment.notes) {
              const actor = user?.name || user?.email || getActivityActor("System Owner");
              const wasPreviouslyAssigned = Boolean(
                prevAssigned &&
                prevAssigned !== "Unassigned" &&
                prevAssigned !== "Assignment pending" &&
                prevAssigned !== "—",
              );
              const msg = wasPreviouslyAssigned
                ? `Purchase Order ${poKey} reassigned from ${prevAssigned} to ${d.assignedTo || "Unassigned"}${d.role && d.role !== "—" ? ` (${d.role})` : ""} by ${actor}.`
                : `Purchase Order ${poKey} assigned to ${d.assignedTo || "Unassigned"}${d.role && d.role !== "—" ? ` (${d.role})` : ""} by ${actor}.`;
              const actNote = createActivityNote(msg, {
                actor,
                eventType: "activity",
                id: `activity_assignment_${poKey}_${Date.now()}`,
              });
              recordPOActivity({
                ...actNote,
                initials: actNote.initials || actor.split(/\s+/).filter(Boolean).map(p => p[0]).join("").slice(0, 2).toUpperCase() || "SO",
                color: actNote.color || "#6b7280",
              });
            }
          }}
          onClose={() => setShowEditAssignment(false)}
        />
      )}
      {updateTrackingItem && (
        <UpdateTrackingModal
          itemName={updateTrackingItem.name}
          tracking={updateTrackingItem.tracking}
          referenceNumber={updateTrackingItem.referenceNumber}
          serialNumber={updateTrackingItem.serialNumber}
          onSave={shipment => handleUpdateTracking(updateTrackingItem.id, shipment)}
          onClose={() => setUpdateTrackingItem(null)}
        />
      )}
      {showUploadDocument && !isDelivered && !isCancelled && (
        <UploadDocumentModal
          onSave={handleUploadDocument}
          onClose={() => setShowUploadDocument(false)}
        />
      )}
    </div>
  );
}
