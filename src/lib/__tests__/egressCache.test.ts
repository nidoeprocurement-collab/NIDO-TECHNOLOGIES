import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  clearAllEgressCaches,
  dedupeInFlight,
  getCachedOrFetch,
  invalidateEgressCache,
  setEgressCacheScope,
} from '../egressCache';

describe('egressCache', () => {
  beforeEach(() => {
    clearAllEgressCaches();
    setEgressCacheScope('user-1', 'internal', null);
  });

  it('deduplicates concurrent in-flight requests for the same key', async () => {
    const fetcher = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true };
    });

    const [a, b] = await Promise.all([
      dedupeInFlight('test:key', fetcher),
      dedupeInFlight('test:key', fetcher),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
  });

  it('serves cached data within stale time and bypasses on force or invalidation', async () => {
    let count = 0;
    const fetcher = vi.fn(async () => ++count);

    expect(await getCachedOrFetch('invoices:list', 60_000, fetcher)).toBe(1);
    expect(await getCachedOrFetch('invoices:list', 60_000, fetcher)).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    invalidateEgressCache('invoices');
    expect(await getCachedOrFetch('invoices:list', 60_000, fetcher)).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);

    expect(await getCachedOrFetch('invoices:list', 60_000, fetcher, { force: true })).toBe(3);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('isolates caches across tenant/user scopes and clears on logout', async () => {
    const fetcherA = vi.fn(async () => 'alpha');
    const fetcherB = vi.fn(async () => 'beta');

    expect(await getCachedOrFetch('clients:list', 60_000, fetcherA)).toBe('alpha');
    setEgressCacheScope('user-2', 'client-beta', null);
    expect(await getCachedOrFetch('clients:list', 60_000, fetcherB)).toBe('beta');
    expect(fetcherB).toHaveBeenCalledTimes(1);

    clearAllEgressCaches();
    setEgressCacheScope('user-1', 'internal', null);
    expect(await getCachedOrFetch('clients:list', 60_000, fetcherA)).toBe('alpha');
    expect(fetcherA).toHaveBeenCalledTimes(2);
  });
});
