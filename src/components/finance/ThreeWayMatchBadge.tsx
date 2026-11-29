import { useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react';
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
}

export function ThreeWayMatchBadge({
  billId,
  billNumber,
  initialMatch = null,
}: ThreeWayMatchBadgeProps) {
  const [matchResult, setMatchResult] = useState<ThreeWayMatchResult | null>(initialMatch);
  const [loading, setLoading] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const handleVerify = async () => {
    if (!billId || !isSupabaseUuid(billId)) {
      toast.info('Save this bill to Supabase before running server-side 3-way matching.');
      return;
    }
    setLoading(true);
    try {
      const res = await verifyVendorBillThreeWayMatchInSupabase(billId);
      setMatchResult(res);
      if (res.matched) {
        toast.success(`3-Way Match passed for ${billNumber}.`);
      } else {
        setDetailsOpen(true);
        toast.warning(`3-Way Match flagged discrepancies for ${billNumber}.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to verify 3-way match.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="inline-flex items-center gap-1.5">
        {matchResult ? (
          <Badge
            variant="outline"
            className={
              matchResult.matched
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 cursor-pointer'
                : 'bg-amber-50 text-amber-800 border-amber-200 cursor-pointer'
            }
            onClick={() => setDetailsOpen(true)}
          >
            {matchResult.matched ? (
              <CheckCircle2 className="w-3 h-3 mr-1" />
            ) : (
              <AlertTriangle className="w-3 h-3 mr-1" />
            )}
            {matchResult.matched
              ? '3-Way Matched'
              : matchResult.status === 'unlinked'
                ? 'Unlinked to PO'
                : `Mismatch (${matchResult.discrepancies.length})`}
          </Badge>
        ) : null}

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          disabled={loading}
          onClick={() => void handleVerify()}
        >
          <RefreshCw className={`w-3 h-3 mr-1 ${loading ? 'animate-spin' : ''}`} />
          {matchResult ? 'Re-verify Match' : 'Verify 3-Way Match'}
        </Button>
      </div>

      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-blue-600" />
              3-Way Match Verification — {billNumber}
            </DialogTitle>
          </DialogHeader>
          {matchResult ? (
            <div className="space-y-3 text-sm">
              <p className="text-slate-600">
                Status:{' '}
                <strong className="text-slate-900">
                  {matchResult.matched
                    ? 'Matched (PO, Accepted GRN, and Bill align)'
                    : matchResult.status === 'unlinked'
                      ? 'Unlinked to Purchase Order'
                      : 'Discrepancies Flagged for Finance Review'}
                </strong>
              </p>
              {matchResult.discrepancies.length > 0 ? (
                <ul className="space-y-2">
                  {matchResult.discrepancies.map((d, idx) => (
                    <li
                      key={idx}
                      className="rounded-md border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-900"
                    >
                      <span className="font-semibold uppercase">{d.type.replace(/_/g, ' ')}</span>
                      {d.item ? ` — ${d.item}` : ''}
                      {d.message ? `: ${d.message}` : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md p-2.5">
                  All billed items, quantities, and unit prices align with the Purchase Order and
                  accepted GRNs. Approval still follows standard bill approval rules.
                </p>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
