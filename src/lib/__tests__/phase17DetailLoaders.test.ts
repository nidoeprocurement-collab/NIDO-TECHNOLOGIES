import { describe, expect, it, vi, beforeEach } from 'vitest';
import { replacePOsFromSupabase, getPOByNumber, resetAuthoritativePOsCache } from '../purchaseOrderStore';

describe('Phase 17 detail loader & store integrity', () => {
  beforeEach(() => {
    resetAuthoritativePOsCache();
  });

  it('replacePOsFromSupabase preserves existing documents and notes when merging summary POs', () => {
    replacePOsFromSupabase([
      {
        poNumber: 'PO-00001',
        orderId: 'ORD-00001',
        subOrderId: 'SO-ORD-00001-001',
        vendorId: '00000000-0000-0000-0000-000000000001',
        vendorName: 'Test Vendor',
        item: 'Laptop',
        sku: 'LAP-1',
        category: 'IT',
        hsnCode: '8471',
        specs: [],
        referenceNumber: '',
        qty: 1,
        unitPrice: 1000,
        subtotal: 1000,
        sgstPct: 9,
        cgstPct: 9,
        sgstAmt: 90,
        cgstAmt: 90,
        grandTotal: 1180,
        paymentTerms: 'Net 30',
        status: 'Confirmed',
        createdOn: '2026-12-16T00:00:00Z',
        createdOnDisplay: '16 Dec 2026',
        requestedDelivery: '',
        documents: [{ id: 'doc-1', name: 'PO.pdf', ext: 'pdf', type: 'PO', uploadedBy: 'System', uploadedOn: '2026-12-16' }],
        notes: [{ id: 'note-1', author: 'System', initials: 'SY', color: '#6b7280', date: '16 Dec 2026', text: 'Created', visibility: 'Internal Note' }],
      },
    ]);

    // Now simulate a summary refresh (documents: [], notes: [])
    replacePOsFromSupabase([
      {
        poNumber: 'PO-00001',
        orderId: 'ORD-00001',
        subOrderId: 'SO-ORD-00001-001',
        vendorId: '00000000-0000-0000-0000-000000000001',
        vendorName: 'Test Vendor',
        item: 'Laptop',
        sku: 'LAP-1',
        category: 'IT',
        hsnCode: '8471',
        specs: [],
        referenceNumber: '',
        qty: 1,
        unitPrice: 1000,
        subtotal: 1000,
        sgstPct: 9,
        cgstPct: 9,
        sgstAmt: 90,
        cgstAmt: 90,
        grandTotal: 1180,
        paymentTerms: 'Net 30',
        status: 'Confirmed',
        createdOn: '2026-12-16T00:00:00Z',
        createdOnDisplay: '16 Dec 2026',
        requestedDelivery: '',
        documents: [],
        notes: [],
      },
    ]);

    const po = getPOByNumber('PO-00001');
    expect(po?.documents).toHaveLength(1);
    expect(po?.notes).toHaveLength(1);
  });
});
