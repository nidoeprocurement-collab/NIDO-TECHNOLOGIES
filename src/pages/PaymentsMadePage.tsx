import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { usePageMeta } from "@/contexts/PageMetaContext";
import { downloadPaymentMadePdf, generatePaymentMadePdfBase64 } from "@/lib/paymentMadePdf";
import { supabase } from "@/lib/supabase";
import {
  hasAuthenticatedSupabaseSession,
  loadFinancialTransactionsFromSupabase,
  loadVendorBillsFromSupabase,
  recordFinancialPaymentInSupabase,
} from "@/lib/financeApi";
import { getPOByNumber, updatePO } from "@/lib/purchaseOrderStore";
import { getVendors, replaceVendorsFromSupabase, type StoredVendor } from "@/lib/vendorDataStore";
import { loadVendorsFromSupabase } from "@/lib/vendorsApi";
import { toast } from "@/hooks/use-toast";
import { validateRequiredDocumentFields } from "@/lib/documentValidation";
import { safeReadJson } from "@/lib/utils";
import { getPrefix } from "@/lib/configService";
import { useI18n } from "@/i18n/I18nProvider";
import { formatCurrency } from "@/lib/formatters";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowLeft,
  Download,
  Ellipsis,
  Mail,
  Plus,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";

// ── Types ─────────────────────────────────────────────────────────────────────
type BillStatus = "DRAFT" | "OPEN" | "PAID";

interface BillItem {
  id: string;
  itemDetails: string;
  account: string;
  quantity: number;
  rate: number;
  discount: number;
  taxPercent: number;
  customerName: string;
}

interface BillEntry {
  id: string;
  billNumber: string;
  referenceNumber: string;
  vendorId?: string;
  vendorName: string;
  billDate: string;
  dueDate: string;
  paymentTerms?: string;
  notes?: string;
  status: BillStatus;
  paymentMade: number;
  adjustment: number;
  serverTotal?: number;
  items: BillItem[];
}

interface PaymentAllocation {
  billId: string;
  amount: number;
}

interface PaymentEntry {
  id: string;
  date: string;
  paymentNumber: string;
  referenceNumber: string;
  vendorName: string;
  billNumber: string;
  billId?: string;
  mode: string;
  status: "PAID" | "PARTIALLY_PAID" | "DRAFT";
  amount: number;
  amountToBePaid?: number;
  unusedAmount: number;
  paidThrough: string;
  notes: string;
  allocations: PaymentAllocation[];
  type: "Bill Payment" | "Vendor Advance";
}

// ── Constants ─────────────────────────────────────────────────────────────────
const BILLS_STORAGE_KEY = "nido_purchase_bills_v1";
const PAYMENTS_STORAGE_KEY = "nido_purchase_payments_made_v1";

// ── Helpers ───────────────────────────────────────────────────────────────────
const money = (v: number) => formatCurrency(v);

