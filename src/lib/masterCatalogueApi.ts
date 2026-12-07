import { supabase } from '@/lib/supabase';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import {
  getCatalogProducts,
  isCatalogHydrated,
  normalizeCatalogProductName,
  setCatalogProductsCache,
  type CatalogProduct,
  type CatalogSpec,
  type CatalogVariation,
  type GeneralSpec,
} from '@/lib/catalogStore';
import { formatAuditDate, type CatalogAuditLog } from '@/lib/catalogAuditStore';

interface DbMasterCatalogueRow {
  id: string;
  master_product_code: string;
  sku_code: string | null;
  product_name: string;
  product_type: string | null;
  physical_type: string | null;
  category: string | null;
  subcategory: string | null;
  brand: string | null;
  tags: string[] | null;
  description: string | null;
  specifications: CatalogSpec[] | null;
  general_specs: GeneralSpec[] | null;
  variations: CatalogVariation[] | null;
  product_notes: string | null;
  video_url: string | null;
  images: string[] | null;
  publish_status: string | null;
  hsn_code: string | null;
  gst_percentage: number | string | null;
  initial_stock: number | null;
  min_stock_threshold: number | null;
  price: number | string | null;
  moq: number | null;
  lead_time: string | null;
  warranty: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

interface DbMasterCatalogueAuditRow {
  id: string;
  item_id: string | null;
  legacy_item_id: string | null;
  event: string;
  detail: string | null;
  item_name: string | null;
  sku: string | null;
  actor_name: string | null;
  status: string | null;
  previous_value: string | null;
  new_value: string | null;
  created_at: string;
}

const LOCAL_CATALOG_MIGRATED_KEY = 'nido_master_catalogue_supabase_migrated_v1';

const SELECT_COLUMNS =
  'id,master_product_code,sku_code,product_name,product_type,physical_type,category,subcategory,brand,tags,description,specifications,general_specs,variations,product_notes,video_url,images,publish_status,hsn_code,gst_percentage,initial_stock,min_stock_threshold,price,moq,lead_time,warranty,metadata,created_at,updated_at';

export function mapDbMasterCatalogueRowToProduct(row: DbMasterCatalogueRow): CatalogProduct {
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const publishStatus =
    row.publish_status === 'published' ||
    row.publish_status === 'pending' ||
    row.publish_status === 'archived' ||
    row.publish_status === 'draft'
      ? row.publish_status
      : 'draft';

  return {
    ...meta,
    id: String(row.id),
    masterProductCode: String(row.master_product_code ?? ''),
    skuCode: String(row.sku_code ?? ''),
    productName: String(row.product_name ?? ''),
    productType: String(row.product_type ?? 'Product'),
    physicalType: String(row.physical_type ?? 'Physical Product'),
    category: String(row.category ?? ''),
    subcategory: String(row.subcategory ?? ''),
    brand: String(row.brand ?? ''),
    tags: Array.isArray(row.tags) ? row.tags : [],
    description: String(row.description ?? ''),
    specifications: Array.isArray(row.specifications) ? row.specifications : [],
    generalSpecs: Array.isArray(row.general_specs) ? row.general_specs : [],
    variations: Array.isArray(row.variations) ? row.variations : [],
    productNotes: String(row.product_notes ?? ''),
    videoUrl: String(row.video_url ?? ''),
    images: Array.isArray(row.images) ? row.images : [],
    publishStatus,
    hsnCode: String(row.hsn_code ?? ''),
    gstPercentage: Number(row.gst_percentage) || 0,
    initialStock: Number(row.initial_stock) || 0,
    minStockThreshold: Number(row.min_stock_threshold) || 0,
    price: Number(row.price) || 0,
    moq: Number(row.moq) || 0,
    leadTime: String(row.lead_time ?? ''),
    warranty: String(row.warranty ?? ''),
  };
}

function buildDbPayload(product: CatalogProduct) {
  const rec = product as unknown as Record<string, unknown>;
  const metadata: Record<string, unknown> = {};
  for (const key of [
    'dimensionL',
    'dimensionW',
    'dimensionH',
    'dimUnit',
    'weight',
    'weightUnit',
    'customsDeclaration',
    'discountPrice',
  ]) {
    if (rec[key] !== undefined && rec[key] !== '') {
      metadata[key] = rec[key];
    }
  }

  return {
    sku_code: String(product.skuCode ?? '').trim(),
    product_name: String(product.productName ?? '').trim(),
    product_type: String(product.productType ?? 'Product').trim() || 'Product',
    physical_type: String(product.physicalType ?? 'Physical Product').trim() || 'Physical Product',
    category: String(product.category ?? '').trim(),
    subcategory: String(product.subcategory ?? '').trim(),
    brand: String(product.brand ?? '').trim(),
    tags: Array.isArray(product.tags) ? product.tags : [],
    description: String(product.description ?? ''),
    specifications: Array.isArray(product.specifications) ? product.specifications : [],
    general_specs: Array.isArray(product.generalSpecs) ? product.generalSpecs : [],
    variations: Array.isArray(product.variations) ? product.variations : [],
    product_notes: String(product.productNotes ?? ''),
    video_url: String(product.videoUrl ?? '').trim(),
    images: Array.isArray(product.images) ? product.images : [],
    publish_status: product.publishStatus ?? 'draft',
    hsn_code: String(product.hsnCode ?? '').trim(),
    gst_percentage: Math.min(100, Math.max(0, Number(product.gstPercentage) || 0)),
    initial_stock: Math.max(0, Math.trunc(Number(product.initialStock) || 0)),
    min_stock_threshold: Math.max(0, Math.trunc(Number(product.minStockThreshold) || 0)),
    price: Math.max(0, Number(product.price) || 0),
    moq: Math.max(0, Math.trunc(Number(product.moq) || 0)),
    lead_time: String(product.leadTime ?? ''),
    warranty: String(product.warranty ?? ''),
    metadata,
  };
}

function assertSupabaseFrom() {
  const fromFn = (supabase as unknown as { from?: (table: string) => unknown }).from;
  if (typeof fromFn !== 'function') {
    throw new Error('Supabase database client is unavailable.');
  }
}

const MASTER_CATALOGUE_BATCH_SIZE = 1000;
let inFlightMasterCataloguePromise: Promise<CatalogProduct[]> | null = null;

export async function hydrateMasterCatalogueFromSupabase(force = false): Promise<CatalogProduct[]> {
  if (!force && isCatalogHydrated()) {
    return getCatalogProducts();
  }
  if (!force && inFlightMasterCataloguePromise) {
    return inFlightMasterCataloguePromise;
  }
  inFlightMasterCataloguePromise = loadMasterCatalogueFromSupabase().finally(() => {
    inFlightMasterCataloguePromise = null;
  });
  return inFlightMasterCataloguePromise;
}

export async function loadMasterCatalogueFromSupabase(): Promise<CatalogProduct[]> {
  assertSupabaseFrom();
  const allRows: DbMasterCatalogueRow[] = [];
  let from = 0;

  while (true) {
    const query = supabase
      .from('master_catalogue_items')
      .select(SELECT_COLUMNS)
      .order('created_at', { ascending: false }) as unknown as {
      range?: (start: number, end: number) => Promise<{ data: DbMasterCatalogueRow[] | null; error: { message?: string } | null }>;
    } & Promise<{ data: DbMasterCatalogueRow[] | null; error: { message?: string } | null }>;

    const paginatedQuery = typeof query.range === 'function' ? query.range(from, from + MASTER_CATALOGUE_BATCH_SIZE - 1) : query;
    const { data, error } = await paginatedQuery;

    if (error) {
      throw new Error(error.message || 'Unable to load master catalogue from Supabase.');
    }

    const batch = Array.isArray(data) ? (data as DbMasterCatalogueRow[]) : [];
    allRows.push(...batch);

    if (typeof query.range !== 'function' || batch.length < MASTER_CATALOGUE_BATCH_SIZE) {
      break;
    }
    from += MASTER_CATALOGUE_BATCH_SIZE;
  }

  const mapped = allRows.map(mapDbMasterCatalogueRowToProduct);
  setCatalogProductsCache(mapped);
  return mapped;
}

export async function loadMasterCatalogueItemByIdFromSupabase(
  itemId: string,
): Promise<CatalogProduct | null> {
  if (!isSupabaseUuid(itemId)) return null;
  assertSupabaseFrom();

  const { data, error } = await supabase
    .from('master_catalogue_items')
    .select(SELECT_COLUMNS)
    .eq('id', itemId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to load master catalogue item from Supabase.');
  }

  if (!data) return null;
  return mapDbMasterCatalogueRowToProduct(data as DbMasterCatalogueRow);
}

export async function createMasterCatalogueItemInSupabase(
  product: CatalogProduct,
): Promise<CatalogProduct> {
  assertSupabaseFrom();
  const payload = buildDbPayload(product);
  if (!payload.product_name) {
    throw new Error('Product name is required.');
  }

  const insertPayload = {
    ...payload,
    ...(product.masterProductCode?.trim()
      ? { master_product_code: product.masterProductCode.trim() }
      : {}),
  };

  const { data, error } = await supabase
    .from('master_catalogue_items')
    .insert(insertPayload)
    .select(SELECT_COLUMNS)
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error(`Product duplication found: "${payload.product_name}" already exists in the master catalog.`);
    }
    throw new Error(error.message || 'Unable to create master catalogue item.');
  }

  return mapDbMasterCatalogueRowToProduct(data as DbMasterCatalogueRow);
}

