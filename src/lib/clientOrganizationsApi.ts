import { supabase } from '@/lib/supabase';
import { invokeSupabaseEdgeFunction } from '@/lib/edgeFunctionError';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import { CACHE_STALE_TIMES, getCachedOrFetch, invalidateEgressCache } from '@/lib/egressCache';
import type { StoredClient } from '@/lib/clientStore';

/** Returns the human-readable client code (e.g. CL-00001) and never leaks raw UUIDs to the UI. */
export function getClientDisplayCode(client: { id?: string | null; clientCode?: string | null }): string {
  const code = String(client.clientCode ?? '').trim();
  if (code) return code;
  const id = String(client.id ?? '').trim();
  if (id && !isSupabaseUuid(id)) return id;
  return '—';
}

interface DbClientOrganizationRow {
  id: string;
  client_code: string | null;
  nido_org_id: string | null;
  name: string;
  category: string | null;
  tier: string | null;
  rep_name: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  website: string | null;
  tax_id: string | null;
  pan: string | null;
  billing_address: string | null;
  billing_city: string | null;
  billing_state: string | null;
  billing_pincode: string | null;
  contract_start_date: string | null;
  contract_end_date: string | null;
  status: string;
  archived_at: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export function mapDbClientOrgToStoredClient(row: DbClientOrganizationRow): StoredClient {
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  return {
    ...meta,
    id: String(row.id),
    clientCode: row.client_code ?? undefined,
    name: String(row.name ?? ''),
    category: row.category ?? undefined,
    tier: row.tier ?? undefined,
    rep: row.rep_name ?? undefined,
    email: row.email ?? undefined,
    phone: row.phone ?? undefined,
    mobile: row.mobile ?? undefined,
    website: row.website ?? undefined,
    gstin: row.tax_id ?? (meta.gstin as string | undefined),
    pan: row.pan ?? (meta.pan as string | undefined),
    contractStartDate: row.contract_start_date ?? undefined,
    contractEndDate: row.contract_end_date ?? undefined,
    billingAddress: row.billing_address ?? undefined,
    billingCity: row.billing_city ?? undefined,
    billingState: row.billing_state ?? undefined,
    billingPincode: row.billing_pincode ?? undefined,
    status: row.status === 'Archived' ? 'Archived' : row.status === 'Inactive' ? 'Inactive' : 'Active',
    archivedAt: row.archived_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const CLIENT_ORG_LIST_COLUMNS =
  'id,client_code,nido_org_id,name,category,tier,rep_name,email,phone,mobile,billing_city,status,archived_at,created_at,updated_at';

const CLIENT_ORG_DETAIL_COLUMNS =
  'id,client_code,nido_org_id,name,category,tier,rep_name,email,phone,mobile,website,tax_id,pan,billing_address,billing_city,billing_state,billing_pincode,contract_start_date,contract_end_date,status,archived_at,metadata,created_at,updated_at';

export async function loadClientOrganizationsFromSupabase(force = false): Promise<StoredClient[]> {
  const fromFn = (supabase as unknown as { from?: (table: string) => unknown }).from;
  if (typeof fromFn !== 'function') {
    throw new Error('Supabase database client is unavailable.');
  }

  return getCachedOrFetch(
    'client_organizations:summaries',
    CACHE_STALE_TIMES.CLIENT_SUMMARIES_MS,
    async () => {
      const { data, error } = await supabase
        .from('client_organizations')
        .select(CLIENT_ORG_LIST_COLUMNS)
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(error.message || 'Unable to load client organizations from Supabase.');
      }

      return (Array.isArray(data) ? (data as DbClientOrganizationRow[]) : []).map(
        mapDbClientOrgToStoredClient,
      );
    },
    { force },
  );
}

export interface ClientOrganizationStats {
  total: number;
  active: number;
  pending: number;
  inactive: number;
  premium: number;
}

export async function loadClientOrganizationStatsFromSupabase(force = false): Promise<ClientOrganizationStats> {
  const fromFn = (supabase as unknown as { from?: (table: string) => unknown }).from;
  if (typeof fromFn !== 'function') {
    throw new Error('Supabase database client is unavailable.');
  }

  return getCachedOrFetch(
    'client_organizations:stats',
    CACHE_STALE_TIMES.CLIENT_SUMMARIES_MS,
    async () => {
      const [totalRes, activeRes, pendingRes, inactiveRes, premiumRes] = await Promise.all([
        supabase.from('client_organizations').select('id', { count: 'exact', head: true }).is('archived_at', null),
        supabase.from('client_organizations').select('id', { count: 'exact', head: true }).is('archived_at', null).ilike('status', 'active'),
        supabase.from('client_organizations').select('id', { count: 'exact', head: true }).is('archived_at', null).ilike('status', 'pending'),
        supabase.from('client_organizations').select('id', { count: 'exact', head: true }).is('archived_at', null).ilike('status', 'inactive'),
        supabase.from('client_organizations').select('id', { count: 'exact', head: true }).is('archived_at', null).ilike('tier', 'premium%'),
      ]);
      return {
        total: totalRes.count ?? 0,
        active: activeRes.count ?? 0,
        pending: pendingRes.count ?? 0,
        inactive: inactiveRes.count ?? 0,
        premium: premiumRes.count ?? 0,
      };
    },
    { force },
  );
}

export async function loadClientOrganizationsPageFromSupabase(options: {
  page: number;
  pageSize?: number;
  search?: string;
  status?: string;
  tier?: string;
  archived?: boolean;
  force?: boolean;
}): Promise<{ rows: StoredClient[]; totalCount: number }> {
  const fromFn = (supabase as unknown as { from?: (table: string) => unknown }).from;
  if (typeof fromFn !== 'function') {
    throw new Error('Supabase database client is unavailable.');
  }

  const pageSize = Math.max(1, Math.min(100, options.pageSize ?? 20));
  const page = Math.max(1, options.page);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const search = (options.search || '').trim();
  const status = options.status || 'all';
  const tier = options.tier || 'all';
  const archivedFlag = options.archived === undefined ? 'all' : String(options.archived);

  const cacheKey = `client_organizations:page:${page}:${pageSize}:${status}:${tier}:${archivedFlag}:${search}`;

  return getCachedOrFetch(
    cacheKey,
    CACHE_STALE_TIMES.CLIENT_SUMMARIES_MS,
    async () => {
      let query = supabase
        .from('client_organizations')
        .select(CLIENT_ORG_LIST_COLUMNS, { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(from, to);

      if (options.archived === true) {
        query = query.not('archived_at', 'is', null);
      } else if (options.archived === false) {
        query = query.is('archived_at', null);
      }
      if (status !== 'all') {
        query = query.eq('status', status);
      }
      if (tier !== 'all') {
        query = query.ilike('tier', `${tier}%`);
      }
      if (search) {
        const safe = search.replace(/[%_,]/g, ' ').trim();
        if (safe) {
          query = query.or(`name.ilike.%${safe}%,client_code.ilike.%${safe}%,email.ilike.%${safe}%,rep_name.ilike.%${safe}%`);
        }
      }

      const { data, error, count } = await query;
      if (error) {
        throw new Error(error.message || 'Unable to load client organizations from Supabase.');
      }
      return {
        rows: (Array.isArray(data) ? (data as DbClientOrganizationRow[]) : []).map(
          mapDbClientOrgToStoredClient,
        ),
        totalCount: count ?? 0,
      };
    },
    { force: options.force },
  );
}

export async function loadClientOrganizationByIdFromSupabase(
  clientId: string,
): Promise<StoredClient | null> {
  const fromFn = (supabase as unknown as { from?: (table: string) => unknown }).from;
  if (typeof fromFn !== 'function') {
    throw new Error('Supabase database client is unavailable.');
  }

  const { data, error } = await supabase
    .from('client_organizations')
    .select(CLIENT_ORG_DETAIL_COLUMNS)
    .eq('id', clientId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to load client organization from Supabase.');
  }

  if (!data) return null;
  return mapDbClientOrgToStoredClient(data as DbClientOrganizationRow);
}

export async function createClientOrganizationWithAdminInSupabase(input: {
  clientName: string;
  adminName: string;
  adminEmail: string;
  phone?: string;
  category?: string;
  tier?: string;
  repName?: string;
}): Promise<{ client_id: string; client_code?: string; client_user_id?: string }> {
  invalidateEgressCache('client_organizations');
  return invokeSupabaseEdgeFunction<{
    success: boolean;
    client_id: string;
    client_code?: string;
    client_user_id?: string;
  }>(
    'provision-client-access',
    {
      action: 'create_client_organization_admin',
      client_name: input.clientName,
      name: input.adminName,
      email: input.adminEmail,
      phone: input.phone || undefined,
      category: input.category || undefined,
      tier: input.tier || undefined,
      rep_name: input.repName || undefined,
    },
    'Unable to provision client organization and initial admin.',
  );
}

export async function updateClientOrganizationInSupabase(
  clientId: string,
  patch: Partial<{
    name: string;
    category: string | null;
    tier: string | null;
    rep_name: string | null;
    email: string | null;
    phone: string | null;
    mobile: string | null;
    website: string | null;
    tax_id: string | null;
    pan: string | null;
    billing_address: string | null;
    billing_city: string | null;
    billing_state: string | null;
    billing_pincode: string | null;
    contract_start_date: string | null;
    contract_end_date: string | null;
    status: 'Active' | 'Inactive' | 'Archived';
    archived_at: string | null;
    metadata: Record<string, unknown>;
  }>,
): Promise<StoredClient> {
  const { data, error } = await supabase
    .from('client_organizations')
    .update(patch)
    .eq('id', clientId)
    .select(
      'id,client_code,nido_org_id,name,category,tier,rep_name,email,phone,mobile,website,tax_id,pan,billing_address,billing_city,billing_state,billing_pincode,contract_start_date,contract_end_date,status,archived_at,metadata,created_at,updated_at',
    )
    .single();

  if (error) {
    throw new Error(error.message || 'Unable to update client organization.');
  }

  invalidateEgressCache('client_organizations');
  return mapDbClientOrgToStoredClient(data as DbClientOrganizationRow);
}

