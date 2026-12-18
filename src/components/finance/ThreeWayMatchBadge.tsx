import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Link2Off,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  verifyVendorBillThreeWayMatchInSupabase,
  type ThreeWayMatchResult,
} from '@/lib/financeApi';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';

interface ThreeWayMatchBadgeProps {
  billId?: string;
  billNumber: string;
  initialMatch?: ThreeWayMatchResult | null;
  hasPoLink?: boolean;
  compact?: boolean;
  onMatchUpdated?: (result: ThreeWayMatchResult) => void;
}

export function ThreeWayMatchBadge({
  billId,
  billNumber,
  initialMatch = null,
  hasPoLink,
  compact = false,
  onMatchUpdated,
}: ThreeWayMatchBadgeProps) {
  const [matchResult, setMatchResult] = useState<ThreeWayMatchResult | null>(initialMatch);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  useEffect(() => {
    setMatchResult(initialMatch ?? null);
    setError(null);
  }, [billId, initialMatch]);

  const effectiveStatus: 'matched' | 'mismatch' | 'unlinked' | 'unverified' = matchResult
    ? matchResult.matched
      ? 'matched'
      : matchResult.status === 'unlinked'
        ? 'unlinked'
        : 'mismatch'
    : hasPoLink === false
      ? 'unlinked'
      : 'unverified';

  const handleVerify = async () => {
    if (!billId || !isSupabaseUuid(billId)) {
      const msg = 'Save this bill to Supabase before running server-side 3-way matching.';
      setError(msg);
      toast.info(msg);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await verifyVendorBillThreeWayMatchInSupabase(billId);
      setMatchResult(res);
      onMatchUpdated?.(res);
      if (res.matched) {
        toast.success(`3-Way Match passed for ${billNumber}.`);
      } else if (res.status === 'unlinked') {
        setDetailsOpen(true);
        toast.info(`Bill ${billNumber} is not linked to a Purchase Order.`);
      } else {
        setDetailsOpen(true);
        toast.warning(`3-Way Match flagged discrepancies for ${billNumber}.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify 3-way match.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const badgeStyle =
    effectiveStatus === 'matched'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 cursor-pointer'
      : effectiveStatus === 'mismatch'
        ? 'bg-amber-50 text-amber-800 border-amber-200 cursor-pointer'
        : effectiveStatus === 'unlinked'
          ? 'bg-slate-100 text-slate-700 border-slate-200 cursor-pointer'
          : 'bg-blue-50 text-blue-700 border-blue-200 cursor-pointer';

  const badgeLabel =
    effectiveStatus === 'matched'
      ? 'Matched'
      : effectiveStatus === 'mismatch'
        ? `Mismatch (${matchResult?.discrepancies?.length ?? 0})`
        : effectiveStatus === 'unlinked'
          ? 'Unlinked to PO'
          : 'Not Yet Verified';

  const BadgeIcon =
    effectiveStatus === 'matched'
      ? CheckCircle2
      : effectiveStatus === 'mismatch'
        ? AlertTriangle
        : effectiveStatus === 'unlinked'
          ? Link2Off
          : Clock;

  return (
    <>
      <div
        className={`inline-flex items-center gap-1.5 ${compact ? 'flex-nowrap' : 'flex-wrap'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <Badge
          variant="outline"
          className={badgeStyle}
          onClick={() => setDetailsOpen(true)}
          title="View 3-Way Match details"
        >
          <BadgeIcon className="w-3 h-3 mr-1 shrink-0" />
          {badgeLabel}
        </Badge>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className={compact ? 'h-6 px-2 text-[11px]' : 'h-7 text-xs'}
          disabled={loading}
          onClick={() => void handleVerify()}
        >
          <RefreshCw className={`w-3 h-3 mr-1 ${loading ? 'animate-spin' : ''}`} />
          {matchResult ? (compact ? 'Re-verify' : 'Re-verify Match') : compact ? 'Verify' : 'Verify 3-Way Match'}
        </Button>

        {error && !compact ? (
          <span className="text-[11px] text-rose-600">{error}</span>
        ) : null}
      </div>

      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent className="max-w-lg" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-blue-600" />
              3-Way Match Verification — {billNumber}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-slate-600">
              Status:{' '}
              <strong className="text-slate-900">
                {effectiveStatus === 'matched'
                  ? 'Matched (PO, Accepted GRN, and Bill align)'
                  : effectiveStatus === 'unlinked'
                    ? 'Unlinked to Purchase Order'
                    : effectiveStatus === 'mismatch'
                      ? 'Discrepancies Flagged for Finance Review'
                      : 'Not Yet Verified'}
              </strong>
            </p>
            {error ? (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md p-2.5">
                {error}
              </p>
            ) : null}
            {matchResult ? (
              Array.isArray(matchResult.discrepancies) && matchResult.discrepancies.length > 0 ? (
                <ul className="space-y-2">
                  {matchResult.discrepancies.map((d, idx) => (
                    <li
                      key={idx}
                      className="rounded-md border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-900"
                    >
                      <span className="font-semibold uppercase">
                        {String(d?.type || 'discrepancy').replace(/_/g, ' ')}
                      </span>
                      {d.item ? ` — ${d.item}` : ''}
                      {d.message ? `: ${d.message}` : ''}
                      {d.po_qty !== undefined && d.billed_total !== undefined
                        ? ` (Billed: ${d.billed_total}, PO Qty: ${d.po_qty})`
                        : ''}
                      {d.accepted_qty !== undefined && d.billed_total !== undefined
                        ? ` (Billed: ${d.billed_total}, Accepted GRN Qty: ${d.accepted_qty})`
                        : ''}
                      {d.bill_price !== undefined && d.po_price !== undefined
                        ? ` (Bill Price: ${d.bill_price}, PO Price: ${d.po_price})`
                        : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md p-2.5">
                  All billed items, quantities, and unit prices align with the Purchase Order and
                  accepted GRNs. Approval still follows standard bill approval rules.
                </p>
              )
            ) : (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                {effectiveStatus === 'unlinked'
                  ? 'This bill is not linked to a Purchase Order or Goods Receipt Note.'
                  : 'Run verification to compare billed items, quantities, and unit prices against the linked Purchase Order and accepted Goods Receipts.'}
              </p>
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => void handleVerify()}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
                {matchResult ? 'Re-verify Match' : 'Verify 3-Way Match'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