export async function updateMasterCatalogueItemInSupabase(
  product: CatalogProduct,
): Promise<CatalogProduct> {
  if (!isSupabaseUuid(product.id)) {
    throw new Error('Valid Supabase item ID is required to update.');
  }
  assertSupabaseFrom();
  const payload = buildDbPayload(product);
  if (!payload.product_name) {
    throw new Error('Product name is required.');
  }

  const { data, error } = await supabase
    .from('master_catalogue_items')
    .update(payload)
    .eq('id', product.id)
    .select(SELECT_COLUMNS)
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error(`Product duplication found: "${payload.product_name}" already exists in the master catalog.`);
    }
    throw new Error(error.message || 'Unable to update master catalogue item.');
  }

  return mapDbMasterCatalogueRowToProduct(data as DbMasterCatalogueRow);
}

export async function getVendorAssignedMasterItemIds(
  itemIds: string[],
): Promise<Set<string>> {
  const uuidIds = itemIds.filter(isSupabaseUuid);
  if (uuidIds.length === 0) return new Set();
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('vendor_products')
    .select('master_catalogue_item_id')
    .in('master_catalogue_item_id', uuidIds);
  if (error) {
    throw new Error(error.message || 'Unable to verify vendor product assignments.');
  }
  return new Set(
    (Array.isArray(data) ? data : [])
      .map((row) => String((row as { master_catalogue_item_id?: string }).master_catalogue_item_id ?? '').trim())
      .filter(Boolean),
  );
}

