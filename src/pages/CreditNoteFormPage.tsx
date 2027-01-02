import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ChevronDown,
  FileText,
  Plus,
  ReceiptIndianRupee,
  Save,
  StickyNote,
  User,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { validateRequiredDocumentFields } from "@/lib/documentValidation";
import { getClients, hydrateClientsFromSupabase, isClientsHydrated } from "@/lib/clientStore";
import type { StoredClient } from "@/lib/clientStore";
import { loadClientOrganizationByIdFromSupabase } from "@/lib/clientOrganizationsApi";
import { getInvoices, hydrateInvoicesFromSupabase, isInvoicesHydrated } from "@/lib/invoiceStore";
import type { StoredInvoice } from "@/lib/invoiceStore";
import { sanitizePhoneNumber, isValidPhoneNumber } from "@/lib/phoneValidation";
import { safeReadJson } from "@/lib/utils";
import { getPrefix } from "@/lib/configService";
import {
  hasAuthenticatedSupabaseSession,
  loadClientInvoiceByIdFromSupabase,
  resolveAuthoritativeDocumentNumber,
  saveCreditNoteAtomicInSupabase,
  saveDebitNoteAtomicInSupabase,
} from "@/lib/financeApi";
import { calculateWithholdingBreakdown } from "@/lib/withholdingEngine";
import { getWithholdingRules } from "@/lib/taxEngine";

// ── Types ─────────────────────────────────────────────────────────────────────
type Reason = string;

type CreditStatus = "draft" | "open";

interface CreditItem {
  itemName: string;
  account: string;
  description: string;
  hsnSac: string;
  quantity: number;
  rate: number;
  discount: number;
  taxRate: number;
}

interface CreditNoteEntry {
  id: string;
  creditNoteNumber: string;
  referenceNumber: string;
  customerName: string;
  customerAddress: string;
  customerGstin: string;
  customerEmail: string;
  customerPhone: string;
  invoiceNumber: string;
  invoiceDate: string;
  issueDate: string;
  reason: Reason;
  placeOfSupply: string;
  status: CreditStatus;
  item: CreditItem;
  shippingCharges: number;
  adjustment: number;
  subtotal: number;
  total: number;
  creditsRemaining: number;
  totalInWords: string;
  notes: string;
  terms: string;
  taxMode: "tds" | "tcs";
}

// ── Constants ─────────────────────────────────────────────────────────────────
const STORAGE_KEY = "nido_credit_notes_v3";
const DEBIT_STORAGE_KEY = "nido_client_debit_notes_v1";

const REASONS: Reason[] = [
  "Sales Return",
  "Post Sale Discount",
  "Deficiency in service",
  "Correction in invoice",
  "Change in POS",
  "Finalization of Provisional assessment",
  "Others",
];

const DEBIT_REASONS: Reason[] = [
  "Additional Charges",
  "Price Revision",
  "Tax Difference",
  "Interest / Late Fee",
  "Short Billing",
  "Correction in invoice",
  "Others",
];

const today = () => new Date().toISOString().slice(0, 10);

const toNumber = (value: unknown, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const numberToWords = (value: number): string => {
  const units = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const convert = (num: number): string => {
    if (num < 20) return units[num];
    if (num < 100) return `${tens[Math.floor(num / 10)]}${num % 10 ? ` ${units[num % 10]}` : ""}`;
    if (num < 1000) { const rem = num % 100; return `${units[Math.floor(num / 100)]} Hundred${rem ? ` ${convert(rem)}` : ""}`; }
    if (num < 100000) { const rem = num % 1000; return `${convert(Math.floor(num / 1000))} Thousand${rem ? ` ${convert(rem)}` : ""}`; }
    return String(num);
  };
  return `Indian Rupee ${convert(Math.max(0, Math.round(value)))} Only`;
};

const computeTotals = (item: CreditItem, adjustment: number) => {
  const base = Math.max(0, item.quantity * item.rate - item.discount);
  const taxAmt = Math.round(base * (item.taxRate / 100) * 100) / 100;
  const total = Math.round((base + taxAmt + adjustment) * 100) / 100;
  return {
    subtotal: Math.round(base * 100) / 100,
    taxAmount: taxAmt,
    total,
    creditsRemaining: total,
    totalInWords: numberToWords(total),
  };
};

function nextCode(prefix: string, existing: string[], pad = 5): string {
  const nums = existing
    .map((s) => { const m = s.match(/(\d+)$/); return m ? parseInt(m[1], 10) : 0; })
    .filter((n) => Number.isFinite(n));
  const next = nums.length ? Math.max(...nums) + 1 : 1;
  return `${prefix}${String(next).padStart(pad, "0")}`;
}

function buildAddress(c: StoredClient): string {
  const line1 = c.billingAddress || c.billing_address || c.locationDetails?.address || c.address || "";
  const line2 = c.billingAddressLine2 || c.billing_address_line2 || "";
  const city = c.billingCity || c.billing_city || c.locationDetails?.city || "";
  const state = c.billingState || c.billing_state || c.locationDetails?.state || "";
  const pincode = c.billingPincode || c.billing_pincode || c.locationDetails?.pincode || "";
  const country = c.billingCountry || c.billing_country || (line1 || city || state ? "India" : "");
  const parts = [
    line1,
    line2,
    city,
    [state, pincode].filter(Boolean).join(" "),
    country,
  ].filter(Boolean);
  return parts.join("\n");
}

// ── Shared style tokens ───────────────────────────────────────────────────────
const inp = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white placeholder-gray-400 transition-colors";
const ta = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white placeholder-gray-400 transition-colors resize-none";

function FieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <label className="block text-xs font-semibold text-gray-500 mb-1.5 uppercase tracking-wide">
      {children}
      {required && <span className="text-red-400 ml-0.5">*</span>}
    </label>
  );
}

