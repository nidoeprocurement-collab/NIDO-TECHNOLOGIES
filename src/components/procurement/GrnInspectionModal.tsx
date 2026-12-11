import { useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, Loader2, PackageCheck, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  loadGoodsReceiptsFromSupabase,
  processGoodsReceiptInSupabase,
  type DbGoodsReceiptRow,
  type GoodsReceiptItemInput,
} from '@/lib/goodsReceiptsApi';
import { hasAuthenticatedSupabaseSession } from '@/lib/financeApi';

export interface GrnInspectableLine {
  subOrderId: string;
  itemName: string;
  orderedQty: number;
}

interface GrnInspectionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poNumber: string;
  vendorName: string;
  receivedBy: string;
  isDigital?: boolean;
  lines: GrnInspectableLine[];
  onSuccess?: (grn: DbGoodsReceiptRow, recordedSubOrderIds: string[]) => void;
}

interface LineDraft {
  subOrderId: string;
  itemName: string;
  orderedQty: number;
  receivedQty: number;
  acceptedQty: number;
  rejectedQty: number;
  damagedQty: number;
  reason: string;
}

export function GrnInspectionModal({
  open,
  onOpenChange,
  poNumber,
  vendorName,
  receivedBy,
  isDigital = false,
  lines,
  onSuccess,
}: GrnInspectionModalProps) {
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const sevenDaysAgoIso = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  }, []);

  const [existingGrns, setExistingGrns] = useState<DbGoodsReceiptRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [deliveryDate, setDeliveryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [warehouseLocation, setWarehouseLocation] = useState('');
  const [inspectionNotes, setInspectionNotes] = useState('');
  const [supportingDocRef, setSupportingDocRef] = useState('');
  const [drafts, setDrafts] = useState<LineDraft[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const previouslyReceivedBySubOrder = useMemo(() => {
    const map = new Map<string, number>();
    for (const grn of existingGrns) {
      if (grn.status === 'Cancelled') continue;
      for (const item of grn.goods_receipt_items ?? []) {
        const key = item.sub_order_id;
        map.set(key, (map.get(key) ?? 0) + (Number(item.accepted_qty) || 0) + (Number(item.rejected_qty) || 0));
      }
    }
    return map;
  }, [existingGrns]);

  const loadHistory = async () => {
    if (!poNumber) return;
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      if (!(await hasAuthenticatedSupabaseSession())) {
        setExistingGrns([]);
        return;
      }
      setExistingGrns(await loadGoodsReceiptsFromSupabase(poNumber));
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to load GRN history.');
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setDrafts(
      lines.map((l) => ({
        subOrderId: l.subOrderId,
        itemName: l.itemName,
        orderedQty: Math.max(1, Number(l.orderedQty) || 1),
        receivedQty: 0,
        acceptedQty: 0,
        rejectedQty: 0,
        damagedQty: 0,
        reason: '',
      })),
    );
    void loadHistory();
  }, [open, poNumber]);

  const updateDraft = (idx: number, patch: Partial<LineDraft>) => {
    setDrafts((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const validationError = useMemo(() => {
    if (!deliveryDate || deliveryDate < sevenDaysAgoIso || deliveryDate > todayIso) {
      return `Delivery Date must be between ${sevenDaysAgoIso} and ${todayIso} (within 7 days before today).`;
    }
    let anyReceived = false;
    for (const row of drafts) {
      const rec = Math.max(0, Number(row.receivedQty) || 0);
      const acc = Math.max(0, Number(row.acceptedQty) || 0);
      const rej = Math.max(0, Number(row.rejectedQty) || 0);
      const dmg = Math.max(0, Number(row.damagedQty) || 0);
      if (rec > 0) anyReceived = true;
      if (acc + rej + dmg > rec) {
        return `${row.itemName}: Accepted (${acc}) + Rejected (${rej}) + Damaged (${dmg}) cannot exceed Received (${rec}).`;
      }
      const prev = previouslyReceivedBySubOrder.get(row.subOrderId) ?? 0;
      if (prev + acc + rej > row.orderedQty) {
        return `${row.itemName}: Cumulative Accepted + Rejected (${prev + acc + rej}) exceeds Ordered Qty (${row.orderedQty}).`;
      }
      if ((rej > 0 || dmg > 0) && !row.reason.trim()) {
        return `${row.itemName}: Please enter a rejection or damage reason.`;
      }
    }
    if (!anyReceived) {
      return 'Enter newly received quantity for at least one item.';
    }
    return null;
  }, [drafts, previouslyReceivedBySubOrder, deliveryDate, sevenDaysAgoIso, todayIso]);

  const handleSubmit = async () => {
    if (submitting) return;
    if (validationError) {
      setSubmitError(validationError);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const items: GoodsReceiptItemInput[] = drafts
        .filter((d) => (Number(d.receivedQty) || 0) > 0)
        .map((d) => ({
          sub_order_id: d.subOrderId,
          received_qty: Number(d.receivedQty) || 0,
          accepted_qty: Number(d.acceptedQty) || 0,
          rejected_qty: Number(d.rejectedQty) || 0,
          damaged_qty: Number(d.damagedQty) || 0,
          inspection_notes: d.reason.trim() || undefined,
          return_requested: (Number(d.rejectedQty) || 0) + (Number(d.damagedQty) || 0) > 0,
          return_reason: d.reason.trim() || undefined,
        }));

      const remarksParts = [
        deliveryDate ? `Delivery Date: ${deliveryDate}` : '',
        warehouseLocation.trim() ? `Location: ${warehouseLocation.trim()}` : '',
        supportingDocRef.trim() ? `Supporting Doc: ${supportingDocRef.trim()}` : '',
      ].filter(Boolean);

      const saved = await processGoodsReceiptInSupabase({
        poNumber,
        receivedBy: receivedBy || 'Warehouse Team',
        items,
        idempotencyKey: `grn_${poNumber}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        inspectionNotes: inspectionNotes.trim() || undefined,
        remarks: remarksParts.join(' | ') || undefined,
        attachments: supportingDocRef.trim()
          ? [{ name: supportingDocRef.trim(), uploadedAt: new Date().toISOString() }]
          : [],
      });

      toast.success(`GRN ${saved.grn_number} recorded (${saved.status}). Only accepted quantities entered inventory.`);
      await loadHistory();
      onSuccess?.(saved, items.map((item) => item.sub_order_id));
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to record Goods Receipt.';
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="fixed inset-0 left-0 top-0 right-0 bottom-0 translate-x-0 translate-y-0 !w-screen !h-screen !max-w-none !max-h-none rounded-none sm:rounded-none border-0 p-6 sm:p-8 flex flex-col justify-between overflow-y-auto bg-white">
        <div className="w-full space-y-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-blue-600" />
            {isDigital ? `Digital Provisioning Receipt & Inspection — ${poNumber}` : `Goods Receipt & Inspection — ${poNumber}`}
          </DialogTitle>
          <p className="text-xs text-slate-500">
            {isDigital
              ? `Vendor: ${vendorName} · Record provisioned and validated digital license/subscription quantities. Vendor bills remain subject to separate matching and approval.`
              : `Vendor: ${vendorName} · Only accepted quantities enter available inventory. Vendor bills remain subject to separate 3-way matching and approval.`}
          </p>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">{isDigital ? 'Provisioning / Activation Date' : 'Delivery Date'}</Label>
              <Input
                type="date"
                min={sevenDaysAgoIso}
                max={todayIso}
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className="h-8 text-xs mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">{isDigital ? 'Provisioning Destination (Tenant / Email)' : 'Warehouse / Location'}</Label>
              <Input
                placeholder={isDigital ? 'e.g. client-admin@company.com / Tenant ID' : 'e.g. Bengaluru Central WH'}
                value={warehouseLocation}
                onChange={(e) => setWarehouseLocation(e.target.value)}
                className="h-8 text-xs mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">{isDigital ? 'License / Activation Reference' : 'Supporting Document / Challan Ref'}</Label>
              <Input
                placeholder={isDigital ? 'e.g. LIC-2026-041' : 'e.g. DC-2026-041'}
                value={supportingDocRef}
                onChange={(e) => setSupportingDocRef(e.target.value)}
                className="h-8 text-xs mt-1"
              />
            </div>
          </div>

          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Item</th>
                  <th className="text-center px-2 py-2 font-semibold text-slate-600">Ordered</th>
                  <th className="text-center px-2 py-2 font-semibold text-slate-600">{isDigital ? 'Prev. Prov' : 'Prev. Recv'}</th>
                  <th className="text-center px-2 py-2 font-semibold text-blue-700">Remaining</th>
                  <th className="text-center px-2 py-2 font-semibold text-slate-600">{isDigital ? 'Provisioned' : 'Received'}</th>
                  <th className="text-center px-2 py-2 font-semibold text-emerald-700">{isDigital ? 'Validated' : 'Accepted'}</th>
                  <th className="text-center px-2 py-2 font-semibold text-amber-700">Rejected</th>
                  {!isDigital && <th className="text-center px-2 py-2 font-semibold text-rose-700">Damaged</th>}
                  <th className="text-left px-2 py-2 font-semibold text-slate-600">{isDigital ? 'Reason (if Rejected)' : 'Reason (if Rej/Dmg)'}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {drafts.map((row, idx) => {
                  const prev = previouslyReceivedBySubOrder.get(row.subOrderId) ?? 0;
                  const remaining = Math.max(0, row.orderedQty - prev);
                  const fullyReceived = remaining <= 0;
                  return (
                    <tr key={row.subOrderId} className={fullyReceived ? 'bg-emerald-50/40' : ''}>
                      <td className="px-3 py-2 font-medium text-slate-800">
                        <div>{row.itemName}</div>
                        {fullyReceived && (
                          <span className="inline-block mt-0.5 text-[10px] font-semibold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                            Fully Received
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-center">{row.orderedQty}</td>
                      <td className="px-2 py-2 text-center text-slate-500">{prev}</td>
                      <td className="px-2 py-2 text-center font-semibold text-blue-700">{remaining}</td>
                      <td className="px-2 py-2">
                        <Input
                          type="number"
                          min={0}
                          max={remaining}
                          disabled={fullyReceived}
                          aria-label={`Received qty for ${row.itemName}`}
                          value={row.receivedQty}
                          onChange={(e) => {
                            const val = Math.min(remaining, Math.max(0, Number(e.target.value) || 0));
                            updateDraft(idx, { receivedQty: val, acceptedQty: val, rejectedQty: 0, damagedQty: 0 });
                          }}
                          className="h-7 w-16 text-center text-xs mx-auto"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          type="number"
                          min={0}
                          max={remaining}
                          disabled={fullyReceived}
                          aria-label={`Accepted qty for ${row.itemName}`}
                          value={row.acceptedQty}
                          onChange={(e) => updateDraft(idx, { acceptedQty: Math.max(0, Number(e.target.value) || 0) })}
                          className="h-7 w-16 text-center text-xs mx-auto"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          type="number"
                          min={0}
                          max={remaining}
                          disabled={fullyReceived}
                          aria-label={`Rejected qty for ${row.itemName}`}
                          value={row.rejectedQty}
                          onChange={(e) => updateDraft(idx, { rejectedQty: Math.max(0, Number(e.target.value) || 0) })}
                          className="h-7 w-16 text-center text-xs mx-auto"
                        />
                      </td>
                      {!isDigital && (
                      <td className="px-2 py-2">
                        <Input
                          type="number"
                          min={0}
                          max={remaining}
                          disabled={fullyReceived}
                          aria-label={`Damaged qty for ${row.itemName}`}
                          value={row.damagedQty}
                          onChange={(e) => updateDraft(idx, { damagedQty: Math.max(0, Number(e.target.value) || 0) })}
                          className="h-7 w-16 text-center text-xs mx-auto"
                        />
                      </td>
                      )}
                      <td className="px-2 py-2">
                        <Input
                          placeholder="Reason..."
                          disabled={fullyReceived}
                          value={row.reason}
                          onChange={(e) => updateDraft(idx, { reason: e.target.value })}
                          className="h-7 text-xs min-w-[130px]"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div>
            <Label className="text-xs">Inspection Notes</Label>
            <Textarea
              rows={2}
              placeholder="Optional quality inspection remarks..."
              value={inspectionNotes}
              onChange={(e) => setInspectionNotes(e.target.value)}
              className="text-xs mt-1"
            />
          </div>

          {submitError && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
              {submitError}
            </p>
          )}

          {/* Previous GRN History */}
          <div className="border rounded-lg p-3 bg-slate-50/70 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <PackageCheck className="w-3.5 h-3.5 text-blue-600" />
                Recorded GRNs for {poNumber} ({existingGrns.length})
              </span>
              <Button type="button" variant="ghost" size="sm" className="h-6 text-[11px]" disabled={loadingHistory} onClick={() => void loadHistory()}>
                <RefreshCw className={`w-3 h-3 mr-1 ${loadingHistory ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>
            {historyError ? (
              <p className="text-xs text-rose-600">{historyError}</p>
            ) : existingGrns.length === 0 ? (
              <p className="text-xs text-slate-500">No Goods Receipts recorded for this Purchase Order yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {existingGrns.map((g) => (
                  <li key={g.id} className="flex items-center justify-between text-xs bg-white border rounded px-2.5 py-1.5">
                    <span className="font-medium text-slate-800">
                      {g.grn_number} · {g.received_by} ({(g.received_date || '').slice(0, 10)})
                    </span>
                    <Badge variant="outline" className="text-[10px]">{g.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        </div>

        <DialogFooter className="w-full pt-4 border-t">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <PackageCheck className="w-4 h-4 mr-1.5" />}
            {submitting
              ? (isDigital ? 'Recording Provisioning...' : 'Recording GRN...')
              : (isDigital ? 'Record Provisioning Receipt' : 'Record Goods Receipt')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
