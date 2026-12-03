import { useEffect, useState } from 'react';
import { Edit, MapPin, Plus } from 'lucide-react';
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
  fetchOrganizationLocations,
  upsertOrganizationLocation,
  type DbNidoOrganizationRow,
  type DbOrganizationLocationRow,
} from '@/lib/stage6lOperationalApi';

export default function LocationsPage() {
  const { user, isNidoAdmin, isClientPortalUser, authContext } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();
  const isInternal = isNidoAdmin && !isClientPortalUser;
  const isSystemOwner = isSuperAdmin || Boolean(authContext?.role?.is_system_owner);
  const canManage = Boolean(
    isSystemOwner ||
      hasPermission('configuration', 'configure') ||
      (!isInternal && user?.role === 'Client Admin'),
  );

  const [locations, setLocations] = useState<DbOrganizationLocationRow[]>([]);
  const [nidoOrgs, setNidoOrgs] = useState<DbNidoOrganizationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DbOrganizationLocationRow | null>(null);

  const [scopeType, setScopeType] = useState<'nido_org' | 'client_org'>(
    isInternal ? 'nido_org' : 'client_org',
  );
  const [nidoOrgId, setNidoOrgId] = useState('');
  const [clientId, setClientId] = useState(user?.clientId ?? '');
  const [locationCode, setLocationCode] = useState('');
  const [name, setName] = useState('');
  const [addressLine1, setAddressLine1] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [pincode, setPincode] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [status, setStatus] = useState<'Active' | 'Inactive'>('Active');

  const clientOrgs = getClients();

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [locs, orgs] = await Promise.all([
        fetchOrganizationLocations(),
        isInternal ? fetchNidoOrganizations().catch(() => []) : Promise.resolve([]),
      ]);
      setLocations(locs);
      setNidoOrgs(orgs);
      if (orgs.length > 0 && !nidoOrgId) {
        setNidoOrgId(orgs[0].id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load locations.';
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
    setLocationCode('');
    setName('');
    setAddressLine1('');
    setCity('');
    setStateName('');
    setPincode('');
    setContactName('');
    setContactEmail('');
    setContactPhone('');
    setStatus('Active');
    setDialogOpen(true);
  };

  const openEdit = (loc: DbOrganizationLocationRow) => {
    setEditing(loc);
    setScopeType(loc.scope_type);
    setNidoOrgId(loc.nido_org_id ?? '');
    setClientId(loc.client_id ?? '');
    setLocationCode(loc.location_code);
    setName(loc.name);
    setAddressLine1(loc.address_line1);
    setCity(loc.city);
    setStateName(loc.state);
    setPincode(loc.pincode);
    setContactName(loc.contact_name);
    setContactEmail(loc.contact_email);
    setContactPhone(loc.contact_phone);
    setStatus(loc.status);
    setDialogOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locationCode.trim() || !name.trim()) {
      toast.error('Location code and name are required.');
      return;
    }
    try {
      await upsertOrganizationLocation({
        id: editing?.id,
        scope_type: isInternal ? scopeType : 'client_org',
        nido_org_id: isInternal && scopeType === 'nido_org' ? nidoOrgId || null : null,
        client_id: !isInternal ? user?.clientId ?? null : scopeType === 'client_org' ? clientId || null : null,
        location_code: locationCode,
        name,
        address_line1: addressLine1,
        city,
        state: stateName,
        pincode,
        contact_name: contactName,
        contact_email: contactEmail,
        contact_phone: contactPhone,
        status,
      });
      toast.success(editing ? 'Location updated.' : 'Location created.');
      setDialogOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save location.');
    }
  };

  return (
    <div className="max-w-[1280px] space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Locations</h1>
          <p className="text-sm text-slate-500">
            Organization-scoped offices and branches with strict tenant isolation.
          </p>
        </div>
        {canManage && (
          <Button size="sm" onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1.5" /> Add Location
          </Button>
        )}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <MapPin className="w-4 h-4 text-blue-600" /> Authorized Locations ({locations.length})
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
            <p className="text-sm text-slate-500 py-8 text-center">Loading locations...</p>
          ) : locations.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">No locations configured yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Location Name</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>City / State</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {locations.map((loc) => (
                  <TableRow key={loc.id}>
                    <TableCell className="font-mono text-xs">{loc.location_code}</TableCell>
                    <TableCell className="font-medium">{loc.name}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {loc.scope_type === 'nido_org' ? 'NIDO Internal' : 'Client Org'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {[loc.city, loc.state].filter(Boolean).join(', ') || '—'}
                    </TableCell>
                    <TableCell>{loc.contact_name || loc.contact_email || '—'}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{loc.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {canManage && (
                        <Button variant="ghost" size="sm" onClick={() => openEdit(loc)}>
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

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit Location' : 'Add Location'}</DialogTitle>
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
                <Label>Location Code</Label>
                <Input
                  value={locationCode}
                  onChange={(e) => setLocationCode(e.target.value)}
                  placeholder="BLR-HQ"
                  required
                />
              </div>
              <div>
                <Label>Location Name</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Bengaluru HQ"
                  required
                />
              </div>
            </div>

            <div>
              <Label>Address</Label>
              <Input value={addressLine1} onChange={(e) => setAddressLine1(e.target.value)} />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label>City</Label>
                <Input value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div>
                <Label>State</Label>
                <Input value={stateName} onChange={(e) => setStateName(e.target.value)} />
              </div>
              <div>
                <Label>Pincode</Label>
                <Input value={pincode} onChange={(e) => setPincode(e.target.value)} />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label>Contact Name</Label>
                <Input value={contactName} onChange={(e) => setContactName(e.target.value)} />
              </div>
              <div>
                <Label>Email</Label>
                <Input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                />
              </div>
              <div>
                <Label>Phone</Label>
                <Input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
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
              <Button type="submit">Save Location</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
