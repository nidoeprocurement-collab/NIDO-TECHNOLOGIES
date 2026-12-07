// Client Catalog Store — authoritative in-memory cache populated from Supabase
// (`client_catalogue_items`), keyed by clientId.

import type { CatalogProduct, CatalogVariation } from './catalogStore';
import { getPrefix } from './configService';

export interface ClientCatalogEntry {
  productCode: string;
  sku: string;
  name: string;
  category: string;
  subcategory?: string;
  brand?: string;
  tags?: string[];
  productType?: string;
  physicalType?: string;
  roles: string[];
  preferredVendorIds?: string[];
  preference?: string;
  cpc?: string;
  price: string;
  availability: string;
  img: string;
  images?: string[];   // all product images from master catalog
  // enriched from master catalog for Shop display
  description?: string;
  specs?: string[];        // "Key: Value" formatted
  leadTime?: string;
  moq?: number;
  priceNum?: number;
  generalSpecs?: { label: string; value: string }[];
  variations?: CatalogVariation[];
  productNotes?: string;
  videoUrl?: string;
  warranty?: string;
}

const LEGACY_CLIENT_CATALOG_KEYS = ['nido_client_catalogs', 'nido_cpc_counter'] as const;

let inMemoryClientCatalogs: Record<string, ClientCatalogEntry[]> = {};
const hydratedClientCatalogIds = new Set<string>();
let inMemoryCpcCounter = 0;

function cleanupLegacyClientCatalogStorageKeys(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    for (const key of LEGACY_CLIENT_CATALOG_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}

function dispatchClientCatalogUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('clientCatalogUpdated'));
  }
}

export function isClientCatalogHydrated(clientId: string): boolean {
  return hydratedClientCatalogIds.has(clientId);
}

export function resetAuthoritativeClientCatalogCache(clientId?: string): void {
  if (clientId) {
    delete inMemoryClientCatalogs[clientId];
    hydratedClientCatalogIds.delete(clientId);
  } else {
    inMemoryClientCatalogs = {};
    hydratedClientCatalogIds.clear();
    inMemoryCpcCounter = 0;
  }
}

export function getClientCatalog(clientId: string): ClientCatalogEntry[] {
  return (inMemoryClientCatalogs[clientId] || []).map((entry) => ({ ...entry }));
}

export function saveClientCatalog(clientId: string, entries: ClientCatalogEntry[]): void {
  inMemoryClientCatalogs[clientId] = entries.map((entry) => ({ ...entry }));
  hydratedClientCatalogIds.add(clientId);
  cleanupLegacyClientCatalogStorageKeys();
  dispatchClientCatalogUpdated();
}

export function propagateMasterProductUpdateToClientCatalogs(product: CatalogProduct): void {
  const specs: string[] = (product.specifications ?? []).map(
    (s) => `${s.specification}: ${s.value}${s.unit ? ' ' + s.unit : ''}`.trim(),
  );
  const generalSpecs: { label: string; value: string }[] = (product.generalSpecs ?? []).map(
    (s) => ({ label: s.category, value: s.attributeValue }),
  );

  let clientChanged = false;
  for (const clientId of Object.keys(inMemoryClientCatalogs)) {
    inMemoryClientCatalogs[clientId] = inMemoryClientCatalogs[clientId].map((e) => {
      if (e.productCode !== product.masterProductCode) return e;
      clientChanged = true;
      return {
        ...e,
        productCode: product.masterProductCode,
        sku: product.skuCode,
        name: product.productName,
        category: product.category,
        subcategory: product.subcategory,
        brand: product.brand,
        tags: product.tags ?? [],
        productType: product.productType,
        physicalType: product.physicalType,
        img: product.images?.[0] ?? e.img ?? '',
        images: product.images ?? [],
        description: product.description,
        specs,
        generalSpecs,
        productNotes: product.productNotes,
        videoUrl: product.videoUrl,
        warranty: product.warranty,
        variations: product.variations ?? [],
      };
    });
  }
  if (clientChanged) {
    dispatchClientCatalogUpdated();
  }
}

