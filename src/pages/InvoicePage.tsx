import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Archive, AlertTriangle, FileDown, MoreVertical, Plus, Edit, Eye, FileText, X, ArrowRight, Send, Receipt, ArrowDownLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useConfig } from '@/contexts/ConfigContext';
import { useMyOrders } from '@/contexts/MyOrdersContext';
import { useI18n } from '@/i18n/I18nProvider';
import { formatCurrency } from '@/lib/formatters';
import {
  archiveInvoiceInSupabase,
  convertProformaToInvoiceInSupabase,
  getArchivedInvoices,
  getInvoiceReminderAvailability,
  getInvoices,
  getProformaReturnBlockedReason,
  hydrateInvoicesFromSupabase,
  isProformaInvoiceEligible,
  saveInvoiceToSupabase,
  type InvoiceStatus,
  type StoredInvoice,
} from '@/lib/invoiceStore';
import { getActiveReceipts, hydratePaymentReceiptsFromSupabase, type PaymentReceipt } from '@/lib/paymentReceiptStore';
import { supabase } from '@/lib/supabase';
import { downloadInvoicePdf } from '@/lib/invoicePdf';
import {
  hasAuthenticatedSupabaseSession,
  loadClientInvoiceByIdFromSupabase,
  loadClientInvoicesPageFromSupabase,
  loadInvoicePaymentSummaryFromSupabase,
  type InvoicePaymentSummary,
} from '@/lib/financeApi';
import { ServerPaginationBar } from '@/components/shared/ServerPaginationBar';
import { sendInvoiceEmail } from '@/lib/invoiceEmailService';
import { notifyBusinessEvent } from '@/lib/businessNotifications';

async function ensureFullInvoice(inv: StoredInvoice): Promise<StoredInvoice> {
  if (inv.items && inv.items.length > 0 && inv.billingAddress !== undefined) return inv;
  try {
    const detailed = await loadClientInvoiceByIdFromSupabase(inv.id || inv.invoiceNumber);
    return detailed ?? inv;
  } catch {
    return inv;
  }
}
import { toast } from 'sonner';

const statusStyles: Record<InvoiceStatus, string> = {
  Draft: 'bg-gray-100 text-gray-600',
  'Proforma Invoice': 'bg-purple-100 text-purple-700',
  Sent: 'bg-blue-100 text-blue-700',
  Pending: 'bg-yellow-100 text-yellow-700',
  Paid: 'bg-green-100 text-green-700',
  Overdue: 'bg-red-100 text-red-700',
  Cancelled: 'bg-gray-100 text-gray-500',
};

function fmt(value: number) {
  return formatCurrency(value);
}

function displayNumber(invoiceNumber: string, prefix: string) {
  return invoiceNumber.replace(/^INV-/, prefix);
}

function invoiceStatusLabel(invoice: StoredInvoice) {
  if (invoice.status === 'Proforma Invoice' && invoice.sentAt) return 'Sent Proforma Invoice';
  if (invoice.status === 'Sent') return 'Sent Invoice';
  return invoice.status;
}

