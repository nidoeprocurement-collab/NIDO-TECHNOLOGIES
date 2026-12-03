import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Pencil, Trash2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { getWithholdingRules, saveWithholdingRulesToSupabase } from '@/lib/taxEngine';
import type { TransactionClassification, WithholdingBaseType, WithholdingRuleConfig } from '@/lib/withholdingEngine';
import { useAuth } from '@/contexts/AuthContext';

const CLASSIFICATION_LABELS: Record<TransactionClassification, string> = {
  client_credit_note: 'Client Credit Note',
  client_debit_note: 'Client Debit Note',
  vendor_credit_note: 'Vendor Credit Note',
  vendor_debit_note: 'Vendor Debit Note',
};

const EMPTY_RULE: Omit<WithholdingRuleConfig, 'id'> = {
  transactionClassification: 'vendor_credit_note',
  withholdingType: 'tds',
  sectionCode: '',
  label: '',
  ratePct: 0,
  baseType: 'taxable',
  enabled: true,
};

export default function WithholdingRulesTab() {
  const { user } = useAuth();
  const auditUser = user?.name || user?.email || 'Admin';
  const [rules, setRules] = useState<WithholdingRuleConfig[]>(getWithholdingRules);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<WithholdingRuleConfig | null>(null);
  const [form, setForm] = useState<Omit<WithholdingRuleConfig, 'id'>>(EMPTY_RULE);

  const openAdd = () => {
    setEditing(null);
    setForm(EMPTY_RULE);
    setOpen(true);
  };

  const openEdit = (rule: WithholdingRuleConfig) => {
    setEditing(rule);
    setForm({ ...rule });
    setOpen(true);
  };

  const persistRules = async (next: WithholdingRuleConfig[], msg: string) => {
    setSaving(true);
    try {
      const saved = await saveWithholdingRulesToSupabase(next, auditUser);
      setRules(saved);
      toast.success(msg);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save withholding rules.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!form.sectionCode.trim()) {
      toast.error('Section / category code is required');
      return;
    }
    if (form.ratePct < 0 || form.ratePct > 100) {
      toast.error('Rate must be between 0% and 100%');
      return;
    }
    const next = editing
      ? rules.map((r) => (r.id === editing.id ? { ...form, id: editing.id } : r))
      : [...rules, { ...form, id: crypto.randomUUID() }];
    const ok = await persistRules(next, editing ? 'Withholding rule updated' : 'Withholding rule created');
    if (ok) setOpen(false);
  };

  const handleToggle = async (rule: WithholdingRuleConfig) => {
    const next = rules.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r));
    await persistRules(next, `Rule ${rule.sectionCode} ${rule.enabled ? 'deactivated' : 'activated'}`);
  };

  const handleDelete = async (rule: WithholdingRuleConfig) => {
    const next = rules.filter((r) => r.id !== rule.id);
    await persistRules(next, `Rule ${rule.sectionCode} removed`);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 pb-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-600" />
              Transaction-Aware TDS / TCS Withholding Rules
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              Unconfigured transactions default to safe 0% (none). Only active rules persisted here are enforced server-side.
            </p>
          </div>
          <Button size="sm" onClick={openAdd} disabled={saving} className="gap-1.5">
            <Plus size={14} /> Add Rule
          </Button>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Classification</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Section / Category</TableHead>
                <TableHead>Rate %</TableHead>
                <TableHead>Base</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rules.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-8">
                    No withholding rules configured. Transactions default to 0% (none).
                  </TableCell>
                </TableRow>
              ) : (
                rules.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{CLASSIFICATION_LABELS[r.transactionClassification] || r.transactionClassification}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className="uppercase">{r.withholdingType}</Badge>
                    </TableCell>
                    <TableCell>{r.sectionCode}{r.label ? ` — ${r.label}` : ''}</TableCell>
                    <TableCell>{r.ratePct}%</TableCell>
                    <TableCell className="capitalize">{r.baseType}</TableCell>
                    <TableCell>
                      <Switch checked={r.enabled} disabled={saving} onCheckedChange={() => void handleToggle(r)} />
                    </TableCell>
                    <TableCell className="text-right space-x-1">
                      <Button variant="ghost" size="icon" onClick={() => openEdit(r)} disabled={saving}>
                        <Pencil size={14} />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => void handleDelete(r)} disabled={saving}>
                        <Trash2 size={14} className="text-red-500" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit Withholding Rule' : 'Add Withholding Rule'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Transaction Classification</Label>
              <Select
                value={form.transactionClassification}
                onValueChange={(v) => setForm({ ...form, transactionClassification: v as TransactionClassification })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(CLASSIFICATION_LABELS).map(([k, label]) => (
                    <SelectItem key={k} value={k}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Withholding Type</Label>
                <Select
                  value={form.withholdingType}
                  onValueChange={(v) => setForm({ ...form, withholdingType: v as 'tds' | 'tcs' })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="tds">TDS (Deducted)</SelectItem>
                    <SelectItem value="tcs">TCS (Collected)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Calculation Base</Label>
                <Select
                  value={form.baseType}
                  onValueChange={(v) => setForm({ ...form, baseType: v as WithholdingBaseType })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="taxable">Taxable Amount</SelectItem>
                    <SelectItem value="gross">Gross Document Total</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Section / Category Code</Label>
                <Input
                  placeholder="e.g. 194C or 206C(1H)"
                  value={form.sectionCode}
                  onChange={(e) => setForm({ ...form, sectionCode: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Configured Rate (%)</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={form.ratePct}
                  onChange={(e) => setForm({ ...form, ratePct: Number(e.target.value) || 0 })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Description / Label (optional)</Label>
              <Input
                placeholder="Approved organization rule description"
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={() => void handleSave()} disabled={saving}>Save Rule</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
