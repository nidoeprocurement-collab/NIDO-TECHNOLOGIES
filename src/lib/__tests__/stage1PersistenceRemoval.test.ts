import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadClientOrganizationsFromSupabase: vi.fn(),
  loadClientOrganizationByIdFromSupabase: vi.fn(),
  hasAuthenticatedSupabaseSession: vi.fn(),
  loadClientInvoicesFromSupabase: vi.fn(),
  saveClientInvoiceAtomicInSupabase: vi.fn(),
  resolveAuthoritativeDocumentNumber: vi.fn(),
}));

vi.mock('@/lib/clientOrganizationsApi', () => ({
  loadClientOrganizationsFromSupabase: mocks.loadClientOrganizationsFromSupabase,
  loadClientOrganizationByIdFromSupabase: mocks.loadClientOrganizationByIdFromSupabase,
}));

vi.mock('@/lib/financeApi', () => ({
  hasAuthenticatedSupabaseSession: mocks.hasAuthenticatedSupabaseSession,
  loadClientInvoicesFromSupabase: mocks.loadClientInvoicesFromSupabase,
  saveClientInvoiceAtomicInSupabase: mocks.saveClientInvoiceAtomicInSupabase,
  resolveAuthoritativeDocumentNumber: mocks.resolveAuthoritativeDocumentNumber,
}));

import {
  getArchivedClients,
  getClients,
  hydrateClientsFromSupabase,
  resetAuthoritativeClientsCache,
  saveClients,
} from '@/lib/clientStore';
import {
  generateMasterProductCode,
  getCatalogProducts,
  resetAuthoritativeCatalogCache,
  saveCatalogProduct,
  setCatalogProductsCache,
  type CatalogProduct,
} from '@/lib/catalogStore';
import {
  getClientCatalog,
  resetAuthoritativeClientCatalogCache,
  reserveClientProductCodes,
  saveClientCatalog,
} from '@/lib/clientCatalogStore';
import {
  getInvoiceById,
  getInvoices,
  hydrateInvoicesFromSupabase,
  resetAuthoritativeInvoicesCache,
  saveInvoiceToSupabase,
  type StoredInvoice,
} from '@/lib/invoiceStore';

