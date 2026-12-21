import { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BarChart3,
  Calendar,
  Clock,
  Coins,
  FileSpreadsheet,
  FileText,
  Receipt,
  RefreshCw,
  ShoppingCart,
} from 'lucide-react';
import { formatCurrency } from '@/lib/formatters';
import { loadClientInvoicesFromSupabase, loadVendorBillsFromSupabase, type DbVendorBillRow } from '@/lib/financeApi';
import { getInvoices, hydrateInvoicesFromSupabase, type StoredInvoice } from '@/lib/invoiceStore';
import { loadPurchaseOrdersFromSupabase, type HydratedStoredPO } from '@/lib/purchaseOrdersApi';
import { getAllPOs } from '@/lib/purchaseOrderStore';

type FiscalPeriod = 'this_fy' | 'last_fy' | 'all';

const MONTH_NAMES = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];

function getFiscalYearStartYear(refDate: Date): number {
  const month = refDate.getMonth(); // 0 = Jan, 3 = Apr
  return month >= 3 ? refDate.getFullYear() : refDate.getFullYear() - 1;
}

function parseDateSafe(value?: string | null): Date | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    const [dd, mm, yyyy] = trimmed.split('/').map(Number);
    const d = new Date(yyyy, mm - 1, dd);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getFyRange(period: FiscalPeriod): { start: Date | null; end: Date | null; startYear: number } {
  const now = new Date();
  const currentFyStart = getFiscalYearStartYear(now);
  if (period === 'this_fy') {
    return {
      start: new Date(currentFyStart, 3, 1, 0, 0, 0, 0),
      end: new Date(currentFyStart + 1, 2, 31, 23, 59, 59, 999),
      startYear: currentFyStart,
    };
  }
  if (period === 'last_fy') {
    const prevStart = currentFyStart - 1;
    return {
      start: new Date(prevStart, 3, 1, 0, 0, 0, 0),
      end: new Date(prevStart + 1, 2, 31, 23, 59, 59, 999),
      startYear: prevStart,
    };
  }
  return { start: null, end: null, startYear: currentFyStart };
}

function isInRange(d: Date | null, start: Date | null, end: Date | null): boolean {
  if (!start || !end) return true;
  if (!d) return false;
  return d >= start && d <= end;
}

function calcAgeDays(d: Date | null): number {
  if (!d) return 0;
  const diff = Date.now() - d.getTime();
  return Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24)));
}

function formatAxisRupees(value: number): string {
  if (value >= 10_000_000) return `₹${(value / 10_000_000).toFixed(1)}Cr`;
  if (value >= 100_000) return `₹${(value / 100_000).toFixed(0)}L`;
  if (value >= 1_000) return `₹${(value / 1_000).toFixed(0)}K`;
  return `₹${Math.round(value)}`;
}

