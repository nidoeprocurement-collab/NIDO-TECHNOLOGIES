import { useEffect, useState } from 'react';
import { Edit, Plus, Users } from 'lucide-react';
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
  fetchOrganizationDepartments,
  fetchOrganizationLocations,
  upsertOrganizationDepartment,
  type DbNidoOrganizationRow,
  type DbOrganizationDepartmentRow,
  type DbOrganizationLocationRow,
} from '@/lib/stage6lOperationalApi';

export default function DepartmentsPage() {
  const { user, isNidoAdmin, isClientPortalUser, authContext } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();
  const isInternal = isNidoAdmin && !isClientPortalUser;
  const isSystemOwner = isSuperAdmin || Boolean(authContext?.role?.is_system_owner);
  const canManage = Boolean(
    isSystemOwner ||
    hasPermission('configuration', 'configure') ||
    hasPermission('users', 'edit') ||
    (!isInternal && user?.role === 'Client Admin'),
  );

  const [departments, setDepartments] = useState<DbOrganizationDepartmentRow[]>([]);
  const [locations, setLocations] = useState<DbOrganizationLocationRow[]>([]);
  const [nidoOrgs, setNidoOrgs] = useState<DbNidoOrganizationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DbOrganizationDepartmentRow | null>(null);

  const [scopeType, setScopeType] = useState<'nido_org' | 'client_org'>(
    isInternal ? 'nido_org' : 'client_org',
  );
  const [nidoOrgId, setNidoOrgId] = useState('');
  const [clientId, setClientId] = useState(user?.clientId ?? '');
  const [locationId, setLocationId] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [name, setName] = useState('');
  const [headName, setHeadName] = useState('');
  const [status, setStatus] = useState<'Active' | 'Inactive'>('Active');

  const clientOrgs = getClients();

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [depts, locs, orgs] = await Promise.all([
        fetchOrganizationDepartments(),
        fetchOrganizationLocations(),
        isInternal ? fetchNidoOrganizations().catch(() => []) : Promise.resolve([]),
      ]);
      setDepartments(depts);
      setLocations(locs);
      setNidoOrgs(orgs);
      if (orgs.length > 0 && !nidoOrgId) setNidoOrgId(orgs[0].id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load departments.';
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
    setScopeType(isInternal ? 'nido_org' : 'client_org');
    setLocationId('');
    setDeptCode('');
    setName('');
    setHeadName('');
    setStatus('Active');
    setDialogOpen(true);
  };

  const openEdit = (d: DbOrganizationDepartmentRow) => {
    setEditing(d);
    setScopeType(d.scope_type);
    setNidoOrgId(d.nido_org_id ?? '');
    setClientId(d.client_id ?? '');
    setLocationId(d.location_id ?? '');
    setDeptCode(d.department_code);
    setName(d.name);
    setHeadName(d.head_name);
    setStatus(d.status);
    setDialogOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptCode.trim() || !name.trim()) {
      toast.error('Department code and name are required.');
      return;
    }
    try {
      await upsertOrganizationDepartment({
        id: editing?.id,
        scope_type: isInternal ? scopeType : 'client_org',
        nido_org_id: isInternal && scopeType === 'nido_org' ? nidoOrgId || null : null,
        client_id: !isInternal ? user?.clientId ?? null : scopeType === 'client_org' ? clientId || null : null,
        location_id: locationId || null,
        department_code: deptCode,
        name,
        head_name: headName.trim(),
        status,
      });
      toast.success(editing ? 'Department updated.' : 'Department created.');
      setDialogOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save department.');
    }
  };

  return (
    <div className="max-w-[1280px] space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Departments</h1>
          <p className="text-sm text-slate-500">
            Manage organization departments, optional location mapping, and department heads.
            Role privileges remain governed by RBAC.
          </p>
        </div>
        {canManage && (
          <Button size="sm" onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1.5" /> Add Department
          </Button>
        )}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-600" /> Departments ({departments.length})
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
            <p className="text-sm text-slate-500 py-8 text-center">Loading departments...</p>
          ) : departments.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              No departments configured yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Department Name</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Department Head</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {departments.map((d) => {
                  const locName = locations.find((l) => l.id === d.location_id)?.name;
                  return (
                    <TableRow key={d.id}>
                      <TableCell className="font-mono text-xs">{d.department_code}</TableCell>
                      <TableCell className="font-medium">{d.name}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">
                          {d.scope_type === 'nido_org' ? 'NIDO Internal' : 'Client Org'}
                        </Badge>
                      </TableCell>
                      <TableCell>{locName || 'All Locations'}</TableCell>
                      <TableCell>{d.head_name || '—'}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{d.status}</Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {canManage && (
                          <Button variant="ghost" size="sm" onClick={() => openEdit(d)}>
                            <Edit className="w-4 h-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit Department' : 'Add Department'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-3">
            {isInternal && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Scope</Label>
                  <Select
                    value={scopeType}
                    onValueChange={(v) => setScopeType(v as 'nido_org' | 'client_org')}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="nido_org">NIDO Internal</SelectItem>
                      <SelectItem value="client_org">Client Organization</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Organization</Label>
                  {scopeType === 'nido_org' ? (
                    <Select value={nidoOrgId} onValueChange={setNidoOrgId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select NIDO org" />
                      </SelectTrigger>
                      <SelectContent>
                        {nidoOrgs.map((o) => (
                          <SelectItem key={o.id} value={o.id}>
                            {o.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Select value={clientId} onValueChange={setClientId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select Client" />
                      </SelectTrigger>
                      <SelectContent>
                        {clientOrgs.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Department Code</Label>
                <Input
                  value={deptCode}
                  onChange={(e) => setDeptCode(e.target.value)}
                  placeholder="FIN-OPS"
                  required
                />
              </div>
              <div>
                <Label>Department Name</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Finance & Accounts"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Location (Optional)</Label>
                <Select
                  value={locationId || 'none'}
                  onValueChange={(v) => setLocationId(v === 'none' ? '' : v)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="All Locations" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">All Locations</SelectItem>
                    {locations
                      .filter((l) => l.scope_type === scopeType)
                      .map((l) => (
                        <SelectItem key={l.id} value={l.id}>
                          {l.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Department Head</Label>
                <Input
                  value={headName}
                  onChange={(e) => setHeadName(e.target.value)}
                  placeholder="Head full name"
                />
              </div>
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
              <Button type="submit">Save Department</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