describe('Stage 1 Persistence Removal & Authoritative In-Memory Caches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAuthoritativeClientsCache();
    resetAuthoritativeCatalogCache();
    resetAuthoritativeClientCatalogCache();
    resetAuthoritativeInvoicesCache();
  });

  it('Client Organizations: hydrates single-flight, cleans legacy keys, and works when localStorage is full', async () => {
    localStorage.setItem('nido_clients_v2', '[{"id":"stale"}]');
    localStorage.setItem('nido_clients_v3:test', '[{"id":"stale"}]');
    localStorage.setItem('nido_clients_archived_v1', '[]');
    localStorage.setItem('nido_clients_archived_v2:test', '[]');

    mocks.loadClientOrganizationsFromSupabase.mockResolvedValue([
      { id: 'c1', name: 'Acme Corp', status: 'Active' },
      { id: 'c2', name: 'Old Corp', status: 'Archived', archivedAt: '2026-12-01T00:00:00Z' },
    ]);

    const [r1, r2] = await Promise.all([
      hydrateClientsFromSupabase(),
      hydrateClientsFromSupabase(),
    ]);

    expect(mocks.loadClientOrganizationsFromSupabase).toHaveBeenCalledTimes(1);
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(1);
    expect(getClients().map((c) => c.id)).toEqual(['c1']);
    expect(getArchivedClients().map((c) => c.id)).toEqual(['c2']);
    expect(localStorage.getItem('nido_clients_v2')).toBeNull();
    expect(localStorage.getItem('nido_clients_archived_v1')).toBeNull();

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });
    expect(() => saveClients([{ id: 'c3', name: 'Quota Safe Corp', status: 'Active' }])).not.toThrow();
    expect(getClients().map((c) => c.id)).toEqual(['c3']);
    setItemSpy.mockRestore();
  });

  it('Master & Client Catalogues: stores in-memory only and propagates updates without localStorage', () => {
    localStorage.setItem('nido_catalog_products', '[]');
    localStorage.setItem('nido_mpc_counter', '9');
    localStorage.setItem('nido_client_catalogs', '{}');
    localStorage.setItem('nido_cpc_counter', '4');

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });

    const master: CatalogProduct = {
      id: 'm1',
      masterProductCode: 'MPC-2026-000001',
      skuCode: 'SKU-1',
      productName: 'Laptop Pro',
      productType: 'Product',
      physicalType: 'Physical Product',
      category: 'Hardware',
      subcategory: 'Laptops',
      brand: 'NIDO',
      tags: [],
      description: 'Initial',
      specifications: [],
      generalSpecs: [],
      variations: [],
      productNotes: '',
      videoUrl: '',
      images: [],
      publishStatus: 'published',
      price: 50000,
      moq: 1,
      leadTime: '3 days',
      warranty: '1 year',
    };

    expect(() => setCatalogProductsCache([master])).not.toThrow();
    expect(getCatalogProducts()).toHaveLength(1);
    expect(generateMasterProductCode()).toMatch(/^MPC-\d{4}-000002$/);

    expect(() =>
      saveClientCatalog('client-1', [
        {
          productCode: 'MPC-2026-000001',
          sku: 'SKU-1',
          name: 'Laptop Pro',
          category: 'Hardware',
          roles: [],
          price: '₹50,000.00',
          availability: 'In Stock',
          img: '',
        },
      ]),
    ).not.toThrow();

    expect(reserveClientProductCodes(1)[0]).toMatch(/^CPC-00001$/);

    saveCatalogProduct({ ...master, productName: 'Laptop Pro Gen2' }, { skipAudit: true });
    expect(getClientCatalog('client-1')[0]?.name).toBe('Laptop Pro Gen2');

    setItemSpy.mockRestore();
    expect(localStorage.getItem('nido_catalog_products')).toBeNull();
    expect(localStorage.getItem('nido_client_catalogs')).toBeNull();
  });

  it('Client Invoices: awaits Supabase save, reconciles from DB, and surfaces errors without swallowing', async () => {
    localStorage.setItem('nido_sales_invoices', '[{"id":"stale"}]');
    mocks.hasAuthenticatedSupabaseSession.mockResolvedValue(true);

    const sampleInvoice: StoredInvoice = {
      id: 'inv-uuid-1',
      invoiceNumber: 'INV-202600001',
      clientName: 'Acme Corp',
      contactPerson: 'Jane',
      billingAddress: 'Addr',
      shippingAddress: 'Addr',
      invoiceDate: '2026-12-07',
      dueDate: '2026-12-22',
      status: 'Draft',
      lineItems: [
        { id: 'li-1', description: 'Workstation', quantity: 1, rate: 1000, discount: 0, taxPercent: 18 },
      ],
      grossSubtotal: 1000,
      totalDiscount: 0,
      subtotal: 1000,
      totalTax: 180,
      shippingCharges: 0,
      adjustment: 0,
      grandTotal: 1180,
      notes: '',
      payments: [],
      activity: [],
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    };

    mocks.loadClientInvoicesFromSupabase.mockResolvedValue([sampleInvoice]);
    await Promise.all([hydrateInvoicesFromSupabase(), hydrateInvoicesFromSupabase()]);
    expect(mocks.loadClientInvoicesFromSupabase).toHaveBeenCalledTimes(1);
    expect(getInvoices()).toHaveLength(1);
    expect(localStorage.getItem('nido_sales_invoices')).toBeNull();

    // Error must propagate, not be swallowed
    mocks.saveClientInvoiceAtomicInSupabase.mockRejectedValueOnce(new Error('RLS policy rejected insert'));
    await expect(saveInvoiceToSupabase(sampleInvoice)).rejects.toThrow('RLS policy rejected insert');

    // Successful save reconciles from DB
    const updatedFromDb: StoredInvoice = { ...sampleInvoice, grandTotal: 1200 };
    mocks.saveClientInvoiceAtomicInSupabase.mockResolvedValueOnce({
      id: 'inv-uuid-1',
      invoice_number: 'INV-202600001',
      grand_total: 1200,
      status: 'Sent',
    });
    mocks.loadClientInvoicesFromSupabase.mockResolvedValueOnce([updatedFromDb]);

    const saved = await saveInvoiceToSupabase({ ...sampleInvoice, status: 'Sent' });
    expect(saved.grandTotal).toBe(1200);
    expect(getInvoiceById('inv-uuid-1')?.grandTotal).toBe(1200);
  });
});