export default function TransactionsOverviewPage() {
  const [period, setPeriod] = useState<FiscalPeriod>('this_fy');
  const [invoices, setInvoices] = useState<StoredInvoice[]>(() => getInvoices());
  const [purchaseOrders, setPurchaseOrders] = useState<HydratedStoredPO[]>(() => getAllPOs() as HydratedStoredPO[]);
  const [vendorBills, setVendorBills] = useState<DbVendorBillRow[]>([]);
  const [loading, setLoading] = useState(true);

  const loadAll = async (force = false) => {
    setLoading(true);
    try {
      const [invRes, poRes, billRes] = await Promise.all([
        (force ? loadClientInvoicesFromSupabase(true) : hydrateInvoicesFromSupabase(false)).catch(() => getInvoices()),
        loadPurchaseOrdersFromSupabase(force).catch(() => getAllPOs() as HydratedStoredPO[]),
        loadVendorBillsFromSupabase().catch(() => [] as DbVendorBillRow[]),
      ]);
      if (Array.isArray(invRes)) setInvoices(invRes);
      if (Array.isArray(poRes)) setPurchaseOrders(poRes);
      if (Array.isArray(billRes)) setVendorBills(billRes);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll(false);
    const onInv = () => setInvoices(getInvoices());
    window.addEventListener('nidoInvoicesUpdated', onInv);
    return () => window.removeEventListener('nidoInvoicesUpdated', onInv);
  }, []);

  const fy = useMemo(() => getFyRange(period), [period]);

  // ── Sales metrics (Proforma + Invoices) ─────────────────────────────────
  const salesMetrics = useMemo(() => {
    const activeInvoices = invoices.filter((inv) => {
      if (inv.archived || inv.status === 'Cancelled') return false;
      const d = parseDateSafe(inv.invoiceDate || inv.createdAt);
      return isInRange(d, fy.start, fy.end);
    });

    const proformaPending = activeInvoices.filter((inv) => inv.status === 'Proforma Invoice');
    const proformaPendingTotal = proformaPending.reduce((sum, inv) => sum + (Number(inv.grandTotal) || 0), 0);

    const invoicePending = activeInvoices.filter((inv) => {
      if (inv.status === 'Proforma Invoice' || inv.status === 'Draft' || inv.status === 'Paid') return false;
      const paid = (inv.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const outstanding =
        typeof inv.outstandingAmount === 'number'
          ? inv.outstandingAmount
          : Math.max(0, (Number(inv.grandTotal) || 0) - paid);
      return outstanding > 0;
    });

    const invoicePendingTotal = invoicePending.reduce((sum, inv) => {
      const paid = (inv.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const outstanding =
        typeof inv.outstandingAmount === 'number'
          ? inv.outstandingAmount
          : Math.max(0, (Number(inv.grandTotal) || 0) - paid);
      return sum + outstanding;
    }, 0);

    const pendingTransactions = [...proformaPending, ...invoicePending]
      .map((inv) => {
        const d = parseDateSafe(inv.invoiceDate || inv.createdAt);
        const isProforma = inv.status === 'Proforma Invoice';
        const paid = (inv.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
        const amount = isProforma
          ? Number(inv.grandTotal) || 0
          : typeof inv.outstandingAmount === 'number'
            ? inv.outstandingAmount
            : Math.max(0, (Number(inv.grandTotal) || 0) - paid);
        return {
          id: inv.id,
          refNo: inv.invoiceNumber,
          type: isProforma ? ('Proforma' as const) : ('Invoice' as const),
          client: inv.clientName || 'Client',
          amount,
          ageDays: calcAgeDays(d),
          sortTime: d?.getTime() || 0,
        };
      })
      .sort((a, b) => b.sortTime - a.sortTime);

    return {
      proformaCount: proformaPending.length,
      proformaTotal: proformaPendingTotal,
      invoiceCount: invoicePending.length,
      invoiceTotal: invoicePendingTotal,
      totalReceivables: proformaPendingTotal + invoicePendingTotal,
      pendingTransactions,
      activeInvoices,
    };
  }, [invoices, fy]);

  // ── Purchase metrics (PO Pending + Vendor Bills Pending) ────────────────
  const purchaseMetrics = useMemo(() => {
    const activePOs = purchaseOrders.filter((po) => {
      const status = String(po.status || '').trim().toLowerCase();
      if (['draft', 'cancelled', 'delivered', 'closed'].includes(status)) return false;
      const d = parseDateSafe(po.createdOn);
      return isInRange(d, fy.start, fy.end);
    });
    const poPendingTotal = activePOs.reduce((sum, po) => sum + (Number(po.grandTotal) || 0), 0);

    const activeBills = vendorBills.filter((b) => {
      const status = String(b.status || '').trim().toLowerCase();
      if (status === 'cancelled') return false;
      const d = parseDateSafe(b.bill_date || b.created_at);
      return isInRange(d, fy.start, fy.end);
    });

    const pendingBills = activeBills.filter((b) => {
      const status = String(b.status || '').trim().toLowerCase();
      if (status === 'paid' || status === 'draft') return false;
      const outstanding =
        b.outstanding_balance !== undefined && b.outstanding_balance !== null
          ? Number(b.outstanding_balance)
          : Math.max(0, (Number(b.grand_total) || 0) - (Number(b.amount_paid) || 0));
      return outstanding > 0;
    });

    const billPendingTotal = pendingBills.reduce((sum, b) => {
      const outstanding =
        b.outstanding_balance !== undefined && b.outstanding_balance !== null
          ? Number(b.outstanding_balance)
          : Math.max(0, (Number(b.grand_total) || 0) - (Number(b.amount_paid) || 0));
      return sum + outstanding;
    }, 0);

    const pendingBillRows = pendingBills
      .map((b) => {
        const d = parseDateSafe(b.bill_date || b.created_at);
        const amount =
          b.outstanding_balance !== undefined && b.outstanding_balance !== null
            ? Number(b.outstanding_balance)
            : Math.max(0, (Number(b.grand_total) || 0) - (Number(b.amount_paid) || 0));
        return {
          id: b.id,
          billNo: b.bill_number,
          vendor: b.vendor_name || 'Vendor',
          amount,
          ageDays: calcAgeDays(d),
          sortTime: d?.getTime() || 0,
        };
      })
      .sort((a, b) => b.sortTime - a.sortTime);

    return {
      poCount: activePOs.length,
      poTotal: poPendingTotal,
      billCount: pendingBills.length,
      billTotal: billPendingTotal,
      totalPayables: poPendingTotal + billPendingTotal,
      pendingBillRows,
      activeBills,
    };
  }, [purchaseOrders, vendorBills, fy]);

  // ── Monthly Trend Series (Apr – Mar) ────────────────────────────────────
  const trendData = useMemo(() => {
    const buckets = MONTH_NAMES.map((label, idx) => {
      const year = idx < 9 ? fy.startYear : fy.startYear + 1;
      const monthIndex = (idx + 3) % 12; // 3=Apr .. 11=Dec, 0=Jan .. 2=Mar
      return {
        label: `${label}\n${year}`,
        shortLabel: `${label} ${year}`,
        year,
        monthIndex,
        proforma: 0,
        invoices: 0,
        bills: 0,
      };
    });

    for (const inv of salesMetrics.activeInvoices) {
      const d = parseDateSafe(inv.invoiceDate || inv.createdAt);
      if (!d) continue;
      const b = buckets.find((m) => m.year === d.getFullYear() && m.monthIndex === d.getMonth());
      if (!b) continue;
      if (inv.status === 'Proforma Invoice') {
        b.proforma += Number(inv.grandTotal) || 0;
      } else if (inv.status !== 'Draft') {
        b.invoices += Number(inv.grandTotal) || 0;
      }
    }

    for (const bill of purchaseMetrics.activeBills) {
      const d = parseDateSafe(bill.bill_date || bill.created_at);
      if (!d) continue;
      const b = buckets.find((m) => m.year === d.getFullYear() && m.monthIndex === d.getMonth());
      if (!b) continue;
      b.bills += Number(bill.grand_total) || 0;
    }

    return buckets;
  }, [salesMetrics.activeInvoices, purchaseMetrics.activeBills, fy.startYear]);

  return (
    <div className="min-h-screen bg-[#f5f7fb] p-5 md:p-6">
      <div className="mx-auto max-w-[1440px] space-y-5">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Transactions – Sales &amp; Purchase
            </h1>
            <p className="mt-0.5 text-sm text-slate-500">
              Financial status of Proforma, Invoices and Vendor Bills
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void loadAll(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 shadow-sm hover:bg-slate-50 disabled:opacity-60"
              title="Refresh live data"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 shadow-sm">
              <Calendar className="h-4 w-4 text-slate-500" />
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value as FiscalPeriod)}
                className="bg-transparent text-sm font-medium text-slate-700 outline-none cursor-pointer"
              >
                <option value="this_fy">This Fiscal Year</option>
                <option value="last_fy">Last Fiscal Year</option>
                <option value="all">All Time</option>
              </select>
            </div>
          </div>
        </div>

        {/* Summary Cards Row */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {/* Sales (Outward – Clients) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <div className="flex items-center gap-2.5 bg-gradient-to-r from-violet-100/80 via-indigo-50/70 to-white px-5 py-3.5 border-b border-slate-100">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-600/10 text-violet-700">
                <BarChart3 className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900">
                Sales <span className="font-normal text-slate-500">(Outward – Clients)</span>
              </h2>
            </div>
            <div className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-3">
              <div className="rounded-xl border border-violet-100 bg-gradient-to-b from-violet-50/80 to-violet-50/30 p-4 text-center">
                <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
                  <FileText className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-slate-600">Proforma Pending</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
                  {formatCurrency(salesMetrics.proformaTotal)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  ({salesMetrics.proformaCount})
                </p>
              </div>
              <div className="rounded-xl border border-emerald-100 bg-gradient-to-b from-emerald-50/80 to-emerald-50/30 p-4 text-center">
                <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                  <FileSpreadsheet className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-slate-600">Invoice Pending</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
                  {formatCurrency(salesMetrics.invoiceTotal)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  ({salesMetrics.invoiceCount})
                </p>
              </div>
              <div className="rounded-xl border border-sky-100 bg-gradient-to-b from-sky-50/90 to-blue-50/40 p-4 text-center">
                <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-sky-100 text-sky-700">
                  <Coins className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-slate-600">Total Receivables</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
                  {formatCurrency(salesMetrics.totalReceivables)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  ({salesMetrics.proformaCount + salesMetrics.invoiceCount})
                </p>
              </div>
            </div>
          </div>

          {/* Purchase (Inward – Vendors) */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <div className="flex items-center gap-2.5 bg-gradient-to-r from-indigo-100/70 via-sky-50/70 to-white px-5 py-3.5 border-b border-slate-100">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600/10 text-indigo-700">
                <ShoppingCart className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900">
                Purchase <span className="font-normal text-slate-500">(Inward – Vendors)</span>
              </h2>
            </div>
            <div className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-3">
              <div className="rounded-xl border border-amber-100 bg-gradient-to-b from-amber-50/80 to-orange-50/30 p-4 text-center">
                <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
                  <Clock className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-slate-600">PO Pending</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
                  {formatCurrency(purchaseMetrics.poTotal)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  ({purchaseMetrics.poCount})
                </p>
              </div>
              <div className="rounded-xl border border-violet-100 bg-gradient-to-b from-violet-50/80 to-purple-50/30 p-4 text-center">
                <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
                  <Receipt className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-slate-600">Bill Pending</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
                  {formatCurrency(purchaseMetrics.billTotal)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  ({purchaseMetrics.billCount})
                </p>
              </div>
              <div className="rounded-xl border border-sky-100 bg-gradient-to-b from-sky-50/90 to-blue-50/40 p-4 text-center">
                <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-sky-100 text-sky-700">
                  <Coins className="h-4 w-4" />
                </div>
                <p className="text-xs font-medium text-slate-600">Total Payables</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900">
                  {formatCurrency(purchaseMetrics.totalPayables)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  ({purchaseMetrics.poCount + purchaseMetrics.billCount})
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Trend Charts Row */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {/* Sales Value Trend */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Sales Value Trend <span className="font-normal text-slate-500">(Proforma &amp; Invoices)</span>
              </h3>
              <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-violet-600" />
                  Proforma
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  Invoices
                </span>
              </div>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="salesProformaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#7c3aed" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#7c3aed" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="salesInvoiceGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.24} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="shortLabel"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatAxisRupees}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <Tooltip
                    formatter={(value: number, name: string) => [
                      formatCurrency(Number(value) || 0),
                      name === 'proforma' ? 'Proforma' : 'Invoices',
                    ]}
                    contentStyle={{
                      borderRadius: '12px',
                      borderColor: '#e2e8f0',
                      boxShadow: '0 8px 24px rgba(15, 23, 42, 0.08)',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="invoices"
                    stroke="#10b981"
                    strokeWidth={2.2}
                    fill="url(#salesInvoiceGrad)"
                    dot={{ r: 3, fill: '#10b981', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                  <Area
                    type="monotone"
                    dataKey="proforma"
                    stroke="#7c3aed"
                    strokeWidth={2.2}
                    fill="url(#salesProformaGrad)"
                    dot={{ r: 3, fill: '#7c3aed', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Purchase Value Trend */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Purchase Value Trend <span className="font-normal text-slate-500">(Vendor Bills)</span>
              </h3>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
                Vendor Bills
              </span>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="purchaseBillGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2563eb" stopOpacity={0.24} />
                      <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="shortLabel"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={{ stroke: '#cbd5e1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatAxisRupees}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <Tooltip
                    formatter={(value: number) => [formatCurrency(Number(value) || 0), 'Vendor Bills']}
                    contentStyle={{
                      borderRadius: '12px',
                      borderColor: '#e2e8f0',
                      boxShadow: '0 8px 24px rgba(15, 23, 42, 0.08)',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="bills"
                    stroke="#2563eb"
                    strokeWidth={2.2}
                    fill="url(#purchaseBillGrad)"
                    dot={{ r: 3, fill: '#2563eb', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Bottom Pending Tables Row */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {/* Sales – Pending Transactions */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 bg-gradient-to-r from-emerald-50/70 via-slate-50/60 to-white px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600/10 text-emerald-700">
                  <FileSpreadsheet className="h-4 w-4" />
                </div>
                <h3 className="text-sm font-semibold text-slate-900">Sales – Pending Transactions</h3>
              </div>
              <span className="text-xs font-medium text-slate-500">
                {salesMetrics.pendingTransactions.length} pending
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60 text-left text-xs font-semibold text-slate-500">
                    <th className="px-4 py-2.5">Ref. No.</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5">Client</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5 text-right">Age (Days)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {salesMetrics.pendingTransactions.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-400">
                        No pending sales transactions in this period.
                      </td>
                    </tr>
                  ) : (
                    salesMetrics.pendingTransactions.slice(0, 10).map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                          {row.refNo}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                              row.type === 'Proforma'
                                ? 'bg-violet-100 text-violet-700'
                                : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {row.type}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{row.client}</td>
                        <td className="px-4 py-2.5 text-right font-semibold text-slate-900 whitespace-nowrap">
                          {formatCurrency(row.amount)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-slate-600">
                          {row.ageDays}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Purchase – Pending Bills */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 bg-gradient-to-r from-violet-50/70 via-slate-50/60 to-white px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-600/10 text-violet-700">
                  <Receipt className="h-4 w-4" />
                </div>
                <h3 className="text-sm font-semibold text-slate-900">Purchase – Pending Bills</h3>
              </div>
              <span className="text-xs font-medium text-slate-500">
                {purchaseMetrics.pendingBillRows.length} pending
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60 text-left text-xs font-semibold text-slate-500">
                    <th className="px-4 py-2.5">Bill No.</th>
                    <th className="px-4 py-2.5">Vendor</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5 text-right">Age (Days)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {purchaseMetrics.pendingBillRows.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-xs text-slate-400">
                        No pending vendor bills in this period.
                      </td>
                    </tr>
                  ) : (
                    purchaseMetrics.pendingBillRows.slice(0, 10).map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                          {row.billNo}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{row.vendor}</td>
                        <td className="px-4 py-2.5 text-right font-semibold text-slate-900 whitespace-nowrap">
                          {formatCurrency(row.amount)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-slate-600">
                          {row.ageDays}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
