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

  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<FinancialReconciliationSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = async () => {
    if (!canView) return;
    if (!(await hasAuthenticatedSupabaseSession())) return;
    setLoading(true);
    setError(null);
    try {
      setSummary(await loadFinancialReconciliationSummaryFromSupabase());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load reconciliation summary.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (expanded && !summary) {
      void loadSummary();
    }
  }, [expanded]);

  if (!canView) return null;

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
            <p className="text-xs text-rose-600">{error}</p>
          ) : loading && !summary ? (
            <p className="text-xs text-slate-500">Loading authoritative reconciliation metrics...</p>
          ) : summary ? (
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
                  {summary.unbilled_accepted_grns} Unbilled GRN · {summary.bills_awaiting_approval}{' '}
                  Pending Bills
                </p>
                <p className="text-[11px] text-slate-500">
                  Alloc Discrepancies: {summary.payment_allocation_discrepancies}
                </p>
              </div>
            </div>
          ) : null}
        </CardContent>
      )}
    </Card>
  );
}