const toNumber = (v: string | number, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const billTotal = (bill: Pick<BillEntry, "items" | "adjustment" | "serverTotal">) => {
  const sub = bill.items.reduce((s, i) => {
    const base = i.quantity * i.rate;
    return s + base - (base * i.discount) / 100;
  }, 0);
  const tax = bill.items.reduce((s, i) => {
    const base = i.quantity * i.rate;
    const taxable = base - (base * i.discount) / 100;
    return s + (taxable * i.taxPercent) / 100;
  }, 0);
  const computed = sub + tax + (bill.adjustment ?? 0);
  return computed > 0 ? computed : (bill.serverTotal ?? 0);
};

const nextPaymentNumber = (entries: PaymentEntry[]) => {
  const max = entries.reduce((c, e) => {
    const n = Number(e.paymentNumber.replace(/\D/g, ""));
    return Number.isFinite(n) ? Math.max(c, n) : c;
  }, 0);
  return `${getPrefix("payment") || "PMT-"}${String(max + 1).padStart(5, "0")}`;
};

const STATUS_STYLE: Record<string, string> = {
  PAID: "bg-emerald-50 text-emerald-700 border-emerald-200",
  PARTIALLY_PAID: "bg-amber-50 text-amber-700 border-amber-200",
  DRAFT: "bg-gray-100 text-gray-600 border-gray-200",
};

const formatPaymentStatus = (status: string) =>
  status === "PARTIALLY_PAID" ? "Partially Paid" : status;

// ── Style tokens (matching BillsPage / PurchaseOrdersPage) ────────────────────
const inp = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white placeholder-gray-400 transition-colors";
const sel = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white transition-colors";
const textareaClass = "w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white placeholder-gray-400 transition-colors resize-none";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl mb-5 overflow-hidden">
      <div className="flex items-center gap-2.5 px-6 py-3.5 border-b border-gray-100 bg-gray-50/70">
        <div className="w-1 h-4 bg-blue-600 rounded-full shrink-0" />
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

// ── Payment Voucher (printable detail view) ───────────────────────────────────
function PaymentVoucher({ entry }: { entry: PaymentEntry }) {
  return (
    <div className="mx-auto max-w-[820px] space-y-6 bg-white p-8 text-gray-900 font-sans">
      <div className="flex items-start justify-between">
        <div>
          <h3 className="text-2xl font-bold tracking-tight">PAYMENTS MADE</h3>
          <p className="text-sm text-gray-500 mt-0.5">Payment #{entry.paymentNumber}</p>
        </div>
        <div className="rounded-lg bg-emerald-600 px-5 py-3 text-right text-white">
          <p className="text-xs uppercase tracking-wider font-medium opacity-80">Amount Paid</p>
          <p className="text-2xl font-bold mt-0.5">{money(entry.amount)}</p>
        </div>
      </div>

      <div className="h-px bg-gray-100" />

      <div className="grid gap-4 text-sm md:grid-cols-2">
        {[
          ["Paid To", entry.vendorName],
          ["Payment Date", entry.date],
          ["Payment Mode", entry.mode],
          ["Paid Through", entry.paidThrough],
          ...(entry.referenceNumber ? [["Reference #", entry.referenceNumber]] : []),
          ["Type", entry.type],
        ].map(([label, val]) => (
          <div key={label}>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">{label}</p>
            <p className="font-medium text-gray-800">{val || "—"}</p>
          </div>
        ))}
      </div>

      <div>
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Payment For</p>
        <table className="w-full text-sm border border-gray-200 rounded-lg overflow-hidden">
          <thead>
            <tr className="bg-gray-50">
              <th className="text-left px-4 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Bill #</th>
              <th className="text-left px-4 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Reference</th>
              <th className="text-right px-4 py-2.5 text-xs font-bold text-gray-500 uppercase tracking-wide">Amount</th>
            </tr>
          </thead>
          <tbody>
            {entry.allocations.length === 0 ? (
              <tr><td colSpan={3} className="text-center py-4 text-gray-400 text-sm">Advance payment — no bill linked</td></tr>
            ) : (
              entry.allocations.map((a) => (
                <tr key={a.billId} className="border-t border-gray-100">
                  <td className="px-4 py-2.5 text-gray-700">{entry.billNumber || "—"}</td>
                  <td className="px-4 py-2.5 text-gray-700">{entry.referenceNumber || "—"}</td>
                  <td className="px-4 py-2.5 text-right font-medium">{money(a.amount)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex justify-end">
        <div className="w-64 border border-gray-200 rounded-lg overflow-hidden text-sm">
          <table className="w-full">
            <tbody>
              {(() => {
                const usedPaid = entry.allocations.length > 0
                  ? entry.allocations.reduce((s, a) => s + a.amount, 0)
                  : entry.amount;
                const toBePaid = entry.amountToBePaid ?? (usedPaid + entry.unusedAmount);
                return (
                  <>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">Amount to be Paid</td>
                      <td className="px-4 py-2.5 text-right">{money(toBePaid)}</td>
                    </tr>
                    <tr className="border-b border-gray-100">
                      <td className="px-4 py-2.5 text-gray-600">Amount Paid</td>
                      <td className="px-4 py-2.5 text-right">{money(usedPaid)}</td>
                    </tr>
                    <tr className="bg-blue-50">
                      <td className="px-4 py-3 font-bold text-gray-900">Balance to be Paid</td>
                      <td className="px-4 py-3 text-right font-bold">{money(entry.unusedAmount)}</td>
                    </tr>
                  </>
                );
              })()}
            </tbody>
          </table>
        </div>
      </div>

      {entry.notes && (
        <div>
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Notes</p>
          <p className="text-sm text-gray-600">{entry.notes}</p>
        </div>
      )}
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────
export default function PaymentsMadePage() {
  useI18n();
  const { setMeta } = usePageMeta();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id?: string }>();
  const [vendors, setVendors] = useState<StoredVendor[]>(() => getVendors().filter((v) => !v.archived));
  const [liveBills, setLiveBills] = useState<BillEntry[]>(() =>
    safeReadJson<BillEntry[]>(BILLS_STORAGE_KEY, []),
  );
  const routeState = (location.state || {}) as {
    vendorName?: string;
    billId?: string;
    billNumber?: string;
    referenceNumber?: string;
    notes?: string;
  };
  const prefilledBillKeyRef = useRef<string>("");
  const isCreateMode = location.pathname.endsWith("/create");
  const detailId = !isCreateMode ? params.id : undefined;

  const [payments, setPayments] = useState<PaymentEntry[]>(() =>
    safeReadJson<PaymentEntry[]>(PAYMENTS_STORAGE_KEY, [])
  );
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [tab, setTab] = useState<"Bill Payment" | "Vendor Advance">("Bill Payment");

  const [form, setForm] = useState({
    vendorName: routeState.vendorName || "",
    selectedBillId: "",
    paymentNumber: "",
    paymentMode: "Cash",
    paidThrough: "Petty Cash",
    paymentDate: new Date().toISOString().slice(0, 10),
    referenceNumber: "",
    notes: "",
    amountReceived: "",
  });
  const [allocations, setAllocations] = useState<Record<string, string>>({});

  // Hydrate payable transactions from Supabase on mount
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!(await hasAuthenticatedSupabaseSession())) return;
        const [rows, remoteVendors, remoteBills] = await Promise.all([
          loadFinancialTransactionsFromSupabase("payable"),
          loadVendorsFromSupabase().catch(() => null),
          loadVendorBillsFromSupabase().catch(() => null),
        ]);
        if (!active) return;
        if (Array.isArray(remoteVendors) && remoteVendors.length > 0) {
          replaceVendorsFromSupabase(remoteVendors);
          setVendors(remoteVendors.filter((v) => !v.archived));
        }
        if (Array.isArray(remoteBills)) {
          const mappedBills: BillEntry[] = remoteBills.map((rb) => {
            const rawStatus = String(rb.status || "").toUpperCase();
            const status: BillStatus =
              rawStatus === "PAID" ? "PAID" : rawStatus === "DRAFT" ? "DRAFT" : "OPEN";
            const dbItems = Array.isArray(rb.vendor_bill_items) ? rb.vendor_bill_items : [];
            return {
              id: rb.id,
              billNumber: String(rb.bill_number || ""),
              referenceNumber: rb.vendor_invoice_number || rb.po_number || rb.internal_reference || "",
              vendorId: rb.vendor_id || undefined,
              vendorName: String(rb.vendor_name || ""),
              billDate: rb.bill_date || "",
              dueDate: rb.due_date || rb.bill_date || "",
              paymentTerms: rb.payment_terms || undefined,
              notes: rb.notes || undefined,
              status,
              paymentMade: Number(rb.amount_paid) || 0,
              adjustment: Number(rb.additional_charges) || 0,
              serverTotal: Number(rb.grand_total) || 0,
              items: dbItems.map((it, idx) => {
                const qty = Number(it.quantity) || 0;
                const rate = Number(it.unit_price) || 0;
                const base = qty * rate;
                const discAmt = Number(it.discount) || 0;
                const discPct = base > 0 && discAmt > 0 ? Math.round((discAmt / base) * 10000) / 100 : 0;
                return {
                  id: String(it.id ?? `${rb.id}-it-${idx}`),
                  itemDetails: String(it.description ?? ""),
                  account: "",
                  hsnSac: String(it.hsn_sac ?? ""),
                  quantity: qty,
                  rate,
                  discount: discPct,
                  taxPercent: Number(it.gst_rate) || 0,
                  customerName: "",
                };
              }),
            };
          });
          setLiveBills(mappedBills);
        }
        const mapped: PaymentEntry[] = rows.map((row) => ({
          id: row.id,
          date: row.payment_date || new Date().toISOString().slice(0, 10),
          paymentNumber: row.transaction_reference || row.id.slice(0, 8),
          referenceNumber: row.utr_reference || "",
          vendorName: row.party_name || "",
          billNumber: "",
          mode: row.payment_method || "Bank Transfer",
          status:
            String(row.status || "").toLowerCase() === "draft" ? "DRAFT" : "PAID",
          amount: Number(row.amount) || 0,
          unusedAmount: 0,
          paidThrough: row.bank_account || "Bank Account",
          notes: row.notes || "",
          allocations: [],
          type: "Bill Payment",
        }));
        setPayments((current) => {
          if (mapped.length === 0) return current;
          const byNo = new Set(mapped.map((m) => m.paymentNumber));
          const localOnly = current.filter((c) => !byNo.has(c.paymentNumber));
          return [...mapped, ...localOnly];
        });
      } catch (err) {
        toast({
          title: "Unable to sync payments from Supabase",
          description: err instanceof Error ? err.message : "Showing local payments cache.",
        });
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Reset form when entering create mode
  useEffect(() => {
    if (isCreateMode) {
      prefilledBillKeyRef.current = "";
      const stored = safeReadJson<PaymentEntry[]>(PAYMENTS_STORAGE_KEY, []);
      setForm({
        vendorName: routeState.vendorName || "",
        selectedBillId: routeState.billId || "",
        paymentNumber: nextPaymentNumber(stored),
        paymentMode: "Cash",
        paidThrough: "Petty Cash",
        paymentDate: new Date().toISOString().slice(0, 10),
        referenceNumber: routeState.referenceNumber || "",
        notes: routeState.notes || "",
        amountReceived: "",
      });
      setAllocations({});
      setTab("Bill Payment");
    }
  }, [isCreateMode]);

  useEffect(() => {
    const title = isCreateMode
      ? "New Payment"
      : detailId
        ? payments.find((p) => p.id === detailId)?.paymentNumber || "Payment"
        : "Payments Made";
    setMeta({ title });
  }, [isCreateMode, detailId, payments]);

  const selectedPayment = useMemo(
    () => (detailId ? payments.find((p) => p.id === detailId) || null : null),
    [payments, detailId]
  );

  const bills = liveBills;

  const vendorBillStats = useMemo(() => {
    if (!form.vendorName) return [];
    const selectedVendor = vendors.find(
      (v) => v.name.trim().toLowerCase() === form.vendorName.trim().toLowerCase(),
    );
    return bills
      .filter((b) => {
        if (b.status === "PAID") return false;
        const matchesVendor =
          (selectedVendor?.id && b.vendorId === selectedVendor.id) ||
          b.vendorName.trim().toLowerCase() === form.vendorName.trim().toLowerCase();
        return matchesVendor;
      })
      .map((bill) => {
        const total = billTotal(bill);
        const due = Math.max(total - bill.paymentMade, 0);
        return { bill, total, due };
      })
      .filter(({ due }) => due > 0.005);
  }, [bills, vendors, form.vendorName]);

  useEffect(() => {
    if (!isCreateMode) return;
    const targetKey = String(routeState.billId || routeState.billNumber || "").trim();
    if (!targetKey || prefilledBillKeyRef.current === targetKey) return;
    const stat = vendorBillStats.find(
      (s) =>
        (routeState.billId && s.bill.id === routeState.billId) ||
        (routeState.billNumber && s.bill.billNumber === routeState.billNumber),
    );
    if (!stat) return;
    prefilledBillKeyRef.current = targetKey;
    const { bill, due } = stat;
    const matchedVendor = vendors.find(
      (v) =>
        v.name.trim().toLowerCase() ===
        String(bill.vendorName || routeState.vendorName || "").trim().toLowerCase(),
    );
    setForm((f) => ({
      ...f,
      vendorName: matchedVendor?.name || f.vendorName || bill.vendorName,
      selectedBillId: bill.id,
      referenceNumber: bill.referenceNumber || f.referenceNumber,
      amountReceived: due > 0 ? due.toFixed(2) : f.amountReceived,
      notes: f.notes || bill.notes || `Payment for Bill ${bill.billNumber}`,
    }));
    setAllocations({ [bill.id]: due.toFixed(2) });
  }, [isCreateMode, vendorBillStats, routeState.billId, routeState.billNumber]);

  const totalApplied = useMemo(
    () => Object.values(allocations).reduce((s, v) => s + toNumber(v), 0),
    [allocations]
  );

  const selectedBillStat = useMemo(
    () => (form.selectedBillId ? vendorBillStats.find((s) => s.bill.id === form.selectedBillId) || null : null),
    [vendorBillStats, form.selectedBillId],
  );
  const amountValue = toNumber(form.amountReceived);
  const amountToBePaid =
    tab === "Bill Payment" && selectedBillStat
      ? selectedBillStat.due
      : Math.max(amountValue, totalApplied);
  const actualAmountPaid =
    tab === "Bill Payment" && totalApplied > 0 ? totalApplied : amountValue;
  const unusedAmount = Math.max(amountToBePaid - actualAmountPaid, 0);

  const filteredPayments = useMemo(() => {
    if (!search.trim()) return payments;
    const q = search.toLowerCase();
    return payments.filter(
      (p) =>
        p.paymentNumber.toLowerCase().includes(q) ||
        p.vendorName.toLowerCase().includes(q) ||
        p.billNumber.toLowerCase().includes(q) ||
        p.referenceNumber.toLowerCase().includes(q)
    );
  }, [payments, search]);

  const handleDownloadPdf = async () => {
    if (!selectedPayment) return;
    setPdfLoading(true);
    try {
      await downloadPaymentMadePdf(selectedPayment);
    } finally {
      setPdfLoading(false);
    }
  };

  const persist = (next: PaymentEntry[]) => {
    setPayments(next);
    localStorage.setItem(PAYMENTS_STORAGE_KEY, JSON.stringify(next));
    try {
      if (typeof (supabase as { auth?: { getSession?: unknown } })?.auth?.getSession === "function") {
        void supabase.auth.getSession().then(({ data }) => {
          if (data?.session?.user?.id && next[0] && next[0].amount > 0) {
            const latest = next[0];
            const firstBillId =
              latest.allocations?.find((a) => /^[0-9a-f-]{36}$/i.test(a.billId))?.billId ||
              (latest.billId && /^[0-9a-f-]{36}$/i.test(latest.billId) ? latest.billId : undefined);
            const matchedVendor = getVendors().find(
              (v) => v.name.trim().toLowerCase() === latest.vendorName.trim().toLowerCase(),
            );
            const vendorId =
              matchedVendor?.id && /^[0-9a-f-]{36}$/i.test(matchedVendor.id)
                ? matchedVendor.id
                : undefined;
            void recordFinancialPaymentInSupabase({
              ledgerType: "payable",
              paymentMethod: latest.mode || "Bank Transfer",
              amount: latest.amount,
              partyName: latest.vendorName,
              status: latest.status === "DRAFT" ? "draft" : "paid",
              idempotencyKey: `pmt_made_${latest.id}`,
              vendorId,
              billId: firstBillId,
              bankAccount: latest.paidThrough || undefined,
              utrReference: latest.referenceNumber || undefined,
              paymentDate: latest.date || undefined,
              notes: latest.notes || undefined,
            }).catch((err) => {
              toast({
                title: "Failed to record payment in Supabase",
                description: err instanceof Error ? err.message : "Please retry.",
              });
            });
          }
        });
      }
    } catch {
      // ignore in offline/test mode
    }
    window.dispatchEvent(new Event("nidoPurchasePaymentsUpdated"));
  };

  const updateBillsForPayment = async (payment: PaymentEntry) => {
    if (!payment.allocations.length) return;
    const applyUpdate = (list: BillEntry[]) =>
      list.map((bill) => {
        const alloc = payment.allocations.find((a) => a.billId === bill.id);
        if (!alloc) return bill;
        const total = billTotal(bill);
        const nextMade = Math.round((bill.paymentMade + alloc.amount) * 100) / 100;
        const nextStatus: BillStatus = nextMade >= total - 0.005 ? "PAID" : "OPEN";
        return { ...bill, paymentMade: nextMade, status: nextStatus };
      });

    setLiveBills((current) => applyUpdate(current));
    const latestStored = safeReadJson<BillEntry[]>(BILLS_STORAGE_KEY, []);
    localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(applyUpdate(latestStored)));

    for (const alloc of payment.allocations) {
      if (!/^[0-9a-f-]{36}$/i.test(alloc.billId)) continue;
      const targetBill = liveBills.find((b) => b.id === alloc.billId);
      if (!targetBill) continue;
      const total = billTotal(targetBill);
      const nextMade = Math.round((targetBill.paymentMade + alloc.amount) * 100) / 100;
      const dbStatus = nextMade >= total - 0.005 ? "Paid" : "Partially Paid";
      await supabase
        .from("vendor_bills")
        .update({ amount_paid: nextMade, status: dbStatus })
        .eq("id", alloc.billId);
    }
  };

  const setF = <K extends keyof typeof form>(key: K, val: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: val }));

  const attachPaymentMadePdfToPOs = async (payment: PaymentEntry) => {
    try {
      const storedBills = safeReadJson<Array<Record<string, any>>>(BILLS_STORAGE_KEY, []);
      const allocatedIds = new Set(payment.allocations.map((a) => a.billId));
      if (payment.billId) allocatedIds.add(payment.billId);

      const poNumbers = new Set<string>();
      storedBills.forEach((b) => {
        const matchesId = allocatedIds.has(b.id);
        const matchesNum = payment.billNumber && payment.billNumber !== "—" && b.billNumber === payment.billNumber;
        if (!matchesId && !matchesNum) return;
        const poRef = String(b.sourcePurchaseOrderId || b.orderNumber || "").trim();
        if (poRef) poNumbers.add(poRef);
      });

      if (poNumbers.size === 0) return;

      const { dataUrl, sizeBytes } = await generatePaymentMadePdfBase64(payment);
      const sizeStr =
        sizeBytes >= 1024 * 1024
          ? `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
          : `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
      const uploadedOn = new Date().toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });

      const docName = `Payment-${payment.paymentNumber}.pdf`;
      const docId = `doc-payment-${payment.id}`;
      const baseDocEntry = {
        id: docId,
        paymentMadeId: payment.id,
        name: docName,
        ext: "pdf",
        type: "Payment Made",
        uploadedBy: "System",
        uploadedOn,
        size: sizeStr,
      };

      poNumbers.forEach((poNum) => {
        const po = getPOByNumber(poNum);
        if (!po) return;
        const existingDocs = Array.isArray((po as any).documents) ? (po as any).documents : [];
        const docEntry = { ...baseDocEntry, dataUrl };
        const nextDocs = [
          docEntry,
          ...existingDocs.filter((d: any) => d.id !== docId && d.name !== docName),
        ];

        try {
          updatePO(po.poNumber, { documents: nextDocs } as any);
        } catch {
          const fallbackEntry = { ...baseDocEntry };
          const fallbackDocs = [
            fallbackEntry,
            ...existingDocs.filter((d: any) => d.id !== docId && d.name !== docName),
          ];
          updatePO(po.poNumber, { documents: fallbackDocs } as any);
        }
      });
    } catch (error) {
      console.warn("Could not attach Payment Made PDF to PO documents:", error);
    }
  };

  const savePayment = async (status: "PAID" | "DRAFT") => {
    if (
      !validateRequiredDocumentFields(
        [
          { label: "Vendor Name", valid: Boolean(form.vendorName.trim()) },
          { label: "Payment #", valid: Boolean(form.paymentNumber.trim()) },
          { label: "Payment Date", valid: Boolean(form.paymentDate) },
          { label: "Payment Amount", valid: amountValue > 0 },
        ],
        "payment made",
      )
    ) {
      return;
    }

    setSaving(true);
    try {
      const normalizedAllocs = Object.entries(allocations)
        .map(([billId, val]) => ({ billId, amount: toNumber(val) }))
        .filter((a) => a.amount > 0);

      const firstBill = bills.find((b) => b.id === normalizedAllocs[0]?.billId);
      const finalStatus: PaymentEntry["status"] =
        status === "DRAFT"
          ? "DRAFT"
          : unusedAmount > 0.005 && actualAmountPaid > 0
            ? "PARTIALLY_PAID"
            : "PAID";

      const created: PaymentEntry = {
        id: `pm-${Date.now()}`,
        date: form.paymentDate,
        paymentNumber: form.paymentNumber || nextPaymentNumber(payments),
        referenceNumber: form.referenceNumber,
        vendorName: form.vendorName,
        billNumber: firstBill?.billNumber || "—",
        billId: firstBill?.id,
        mode: form.paymentMode,
        status: finalStatus,
        amount: actualAmountPaid,
        amountToBePaid,
        unusedAmount,
        paidThrough: form.paidThrough,
        notes: form.notes,
        allocations: normalizedAllocs,
        type: tab,
      };

      const next = [created, ...payments];
      persist(next);
      if (status !== "DRAFT") await updateBillsForPayment(created);
      await attachPaymentMadePdfToPOs(created);

      toast({
        title:
          finalStatus === "DRAFT"
            ? "Draft saved"
            : finalStatus === "PARTIALLY_PAID"
              ? "Partial payment recorded"
              : "Payment recorded",
      });
      navigate(`/transactions/purchase/payments-made/${created.id}`, { replace: true });
    } finally {
      setSaving(false);
    }
  };

  const deletePayment = (id: string) => {
    persist(payments.filter((p) => p.id !== id));
    toast({ title: "Payment deleted" });
    navigate("/transactions/purchase/payments-made", { replace: true });
  };

  const payInFull = (billId: string, due: number) =>
    setAllocations((c) => ({ ...c, [billId]: String(due.toFixed(2)) }));

  // ── CREATE (full-screen form) ─────────────────────────────────────────────
  if (isCreateMode) {
    return (
      <div className="min-h-screen bg-gray-50">
        {/* Sticky toolbar */}
        <div className="sticky top-0 z-30 bg-white border-b border-gray-200 shadow-sm">
          <div className="px-6 py-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={() => navigate("/transactions/purchase/payments-made")}
                className="flex items-center gap-1.5 text-sm font-medium text-gray-500 hover:text-gray-900 transition-colors shrink-0"
              >
                <ArrowLeft size={16} /> Back
              </button>
              <span className="text-gray-300">|</span>
              <h1 className="text-sm font-bold text-gray-900 truncate">New Payment Made</h1>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => navigate("/transactions/purchase/payments-made")}
                className="px-4 py-2 text-sm font-medium text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => savePayment("DRAFT")}
                disabled={saving}
                className="px-4 py-2 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                Save as Draft
              </button>
              <button
                type="button"
                onClick={() => savePayment("PAID")}
                disabled={saving}
                className="flex items-center gap-1.5 px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
              >
                <Save size={14} />
                {saving ? "Saving…" : "Save as Paid"}
              </button>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="w-full px-6 py-7">
          {/* Payment Type Tabs */}
          <div className="mb-5">
            <Tabs value={tab} onValueChange={(v) => { setTab(v as typeof tab); setAllocations({}); }}>
              <TabsList className="mb-0">
                <TabsTrigger value="Bill Payment">Bill Payment</TabsTrigger>
                <TabsTrigger value="Vendor Advance">Vendor Advance</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {/* Section 1 — Payment Header */}
          <Section title="Payment Details">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* Vendor */}
              <div>
                <FieldLabel required>Vendor Name</FieldLabel>
                <select
                  className={sel}
                  value={form.vendorName}
                  onChange={(e) => {
                    setForm((f) => ({ ...f, vendorName: e.target.value, selectedBillId: "", amountReceived: "", referenceNumber: "" }));
                    setAllocations({});
                  }}
                >
                  <option value="">Select a Vendor</option>
                  {form.vendorName &&
                    !vendors.some((v: any) => !v.archived && v.name === form.vendorName) && (
                      <option value={form.vendorName}>{form.vendorName}</option>
                    )}
                  {vendors.filter((v: any) => !v.archived).map((v: any) => (
                    <option key={v.id} value={v.name}>{v.name}</option>
                  ))}
                </select>
              </div>

              {/* Vendor Bill Dropdown */}
              <div>
                <FieldLabel>Bill #</FieldLabel>
                <select
                  className={sel}
                  value={form.selectedBillId}
                  disabled={!form.vendorName}
                  onChange={(e) => {
                    const billId = e.target.value;
                    if (!billId) {
                      setForm((f) => ({ ...f, selectedBillId: "" }));
                      setAllocations({});
                      return;
                    }
                    const stat = vendorBillStats.find((s) => s.bill.id === billId);
                    if (!stat) return;
                    const { bill, due } = stat;
                    setForm((f) => ({
                      ...f,
                      selectedBillId: bill.id,
                      referenceNumber: bill.referenceNumber || f.referenceNumber,
                      amountReceived: due > 0 ? due.toFixed(2) : f.amountReceived,
                      notes: f.notes || bill.notes || `Payment for Bill ${bill.billNumber}`,
                    }));
                    setAllocations({ [bill.id]: due.toFixed(2) });
                  }}
                >
                  <option value="">
                    {form.vendorName
                      ? (vendorBillStats.length > 0 ? "Select a Bill" : "No open bills for vendor")
                      : "Select a vendor first"}
                  </option>
                  {vendorBillStats.map(({ bill, due }) => (
                    <option key={bill.id} value={bill.id}>
                      {bill.billNumber} — Due {money(due)}
                    </option>
                  ))}
                </select>
              </div>

              {/* Payment # */}
              <div>
                <FieldLabel required>Payment #</FieldLabel>
                <input
                  className={`${inp} bg-gray-50 text-gray-500 cursor-not-allowed`}
                  value={form.paymentNumber}
                  readOnly
                  placeholder="PAY-00001"
                />
              </div>

              {/* Date */}
              <div>
                <FieldLabel required>Payment Date</FieldLabel>
                <input
                  type="date"
                  className={inp}
                  value={form.paymentDate}
                  onChange={(e) => setF("paymentDate", e.target.value)}
                />
              </div>

              {/* Mode */}
              <div>
                <FieldLabel>Payment Mode</FieldLabel>
                <select
                  className={sel}
                  value={form.paymentMode}
                  onChange={(e) => setF("paymentMode", e.target.value)}
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="UPI">UPI</option>
                  <option value="Cheque">Cheque</option>
                </select>
              </div>

              {/* Paid Through */}
              <div>
                <FieldLabel required>Paid Through</FieldLabel>
                <input
                  className={inp}
                  value={form.paidThrough}
                  onChange={(e) => setF("paidThrough", e.target.value)}
                  placeholder="e.g. Petty Cash, HDFC Bank"
                />
              </div>

              {/* Reference */}
              <div>
                <FieldLabel>Reference #</FieldLabel>
                <input
                  className={inp}
                  value={form.referenceNumber}
                  onChange={(e) => setF("referenceNumber", e.target.value)}
                  placeholder="Optional"
                />
              </div>

              {/* Amount */}
              <div>
                <FieldLabel required>Amount (₹)</FieldLabel>
                <input
                  type="number"
                  min={0}
                  className={inp}
                  value={form.amountReceived}
                  onChange={(e) => {
                    const val = e.target.value;
                    setF("amountReceived", val);
                    if (form.selectedBillId) {
                      setAllocations((c) => ({ ...c, [form.selectedBillId]: val }));
                    }
                  }}
                  placeholder="0.00"
                />
              </div>
            </div>
          </Section>

          {/* Section 2 — Bill Allocation (Bill Payment only) */}
          {tab === "Bill Payment" && (
            <Section title="Outstanding Bills">
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                {/* Table header bar */}
                <div className="flex items-center justify-between px-4 py-2.5 bg-gray-50/70 border-b border-gray-100">
                  <p className="text-xs text-gray-500">
                    {form.vendorName
                      ? `Open bills for ${form.vendorName}`
                      : "Select a vendor above to see open bills"}
                  </p>
                  {Object.keys(allocations).length > 0 && (
                    <button
                      className="text-xs text-blue-600 hover:underline"
                      onClick={() => setAllocations({})}
                    >
                      Clear Applied Amount
                    </button>
                  )}
                </div>

                <Table>
                  <TableHeader>
                    <TableRow className="border-gray-100 bg-white">
                      <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Date</TableHead>
                      <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Bill #</TableHead>
                      <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-right">Bill Amount</TableHead>
                      <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-right">Amount Due</TableHead>
                      <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Payment Date</TableHead>
                      <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-right">Payment Made</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {vendorBillStats.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center py-10 text-gray-400 text-sm">
                          {form.vendorName ? "No open bills for this vendor" : "Select a vendor to load bills"}
                        </TableCell>
                      </TableRow>
                    ) : (
                      vendorBillStats.map(({ bill, total, due }) => {
                        const currentAllocation = toNumber(allocations[bill.id]);
                        const remainingDue = Math.max(due - currentAllocation, 0);
                        return (
                        <TableRow key={bill.id} className="border-gray-100">
                          <TableCell className="text-sm text-gray-600 py-3">{bill.billDate}</TableCell>
                          <TableCell className="text-sm font-medium text-blue-600 py-3">{bill.billNumber}</TableCell>
                          <TableCell className="text-sm text-gray-600 py-3 text-right">{total.toFixed(2)}</TableCell>
                          <TableCell className="text-sm font-semibold text-gray-800 py-3 text-right">{remainingDue.toFixed(2)}</TableCell>
                          <TableCell className="text-sm text-gray-600 py-3">{form.paymentDate}</TableCell>
                          <TableCell className="py-3">
                            <div className="flex items-center justify-end gap-2">
                              <input
                                className="w-24 px-2 py-1 text-right text-sm border border-gray-200 rounded-lg focus:outline-none focus:border-blue-400 bg-white"
                                placeholder="0.00"
                                value={allocations[bill.id] || ""}
                                onChange={(e) =>
                                  setAllocations((c) => ({ ...c, [bill.id]: e.target.value }))
                                }
                              />
                              <button
                                className="text-xs text-blue-600 hover:underline whitespace-nowrap font-medium"
                                onClick={() => payInFull(bill.id, due)}
                              >
                                Pay in Full
                              </button>
                            </div>
                          </TableCell>
                        </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>

                {/* Summary strip */}
                <div className="border-t border-gray-100 bg-amber-50/40 px-4 py-3">
                  <div className="ml-auto max-w-xs space-y-1.5 text-sm">
                    <div className="flex justify-between text-gray-600">
                      <span>Amount to be Paid</span>
                      <span className="font-medium">{money(amountToBePaid)}</span>
                    </div>
                    <div className="flex justify-between text-gray-600">
                      <span>Amount Paid</span>
                      <span className="font-medium">{money(actualAmountPaid)}</span>
                    </div>
                    <div className="flex justify-between font-semibold text-gray-900 pt-1.5 border-t border-amber-200">
                      <span>Balance to be Paid</span>
                      <span>{money(unusedAmount)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </Section>
          )}

          {/* Vendor Advance notice */}
          {tab === "Vendor Advance" && (
            <div className="mb-5 rounded-xl border border-blue-100 bg-blue-50/50 px-5 py-4 text-sm text-blue-700">
              This payment will be parked as a vendor advance and can be applied against future bills.
            </div>
          )}

          {/* Section 3 — Notes */}
          <Section title="Notes">
            <textarea
              className={textareaClass}
              rows={3}
              value={form.notes}
              onChange={(e) => setF("notes", e.target.value)}
              placeholder="Add a note to this payment…"
            />
          </Section>

          {/* Bottom action bar */}
          <div className="flex items-center gap-3 pt-2 pb-8">
            <button
              type="button"
              onClick={() => savePayment("PAID")}
              disabled={saving}
              className="flex items-center gap-1.5 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
            >
              <Save size={14} />
              {saving ? "Saving…" : "Save as Paid"}
            </button>
            <button
              type="button"
              onClick={() => savePayment("DRAFT")}
              disabled={saving}
              className="px-5 py-2.5 text-sm font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              Save as Draft
            </button>
            <button
              type="button"
              onClick={() => navigate("/transactions/purchase/payments-made")}
              className="px-5 py-2.5 text-sm font-medium text-gray-500 hover:text-gray-800 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── DETAIL VIEW ─────────────────────────────────────────────────────────────
  if (detailId && selectedPayment) {
    return (
      <div className="min-h-screen bg-gray-50">
        <div className="w-full space-y-5 p-6">
          {/* Toolbar */}
          <Card className="border-gray-200 shadow-sm">
            <CardContent className="px-6 py-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => navigate("/transactions/purchase/payments-made")}
                    className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900 transition-colors mr-1"
                  >
                    <ArrowLeft size={15} /> Back
                  </button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 text-sm"
                    onClick={handleDownloadPdf}
                    disabled={pdfLoading}
                  >
                    <Download className="h-4 w-4" />
                    {pdfLoading ? "Generating…" : "Download PDF"}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="icon" className="h-8 w-8">
                        <Ellipsis className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => toast({ title: "Email sent to vendor" })}>
                        <Mail className="mr-2 h-4 w-4" /> Send Email
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => deletePayment(selectedPayment.id)}
                        className="text-red-600 focus:text-red-600"
                      >
                        <Trash2 className="mr-2 h-4 w-4" /> Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <button
                  onClick={() => navigate("/transactions/purchase/payments-made")}
                  className="text-gray-400 hover:text-gray-700 transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </CardContent>
          </Card>

          {/* Meta strip */}
          <Card className="border-gray-200 shadow-sm">
            <CardContent className="px-6 py-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-0.5">Payment #</p>
                  <p className="text-xl font-bold text-gray-900">{selectedPayment.paymentNumber}</p>
                </div>
                <div className="flex flex-wrap gap-6 text-sm">
                  {[
                    ["Vendor", selectedPayment.vendorName],
                    ["Date", selectedPayment.date],
                    ["Mode", selectedPayment.mode],
                  ].map(([l, v]) => (
                    <div key={l}>
                      <p className="text-xs text-gray-400 mb-0.5">{l}</p>
                      <p className="font-medium text-gray-800">{v}</p>
                    </div>
                  ))}
                  <div>
                    <p className="text-xs text-gray-400 mb-0.5">Status</p>
                    <Badge variant="outline" className={`text-xs font-semibold ${STATUS_STYLE[selectedPayment.status]}`}>
                      {formatPaymentStatus(selectedPayment.status)}
                    </Badge>
                  </div>
                  <div>
                    <p className="text-xs text-gray-400 mb-0.5">Amount</p>
                    <p className="font-bold text-emerald-700">{money(selectedPayment.amount)}</p>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Voucher */}
          <Card className="border-gray-200 shadow-sm overflow-hidden">
            <CardContent className="p-0">
              <PaymentVoucher entry={selectedPayment} />
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // ── LIST VIEW ────────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="w-full space-y-5 p-6">
        {/* Header */}
        <Card className="border-gray-200 shadow-sm">
          <CardContent className="px-6 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-xl font-bold text-gray-900">Payments Made</h1>
                <p className="text-xs text-gray-400 mt-0.5">
                  {payments.length} payment{payments.length !== 1 ? "s" : ""}
                </p>
              </div>
              <Button
                className="bg-blue-600 hover:bg-blue-700 text-white h-9"
                onClick={() => navigate("/transactions/purchase/payments-made/create")}
              >
                <Plus className="mr-2 h-4 w-4" /> New
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Search */}
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-lg bg-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 transition-colors"
            placeholder="Search by payment #, vendor, bill…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* Table */}
        <Card className="border-gray-200 shadow-sm">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="border-gray-100 bg-gray-50/70">
                  <TableHead className="pl-4 w-8"><Checkbox checked={false} /></TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide py-3">Date</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Payment #</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Reference #</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Vendor Name</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Bill #</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Mode</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide">Status</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-right">Amount</TableHead>
                  <TableHead className="text-xs font-bold text-gray-500 uppercase tracking-wide text-right">Balance to be Paid</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredPayments.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={10} className="text-center py-16 text-gray-400 text-sm">
                      {payments.length === 0
                        ? "No payments recorded yet. Click New to add one."
                        : "No payments match your search."}
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredPayments.map((entry) => (
                    <TableRow
                      key={entry.id}
                      className="border-gray-100 cursor-pointer hover:bg-gray-50 transition-colors"
                      onClick={() => navigate(`/transactions/purchase/payments-made/${entry.id}`)}
                    >
                      <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={false} />
                      </TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5 whitespace-nowrap">{entry.date}</TableCell>
                      <TableCell className="py-3.5">
                        <span className="text-sm font-semibold text-blue-600 hover:underline">{entry.paymentNumber}</span>
                      </TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5">{entry.referenceNumber || "—"}</TableCell>
                      <TableCell className="py-3.5">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0 bg-emerald-600">
                            {(entry.vendorName?.[0] ?? "V").toUpperCase()}
                          </div>
                          <span className="text-sm font-medium text-gray-800">{entry.vendorName}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5">{entry.billNumber || "—"}</TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5">{entry.mode}</TableCell>
                      <TableCell className="py-3.5">
                        <Badge variant="outline" className={`text-xs font-semibold ${STATUS_STYLE[entry.status]}`}>
                          {formatPaymentStatus(entry.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm font-semibold text-gray-800 py-3.5 text-right whitespace-nowrap">{money(entry.amount)}</TableCell>
                      <TableCell className="text-sm text-gray-600 py-3.5 text-right whitespace-nowrap">{money(entry.unusedAmount)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
