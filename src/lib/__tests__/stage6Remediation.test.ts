import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getModuleKeyForPath } from '../routePermissions';

describe('Stage 6 — Consolidated Security, Pricing, Stock & Route Remediation', () => {
  it('F-04: resolves all previously ungated or broken admin route paths in routePermissions.ts', () => {
    expect(getModuleKeyForPath('/integrations')).toBe('configuration');
    expect(getModuleKeyForPath('/organizations')).toBe('configuration');
    expect(getModuleKeyForPath('/archive')).toBe('configuration');
    expect(getModuleKeyForPath('/clients/abc-123/contracts')).toBe('contracts');
    expect(getModuleKeyForPath('/sales/delivery-challans/create')).toBe('sales');
    expect(getModuleKeyForPath('/sales/delivery-challans/dc-1/preview')).toBe('sales');
  });

  it('F-04: App.tsx places delivery-challan routes inside AppLayout and gates /support/track and /shop/product/*/enquire', () => {
    const appSrc = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('path="sales/delivery-challans/create"');
    expect(appSrc).toContain('path="sales/delivery-challans/:id/preview"');
    expect(appSrc).toMatch(/path="\/support\/track\/:ticketId"[\s\S]{0,120}isAuthenticated/);
    expect(appSrc).toMatch(/path="\/shop\/product\/:productId\/enquire"[\s\S]{0,120}isAuthenticated/);
  });

  it('F-01, F-02, F-05, F-07, F-09: migration 20261128000029 enforces server-side pricing, reservation sync/expiry, expenses RLS, EXP sequence, and Support Analyst permissions', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261128000029_stage6_security_pricing_stock_rls.sql',
      ),
      'utf8',
    );
    expect(sql).toContain('Negative price or tax values are not permitted');
    expect(sql).toContain('Negative order totals or fees are not permitted');
    expect(sql).toContain('authoritative_server_calc');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.release_expired_stock_reservations()');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.release_expired_stock_reservations() FROM PUBLIC, anon, authenticated');
    const sql31 = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261128000031_stage6b_fix_released_status.sql',
      ),
      'utf8',
    );
    expect(sql31).toContain("status = 'released'");
    expect(sql).toContain("CREATE POLICY expenses_insert ON public.expenses FOR INSERT TO authenticated");
    expect(sql).toContain("VALUES (\n  'EXP', 'EXP-'");
    expect(sql).toContain("WHERE r.name = 'Support Analyst'");
    expect(sql).toContain("WHERE name = 'NIDO Assigned Role Test'");
    expect(sql).toContain("CREATE POLICY sla_alerts_select ON public.sla_alerts");
  });
});