export async function archiveMasterCatalogueItemInSupabase(
  itemId: string,
): Promise<CatalogProduct> {
  if (!isSupabaseUuid(itemId)) {
    throw new Error('Valid Supabase item ID is required to archive.');
  }
  assertSupabaseFrom();
  const assignedIds = await getVendorAssignedMasterItemIds([itemId]);
  if (assignedIds.has(itemId)) {
    throw new Error('Cannot archive product because it is currently assigned to one or more vendor products.');
  }
  const { data, error } = await supabase
    .from('master_catalogue_items')
    .update({ publish_status: 'archived' })
    .eq('id', itemId)
    .select(SELECT_COLUMNS)
    .single();

  if (error) {
    throw new Error(error.message || 'Unable to archive master catalogue item.');
  }

  return mapDbMasterCatalogueRowToProduct(data as DbMasterCatalogueRow);
}

export async function deleteMasterCatalogueItemInSupabase(itemId: string): Promise<void> {
  if (!isSupabaseUuid(itemId)) {
    throw new Error('Valid Supabase item ID is required to delete.');
  }
  assertSupabaseFrom();
  const { error } = await supabase
    .from('master_catalogue_items')
    .delete()
    .eq('id', itemId);

  if (error) {
    throw new Error(error.message || 'Unable to delete master catalogue item.');
  }
}

const AUDIT_LOG_SELECT_COLUMNS =
  'id,item_id,legacy_item_id,event,detail,item_name,sku,actor_name,status,previous_value,new_value,created_at';

