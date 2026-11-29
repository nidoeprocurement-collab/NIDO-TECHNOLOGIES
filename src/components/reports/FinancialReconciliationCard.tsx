import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, Scale } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/contexts/PermissionsContext';
import {
  hasAuthenticatedSupabaseSession,
  loadFinancialReconciliationSummaryFromSupabase,
  type FinancialReconciliationSummary,
} from '@/lib/financeApi';

function money(n: number): string {
  return `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
}

export function FinancialReconciliationCard() {
  const { isNidoAdmin, isClientPortalUser, authContext } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();
  const isInternal = isNidoAdmin && !isClientPortalUser;
  const isSystemOwner = isSuperAdmin || Boolean(authContext?.role?.is_system_owner);
  const canView = Boolean(
    isInternal &&
    (isSystemOwner || hasPermission('finance', 'view') || hasPermission('reports', 'view')),
  );

  const [expanded, setExpanded] = useState(true);
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<FinancialReconciliationSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = async () => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const hasSession = await hasAuthenticatedSupabaseSession();
      if (!hasSession) {
        setSummary(null);
        setError('Sign in with an active internal Supabase session to load live reconciliation metrics.');
        return;
      }
      setSummary(await loadFinancialReconciliationSummaryFromSupabase());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load reconciliation summary.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (canView && expanded && !summary && !loading && !error) {
      void loadSummary();
    }
  }, [canView, expanded]);

  if (!canView) return null;

  const hasQualifyingTransactions = Boolean(
    summary &&
      (summary.total_po_value > 0 ||
        summary.goods_received_value > 0 ||
        summary.vendor_bill_gross_value > 0 ||
        summary.vendor_payments_made > 0 ||
        summary.client_invoice_value > 0 ||
        summary.client_payments_received > 0 ||
        summary.partially_received_orders > 0 ||
        summary.unbilled_accepted_grns > 0 ||
        summary.bills_awaiting_approval > 0 ||
        summary.payment_allocation_discrepancies > 0),
  );

  return (
    <Card className="border-slate-200 bg-white">
      <CardHeader className="py-3 px-4 flex flex-row items-center justify-between">
        <CardTitle className="text-sm font-semibold flex items-center gap-2 text-slate-800">
          <Scale className="w-4 h-4 text-blue-600" />
          Financial &amp; Procurement Reconciliation (Live Supabase)
        </CardTitle>
        <div className="flex items-center gap-2">
          {expanded && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              disabled={loading}
              onClick={() => void loadSummary()}
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? (
              <>
                <ChevronUp className="w-3.5 h-3.5 mr-1" /> Hide Summary
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5 mr-1" /> View Reconciliation
              </>
            )}
          </Button>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent className="pt-0 pb-4 px-4">
          {error ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2.5">
              <p className="text-xs text-rose-700">{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs border-rose-200 text-rose-700 hover:bg-rose-100"
                disabled={loading}
                onClick={() => void loadSummary()}
              >
                <RefreshCw className={`w-3 h-3 mr-1 ${loading ? 'animate-spin' : ''}`} />
                Retry
              </Button>
            </div>
          ) : loading && !summary ? (
            <p className="text-xs text-slate-500">Loading authoritative reconciliation metrics...</p>
          ) : summary ? (
            <div className="space-y-3">
              {!hasQualifyingTransactions && (
                <p className="text-xs text-slate-600 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  No qualifying Purchase Orders, GRNs, Vendor Bills, Client Invoices, or Payments
                  were found in Supabase yet. Metrics will update automatically as transactions are
                  recorded.
                </p>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
                <div className="rounded-lg border p-2.5 bg-slate-50/70">
                  <p className="text-slate-500">Total PO Value</p>
                  <p className="font-bold text-slate-900 mt-0.5">{money(summary.total_po_value)}</p>
                </div>
                <div className="rounded-lg border p-2.5 bg-slate-50/70">
                  <p className="text-slate-500">Goods Received</p>
                  <p className="font-bold text-slate-900 mt-0.5">
                    {money(summary.goods_received_value)}
                  </p>
                </div>
                <div className="rounded-lg border p-2.5 bg-slate-50/70">
                  <p className="text-slate-500">Vendor Bills (Gross / TDS)</p>
                  <p className="font-bold text-slate-900 mt-0.5">
                    {money(summary.vendor_bill_gross_value)}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    TDS: {money(summary.vendor_bill_tds_withholding)}
                  </p>
                </div>
                <div className="rounded-lg border p-2.5 bg-slate-50/70">
                  <p className="text-slate-500">Vendor Outstanding</p>
                  <p className="font-bold text-amber-700 mt-0.5">
                    {money(summary.vendor_outstanding_balance)}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Paid: {money(summary.vendor_payments_made)}
                  </p>
                </div>
                <div className="rounded-lg border p-2.5 bg-slate-50/70">
                  <p className="text-slate-500">Client Receivables</p>
                  <p className="font-bold text-blue-700 mt-0.5">
                    {money(summary.client_outstanding_balance)}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Invoiced: {money(summary.client_invoice_value)}
                  </p>
                </div>
                <div className="rounded-lg border p-2.5 bg-slate-50/70">
                  <p className="text-slate-500">Exceptions / Pending</p>
                  <p className="font-bold text-slate-900 mt-0.5">
                    {summary.unbilled_accepted_grns ?? 0} Unbilled GRN ·{' '}
                    {summary.bills_awaiting_approval ?? 0} Pending Bills
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Alloc Discrepancies: {summary.payment_allocation_discrepancies ?? 0}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
              <p className="text-xs text-slate-600">
                Reconciliation metrics are not available yet.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                disabled={loading}
                onClick={() => void loadSummary()}
              >
                <RefreshCw className={`w-3 h-3 mr-1 ${loading ? 'animate-spin' : ''}`} />
                Load Metrics
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
