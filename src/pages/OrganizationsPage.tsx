import { useEffect, useState } from 'react';
import { Building2, Edit, Plus, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/contexts/PermissionsContext';
import { getClients } from '@/lib/clientStore';
import {
  fetchNidoOrganizations,
  upsertNidoOrganization,
  type DbNidoOrganizationRow,
} from '@/lib/stage6lOperationalApi';

export default function OrganizationsPage() {
  const { authContext } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();
  const isSystemOwner = isSuperAdmin || Boolean(authContext?.role?.is_system_owner);
  const canConfigure = Boolean(
    isSystemOwner || hasPermission('configuration', 'configure'),
  );
  const [nidoOrgs, setNidoOrgs] = useState<DbNidoOrganizationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DbNidoOrganizationRow | null>(null);
  const [orgCode, setOrgCode] = useState('');
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [status, setStatus] = useState<'Active' | 'Inactive'>('Active');

  const clientOrgs = getClients();

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setNidoOrgs(await fetchNidoOrganizations());
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load organizations.';
      setLoadError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openCreate = () => {
    setEditing(null);
    setOrgCode('');
    setName('');
    setLegalName('');
    setTaxId('');
    setStatus('Active');
    setDialogOpen(true);
  };

  const openEdit = (org: DbNidoOrganizationRow) => {
    setEditing(org);
    setOrgCode(org.org_code);
    setName(org.name);
    setLegalName(org.legal_name ?? '');
    setTaxId(org.tax_id ?? '');
    setStatus(org.status);
    setDialogOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgCode.trim() || !name.trim()) {
      toast.error('Organization code and name are required.');
      return;
    }
    try {
      await upsertNidoOrganization({
        id: editing?.id,
        org_code: orgCode,
        name,
        legal_name: legalName.trim() || null,
        tax_id: taxId.trim() || null,
        status,
      });
      toast.success(editing ? 'NIDO organization updated.' : 'NIDO organization created.');
      setDialogOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save organization.');
    }
  };

  return (
    <div className="max-w-[1280px] space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Organizations</h1>
          <p className="text-sm text-slate-500">
            Separated ownership model: NIDO internal operating entities vs Client tenant
            organizations.
          </p>
        </div>
        {canConfigure && (
          <Button size="sm" onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1.5" /> Add NIDO Entity
          </Button>
        )}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-600" /> NIDO Internal Organizations
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loadError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              <span>{loadError}</span>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                Retry
              </Button>
            </div>
          ) : loading ? (
            <p className="text-sm text-slate-500 py-6 text-center">Loading organizations...</p>
          ) : nidoOrgs.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              No NIDO internal organizations configured yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Legal Name</TableHead>
                  <TableHead>GSTIN / Tax ID</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {nidoOrgs.map((org) => (
                  <TableRow key={org.id}>
                    <TableCell className="font-mono text-xs">{org.org_code}</TableCell>
                    <TableCell className="font-medium">
                      {org.name}{' '}
                      {org.is_default && (
                        <Badge variant="secondary" className="ml-1.5">
                          Default
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>{org.legal_name || '—'}</TableCell>
                    <TableCell>{org.tax_id || '—'}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{org.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {canConfigure && (
                        <Button variant="ghost" size="sm" onClick={() => openEdit(org)}>
                          <Edit className="w-4 h-4" />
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

      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Building2 className="w-4 h-4 text-emerald-600" /> Client Tenant Organizations (
            {clientOrgs.length})
          </CardTitle>
          <Button variant="outline" size="sm" asChild>
            <Link to="/clients">Manage Clients</Link>
          </Button>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-slate-500 mb-3">
            Client organizations remain owned and isolated in `client_organizations` and are never
            merged into internal entities.
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client Name</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>City</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {clientOrgs.slice(0, 10).map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell>{c.category || '—'}</TableCell>
                  <TableCell>{c.city || '—'}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{c.status}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editing ? 'Edit NIDO Organization' : 'Add NIDO Organization'}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-3">
            <div>
              <Label>Organization Code</Label>
              <Input
                value={orgCode}
                onChange={(e) => setOrgCode(e.target.value)}
                placeholder="NIDO-IN"
                required
              />
            </div>
            <div>
              <Label>Display Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div>
              <Label>Legal Name</Label>
              <Input value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            </div>
            <div>
              <Label>GSTIN / Tax ID</Label>
              <Input value={taxId} onChange={(e) => setTaxId(e.target.value)} />
            </div>
            <div>
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as 'Active' | 'Inactive')}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Active">Active</SelectItem>
                  <SelectItem value="Inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