function normalizeAuditStatus(status: unknown): CatalogAuditLog['status'] {
  return status === 'Approved' ||
    status === 'Pending' ||
    status === 'Rejected' ||
    status === 'Draft' ||
    status === 'Archived' ||
    status === 'Updated' ||
    status === 'Deleted'
    ? status
    : 'Updated';
}

function mapAuditRowToCatalogAuditLog(row: DbMasterCatalogueAuditRow): CatalogAuditLog {
  const createdAtDate = row.created_at ? new Date(row.created_at) : null;
  const timestamp = createdAtDate && !Number.isNaN(createdAtDate.getTime()) ? createdAtDate.getTime() : 0;
  return {
    id: String(row.id),
    event: String(row.event ?? 'Updated'),
    detail: String(row.detail ?? ''),
    itemId: row.item_id ?? row.legacy_item_id ?? undefined,
    itemName: row.item_name ?? undefined,
    sku: row.sku ?? undefined,
    user: row.actor_name?.trim() || 'Internal User',
    date: createdAtDate ? formatAuditDate(createdAtDate) : '',
    timestamp,
    status: normalizeAuditStatus(row.status),
    previousValue: row.previous_value ?? undefined,
    newValue: row.new_value ?? undefined,
  };
}

async function resolveCurrentAuditActor(explicitActorName?: string): Promise<{
  actorName: string;
  actorAuthUserId: string | null;
}> {
  const trimmedExplicit = explicitActorName?.trim();
  let actorAuthUserId: string | null = null;
  let authEmail: string | null = null;
  let authMetaName: string | null = null;

  try {
    if (supabase?.auth?.getUser) {
      const { data } = await supabase.auth.getUser();
      const authUser = data?.user;
      if (authUser) {
        actorAuthUserId = authUser.id ?? null;
        authEmail = authUser.email ?? null;
        const meta = (authUser.user_metadata ?? {}) as Record<string, unknown>;
        if (typeof meta.full_name === 'string' && meta.full_name.trim()) {
          authMetaName = meta.full_name.trim();
        } else if (typeof meta.name === 'string' && meta.name.trim()) {
          authMetaName = meta.name.trim();
        }
      }
    }
  } catch {
    // Ignore auth lookup errors and fall back cleanly
  }

  if (trimmedExplicit) {
    return { actorName: trimmedExplicit, actorAuthUserId };
  }

  if (actorAuthUserId && typeof supabase?.from === 'function') {
    try {
      const { data: profile } = await supabase
        .from('nido_users')
        .select('name, nido_roles(name)')
        .eq('auth_user_id', actorAuthUserId)
        .maybeSingle();

      const profileRow = profile as {
        name?: string | null;
        nido_roles?: { name?: string | null } | Array<{ name?: string | null }> | null;
      } | null;
      const profileName = profileRow?.name?.trim();
      const roleObj = Array.isArray(profileRow?.nido_roles) ? profileRow?.nido_roles[0] : profileRow?.nido_roles;
      const roleName = roleObj?.name?.trim();
      if (profileName) {
        return {
          actorName: roleName ? `${profileName} (${roleName})` : profileName,
          actorAuthUserId,
        };
      }
    } catch {
      // Ignore profile lookup errors and fall back to auth metadata/email
    }
  }

  return {
    actorName: authMetaName || authEmail || 'Internal User',
    actorAuthUserId,
  };
}

