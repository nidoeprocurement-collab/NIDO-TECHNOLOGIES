import { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  FileText,
  History,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/contexts/PermissionsContext';
import { getVendors } from '@/lib/vendorDataStore';
import {
  calculateRecurringBillTotals,
  computeBillDueDate,
  fetchRecurringBillRuns,
  fetchRecurringBillTemplates,
  processDueRecurringBillsNow,
  updateRecurringBillTemplateStatus,
  upsertRecurringBillTemplate,
  type DbRecurringBillRun,
  type DbRecurringBillTemplate,
  type RecurringBillFrequency,
  type RecurringBillLineItem,
  type RecurringBillStatus,
} from '@/lib/stage6lOperationalApi';

const FREQUENCIES: RecurringBillFrequency[] = [
  'Weekly',
  'Monthly',
  'Quarterly',
  'Half-Yearly',
  'Yearly',
];

const STATUS_BADGE: Record<RecurringBillStatus, string> = {
  Draft: 'bg-slate-100 text-slate-700 border-slate-200',
  Active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Paused: 'bg-amber-50 text-amber-700 border-amber-200',
  Cancelled: 'bg-rose-50 text-rose-700 border-rose-200',
  Completed: 'bg-blue-50 text-blue-700 border-blue-200',
};

function emptyItem(): RecurringBillLineItem {
  return {
    description: '',
    sku: '',
    hsnSac: '',
    quantity: 1,
    unitPrice: 0,
    discount: 0,
    gstRate: 18,
  };
}

export default function RecurringBillsPage() {
  const { authContext } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();
  const isSystemOwner = isSuperAdmin || Boolean(authContext?.role?.is_system_owner);
  const canCreate = Boolean(
    isSystemOwner || hasPermission('bills', 'create') || hasPermission('finance', 'create'),
  );
  const canEdit = Boolean(
    isSystemOwner || hasPermission('bills', 'edit') || hasPermission('finance', 'edit'),
  );

  const [templates, setTemplates] = useState<DbRecurringBillTemplate[]>([]);
  const [runs, setRuns] = useState<DbRecurringBillRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [historyTemplate, setHistoryTemplate] = useState<DbRecurringBillTemplate | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const vendors = useMemo(() => getVendors(), []);

  // Form state
  const todayIso = new Date().toISOString().slice(0, 10);
  const [templateName, setTemplateName] = useState('');
  const [vendorId, setVendorId] = useState<string>('');
  const [vendorName, setVendorName] = useState('');
  const [frequency, setFrequency] = useState<RecurringBillFrequency>('Monthly');
  const [startDate, setStartDate] = useState(todayIso);
  const [endDate, setEndDate] = useState('');
  const [nextGenDate, setNextGenDate] = useState(todayIso);
  const [dueDays, setDueDays] = useState(30);
  const [paymentTerms, setPaymentTerms] = useState('Net 30');
  const [isInterstate, setIsInterstate] = useState(false);
  const [discountTotal, setDiscountTotal] = useState(0);
  const [adjustment, setAdjustment] = useState(0);
  const [notes, setNotes] = useState('');
  const [initialStatus, setInitialStatus] = useState<'Draft' | 'Active'>('Active');
  const [items, setItems] = useState<RecurringBillLineItem[]>([emptyItem()]);
  const [attachments, setAttachments] = useState<Array<{ name: string; size?: number; type?: string }>>([]);

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [tplRows, runRows] = await Promise.all([
        fetchRecurringBillTemplates(),
        fetchRecurringBillRuns(),
      ]);
      setTemplates(tplRows);
      setRuns(runRows);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load recurring bills.';
      setLoadError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const totals = useMemo(
    () => calculateRecurringBillTotals(items, discountTotal, adjustment, isInterstate),
    [items, discountTotal, adjustment, isInterstate],
  );

  const filteredTemplates = useMemo(() => {
    return templates.filter((t) => {
      const matchStatus = statusFilter === 'ALL' || t.status === statusFilter;
      const q = search.trim().toLowerCase();
      const matchSearch =
        !q ||
        t.template_name.toLowerCase().includes(q) ||
        t.vendor_name.toLowerCase().includes(q);
      return matchStatus && matchSearch;
    });
  }, [templates, statusFilter, search]);

  const openCreate = () => {
    setEditingId(null);
    setTemplateName('');
    setVendorId('');
    setVendorName('');
    setFrequency('Monthly');
    setStartDate(todayIso);
    setEndDate('');
    setNextGenDate(todayIso);
    setDueDays(30);
    setPaymentTerms('Net 30');
    setIsInterstate(false);
    setDiscountTotal(0);
    setAdjustment(0);
    setNotes('');
    setInitialStatus('Active');
    setItems([emptyItem()]);
    setAttachments([]);
    setFormOpen(true);
  };

  const openEdit = (t: DbRecurringBillTemplate) => {
    setEditingId(t.id);
    setTemplateName(t.template_name);
    setVendorId(t.vendor_id ?? '');
    setVendorName(t.vendor_name);
    setFrequency(t.frequency);
    setStartDate(t.start_date);
    setEndDate(t.end_date ?? '');
    setNextGenDate(t.next_generation_date);
    setDueDays(t.due_days);
    setPaymentTerms(t.payment_terms ?? 'Net 30');
    setIsInterstate(t.is_interstate);
    setDiscountTotal(Number(t.discount_total ?? 0));
    setAdjustment(Number(t.adjustment ?? 0));
    setNotes(t.notes ?? '');
    setInitialStatus(t.status === 'Draft' ? 'Draft' : 'Active');
    setItems(Array.isArray(t.items) && t.items.length > 0 ? t.items : [emptyItem()]);
    setAttachments(Array.isArray(t.attachments) ? t.attachments : []);
    setFormOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!templateName.trim() || !vendorName.trim()) {
      toast.error('Template name and vendor are required.');
      return;
    }
    if (endDate && endDate < startDate) {
      toast.error('End date cannot be earlier than start date.');
      return;
    }
    if (items.some((i) => !i.description.trim() || i.quantity <= 0)) {
      toast.error('Each line item requires a description and quantity greater than 0.');
      return;
    }
    setSubmitting(true);
    try {
      await upsertRecurringBillTemplate({
        id: editingId ?? undefined,
        template_name: templateName.trim(),
        vendor_id: vendorId || null,
        vendor_name: vendorName.trim(),
        frequency,
        start_date: startDate,
        end_date: endDate || null,
        next_generation_date: nextGenDate || startDate,
        due_days: dueDays,
        payment_terms: paymentTerms.trim() || null,
        is_interstate: isInterstate,
        items,
        discount_total: discountTotal,
        adjustment,
        attachments,
        notes: notes.trim() || null,
        status: initialStatus,
      });
      toast.success(editingId ? 'Recurring bill updated.' : 'Recurring bill template created.');
      setFormOpen(false);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save recurring bill.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (id: string, status: RecurringBillStatus) => {
    try {
      await updateRecurringBillTemplateStatus(id, status);
      toast.success(`Recurring bill marked ${status}.`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update status.');
    }
  };

  const handleGenerateNow = async (templateId?: string) => {
    try {
      const count = await processDueRecurringBillsNow(todayIso, templateId);
      if (count > 0) {
        toast.success(
          `Generated ${count} bill(s) into Pending Approval (existing bill approval workflow).`,
        );
      } else {
        toast.info('No due recurring bills pending generation as of today.');
      }
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate recurring bill.');
    }
  };

  const activeCount = templates.filter((t) => t.status === 'Active').length;
  const pausedOrDraftCount = templates.filter(
    (t) => t.status === 'Paused' || t.status === 'Draft',
  ).length;
  const activeTotalValue = templates
    .filter((t) => t.status === 'Active')
    .reduce((sum, t) => sum + Number(t.grand_total || 0), 0);

  return (
    <div className="max-w-[1280px] space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Recurring Bills</h1>
          <p className="text-sm text-slate-500">
            Automate vendor bill schedules. Generated bills enter the existing Bills approval
            workflow as Pending Approval.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canCreate && (
            <>
              <Button variant="outline" size="sm" onClick={() => void handleGenerateNow()}>
                <RefreshCw className="w-4 h-4 mr-1.5" /> Process Due Bills
              </Button>
              <Button size="sm" onClick={openCreate}>
                <Plus className="w-4 h-4 mr-1.5" /> New Recurring Bill
              </Button>
            </>
          )}
        </div>
      </div>

      {loadError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={() => void loadData()}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Retry
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500 font-medium">Total Templates</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{templates.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500 font-medium">Active Schedules</p>
            <p className="text-2xl font-bold text-emerald-600 mt-1">{activeCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500 font-medium">Draft / Paused</p>
            <p className="text-2xl font-bold text-amber-600 mt-1">{pausedOrDraftCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-slate-500 font-medium">Active Cycle Value</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">
              ₹{activeTotalValue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <CardTitle className="text-base">Recurring Bill Templates</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search template or vendor..."
                className="pl-8 w-56 h-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-36 h-9">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All Statuses</SelectItem>
                <SelectItem value="Draft">Draft</SelectItem>
                <SelectItem value="Active">Active</SelectItem>
                <SelectItem value="Paused">Paused</SelectItem>
                <SelectItem value="Cancelled">Cancelled</SelectItem>
                <SelectItem value="Completed">Completed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-slate-500 py-8 text-center">Loading recurring bills...</p>
          ) : filteredTemplates.length === 0 ? (
            <div className="text-center py-10 text-sm text-slate-500">
              No recurring bill templates found.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Template</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead>Frequency</TableHead>
                  <TableHead>Next Generation</TableHead>
                  <TableHead>Due Date Preview</TableHead>
                  <TableHead className="text-right">Grand Total</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredTemplates.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-medium text-slate-900">{t.template_name}</TableCell>
                    <TableCell>{t.vendor_name}</TableCell>
                    <TableCell>{t.frequency}</TableCell>
                    <TableCell>{t.next_generation_date}</TableCell>
                    <TableCell>{computeBillDueDate(t.next_generation_date, t.due_days)}</TableCell>
                    <TableCell className="text-right font-semibold">
                      ₹{Number(t.grand_total).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={STATUS_BADGE[t.status]}>
                        {t.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right space-x-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setHistoryTemplate(t)}
                        title="Generation History"
                      >
                        <History className="w-4 h-4" />
                      </Button>
                      {canEdit && t.status !== 'Cancelled' && t.status !== 'Completed' && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => openEdit(t)}>
                            Edit
                          </Button>
                          {t.status === 'Active' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleStatusChange(t.id, 'Paused')}
                              title="Pause"
                            >
                              <PauseCircle className="w-4 h-4 text-amber-600" />
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleStatusChange(t.id, 'Active')}
                              title="Activate / Resume"
                            >
                              <PlayCircle className="w-4 h-4 text-emerald-600" />
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleStatusChange(t.id, 'Cancelled')}
                            title="Cancel"
                          >
                            <XCircle className="w-4 h-4 text-rose-600" />
                          </Button>
                        </>
                      )}
                      {canCreate && t.status === 'Active' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleGenerateNow(t.id)}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Run
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Create / Edit Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingId ? 'Edit Recurring Bill Template' : 'New Recurring Bill Template'}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveTemplate} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>Template Name</Label>
                <Input
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="e.g. Monthly Cloud Infrastructure"
                  required
                />
              </div>
              <div>
                <Label>Vendor</Label>
                <Select
                  value={vendorId || 'custom'}
                  onValueChange={(val) => {
                    if (val === 'custom') {
                      setVendorId('');
                      return;
                    }
                    const found = vendors.find((v) => v.id === val);
                    setVendorId(val);
                    if (found) setVendorName(found.companyName);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select vendor" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="custom">Custom / Enter Vendor Name</SelectItem>
                    {vendors.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.companyName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!vendorId && (
                  <Input
                    className="mt-1.5"
                    value={vendorName}
                    onChange={(e) => setVendorName(e.target.value)}
                    placeholder="Vendor legal name"
                    required
                  />
                )}
              </div>
              <div>
                <Label>Frequency</Label>
                <Select
                  value={frequency}
                  onValueChange={(v) => setFrequency(v as RecurringBillFrequency)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FREQUENCIES.map((f) => (
                      <SelectItem key={f} value={f}>
                        {f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Initial Status</Label>
                <Select
                  value={initialStatus}
                  onValueChange={(v) => setInitialStatus(v as 'Draft' | 'Active')}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Draft">Draft</SelectItem>
                    <SelectItem value="Active">Active</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Start Date</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  required
                />
              </div>
              <div>
                <Label>End Date (Optional)</Label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
              <div>
                <Label>Next Generation Date</Label>
                <Input
                  type="date"
                  value={nextGenDate}
                  onChange={(e) => setNextGenDate(e.target.value)}
                  required
                />
              </div>
              <div>
                <Label>Due Days After Generation</Label>
                <Input
                  type="number"
                  min={0}
                  max={365}
                  value={dueDays}
                  onChange={(e) => setDueDays(Number(e.target.value || 0))}
                />
              </div>
            </div>

            <div className="flex items-center justify-between border rounded-lg p-3 bg-slate-50">
              <div>
                <p className="text-sm font-medium text-slate-800">Interstate Supply (IGST)</p>
                <p className="text-xs text-slate-500">
                  Off = Intra-state CGST + SGST split; On = IGST.
                </p>
              </div>
              <Switch checked={isInterstate} onCheckedChange={setIsInterstate} />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Line Items</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setItems((prev) => [...prev, emptyItem()])}
                >
                  <Plus className="w-3.5 h-3.5 mr-1" /> Add Item
                </Button>
              </div>
              {items.map((item, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 gap-2 items-center border rounded-md p-2"
                >
                  <Input
                    className="col-span-4"
                    placeholder="Description"
                    value={item.description}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, description: e.target.value } : row,
                        ),
                      )
                    }
                    required
                  />
                  <Input
                    className="col-span-2"
                    type="number"
                    min={0.01}
                    step="0.01"
                    placeholder="Qty"
                    value={item.quantity}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, quantity: Number(e.target.value || 1) } : row,
                        ),
                      )
                    }
                  />
                  <Input
                    className="col-span-2"
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder="Rate"
                    value={item.unitPrice}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, unitPrice: Number(e.target.value || 0) } : row,
                        ),
                      )
                    }
                  />
                  <Input
                    className="col-span-2"
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    placeholder="GST %"
                    value={item.gstRate}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, gstRate: Number(e.target.value || 0) } : row,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="col-span-2"
                    disabled={items.length === 1}
                    onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="w-4 h-4 text-rose-500" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>Additional Discount (₹)</Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={discountTotal}
                  onChange={(e) => setDiscountTotal(Number(e.target.value || 0))}
                />
              </div>
              <div>
                <Label>Adjustment / Round-off (₹)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={adjustment}
                  onChange={(e) => setAdjustment(Number(e.target.value || 0))}
                />
              </div>
            </div>

            <div>
              <Label>Attachments</Label>
              <Input
                type="file"
                multiple
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []).map((f) => ({
                    name: f.name,
                    size: f.size,
                    type: f.type,
                  }));
                  setAttachments((prev) => [...prev, ...files]);
                }}
              />
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {attachments.map((att, idx) => (
                    <Badge key={idx} variant="secondary" className="gap-1">
                      <FileText className="w-3 h-3" /> {att.name}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            <div>
              <Label>Notes</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
            </div>

            <div className="rounded-lg border bg-slate-50 p-3 text-sm space-y-1">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>₹{totals.subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>GST Total ({isInterstate ? 'IGST' : 'CGST + SGST'})</span>
                <span>₹{totals.taxTotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold text-slate-900 pt-1 border-t">
                <span>Grand Total</span>
                <span>₹{totals.grandTotal.toFixed(2)}</span>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? 'Saving...' : editingId ? 'Save Changes' : 'Create Template'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Generation History Dialog */}
      <Dialog open={Boolean(historyTemplate)} onOpenChange={() => setHistoryTemplate(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarClock className="w-5 h-5 text-blue-600" />
              Generated Bills — {historyTemplate?.template_name}
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-80 overflow-y-auto">
            {runs.filter((r) => r.template_id === historyTemplate?.id).length === 0 ? (
              <p className="text-sm text-slate-500 py-6 text-center">
                No bills generated yet for this template.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Scheduled For</TableHead>
                    <TableHead>Bill Number</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Generated At</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs
                    .filter((r) => r.template_id === historyTemplate?.id)
                    .map((r) => (
                      <TableRow key={r.id}>
                        <TableCell>{r.scheduled_for}</TableCell>
                        <TableCell className="font-medium">{r.bill_number ?? '—'}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{r.status}</Badge>
                        </TableCell>
                        <TableCell>{new Date(r.generated_at).toLocaleString()}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
