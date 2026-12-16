/**
 * Lightweight, tenant-scoped request deduplication and stale-time cache
 * for Supabase queries.
 *
 * Security invariants:
 * - Cache keys MUST include tenant/user scope via `getCacheScopeKey()`.
 * - All caches MUST be cleared on logout (`clearAllEgressCaches()`) and
 *   when switching client/impersonation context.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const dataCache = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

let currentScope = 'anon';

export const CACHE_STALE_TIMES = {
  PRODUCT_CATEGORIES_MS: 30 * 60 * 1000, // 30 minutes
  MASTER_CATALOGUE_MS: 5 * 60 * 1000, // 5 minutes
  VENDOR_SUMMARIES_MS: 10 * 60 * 1000, // 10 minutes
  CLIENT_SUMMARIES_MS: 10 * 60 * 1000, // 10 minutes
  ORG_SETTINGS_MS: 10 * 60 * 1000, // 10 minutes
  INVOICE_SUMMARIES_MS: 2 * 60 * 1000, // 2 minutes
  PROCUREMENT_ORDER_SUMMARIES_MS: 2 * 60 * 1000, // 2 minutes
  PURCHASE_ORDER_SUMMARIES_MS: 2 * 60 * 1000, // 2 minutes
  AUTH_CONTEXT_MS: 60 * 1000, // 1 minute
} as const;

export function setEgressCacheScope(userId?: string | null, clientId?: string | null, impersonatedClientId?: string | null): void {
  const nextScope = [
    userId || 'anon',
    clientId || 'internal',
    impersonatedClientId || 'none',
  ].join(':');
  if (nextScope !== currentScope) {
    dataCache.clear();
    inFlightRequests.clear();
    currentScope = nextScope;
  }
}

export function getEgressCacheScope(): string {
  return currentScope;
}

export function clearAllEgressCaches(): void {
  dataCache.clear();
  inFlightRequests.clear();
  currentScope = 'anon';
}

export function invalidateEgressCache(prefix: string): void {
  const scopedPrefix = `${currentScope}::${prefix}`;
  for (const key of dataCache.keys()) {
    if (key.startsWith(scopedPrefix) || key.includes(`::${prefix}`)) {
      dataCache.delete(key);
    }
  }
  for (const key of inFlightRequests.keys()) {
    if (key.startsWith(scopedPrefix) || key.includes(`::${prefix}`)) {
      inFlightRequests.delete(key);
    }
  }
}

export function dedupeInFlight<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const scopedKey = `${currentScope}::${key}`;
  const existing = inFlightRequests.get(scopedKey) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = fetcher().finally(() => {
    if (inFlightRequests.get(scopedKey) === promise) {
      inFlightRequests.delete(scopedKey);
    }
  });
  inFlightRequests.set(scopedKey, promise);
  return promise;
}

export async function getCachedOrFetch<T>(
  key: string,
  staleTimeMs: number,
  fetcher: () => Promise<T>,
  options?: { force?: boolean },
): Promise<T> {
  const scopedKey = `${currentScope}::${key}`;
  if (!options?.force) {
    const cached = dataCache.get(scopedKey) as CacheEntry<T> | undefined;
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }
  return dedupeInFlight(key, async () => {
    const value = await fetcher();
    dataCache.set(scopedKey, {
      value,
      expiresAt: Date.now() + staleTimeMs,
    });
    return value;
  });
}