export async function loadMasterCatalogueAuditLogsFromSupabase(): Promise<CatalogAuditLog[]> {
  assertSupabaseFrom();
  const { data, error } = await supabase
    .from('master_catalogue_audit_logs')
    .select(AUDIT_LOG_SELECT_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(500);

  if (error) {
    throw new Error(error.message || 'Unable to load master catalogue audit logs.');
  }

  return (Array.isArray(data) ? (data as DbMasterCatalogueAuditRow[]) : []).map(mapAuditRowToCatalogAuditLog);
}

export async function addMasterCatalogueAuditLogInSupabase(entry: {
  itemId?: string;
  event: string;
  detail: string;
  itemName?: string;
  sku?: string;
  actorName?: string;
  status: CatalogAuditLog['status'];
  previousValue?: string;
  newValue?: string;
}): Promise<CatalogAuditLog> {
  assertSupabaseFrom();
  const isUuid = Boolean(entry.itemId && isSupabaseUuid(entry.itemId));
  const { actorName, actorAuthUserId } = await resolveCurrentAuditActor(entry.actorName);

  const insertQuery = supabase.from('master_catalogue_audit_logs').insert({
    item_id: isUuid ? entry.itemId : null,
    legacy_item_id: !isUuid && entry.itemId ? entry.itemId : null,
    event: entry.event,
    detail: entry.detail,
    item_name: entry.itemName ?? null,
    sku: entry.sku ?? null,
    actor_auth_user_id: actorAuthUserId,
    actor_name: actorName,
    status: entry.status,
    previous_value: entry.previousValue ?? null,
    new_value: entry.newValue ?? null,
  });

  if (typeof (insertQuery as { select?: unknown }).select === 'function') {
    const { data, error } = await (insertQuery as {
      select: (columns: string) => {
        single: () => Promise<{ data: DbMasterCatalogueAuditRow | null; error: { message?: string } | null }>;
      };
    })
      .select(AUDIT_LOG_SELECT_COLUMNS)
      .single();

    if (error) {
      throw new Error(error.message || 'Unable to write master catalogue audit log.');
    }
    if (data) {
      return mapAuditRowToCatalogAuditLog(data);
    }
  } else {
    const { error } = await (insertQuery as Promise<{ error: { message?: string } | null }>);
    if (error) {
      throw new Error(error.message || 'Unable to write master catalogue audit log.');
    }
  }

  const now = new Date();
  return {
    id: `cal-sb-${now.getTime()}`,
    event: entry.event,
    detail: entry.detail,
    itemId: entry.itemId,
    itemName: entry.itemName,
    sku: entry.sku,
    user: actorName,
    date: formatAuditDate(now),
    timestamp: now.getTime(),
    status: entry.status,
    previousValue: entry.previousValue,
    newValue: entry.newValue,
  };
}

export async function deleteMasterCatalogueAuditLogInSupabase(logId: string): Promise<void> {
  if (!isSupabaseUuid(logId)) return;
  assertSupabaseFrom();
  const { error } = await supabase
    .from('master_catalogue_audit_logs')
    .delete()
    .eq('id', logId);
  if (error) {
    throw new Error(error.message || 'Unable to delete master catalogue audit log.');
  }
}

/**
 * Idempotently migrates valid non-seed localStorage catalogue records into
 * Supabase without overwriting existing Supabase rows.
 */
export async function migrateLocalCatalogToSupabaseIfNeeded(): Promise<{
  migrated: number;
  skipped: number;
}> {
  if (typeof window === 'undefined') return { migrated: 0, skipped: 0 };
  if (localStorage.getItem(LOCAL_CATALOG_MIGRATED_KEY) === 'done') {
    return { migrated: 0, skipped: 0 };
  }

  const localProducts = getCatalogProducts().filter(
    (p) =>
      !String(p.id).startsWith('seed-') &&
      !isSupabaseUuid(p.id) &&
      String(p.productName ?? '').trim().length > 0 &&
      p.productName.trim() !== 'Untitled Product',
  );

  if (localProducts.length === 0) {
    localStorage.setItem(LOCAL_CATALOG_MIGRATED_KEY, 'done');
    return { migrated: 0, skipped: 0 };
  }

  const remoteExisting = await loadMasterCatalogueFromSupabase();
  const existingNames = new Set(
    remoteExisting.map((p) => normalizeCatalogProductName(p.productName)),
  );
  const existingCodes = new Set(
    remoteExisting.map((p) => String(p.masterProductCode ?? '').trim()).filter(Boolean),
  );

  let migrated = 0;
  let skipped = 0;

  for (const localProduct of localProducts) {
    const normName = normalizeCatalogProductName(localProduct.productName);
    const code = String(localProduct.masterProductCode ?? '').trim();
    if (!normName || existingNames.has(normName) || (code && existingCodes.has(code))) {
      skipped += 1;
      continue;
    }

    try {
      const created = await createMasterCatalogueItemInSupabase(localProduct);
      existingNames.add(normalizeCatalogProductName(created.productName));
      if (created.masterProductCode) existingCodes.add(created.masterProductCode);
      migrated += 1;
    } catch {
      skipped += 1;
    }
  }

  localStorage.setItem(LOCAL_CATALOG_MIGRATED_KEY, 'done');
  return { migrated, skipped };
}