function Section({
  title,
  icon: Icon,
  children,
  defaultOpen = true,
}: {
  title: string;
  icon?: React.ElementType;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-white border border-gray-200 rounded-xl mb-4 overflow-hidden">
      {/* Header — tappable on mobile to collapse */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2.5 px-4 sm:px-6 py-3 sm:py-3.5 border-b border-gray-100 bg-gray-50/70 text-left"
      >
        <div className="w-1 h-4 bg-blue-600 rounded-full shrink-0" />
        {Icon && <Icon size={13} className="text-blue-600 shrink-0" />}
        <h3 className="flex-1 text-xs font-bold uppercase tracking-widest text-gray-700">{title}</h3>
        <ChevronDown
          size={14}
          className={`text-gray-400 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && <div className="px-4 sm:px-6 py-4 sm:py-5">{children}</div>}
    </div>
  );
}

function blankForm(creditNoteNumber: string, defaultReason: Reason = "Sales Return"): CreditNoteEntry {
  return {
    id: `${defaultReason === "Sales Return" ? "cn" : "cdn"}-${Date.now()}`,
    creditNoteNumber,
    referenceNumber: "",
    customerName: "",
    customerAddress: "",
    customerGstin: "",
    customerEmail: "",
    customerPhone: "",
    invoiceNumber: "",
    invoiceDate: "",
    issueDate: today(),
    reason: defaultReason,
    placeOfSupply: "",
    status: "draft",
    item: { itemName: "", account: "Sales", description: "", hsnSac: "", quantity: 1, rate: 0, discount: 0, taxRate: 0 },
    shippingCharges: 0,
    adjustment: 0,
    subtotal: 0,
    total: 0,
    creditsRemaining: 0,
    totalInWords: "",
    notes: "",
    terms: "",
    taxMode: "tds",
  };
}

// ── Main Component ────────────────────────────────────────────────────────────
export default function CreditNoteFormPage({ noteKind = "credit" }: { noteKind?: "credit" | "debit" }) {
  const isDebit = noteKind === "debit";
  const storageKey = isDebit ? DEBIT_STORAGE_KEY : STORAGE_KEY;
  const backPath = isDebit ? "/client-debit-notes" : "/credit-notes";
  const reasonOptions = isDebit ? DEBIT_REASONS : REASONS;
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id?: string }>();
  const isEdit = !!id;
  const prefillState = (location.state as {
    invoiceId?: string;
    invoiceNumber?: string;
    clientId?: string;
    clientName?: string;
  } | null) ?? null;
  const didPrefillFromInvoiceRef = useRef(false);

  const [clients, setClients] = useState<StoredClient[]>([]);
  const [selectedClient, setSelectedClient] = useState<StoredClient | null>(null);
  const [allInvoices, setAllInvoices] = useState<StoredInvoice[]>([]);
  const [clientInvoices, setClientInvoices] = useState<StoredInvoice[]>([]);
  const [selectedInvoice, setSelectedInvoice] = useState<StoredInvoice | null>(null);
  const [allNotes, setAllNotes] = useState<CreditNoteEntry[]>([]);
  const [form, setForm] = useState<CreditNoteEntry | null>(null);
  const [saving, setSaving] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    const allClients = getClients();
    setClients(allClients);

    const invoices = getInvoices().filter((inv) => !inv.archived && inv.status !== "Proforma Invoice");
    setAllInvoices(invoices);

    if (!isClientsHydrated()) {
      void hydrateClientsFromSupabase()
        .then((loadedClients) => {
          setClients(loadedClients);
        })
        .catch(() => undefined);
    }
    if (!isInvoicesHydrated()) {
      void hydrateInvoicesFromSupabase()
        .then((loadedInvoices) => {
          setAllInvoices(loadedInvoices.filter((inv) => !inv.archived && inv.status !== "Proforma Invoice"));
        })
        .catch(() => undefined);
    }

    const stored = safeReadJson<CreditNoteEntry[]>(storageKey, []);
    const list: CreditNoteEntry[] = Array.isArray(stored) ? stored : [];
    setAllNotes(list);

    if (isEdit && id) {
      const existing = list.find((n) => n.id === id);
      if (existing) {
        setForm(existing);
        const match = allClients.find((c) => c.name === existing.customerName);
        if (match) {
          setSelectedClient(match);
          const filtered = invoices.filter(
            (inv) => inv.clientName.toLowerCase() === match.name.toLowerCase()
          );
          setClientInvoices(filtered);
          if (existing.invoiceNumber) {
            const inv = filtered.find((i) => i.invoiceNumber === existing.invoiceNumber);
            if (inv) setSelectedInvoice(inv);
          }
        }
      } else {
        toast.error(isDebit ? "Client debit note not found" : "Client credit note not found");
        navigate(backPath, { replace: true });
      }
    } else {
      const prefix = isDebit ? "CDN-" : (getPrefix("creditNote") || "CR-");
      const cn = nextCode(prefix, list.map((n) => n.creditNoteNumber), 5);
      setForm(blankForm(cn, reasonOptions[0]));
      void resolveAuthoritativeDocumentNumber(
        isDebit ? "DN" : "CN",
        () => cn,
      )
        .then((serverNum) => {
          setForm((prev) => (prev ? { ...prev, creditNoteNumber: serverNum } : prev));
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : "Unable to allocate document number.");
        });
    }
  }, []);

  useEffect(() => {
    if (isEdit || didPrefillFromInvoiceRef.current || !form) return;
    const targetInvoiceKey = prefillState?.invoiceId || prefillState?.invoiceNumber;
    if (!targetInvoiceKey) return;

    didPrefillFromInvoiceRef.current = true;
    void (async () => {
      let inv: StoredInvoice | null =
        allInvoices.find(
          (i) => i.id === prefillState?.invoiceId || i.invoiceNumber === prefillState?.invoiceNumber,
        ) || null;
      try {
        const detailed = await loadClientInvoiceByIdFromSupabase(targetInvoiceKey);
        if (detailed) inv = detailed;
      } catch {
        // Fallback to summary invoice if available
      }
      if (!inv) return;

      const matchedClient =
        clients.find(
          (c) =>
            (inv?.clientId && c.id === inv.clientId) ||
            (prefillState?.clientId && c.id === prefillState.clientId) ||
            c.name.toLowerCase() === String(inv?.clientName || prefillState?.clientName || "").toLowerCase(),
        ) || null;

      if (matchedClient) {
        setSelectedClient(matchedClient);
        const filtered = allInvoices.filter(
          (i) =>
            !i.archived &&
            i.status !== "Proforma Invoice" &&
            i.clientName.toLowerCase() === matchedClient.name.toLowerCase(),
        );
        setClientInvoices(filtered.some((i) => i.id === inv!.id) ? filtered : [inv, ...filtered]);
        applyClientFieldsToForm(matchedClient, false);

        void loadClientOrganizationByIdFromSupabase(matchedClient.id)
          .then((fullClient) => {
            if (!fullClient) return;
            setSelectedClient(fullClient);
            applyClientFieldsToForm(fullClient, false);
          })
          .catch(() => undefined);
      } else if (inv.clientName) {
        setClientInvoices([inv]);
      }

      setSelectedInvoice(inv);
      const firstLine = inv.lineItems[0];
      setForm((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          customerName: inv!.clientName || prev.customerName,
          invoiceNumber: inv!.invoiceNumber,
          invoiceDate: inv!.invoiceDate,
          referenceNumber: prev.referenceNumber || inv!.poReference || inv!.originatingOrderId || "",
          placeOfSupply: inv!.placeOfSupply || prev.placeOfSupply,
          customerAddress: inv!.billingAddress || prev.customerAddress,
          customerEmail: inv!.clientEmail || inv!.clientContacts?.[0] || inv!.clientContact || prev.customerEmail,
          customerPhone: inv!.clientPhone || prev.customerPhone,
          adjustment: inv!.adjustment ?? prev.adjustment,
          notes: inv!.notes || prev.notes,
          terms: inv!.termsAndConditions || prev.terms,
          item: firstLine
            ? {
                itemName: firstLine.description,
                account: "Sales",
                description: firstLine.itemDetails || "",
                hsnSac: firstLine.hsnSac || "",
                quantity: firstLine.quantity,
                rate: firstLine.rate,
                discount: firstLine.discount ?? 0,
                taxRate: firstLine.taxPercent,
              }
            : prev.item,
        };
      });
    })();
  }, [isEdit, form, prefillState?.invoiceId, prefillState?.invoiceNumber, prefillState?.clientId, prefillState?.clientName, clients, allInvoices]);

  const applyClientFieldsToForm = (client: StoredClient, clearInvoiceSelection: boolean) => {
    const resolvedAddress = buildAddress(client);
    const resolvedGstin = String(
      client.gstin || client.gst || client.gst_number || client.locationDetails?.gstin || ""
    ).trim();
    const resolvedEmail = String(
      client.email || client.billingEmail || client.billing_email || ""
    ).trim();
    const resolvedPhone = String(
      client.phone || client.mobile || client.billingPhone || client.billing_phone || ""
    ).trim();
    const resolvedState = String(
      client.billingState || client.billing_state || client.locationDetails?.state || client.shippingState || ""
    ).trim();

    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        customerName: client.name,
        customerAddress: resolvedAddress || prev.customerAddress,
        customerGstin: resolvedGstin || prev.customerGstin,
        customerEmail: resolvedEmail || prev.customerEmail,
        customerPhone: resolvedPhone || prev.customerPhone,
        placeOfSupply: resolvedState || prev.placeOfSupply,
        ...(clearInvoiceSelection ? { invoiceNumber: "", invoiceDate: "" } : {}),
      };
    });
  };

  const handleCustomerSelect = (clientId: string) => {
    const client = clients.find((c) => c.id === clientId);
    if (!client) return;
    setSelectedClient(client);
    // Filter invoices for this client (exclude Proforma Invoices and archived invoices)
    const filtered = allInvoices.filter(
      (inv) =>
        !inv.archived &&
        inv.status !== "Proforma Invoice" &&
        inv.clientName.toLowerCase() === client.name.toLowerCase()
    );
    setClientInvoices(filtered);
    setSelectedInvoice(null);
    applyClientFieldsToForm(client, true);

    void loadClientOrganizationByIdFromSupabase(clientId)
      .then((fullClient) => {
        if (!fullClient) return;
        setSelectedClient(fullClient);
        applyClientFieldsToForm(fullClient, false);
      })
      .catch(() => undefined);
  };

  const handleInvoiceSelect = async (invoiceId: string) => {
    if (!invoiceId) {
      setSelectedInvoice(null);
      setForm((prev) => prev ? { ...prev, invoiceNumber: "", invoiceDate: "" } : prev);
      return;
    }
    const summaryInv = clientInvoices.find((i) => i.id === invoiceId);
    if (!summaryInv) return;

    let inv = summaryInv;
    try {
      const detailed = await loadClientInvoiceByIdFromSupabase(summaryInv.id || summaryInv.invoiceNumber);
      if (detailed) inv = detailed;
    } catch {
      // Use summary invoice if detail fetch is unavailable
    }

    setSelectedInvoice(inv);
    // Auto-populate from the first line item (or blank item if none)
    const firstLine = inv.lineItems[0];
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate,
        referenceNumber: prev.referenceNumber || inv.poReference || inv.originatingOrderId || "",
        placeOfSupply: inv.placeOfSupply || prev.placeOfSupply,
        customerAddress: inv.billingAddress || prev.customerAddress,
        customerEmail: inv.clientEmail || inv.clientContacts?.[0] || inv.clientContact || prev.customerEmail,
        customerPhone: inv.clientPhone || prev.customerPhone,
        adjustment: inv.adjustment ?? prev.adjustment,
        notes: inv.notes || prev.notes,
        terms: inv.termsAndConditions || prev.terms,
        item: firstLine ? {
          itemName: firstLine.description,
          account: "Sales",
          description: firstLine.itemDetails || "",
          hsnSac: firstLine.hsnSac || "",
          quantity: firstLine.quantity,
          rate: firstLine.rate,
          discount: firstLine.discount ?? 0,
          taxRate: firstLine.taxPercent,
        } : prev.item,
      };
    });
  };

  const setField = <K extends keyof CreditNoteEntry>(key: K, val: CreditNoteEntry[K]) =>
    setForm((prev) => prev ? { ...prev, [key]: val } : prev);

  const setItemField = <K extends keyof CreditItem>(key: K, val: CreditItem[K]) =>
    setForm((prev) => prev ? { ...prev, item: { ...prev.item, [key]: val } } : prev);

  const computed = useMemo(() => {
    if (!form) return { subtotal: 0, taxAmount: 0, total: 0, creditsRemaining: 0, totalInWords: "" };
    return computeTotals(form.item, form.adjustment);
  }, [form?.item, form?.adjustment]);

  const withholding = useMemo(() => {
    if (!form) return null;
    const grossSub = Math.max(0, form.item.quantity * form.item.rate);
    const disc = Math.max(0, form.item.discount);
    const taxable = Math.max(0, grossSub - disc);
    const gstAmt = Math.round(taxable * (form.item.taxRate / 100) * 100) / 100;
    return calculateWithholdingBreakdown({
      grossSubtotal: grossSub,
      discountTotal: disc,
      gstAmount: gstAmt,
      shippingCharges: 0,
      adjustment: form.adjustment,
      transactionClassification: isDebit ? "client_debit_note" : "client_credit_note",
      requestedMode: form.taxMode,
      rules: getWithholdingRules(),
    });
  }, [form?.item, form?.adjustment, form?.taxMode, isDebit]);

  const handleSave = async (status: CreditStatus) => {
    if (!form) return;
    if (
      !validateRequiredDocumentFields(
        [
          { label: "Customer Name", valid: Boolean(form.customerName.trim()) },
          { label: isDebit ? "Debit Note #" : "Credit Note #", valid: Boolean(form.creditNoteNumber.trim()) },
          { label: isDebit ? "Debit Note Date" : "Credit Note Date", valid: Boolean(form.issueDate) },
          { label: "At least one Line Item", valid: Boolean(form.item.itemName.trim() || form.item.description.trim()) },
        ],
        isDebit ? "debit note" : "credit note",
      )
    ) {
      return;
    }
    if (form.customerPhone && !isValidPhoneNumber(form.customerPhone)) {
      toast.error("Customer phone number must contain exactly 10 digits"); return;
    }
    setSaving(true);
    try {
      const authed = await hasAuthenticatedSupabaseSession();
      if (authed) {
        const rpcPayload = {
          noteNumber: form.creditNoteNumber,
          partyType: "client" as const,
          clientId: selectedClient?.id ?? null,
          partyName: form.customerName.trim(),
          sourceDocumentNumber: form.invoiceNumber || form.referenceNumber || null,
          noteDate: form.issueDate,
          reason: form.reason,
          shippingCharges: 0,
          adjustment: form.adjustment,
          taxMode: form.taxMode,
          transactionClassification: isDebit ? "client_debit_note" : "client_credit_note",
          status: status === "open" ? "Issued" : "Draft",
          remarks: form.notes || null,
          items: [
            {
              description: form.item.itemName || form.item.description || form.reason,
              hsn_sac: form.item.hsnSac || null,
              quantity: form.item.quantity || 1,
              unit_price: form.item.rate || 0,
              discount: form.item.discount || 0,
              gst_rate: form.item.taxRate || 0,
            },
          ],
        };
        if (isDebit) {
          await saveDebitNoteAtomicInSupabase(rpcPayload);
        } else {
          await saveCreditNoteAtomicInSupabase(rpcPayload);
        }
      } else {
        const payload: CreditNoteEntry = {
          ...form,
          shippingCharges: 0,
          status,
          subtotal: computed.subtotal,
          total: computed.total,
          creditsRemaining: computed.creditsRemaining,
          totalInWords: computed.totalInWords,
        };
        const updated = isEdit
          ? allNotes.map((n) => (n.id === id ? payload : n))
          : [payload, ...allNotes];
        localStorage.setItem(storageKey, JSON.stringify(updated));
      }
      toast.success(
        isEdit
          ? (isDebit ? "Client debit note updated" : "Client credit note updated")
          : `${isDebit ? "Client debit note" : "Client credit note"} ${form.creditNoteNumber} created`,
      );
      navigate(backPath);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save note to Supabase.");
    } finally {
      setSaving(false);
    }
  };

  if (!form) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-blue-200 border-t-blue-600 rounded-full animate-spin" />
      </div>
    );
  }

  const itemAmount = Math.max(0, form.item.quantity * form.item.rate - form.item.discount);
  const taxAmt = Math.round(itemAmount * (form.item.taxRate / 100) * 100) / 100;

  return (
    <div className="min-h-screen bg-gray-50">

      {/* ── Sticky Top Bar ─────────────────────────────────────────────────── */}
      <div className="bg-white border-b border-gray-200 sticky top-0 z-30">
        <div className="px-3 sm:px-5 lg:px-8 py-2.5 sm:py-3 flex items-center justify-between gap-2">

          {/* Left: back + title */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => navigate(backPath)}
              className="shrink-0 p-1.5 sm:p-2 rounded-lg hover:bg-gray-100 text-gray-500 transition-colors"
            >
              <ArrowLeft size={16} className="sm:hidden" />
              <ArrowLeft size={18} className="hidden sm:block" />
            </button>
            <div className="min-w-0">
              <p className="hidden sm:block text-[11px] text-gray-400 font-medium leading-none mb-0.5">
                Sales › {isDebit ? "Client Debit Note" : "Client Credit Notes"}
              </p>
              <h1 className="text-sm sm:text-base font-bold text-gray-900 truncate leading-tight">
                {isEdit ? `Edit ${form.creditNoteNumber}` : (isDebit ? "New Client Debit Note" : "New Client Credit Note")}
              </h1>
            </div>
          </div>

          {/* Right: actions — desktop */}
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <button
              onClick={() => navigate(backPath)}
              className="px-3 py-1.5 text-sm font-semibold border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={() => handleSave("draft")}
              disabled={saving}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              <Save size={14} />
              <span className="hidden md:inline">Save as </span>Draft
            </button>
            <button
              onClick={() => handleSave("open")}
              disabled={saving}
              className="flex items-center gap-1.5 px-4 py-1.5 text-sm font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
            >
              <Save size={14} />
              <span className="hidden md:inline">Save as </span>Open
            </button>
          </div>

          {/* Right: actions — mobile (sheet toggle) */}
          <div className="flex sm:hidden items-center gap-1.5 shrink-0">
            <button
              onClick={() => handleSave("open")}
              disabled={saving}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
            >
              <Save size={13} /> Save
            </button>
            <button
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="p-1.5 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50 transition-colors"
            >
              {mobileMenuOpen ? <X size={16} /> : <ChevronDown size={16} />}
            </button>
          </div>
        </div>

        {/* Mobile expanded action strip */}
        {mobileMenuOpen && (
          <div className="sm:hidden border-t border-gray-100 px-3 py-2 flex gap-2 bg-gray-50/80">
            <button
              onClick={() => { handleSave("draft"); setMobileMenuOpen(false); }}
              disabled={saving}
              className="flex-1 py-2 text-xs font-semibold border border-gray-300 rounded-lg text-gray-700 hover:bg-white transition-colors disabled:opacity-50"
            >
              Save as Draft
            </button>
            <button
              onClick={() => { navigate(backPath); }}
              className="flex-1 py-2 text-xs font-semibold border border-gray-200 rounded-lg text-gray-500 hover:bg-white transition-colors"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* ── Page Body ──────────────────────────────────────────────────────── */}
      <div className="px-3 sm:px-5 lg:px-8 py-4 sm:py-6 max-w-screen-xl mx-auto">
        <div className="flex flex-col lg:grid lg:grid-cols-[1fr_280px] xl:grid-cols-[1fr_300px] gap-4 lg:gap-6 items-start">

          {/* ── Main form column ─────────────────────────────────────────── */}
          <div className="w-full min-w-0">

            {/* ── Section 1: Customer & Reference ── */}
            <Section title="Customer & Reference Details" icon={User}>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">

                {/* Customer dropdown — full width on mobile, 2 cols on sm */}
                <div className="sm:col-span-2 xl:col-span-1">
                  <FieldLabel required>Customer Name</FieldLabel>
                  <select
                    className={`${inp} ${!form.customerName ? "text-gray-400" : "text-gray-900"}`}
                    value={selectedClient?.id || ""}
                    onChange={(e) => handleCustomerSelect(e.target.value)}
                  >
                    <option value="">Select a customer…</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <FieldLabel required>{isDebit ? "Debit Note #" : "Credit Note #"}</FieldLabel>
                  <input
                    className={inp}
                    value={form.creditNoteNumber}
                    onChange={(e) => setField("creditNoteNumber", e.target.value)}
                  />
                </div>

                <div>
                  <FieldLabel>Reference #</FieldLabel>
                  <input
                    className={inp}
                    placeholder="e.g. 142012681"
                    value={form.referenceNumber}
                    onChange={(e) => setField("referenceNumber", e.target.value)}
                  />
                </div>

                <div>
                  <FieldLabel required>{isDebit ? "Debit Note Date" : "Credit Note Date"}</FieldLabel>
                  <input
                    type="date"
                    className={inp}
                    value={form.issueDate}
                    onChange={(e) => setField("issueDate", e.target.value)}
                  />
                </div>

                <div>
                  <FieldLabel>Reason</FieldLabel>
                  <select
                    className={inp}
                    value={form.reason}
                    onChange={(e) => setField("reason", e.target.value as Reason)}
                  >
                    {reasonOptions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>

                <div>
                  <FieldLabel>Invoice #</FieldLabel>
                  {selectedClient ? (
                    clientInvoices.length > 0 ? (
                      <select
                        className={`${inp} ${!selectedInvoice ? "text-gray-400" : "text-gray-900"}`}
                        value={selectedInvoice?.id || ""}
                        onChange={(e) => handleInvoiceSelect(e.target.value)}
                      >
                        <option value="">Select an invoice…</option>
                        {clientInvoices.map((inv) => (
                          <option key={inv.id} value={inv.id}>
                            {inv.invoiceNumber} — ₹{inv.grandTotal.toLocaleString("en-IN")}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <input
                          className={inp}
                          placeholder="No invoices found for this client"
                          value={form.invoiceNumber}
                          onChange={(e) => setField("invoiceNumber", e.target.value)}
                        />
                        <p className="text-[11px] text-amber-500">No invoices found for {selectedClient.name}. You can type manually.</p>
                      </div>
                    )
                  ) : (
                    <input
                      className={`${inp} bg-gray-50 text-gray-400 cursor-not-allowed`}
                      placeholder="Select a customer first…"
                      value={form.invoiceNumber}
                      readOnly
                    />
                  )}
                </div>

                <div>
                  <FieldLabel>Invoice Date</FieldLabel>
                  <input
                    type="date"
                    className={`${inp} ${selectedInvoice ? "bg-gray-50 text-gray-500" : ""}`}
                    value={form.invoiceDate}
                    onChange={(e) => setField("invoiceDate", e.target.value)}
                  />
                </div>

                <div>
                  <FieldLabel>Place of Supply</FieldLabel>
                  <input
                    className={inp}
                    placeholder="e.g. Karnataka"
                    value={form.placeOfSupply}
                    onChange={(e) => setField("placeOfSupply", e.target.value)}
                  />
                </div>
              </div>
            </Section>

            {/* ── Section 2: Customer Details ── */}
            <Section title="Customer Details" icon={User}>
              {/* Auto-fill banner */}
              {selectedClient ? (
                <div className="mb-4 px-3 sm:px-4 py-3 bg-blue-50 border border-blue-100 rounded-lg flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                    <span className="text-white text-xs font-bold">{selectedClient.name.charAt(0)}</span>
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-blue-800 truncate">{selectedClient.name}</p>
                    {selectedClient.email && (
                      <p className="text-xs text-blue-600 mt-0.5 truncate">{selectedClient.email}</p>
                    )}
                    {selectedClient.phone && (
                      <p className="text-xs text-blue-500 truncate">{selectedClient.phone}</p>
                    )}
                    <p className="text-[11px] text-blue-400 mt-1">Auto-filled — you can still edit below.</p>
                  </div>
                </div>
              ) : (
                <div className="mb-4 px-3 sm:px-4 py-3 bg-gray-50 border border-dashed border-gray-300 rounded-lg text-sm text-gray-400 italic text-center">
                  Select a customer above to auto-fill billing details.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div className="sm:col-span-2">
                  <FieldLabel>Billing Address</FieldLabel>
                  <textarea
                    className={ta}
                    rows={3}
                    placeholder="Enter billing address"
                    value={form.customerAddress}
                    onChange={(e) => setField("customerAddress", e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel>GSTIN</FieldLabel>
                  <input
                    className={inp}
                    placeholder="e.g. 29AABCP1234R1Z0"
                    value={form.customerGstin}
                    onChange={(e) => setField("customerGstin", e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel>Email</FieldLabel>
                  <input
                    type="email"
                    className={inp}
                    placeholder="customer@email.com"
                    value={form.customerEmail}
                    onChange={(e) => setField("customerEmail", e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel>Phone</FieldLabel>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    className={inp}
                    placeholder="10-digit phone number"
                    value={form.customerPhone}
                    onChange={(e) => setField("customerPhone", sanitizePhoneNumber(e.target.value))}
                  />
                </div>
              </div>
            </Section>

            {/* ── Section 3: Item Details ── */}
            <Section title="Item Details" icon={FileText}>

              {/* Invoice auto-fill banner */}
              {selectedInvoice && (
                <div className="mb-4 px-3 sm:px-4 py-3 bg-green-50 border border-green-100 rounded-lg flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-green-600 flex items-center justify-center shrink-0 mt-0.5">
                    <FileText size={14} className="text-white" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-green-800">
                      Auto-filled from {selectedInvoice.invoiceNumber}
                    </p>
                    <p className="text-xs text-green-600 mt-0.5">
                      {selectedInvoice.lineItems.length} line item{selectedInvoice.lineItems.length !== 1 ? "s" : ""} on invoice
                      {" "}·{" "}Grand Total ₹{selectedInvoice.grandTotal.toLocaleString("en-IN")}
                    </p>
                    {selectedInvoice.lineItems.length > 1 && (
                      <p className="text-[11px] text-green-500 mt-0.5 italic">
                        First item loaded — you can edit below or add more items.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleInvoiceSelect("")}
                    className="shrink-0 p-1 rounded-md hover:bg-green-100 text-green-500 transition-colors"
                    title="Clear invoice selection"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {/* Desktop table view */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm" style={{ minWidth: 680 }}>
                  <thead>
                    <tr className="border-b border-gray-100">
                      {["Item Name", "Account", "HSN/SAC", "Qty", "Rate (₹)", "Disc (₹)", "Tax %", "Amount (₹)"].map((h) => (
                        <th key={h} className="pb-2 pr-3 text-left text-[10px] font-bold uppercase tracking-widest text-gray-400 last:pr-0 last:text-right">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="align-top">
                      <td className="pt-3 pr-3">
                        <input className={inp} placeholder="Item name" value={form.item.itemName} onChange={(e) => setItemField("itemName", e.target.value)} />
                      </td>
                      <td className="pt-3 pr-3 w-28">
                        <input className={inp} placeholder="Account" value={form.item.account} onChange={(e) => setItemField("account", e.target.value)} />
                      </td>
                      <td className="pt-3 pr-3 w-24">
                        <input className={inp} placeholder="HSN/SAC" value={form.item.hsnSac} onChange={(e) => setItemField("hsnSac", e.target.value)} />
                      </td>
                      <td className="pt-3 pr-3 w-20">
                        <input type="number" min="0" className={inp} value={form.item.quantity} onChange={(e) => setItemField("quantity", toNumber(e.target.value, 1))} />
                      </td>
                      <td className="pt-3 pr-3 w-24">
                        <input type="number" min="0" className={inp} value={form.item.rate} onChange={(e) => setItemField("rate", toNumber(e.target.value))} />
                      </td>
                      <td className="pt-3 pr-3 w-24">
                        <input type="number" min="0" className={inp} value={form.item.discount} onChange={(e) => setItemField("discount", toNumber(e.target.value))} />
                      </td>
                      <td className="pt-3 pr-3 w-20">
                        <input type="number" min="0" max="100" className={inp} value={form.item.taxRate} onChange={(e) => setItemField("taxRate", toNumber(e.target.value))} />
                      </td>
                      <td className="pt-3 w-28">
                        <input readOnly className={`${inp} text-right bg-gray-50 font-semibold text-gray-700 cursor-default`} value={(itemAmount + taxAmt).toFixed(2)} />
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Mobile card view */}
              <div className="md:hidden space-y-3">
                <div className="grid grid-cols-1 gap-3">
                  <div>
                    <FieldLabel>Item Name</FieldLabel>
                    <input className={inp} placeholder="Item name" value={form.item.itemName} onChange={(e) => setItemField("itemName", e.target.value)} />
                  </div>
                  <div>
                    <FieldLabel>Account</FieldLabel>
                    <input className={inp} placeholder="Account" value={form.item.account} onChange={(e) => setItemField("account", e.target.value)} />
                  </div>
                  <div>
                    <FieldLabel>HSN/SAC</FieldLabel>
                    <input className={inp} placeholder="HSN/SAC" value={form.item.hsnSac} onChange={(e) => setItemField("hsnSac", e.target.value)} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <FieldLabel>Quantity</FieldLabel>
                    <input type="number" min="0" className={inp} value={form.item.quantity} onChange={(e) => setItemField("quantity", toNumber(e.target.value, 1))} />
                  </div>
                  <div>
                    <FieldLabel>Rate (₹)</FieldLabel>
                    <input type="number" min="0" className={inp} value={form.item.rate} onChange={(e) => setItemField("rate", toNumber(e.target.value))} />
                  </div>
                  <div>
                    <FieldLabel>Discount (₹)</FieldLabel>
                    <input type="number" min="0" className={inp} value={form.item.discount} onChange={(e) => setItemField("discount", toNumber(e.target.value))} />
                  </div>
                  <div>
                    <FieldLabel>Tax %</FieldLabel>
                    <input type="number" min="0" max="100" className={inp} value={form.item.taxRate} onChange={(e) => setItemField("taxRate", toNumber(e.target.value))} />
                  </div>
                </div>
                {/* Amount badge */}
                <div className="flex items-center justify-between px-4 py-2.5 bg-blue-50 border border-blue-100 rounded-lg">
                  <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Amount</span>
                  <span className="text-base font-bold text-blue-700">₹{(itemAmount + taxAmt).toFixed(2)}</span>
                </div>
              </div>

              {/* Description — shared */}
              <div className="mt-4">
                <FieldLabel>Description</FieldLabel>
                <input
                  className={inp}
                  placeholder="Item description (optional)"
                  value={form.item.description}
                  onChange={(e) => setItemField("description", e.target.value)}
                />
              </div>

              <button
                type="button"
                onClick={() => toast.info("Multiple line items coming soon")}
                className="mt-3 flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-dashed border-gray-300 rounded-lg text-gray-500 hover:border-blue-400 hover:text-blue-600 transition-colors"
              >
                <Plus size={13} /> Add Another Item
              </button>
            </Section>

            {/* ── Section 4: Notes & Terms ── */}
            <Section title="Notes & Terms" icon={StickyNote} defaultOpen={false}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div>
                  <FieldLabel>Customer Notes</FieldLabel>
                  <textarea
                    className={ta}
                    rows={4}
                    placeholder="e.g. Clarification will be made on the post quality check…"
                    value={form.notes}
                    onChange={(e) => setField("notes", e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel>Terms & Conditions</FieldLabel>
                  <textarea
                    className={ta}
                    rows={4}
                    placeholder="e.g. Price mentioned are excluding Taxes."
                    value={form.terms}
                    onChange={(e) => setField("terms", e.target.value)}
                  />
                </div>
              </div>
            </Section>

            {/* ── Mobile-only bottom save bar ── */}
            <div className="lg:hidden mt-2 mb-4 bg-white border border-gray-200 rounded-xl p-4 flex flex-col gap-2">
              <button
                onClick={() => handleSave("open")}
                disabled={saving}
                className="w-full py-3 text-sm font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                Save as Open
              </button>
              <button
                onClick={() => handleSave("draft")}
                disabled={saving}
                className="w-full py-2.5 text-sm font-semibold border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                Save as Draft
              </button>
            </div>

          </div>{/* end main column */}

          {/* ── Sidebar (desktop only sticky) ─────────────────────────────── */}
          <div className="hidden lg:flex flex-col gap-4 sticky top-[60px]">

            {/* Amount Summary */}
            <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100 bg-gray-50/70">
                <div className="w-1 h-4 bg-blue-600 rounded-full shrink-0" />
                <ReceiptIndianRupee size={13} className="text-blue-600" />
                <h3 className="text-xs font-bold uppercase tracking-widest text-gray-700">Summary</h3>
              </div>
              <div className="p-4 space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Sub Total</span>
                  <span className="font-semibold text-gray-800">₹{computed.subtotal.toFixed(2)}</span>
                </div>
                {form.item.taxRate > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">Tax ({form.item.taxRate}%)</span>
                    <span className="font-semibold text-gray-800">₹{computed.taxAmount.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-gray-500">Adjustment</span>
                  <input
                    type="number"
                    className="w-24 px-2 py-1 text-sm text-right border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400"
                    value={form.adjustment}
                    onChange={(e) => setField("adjustment", toNumber(e.target.value))}
                  />
                </div>
                <div className="pt-3 border-t border-gray-100 space-y-1.5">
                  <div className="flex justify-between items-center">
                    <span className="text-sm font-bold text-gray-900">Gross Document Total</span>
                    <span className="text-lg font-bold text-blue-700">₹{(withholding?.grossTotal ?? computed.total).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-gray-600">
                    <span>
                      {form.taxMode.toUpperCase()} Withholding
                      {withholding?.settlementDirection === "deducted_from_payable"
                        ? " (Deducted from payable)"
                        : withholding?.settlementDirection === "added_to_collection"
                          ? " (Added to collection)"
                          : " (Not configured)"}
                    </span>
                    <span className="font-semibold">₹{(withholding?.withholdingAmount ?? 0).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-blue-700 pt-1 border-t border-gray-100">
                    <span className="font-semibold">Net Settlement Amount</span>
                    <span className="font-bold">₹{(withholding?.netSettlementAmount ?? computed.total).toFixed(2)}</span>
                  </div>
                </div>
                {computed.total > 0 && (
                  <p className="text-[11px] text-gray-400 italic pt-1 border-t border-gray-100 leading-snug">
                    {computed.totalInWords}
                  </p>
                )}
              </div>
            </div>

            {/* Tax Mode */}
            <div className="bg-white border border-gray-200 rounded-xl p-4">
              <h3 className="text-xs font-bold uppercase tracking-widest text-gray-500 mb-3">Tax Mode</h3>
              <div className="flex gap-2">
                {(["tds", "tcs"] as const).map((mode) => (
                  <label
                    key={mode}
                    className={`flex-1 flex items-center justify-center gap-2 cursor-pointer py-2 rounded-lg border transition-colors text-sm font-semibold ${form.taxMode === mode
                      ? "border-blue-400 bg-blue-50 text-blue-700"
                      : "border-gray-200 text-gray-600 hover:bg-gray-50"
                      }`}
                  >
                    <input type="radio" className="accent-blue-600" checked={form.taxMode === mode} onChange={() => setField("taxMode", mode)} />
                    {mode.toUpperCase()}
                  </label>
                ))}
              </div>
            </div>

            {/* Actions */}
            <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-widest text-gray-500 mb-3">Actions</h3>
              <button
                onClick={() => handleSave("open")}
                disabled={saving}
                className="w-full flex items-center justify-center gap-2 py-2.5 text-sm font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                <Save size={14} /> Save as Open
              </button>
              <button
                onClick={() => handleSave("draft")}
                disabled={saving}
                className="w-full flex items-center justify-center gap-2 py-2.5 text-sm font-semibold border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                Save as Draft
              </button>
              <button
                onClick={() => navigate("/sales/credit-notes")}
                className="w-full py-2 text-sm text-gray-400 hover:text-gray-600 transition-colors"
              >
                Cancel
              </button>
            </div>

          </div>{/* end sidebar */}

        </div>
      </div>
    </div>
  );
}