function fmtDate(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

interface RowMenuState { top: number; right: number; invoice: StoredInvoice }
type InvoiceDocumentTab = 'invoice' | 'proforma';

/* ─────────────────────────────────────────────────────────────────
   Archive Confirmation Dialog
───────────────────────────────────────────────────────────────── */
function ArchiveConfirmDialog({
  invoice,
  prefix,
  onConfirm,
  onCancel,
}: {
  invoice: StoredInvoice;
  prefix: string;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { textareaRef.current?.focus(); }, []);

  const canSubmit = reason.trim().length > 0;

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
      onClick={onCancel}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 pt-6 pb-4">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-amber-50 rounded-xl mt-0.5 shrink-0">
              <AlertTriangle size={20} className="text-amber-600" />
            </div>
            <div>
              <h2 className="text-base font-bold text-gray-900">Archive Invoice</h2>
              <p className="text-sm text-gray-500 mt-0.5">
                <span className="font-semibold text-gray-700">{displayNumber(invoice.invoiceNumber, prefix)}</span>
                {' '}— {invoice.clientName}
              </p>
            </div>
          </div>
          <button onClick={onCancel} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors -mr-1 -mt-1">
            <X size={18} className="text-gray-400" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 pb-2 space-y-4">
          <p className="text-sm text-gray-600">
            Archived invoices are <strong>read-only</strong> and will no longer appear in the active list.
            This action cannot be undone.
          </p>

          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1.5">
              Reason for archiving <span className="text-red-500">*</span>
            </label>
            <textarea
              ref={textareaRef}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Invoice cancelled by client, duplicate entry, project ended…"
              rows={3}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 resize-none focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent"
            />
            {!canSubmit && reason.length > 0 && (
              <p className="text-xs text-red-500 mt-1">Please enter a reason before archiving.</p>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-4 border-t border-gray-100">
          <button
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => canSubmit && onConfirm(reason)}
            disabled={!canSubmit}
            className={`px-4 py-2 text-sm font-semibold rounded-lg transition-colors flex items-center gap-2 ${canSubmit
              ? 'bg-amber-600 text-white hover:bg-amber-700'
              : 'bg-amber-100 text-amber-400 cursor-not-allowed'
              }`}
          >
            <Archive size={15} /> Archive Invoice
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────
   Archived Invoices Modal  (view-only)
───────────────────────────────────────────────────────────────── */
function ArchivedModal({
  prefix,
  onClose,
}: {
  prefix: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [archived, setArchived] = useState<StoredInvoice[]>([]);

  useEffect(() => {
    const refresh = () => setArchived(getArchivedInvoices());
    refresh();
    window.addEventListener('nidoInvoicesUpdated', refresh);
    return () => window.removeEventListener('nidoInvoicesUpdated', refresh);
  }, []);

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-amber-50 rounded-lg">
              <Archive size={20} className="text-amber-600" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-900">Archived Invoices</h2>
              <p className="text-xs text-gray-500">
                {archived.length} invoice{archived.length !== 1 ? 's' : ''} archived · read-only
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-lg transition-colors">
            <X size={20} className="text-gray-500" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto">
          {archived.length === 0 ? (
            <div className="py-20 text-center">
              <Archive size={40} className="text-gray-300 mx-auto mb-3" />
              <p className="text-gray-400 font-medium">No archived invoices</p>
              <p className="text-sm text-gray-400 mt-1">Invoices you archive will appear here</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200">
                    {['DATE', 'INVOICE #', 'CUSTOMER', 'STATUS', 'TOTAL', 'ARCHIVED ON', 'REASON', 'ACTIONS'].map((h) => (
                      <th
                        key={h}
                        className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider whitespace-nowrap"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {archived.map((inv) => (
                    <tr key={inv.id} className="border-b border-gray-100 hover:bg-amber-50/30">
                      <td className="px-4 py-3 text-sm text-gray-500 whitespace-nowrap">{inv.invoiceDate}</td>
                      <td className="px-4 py-3 text-sm">
                        <span className="font-semibold text-gray-700">
                          {displayNumber(inv.invoiceNumber, prefix)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-700 max-w-[160px] truncate">{inv.clientName}</td>
                      <td className="px-4 py-3 text-sm">
                        <span className={`px-2 py-1 rounded-full text-xs font-semibold ${statusStyles[inv.status]}`}>
                          {inv.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-gray-800 whitespace-nowrap">{fmt(inv.grandTotal)}</td>
                      <td className="px-4 py-3 text-sm text-gray-500 whitespace-nowrap">{fmtDate(inv.archivedAt)}</td>
                      <td className="px-4 py-3 text-sm text-gray-600 max-w-[200px]">
                        <span
                          className="block truncate"
                          title={inv.archiveReason || '—'}
                        >
                          {inv.archiveReason || <span className="text-gray-300 italic">—</span>}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          <button
                            title="Download PDF"
                            onClick={() => void ensureFullInvoice(inv).then((full) => downloadInvoicePdf(full))}
                            className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded transition-colors"
                          >
                            <FileText size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-gray-100 bg-amber-50/40 rounded-b-2xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-amber-700">
            <Archive size={13} />
            Archived invoices are permanently read-only and cannot be restored, edited, or deleted.
          </div>
          <button
            onClick={onClose}
            className="shrink-0 px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────
   Main Page
───────────────────────────────────────────────────────────────── */
export default function InvoicePage() {
  useI18n();
  const navigate = useNavigate();
  const { user, isClientPortalUser } = useAuth();
  const { orders } = useMyOrders();
  const { config } = useConfig();
  const prefix = config.prefixes.find((item) => item.key === 'invoice')?.value || 'INV-';
  const [invoices, setInvoices] = useState<StoredInvoice[]>([]);
  const [receipts, setReceipts] = useState<PaymentReceipt[]>([]);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
  const [documentTab, setDocumentTab] = useState<InvoiceDocumentTab>('invoice');
  const [showArchived, setShowArchived] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<StoredInvoice | null>(null);
  const [convertTarget, setConvertTarget] = useState<StoredInvoice | null>(null);
  const [isConverting, setIsConverting] = useState(false);
  const [sendingInvoiceId, setSendingInvoiceId] = useState<string | null>(null);
  const [isLoadingInvoices, setIsLoadingInvoices] = useState(false);
  const [loadInvoicesError, setLoadInvoicesError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalCount, setTotalCount] = useState(0);
  const [serverPaymentSummary, setServerPaymentSummary] = useState<InvoicePaymentSummary | null>(null);
  const [convertedProformaIds, setConvertedProformaIds] = useState<Set<string>>(() => new Set());
  const rowMenuRef = useRef<HTMLDivElement>(null);

  const refresh = () => {
    setReceipts(getActiveReceipts());
  };

  const reloadInvoices = async (force = false) => {
    setIsLoadingInvoices(true);
    setLoadInvoicesError(null);
    try {
      const authed = await hasAuthenticatedSupabaseSession();
      if (!authed) {
        const local = getInvoices();
        setInvoices(local);
        setTotalCount(local.length);
        setReceipts(getActiveReceipts());
        setConvertedProformaIds(
          new Set(
            local
              .filter((inv) => !inv.archived && inv.sourceProformaId)
              .map((inv) => String(inv.sourceProformaId)),
          ),
        );
        return;
      }
      const clientFilter = isClientPortalUser ? user?.clientId ?? null : null;
      const [res, summaryRes, hydratedReceipts] = await Promise.all([
        loadClientInvoicesPageFromSupabase({
          page,
          pageSize,
          search,
          status: statusFilter,
          documentTab,
          archived: false,
          clientId: clientFilter,
          force,
        }),
        loadInvoicePaymentSummaryFromSupabase({
          clientId: clientFilter,
          documentTab,
          force,
        }).catch(() => null),
        hydratePaymentReceiptsFromSupabase().catch(() => getActiveReceipts()),
      ]);
      setInvoices(res.rows);
      setTotalCount(res.totalCount);
      if (summaryRes) setServerPaymentSummary(summaryRes);
      setReceipts(hydratedReceipts);

      const localConverted = getInvoices()
        .filter((inv) => !inv.archived && inv.sourceProformaId)
        .map((inv) => String(inv.sourceProformaId));
      const nextConverted = new Set<string>(localConverted);
      if (documentTab === 'proforma' && res.rows.length > 0 && typeof (supabase as { from?: unknown })?.from === 'function') {
        const proformaIds = res.rows.map((r) => r.id).filter(Boolean);
        if (proformaIds.length > 0) {
          const { data: linkedInvoices } = await supabase
            .from('client_invoices')
            .select('source_proforma_id')
            .in('source_proforma_id', proformaIds)
            .eq('archived', false);
          if (Array.isArray(linkedInvoices)) {
            linkedInvoices.forEach((row: { source_proforma_id?: string | null }) => {
              if (row.source_proforma_id) nextConverted.add(String(row.source_proforma_id));
            });
          }
        }
      }
      setConvertedProformaIds(nextConverted);
    } catch (err) {
      setLoadInvoicesError(err instanceof Error ? err.message : 'Unable to load invoices from database.');
    } finally {
      setIsLoadingInvoices(false);
    }
  };

  useEffect(() => {
    void reloadInvoices(false);
  }, [page, pageSize, search, statusFilter, documentTab, isClientPortalUser, user?.clientId]);

  useEffect(() => {
    const onUpdated = () => {
      refresh();
      void reloadInvoices(true);
    };
    window.addEventListener('nidoInvoicesUpdated', onUpdated);
    window.addEventListener('nidoPaymentReceiptsUpdated', onUpdated);
    return () => {
      window.removeEventListener('nidoInvoicesUpdated', onUpdated);
      window.removeEventListener('nidoPaymentReceiptsUpdated', onUpdated);
    };
  }, [page, pageSize, search, statusFilter, documentTab, isClientPortalUser, user?.clientId]);

  useEffect(() => {
    if (!rowMenu) return;
    const close = (e: MouseEvent) => {
      // Don't close if the click is inside the menu panel itself
      if (rowMenuRef.current?.contains(e.target as Node)) return;
      setRowMenu(null);
    };
    window.addEventListener('mousedown', close, true);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('scroll', close, true);
    };
  }, [rowMenu]);

  // Keep the fixed menu inside the viewport. This matters for the last row,
  // where opening downward would make the menu appear clipped or add page
  // scrolling in the preview frame.
  useLayoutEffect(() => {
    if (!rowMenu || !rowMenuRef.current) return;
    const menuRect = rowMenuRef.current.getBoundingClientRect();
    const padding = 8;
    let top = rowMenu.top;

    if (menuRect.bottom > window.innerHeight - padding) {
      top -= menuRect.bottom - (window.innerHeight - padding);
    }
    if (top < padding) top = padding;

    if (top !== rowMenu.top) {
      setRowMenu((current) => current ? { ...current, top } : null);
    }
  }, [rowMenu]);

  const clientInvoices = useMemo(() => {
    if (!isClientPortalUser || !user?.clientName) return invoices;
    return invoices.filter(invoice =>
      invoice.clientName === user.clientName ||
      (invoice as StoredInvoice & { clientId?: string }).clientId === user.clientId
    );
  }, [invoices, isClientPortalUser, user?.clientId, user?.clientName]);

  const tabInvoices = useMemo(() => clientInvoices.filter((invoice) =>
    documentTab === 'proforma'
      ? invoice.status === 'Proforma Invoice' && (invoice.lineItems.length === 0 || isProformaInvoiceEligible(invoice))
      : invoice.status !== 'Proforma Invoice',
  ), [clientInvoices, documentTab]);

  const filteredInvoices = useMemo(() => tabInvoices.filter((invoice) => {
    const query = search.toLowerCase();
    const matchesSearch =
      displayNumber(invoice.invoiceNumber, prefix).toLowerCase().includes(query) ||
      invoice.clientName.toLowerCase().includes(query);
    return matchesSearch && (statusFilter === 'all' || invoice.status === statusFilter);
  }), [tabInvoices, prefix, search, statusFilter]);

  const switchDocumentTab = (tab: InvoiceDocumentTab) => {
    setDocumentTab(tab);
    setStatusFilter('all');
    setPage(1);
  };

  const getInvoiceAmounts = (invoice: StoredInvoice) => {
    const directPaid = (invoice.payments || []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const receiptPaid = receipts
      .filter((r) => r.invoiceNumber === invoice.invoiceNumber)
      .reduce((sum, r) => sum + (Number(r.amountReceived) || 0), 0);
    const totalAmount = Number(invoice.grandTotal ?? 0);
    const amountReceived = Number((directPaid + receiptPaid).toFixed(2));
    const balanceAmount = Math.max(0, Number((totalAmount - amountReceived).toFixed(2)));
    return { totalAmount, amountReceived, balanceAmount };
  };

  const paymentSummary = useMemo(() => {
    if (serverPaymentSummary) return serverPaymentSummary;
    const now = new Date();
    const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayMs = 24 * 60 * 60 * 1000;

    let totalOutstanding = 0;
    let dueToday = 0;
    let dueWithin30Days = 0;
    let overdueInvoice = 0;

    for (const invoice of tabInvoices) {
      if (invoice.status === 'Paid' || invoice.status === 'Cancelled') continue;
      const { balanceAmount } = getInvoiceAmounts(invoice);
      if (balanceAmount <= 0) continue;

      totalOutstanding += balanceAmount;

      const parsedDue = invoice.dueDate ? new Date(`${invoice.dueDate}T00:00:00`) : null;
      const dueMs = parsedDue && !Number.isNaN(parsedDue.getTime()) ? parsedDue.getTime() : NaN;
      const dayDiff = Number.isNaN(dueMs) ? null : Math.round((dueMs - todayMs) / dayMs);

      if (dayDiff !== null) {
        if (dayDiff === 0) dueToday += balanceAmount;
        if (dayDiff >= 0 && dayDiff <= 30) dueWithin30Days += balanceAmount;
        if (dayDiff < 0 || invoice.status === 'Overdue') overdueInvoice += balanceAmount;
      } else if (invoice.status === 'Overdue') {
        overdueInvoice += balanceAmount;
      }
    }

    return {
      totalOutstanding,
      dueToday,
      dueWithin30Days,
      overdueInvoice,
    };
  }, [tabInvoices, receipts]);

  const exportCsv = () => {
    const rows = [
      ['Date', 'Invoice #', 'Customer', 'Status', 'Due Date', 'Total Amount', 'Amount Received', 'Balance Amount'],
      ...filteredInvoices.map((invoice) => {
        const { totalAmount, amountReceived, balanceAmount } = getInvoiceAmounts(invoice);
        return [
          invoice.invoiceDate,
          displayNumber(invoice.invoiceNumber, prefix),
          invoice.clientName,
          invoice.status,
          invoice.dueDate,
          totalAmount.toFixed(2),
          amountReceived.toFixed(2),
          balanceAmount.toFixed(2),
        ];
      }),
    ];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    link.download = 'invoices.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const confirmArchive = async (reason: string) => {
    if (!archiveTarget) return;
    try {
      await archiveInvoiceInSupabase(archiveTarget.id, reason);
      setArchiveTarget(null);
      setRowMenu(null);
      toast.success(`Invoice ${archiveTarget.invoiceNumber} archived.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to archive invoice.');
    }
  };

  const openRowMenu = (e: React.MouseEvent<HTMLButtonElement>, invoice: StoredInvoice) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const menuHeight = invoice.status === 'Proforma Invoice'
      ? 292
      : invoice.status === 'Sent'
        ? 292
        : 212;
    const preferredTop = rect.bottom + 4;
    const top = preferredTop + menuHeight > window.innerHeight - 8
      ? Math.max(8, rect.top - menuHeight - 4)
      : preferredTop;
    setRowMenu({ top, right: Math.max(8, window.innerWidth - rect.right), invoice });
  };

  const handleConvertProforma = async (proforma: StoredInvoice) => {
    const returnBlockedReason = getProformaReturnBlockedReason(proforma, orders);
    if (returnBlockedReason) {
      setRowMenu(null);
      setConvertTarget(null);
      toast.error(returnBlockedReason);
      return;
    }
    const hasActiveConversion =
      convertedProformaIds.has(proforma.id) ||
      invoices.some((invoice) => invoice.sourceProformaId === proforma.id) ||
      getInvoices().some((invoice) => !invoice.archived && invoice.sourceProformaId === proforma.id);
    if (hasActiveConversion) {
      setRowMenu(null);
      setConvertTarget(null);
      toast.info('This proforma invoice has already been converted.');
      return;
    }
    setIsConverting(true);
    try {
      const converted = await convertProformaToInvoiceInSupabase(proforma.id);
      setRowMenu(null);
      setConvertTarget(null);
      if (!converted) return;
      setConvertedProformaIds((prev) => new Set(prev).add(proforma.id));
      setDocumentTab('invoice');
      setStatusFilter('all');
      toast.success(`Proforma Invoice ${proforma.invoiceNumber} converted to Invoice ${converted.invoiceNumber}.`);
      void notifyBusinessEvent({
        category: 'invoice_notification',
        module: 'Invoices',
        title: 'Proforma Invoice Converted to Invoice',
        summary: `Proforma Invoice ${proforma.invoiceNumber} was converted to Invoice ${converted.invoiceNumber}.`,
        documentNumber: converted.invoiceNumber,
        clientId: converted.clientId ?? null,
        actionLink: `/sales/invoices/${converted.id}`,
        dedupeKey: `proforma-converted-${proforma.id}-${converted.id}`,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to convert proforma invoice.');
    } finally {
      setIsConverting(false);
    }
  };

  const sendDocumentEmail = async (invoice: StoredInvoice, kind: 'invoice' | 'reminder') => {
    if (sendingInvoiceId) return;
    if (kind === 'reminder') {
      const reminderAvailability = getInvoiceReminderAvailability(invoice);
      if (!reminderAvailability.canSend) {
        toast.error(reminderAvailability.reason);
        return;
      }
    }
    setSendingInvoiceId(`${invoice.id}:${kind}`);
    const fullInvoice = await ensureFullInvoice(invoice);
    const result = await sendInvoiceEmail(fullInvoice, kind);
    if (result.sentCount === 0) {
      toast.error(result.error || 'The email could not be sent.');
      setSendingInvoiceId(null);
      return;
    }

    const documentLabel = invoice.status === 'Proforma Invoice' ? 'Proforma invoice' : 'Invoice';
    const today = new Date().toISOString().split('T')[0];
    const updated: StoredInvoice = kind === 'invoice'
      ? {
        ...invoice,
        status: invoice.status === 'Proforma Invoice' ? 'Proforma Invoice' : 'Sent',
        sentAt: new Date().toISOString(),
        activity: [
          ...invoice.activity,
          {
            id: `${Date.now()}-activity`,
            date: today,
            title: `${documentLabel} sent`,
            description: `${documentLabel} emailed to ${result.recipients.join(', ')}.`,
          },
        ],
        updatedAt: new Date().toISOString(),
      }
      : {
        ...invoice,
        lastReminderAt: new Date().toISOString(),
        activity: [
          ...invoice.activity,
          {
            id: `${Date.now()}-activity`,
            date: today,
            title: `${documentLabel} reminder sent`,
            description: `Reminder emailed to ${result.recipients.join(', ')}.`,
          },
        ],
        updatedAt: new Date().toISOString(),
      };

    try {
      await saveInvoiceToSupabase(updated);
      const partial = result.sentCount < result.recipients.length;
      (partial ? toast.warning : toast.success)(
        kind === 'reminder'
          ? `Reminder mail sent to ${result.recipients.join(', ')}${partial ? ` (${result.sentCount}/${result.recipients.length} accepted)` : ''}.`
          : `${documentLabel} sent to ${result.recipients.join(', ')}${partial ? ` (${result.sentCount}/${result.recipients.length} accepted)` : ''}.`,
      );
      setRowMenu(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Email queued locally, but saving invoice status failed.');
    } finally {
      setSendingInvoiceId(null);
    }
  };

  const openPaymentReceiptForm = (invoice: StoredInvoice) => {
    const { balanceAmount } = getInvoiceAmounts(invoice);
    setRowMenu(null);
    navigate('/sales/payment-receipts/create', {
      state: {
        customerName: invoice.clientName,
        invoiceNumber: invoice.invoiceNumber,
        amount: balanceAmount,
        email: invoice.clientContacts?.[0] || invoice.clientContact || '',
      },
    });
  };

  return (
    <div className="space-y-6" onClick={() => { setHeaderMenuOpen(false); setRowMenu(null); }}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-gray-500 mb-1">
            {isClientPortalUser ? 'View and download your invoices' : 'Create and manage client invoices'}
          </p>
          <h1 className="text-2xl font-bold text-gray-900">Invoices</h1>
        </div>
        {!isClientPortalUser && (
          <div className="relative" onClick={(event) => event.stopPropagation()}>
            <button onClick={() => setHeaderMenuOpen((v) => !v)} className="p-2 hover:bg-gray-100 rounded-lg">
              <MoreVertical size={20} className="text-gray-600" />
            </button>
            {headerMenuOpen && (
              <div className="absolute right-0 mt-2 w-52 bg-white border border-gray-200 rounded-lg shadow-lg py-2 z-50">
                <button
                  onClick={() => { navigate('/sales/invoices/new'); setHeaderMenuOpen(false); }}
                  className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                >
                  <Plus size={16} /> New Invoice
                </button>
                <button
                  onClick={() => { exportCsv(); setHeaderMenuOpen(false); }}
                  className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                >
                  <FileDown size={16} /> Export CSV
                </button>
                <div className="my-1 border-t border-gray-100" />
                <button
                  onClick={() => { setShowArchived(true); setHeaderMenuOpen(false); }}
                  className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                >
                  <Archive size={16} className="text-amber-600" /> Archived Invoices
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="border-b border-gray-200">
        {loadInvoicesError && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
            <span>Unable to load invoices from database: {loadInvoicesError}</span>
            <button
              type="button"
              onClick={() => void reloadInvoices()}
              disabled={isLoadingInvoices}
              className="rounded border border-red-300 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
            >
              {isLoadingInvoices ? 'Retrying...' : 'Retry'}
            </button>
          </div>
        )}
        <div className="flex items-center gap-1" role="tablist" aria-label="Invoice document type">
          {([
            { id: 'invoice', label: 'Invoice' },
            { id: 'proforma', label: 'Proforma Invoice' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={documentTab === tab.id}
              onClick={() => switchDocumentTab(tab.id)}
              className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${documentTab === tab.id
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <input
          value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }}
          placeholder="Search invoices..."
          className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
        <select
          value={statusFilter}
          onChange={(event) => { setStatusFilter(event.target.value as 'all' | InvoiceStatus); setPage(1); }}
          className="px-3 py-2 border border-gray-300 rounded-lg text-sm"
        >
          <option value="all">All statuses</option>
          {documentTab === 'proforma' ? (
            <option value="Proforma Invoice">Proforma Invoice</option>
          ) : (
            <>
              <option value="Draft">Draft</option>
              <option value="Sent">Sent</option>
              <option value="Pending">Pending</option>
              <option value="Paid">Paid</option>
              <option value="Overdue">Overdue</option>
              <option value="Cancelled">Cancelled</option>
            </>
          )}
        </select>
      </div>

      <div className="bg-slate-50/80 border border-gray-200 rounded-lg px-5 py-4">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 mb-3">
          PAYMENT SUMMARY
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-center">
          <div className="flex items-center gap-3.5 pr-4 lg:border-r lg:border-gray-200">
            <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <ArrowDownLeft size={18} />
            </div>
            <div>
              <p className="text-xs font-medium text-gray-500">Total Outstanding Receivables</p>
              <p className="text-base font-bold text-gray-900 mt-0.5">{fmt(paymentSummary.totalOutstanding)}</p>
            </div>
          </div>

          <div className="lg:px-4 lg:border-r lg:border-gray-200">
            <p className="text-xs font-medium text-gray-500">Due Today</p>
            <p className="text-base font-semibold text-amber-600 mt-0.5">{fmt(paymentSummary.dueToday)}</p>
          </div>

          <div className="lg:px-4 lg:border-r lg:border-gray-200">
            <p className="text-xs font-medium text-gray-500">Due Within 30 Days</p>
            <p className="text-base font-semibold text-gray-900 mt-0.5">{fmt(paymentSummary.dueWithin30Days)}</p>
          </div>

          <div className="lg:pl-4">
            <p className="text-xs font-medium text-gray-500">Overdue Invoice</p>
            <p className="text-base font-semibold text-gray-900 mt-0.5">{fmt(paymentSummary.overdueInvoice)}</p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
        {filteredInvoices.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-gray-400 mb-4">
              No {documentTab === 'proforma' ? 'proforma invoices' : 'invoices'} found
            </p>
            <button
              onClick={() => navigate('/sales/invoices/new')}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg font-medium text-sm"
            >
              <Plus size={16} /> Create Invoice
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  {['DATE', 'INVOICE #', 'CUSTOMER', 'STATUS', 'DUE DATE', 'TOTAL AMOUNT', 'AMOUNT RECEIVED', 'BALANCE AMOUNT', 'ACTIONS'].map((heading) => (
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
                {filteredInvoices.map((invoice) => {
                  const { totalAmount, amountReceived, balanceAmount } = getInvoiceAmounts(invoice);
                  return (
                    <tr key={invoice.id} className="border-b border-gray-200 hover:bg-gray-50/50">
                      <td className="px-4 py-3 text-sm text-gray-600 whitespace-nowrap">{invoice.invoiceDate}</td>
                      <td className="px-4 py-3 text-sm">
                        <button
                          onClick={() => navigate(`${isClientPortalUser ? '/portal/invoices' : '/sales/invoices'}/${invoice.id}`)}
                          className="text-blue-600 hover:underline font-semibold"
                        >
                          {displayNumber(invoice.invoiceNumber, prefix)}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-900">{invoice.clientName}</td>
                      <td className="px-4 py-3 text-sm">
                        <span className={`px-2 py-1 rounded-full text-xs font-semibold ${statusStyles[invoice.status]}`}>
                          {invoiceStatusLabel(invoice)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-600 whitespace-nowrap">{invoice.dueDate}</td>
                      <td className="px-4 py-3 text-sm font-medium text-gray-900 whitespace-nowrap">{fmt(totalAmount)}</td>
                      <td className="px-4 py-3 text-sm font-medium text-emerald-700 whitespace-nowrap">{fmt(amountReceived)}</td>
                      <td className="px-4 py-3 text-sm font-semibold text-gray-900 whitespace-nowrap">{fmt(balanceAmount)}</td>
                      <td className="px-4 py-3 text-sm" onClick={(e) => e.stopPropagation()}>
                        <button onClick={(e) => openRowMenu(e, invoice)} className="p-1.5 hover:bg-gray-100 rounded">
                          <MoreVertical size={16} className="text-gray-600" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <ServerPaginationBar
          page={page}
          pageSize={pageSize}
          totalCount={totalCount}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
          loading={isLoadingInvoices}
          itemLabel={documentTab === 'proforma' ? 'proforma invoices' : 'invoices'}
        />
      </div>

      {/* Fixed-position row action menu */}
      {rowMenu && (() => {
        const reminderAvailability = getInvoiceReminderAvailability(rowMenu.invoice);
        const { balanceAmount } = getInvoiceAmounts(rowMenu.invoice);
        const isProformaConverted =
          convertedProformaIds.has(rowMenu.invoice.id) ||
          invoices.some((invoice) => invoice.sourceProformaId === rowMenu.invoice.id) ||
          getInvoices().some((invoice) => !invoice.archived && invoice.sourceProformaId === rowMenu.invoice.id);
        const proformaReturnBlockedReason = getProformaReturnBlockedReason(rowMenu.invoice, orders);
        const isConvertDisabled = isProformaConverted || Boolean(proformaReturnBlockedReason);
        const hasPaymentReceipt =
          receipts.some((r) => !r.archived && r.invoiceNumber === rowMenu.invoice.invoiceNumber) ||
          (rowMenu.invoice.payments?.length ?? 0) > 0 ||
          balanceAmount <= 0 ||
          rowMenu.invoice.status === 'Paid';
        return (
          <div
            ref={rowMenuRef}
            className="fixed w-56 bg-white border border-gray-200 rounded-lg shadow-xl py-2 z-[9999]"
            style={{ top: rowMenu.top, right: rowMenu.right }}
          >
            <button
              onClick={() => { navigate(`${isClientPortalUser ? '/portal/invoices' : '/sales/invoices'}/${rowMenu.invoice.id}`); setRowMenu(null); }}
              className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
            >
              <Eye size={15} /> View Details
            </button>
            {!isClientPortalUser && (
              <button
                onClick={() => { navigate(`/sales/invoices/${rowMenu.invoice.id}/edit`); setRowMenu(null); }}
                className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
              >
                <Edit size={15} /> Edit
              </button>
            )}
            <button
              onClick={() => { const target = rowMenu.invoice; setRowMenu(null); void ensureFullInvoice(target).then((full) => downloadInvoicePdf(full)); }}
              className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2"
            >
              <FileText size={15} /> Download PDF
            </button>
            {!isClientPortalUser && (
              <>
                <button
                  onClick={() => sendDocumentEmail(rowMenu.invoice, 'invoice')}
                  disabled={sendingInvoiceId === `${rowMenu.invoice.id}:invoice`}
                  className="w-full px-3 py-2 text-left text-sm text-blue-700 hover:bg-blue-50 flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send size={15} /> {sendingInvoiceId === `${rowMenu.invoice.id}:invoice`
                    ? 'Sending…'
                    : rowMenu.invoice.status === 'Proforma Invoice' ? 'Send Proforma Invoice' : 'Send Invoice'}
                </button>
                {rowMenu.invoice.status === 'Sent' && (
                  <>
                    <button
                      onClick={() => { if (!hasPaymentReceipt) openPaymentReceiptForm(rowMenu.invoice); }}
                      disabled={hasPaymentReceipt}
                      title={hasPaymentReceipt ? 'Payment receipt already generated for this invoice' : 'Generate payment receipt'}
                      className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 ${hasPaymentReceipt ? 'text-gray-400 cursor-not-allowed opacity-60' : 'text-emerald-700 hover:bg-emerald-50'}`}
                    >
                      <Receipt size={15} /> {hasPaymentReceipt ? 'Payment Receipt Generated' : 'Generate Payment Receipt'}
                    </button>
                    <button
                      onClick={() => sendDocumentEmail(rowMenu.invoice, 'reminder')}
                      disabled={sendingInvoiceId === `${rowMenu.invoice.id}:reminder` || !reminderAvailability.canSend}
                      title={reminderAvailability.canSend ? 'Send payment reminder email to client' : reminderAvailability.reason}
                      className="w-full px-3 py-2 text-left text-sm text-amber-700 hover:bg-amber-50 flex items-center justify-between gap-2 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="flex items-center gap-2">
                        <Send size={15} /> {sendingInvoiceId === `${rowMenu.invoice.id}:reminder` ? 'Sending…' : 'Send Reminder'}
                      </span>
                      {!reminderAvailability.canSend && reminderAvailability.remainingDays > 0 && (
                        <span className="text-[11px] font-medium text-amber-700/80">
                          in {reminderAvailability.remainingDays}d
                        </span>
                      )}
                    </button>
                  </>
                )}
                {rowMenu.invoice.status === 'Proforma Invoice' && (
                  <button
                    onClick={() => {
                      if (!isConvertDisabled) {
                        setConvertTarget(rowMenu.invoice);
                        setRowMenu(null);
                      }
                    }}
                    disabled={isConvertDisabled}
                    title={
                      isProformaConverted
                        ? 'Already converted to an invoice'
                        : proformaReturnBlockedReason || 'Convert this proforma invoice to a tax invoice'
                    }
                    className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 ${isConvertDisabled ? 'text-gray-400 cursor-not-allowed opacity-60' : 'text-blue-700 hover:bg-blue-50'}`}
                  >
                    <ArrowRight size={15} /> {isProformaConverted ? 'Converted to Invoice' : 'Convert to Invoice'}
                  </button>
                )}
                {rowMenu.invoice.status !== 'Proforma Invoice' && (
                  <>
                    <button
                      onClick={() => {
                        const target = rowMenu.invoice;
                        setRowMenu(null);
                        navigate('/sales/credit-notes/create', {
                          state: {
                            invoiceId: target.id,
                            invoiceNumber: target.invoiceNumber,
                            clientId: target.clientId,
                            clientName: target.clientName,
                          },
                        });
                      }}
                      className="w-full px-3 py-2 text-left text-sm text-indigo-700 hover:bg-indigo-50 flex items-center gap-2"
                    >
                      <ArrowDownLeft size={15} /> Raise Credit Note
                    </button>
                    <button
                      onClick={() => {
                        const target = rowMenu.invoice;
                        setRowMenu(null);
                        navigate('/sales/debit-notes/create', {
                          state: {
                            invoiceId: target.id,
                            invoiceNumber: target.invoiceNumber,
                            clientId: target.clientId,
                            clientName: target.clientName,
                          },
                        });
                      }}
                      className="w-full px-3 py-2 text-left text-sm text-purple-700 hover:bg-purple-50 flex items-center gap-2"
                    >
                      <FileText size={15} /> Raise Debit Note
                    </button>
                  </>
                )}
                <div className="my-1 border-t border-gray-100" />
                <button
                  onClick={() => { setArchiveTarget(rowMenu.invoice); setRowMenu(null); }}
                  className="w-full px-3 py-2 text-left text-sm text-amber-700 hover:bg-amber-50 flex items-center gap-2"
                >
                  <Archive size={15} /> Archive
                </button>
              </>
            )}
          </div>
        );
      })()}

      {/* Convert Proforma to Invoice confirmation dialog */}
      {convertTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl border border-gray-200 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-gray-900">Convert Proforma Invoice to Invoice</h3>
                <p className="text-sm text-gray-600 mt-1">
                  Are you sure you want to convert Proforma Invoice{' '}
                  <span className="font-semibold text-gray-900">{convertTarget.invoiceNumber}</span>
                  {convertTarget.clientName ? ` for ${convertTarget.clientName}` : ''} into a regular Invoice?
                </p>
              </div>
              <button
                type="button"
                onClick={() => { if (!isConverting) setConvertTarget(null); }}
                className="text-gray-400 hover:text-gray-600"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isConverting}
                onClick={() => setConvertTarget(null)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isConverting}
                onClick={() => void handleConvertProforma(convertTarget)}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
              >
                {isConverting ? 'Converting…' : 'Confirm & Convert'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive confirmation dialog */}
      {archiveTarget && (
        <ArchiveConfirmDialog
          invoice={archiveTarget}
          prefix={prefix}
          onConfirm={confirmArchive}
          onCancel={() => setArchiveTarget(null)}
        />
      )}

      {/* Archived Invoices Modal */}
      {showArchived && (
        <ArchivedModal
          prefix={prefix}
          onClose={() => setShowArchived(false)}
        />
      )}
    </div>
  );
}