export function removeMasterProductFromClientCatalogs(masterProductCode: string): void {
  let clientChanged = false;
  for (const clientId of Object.keys(inMemoryClientCatalogs)) {
    const before = inMemoryClientCatalogs[clientId].length;
    inMemoryClientCatalogs[clientId] = inMemoryClientCatalogs[clientId].filter(
      (e) => e.productCode !== masterProductCode,
    );
    if (inMemoryClientCatalogs[clientId].length !== before) clientChanged = true;
  }
  if (clientChanged) {
    dispatchClientCatalogUpdated();
  }
}

/** Filters vendor comparison rows to only the client's preferred vendors when configured. */
export function filterVendorComparisonsByPreferred<T extends { vendorId: string }>(
  comps: T[],
  preferredVendorIds?: string[],
): T[] {
  if (!Array.isArray(preferredVendorIds) || preferredVendorIds.length === 0) return comps;
  const allowed = new Set(preferredVendorIds.map((id) => String(id).trim()).filter(Boolean));
  if (allowed.size === 0) return comps;
  return comps.filter((comp) => allowed.has(String(comp.vendorId).trim()));
}

export function addToClientCatalog(clientId: string, newEntries: ClientCatalogEntry[]): void {
  const existing = getClientCatalog(clientId);
  const existingCodes = new Set(existing.map(e => e.productCode));
  const toAdd = newEntries.filter(e => !existingCodes.has(e.productCode));
  saveClientCatalog(clientId, [...existing, ...toAdd]);
}

export function removeFromClientCatalog(clientId: string, productCode: string): void {
  const entries = getClientCatalog(clientId).filter(e => e.productCode !== productCode);
  saveClientCatalog(clientId, entries);
}

// ─── Global CPC sequence counter ─────────────────────────────────────────────
// Mirrors the vendor-side VPC counter: a dedicated localStorage key stores the
// highest CPC number ever issued. Monotonic — never reused, even when entries
// are removed or edited. Bootstrapped from existing entries on first use.

function getClientProductPrefix(): string {
  return getPrefix('clientProductCode') || 'CPC-';
}

function getCpcRegex(): RegExp {
  const escaped = getClientProductPrefix().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}(\\d+)$`, 'i');
}

function readCpcCounter(): number {
  let max = inMemoryCpcCounter;
  for (const entries of Object.values(inMemoryClientCatalogs)) {
    for (const e of entries) {
      const m = getCpcRegex().exec(e.cpc?.trim() ?? '');
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
    }
  }
  inMemoryCpcCounter = max;
  return max;
}

function writeCpcCounter(value: number): void {
  inMemoryCpcCounter = Math.max(inMemoryCpcCounter, value);
}

/**
 * Peek at the current counter value without incrementing it.
 * Use this to compute preview CPC codes for display only —
 * the counter is not advanced, so cancelling wastes nothing.
 */
export function peekCpcCounter(): number {
  return readCpcCounter();
}

/**
 * Reserve `count` sequential CPC codes atomically.
 * The counter is incremented before returning so the same codes
 * are never issued twice, even across separate sessions.
 *
 * Returns an array of strings: ['CPC-00001', 'CPC-00002', …]
 */
export function reserveClientProductCodes(count: number): string[] {
  if (count <= 0) return [];
  const current = readCpcCounter();
  const codes = Array.from({ length: count }, (_, i) =>
    `${getClientProductPrefix()}${String(current + 1 + i).padStart(5, '0')}`
  );
  writeCpcCounter(current + count);
  return codes;
}

/** Convenience wrapper for a single CPC code. */
export function reserveClientProductCode(): string {
  return reserveClientProductCodes(1)[0];
}

/** CPC format regex — exported so the UI can validate user-edited codes. */
// Consumers call this at validation time so a prefix changed in General
// Settings is reflected without a page reload.
export function getClientProductCodeFormatRegex(): RegExp {
  return getCpcRegex();
}

export function updateClientCatalogProductPrice(
  clientId: string,
  productCode: string,
  price: string,
  priceNum: number
): boolean {
  const catalog = getClientCatalog(clientId);
  const idx = catalog.findIndex(e => e.productCode === productCode);
  if (idx === -1) return false;
  catalog[idx] = { ...catalog[idx], price, priceNum };
  saveClientCatalog(clientId, catalog);
  return true;
}
