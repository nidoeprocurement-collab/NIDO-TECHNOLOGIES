import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const {
  mockUpload,
  mockRemove,
  mockCreateSignedUrl,
  mockRpc,
  mockFrom,
  mockHasSession,
} = vi.hoisted(() => ({
  mockUpload: vi.fn(),
  mockRemove: vi.fn(),
  mockCreateSignedUrl: vi.fn(),
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockHasSession: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: mockHasSession() ? { user: { id: 'u-1' } } : null },
      })),
    },
    storage: {
      from: vi.fn(() => ({
        upload: mockUpload,
        remove: mockRemove,
        createSignedUrl: mockCreateSignedUrl,
      })),
    },
    rpc: mockRpc,
    from: mockFrom,
  },
}));

vi.mock('@/lib/financeApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/financeApi')>();
  return {
    ...actual,
    hasAuthenticatedSupabaseSession: vi.fn(async () => Boolean(mockHasSession())),
  };
});

import { savePODocumentToSupabase, getPODocumentSignedUrl } from '@/lib/purchaseOrdersApi';
import { attachPOPdfToPO } from '@/lib/generatePO';
import { savePO } from '@/lib/purchaseOrderStore';
import { loadOrdersFromSupabase } from '@/lib/ordersApi';
import { mapDbInvoiceToStoredInvoice } from '@/lib/financeApi';
import { isProformaInvoiceEligible } from '@/lib/invoiceStore';

describe('PO PDF Supabase Storage & Server-Side Auto-Assignment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockHasSession.mockReturnValue(true);
  });

  it('uploads PO PDF to private vendor-documents bucket, upserts purchase_order_documents, and never attaches to Order Details nido_docs', async () => {
    savePO({
      poNumber: 'PO-2026-0099',
      orderId: 'ORD-2026-0099',
      vendorId: '22222222-2222-4222-8222-222222222222',
      vendorName: 'Dell Partner',
      paymentTerms: 'Net 30',
      status: 'Confirmed',
      createdOn: '2026-12-09T08:00:00.000Z',
      createdOnDisplay: '09/12/2026',
      requestedDelivery: 'Within 7 days',
      subtotal: 1000,
      sgstPct: 9,
      sgstAmt: 90,
      cgstPct: 9,
      cgstAmt: 90,
      grandTotal: 1180,
      items: [
        {
          subOrderId: 'SO-99',
          productCode: 'PRD-99',
          item: 'Laptop',
          qty: 1,
          unitPrice: 1000,
          gstPct: 18,
          lineSubtotal: 1000,
          status: 'Processing',
        },
      ],
      documents: [],
      notes: [],
    });

    mockUpload.mockResolvedValue({ data: { path: 'po-pdfs/PO-2026-0099/doc-PO-2026-0099-pdf.pdf' }, error: null });
    mockRpc.mockResolvedValue({ data: { id: 'doc-row-1' }, error: null });
    mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn().mockResolvedValue({
            data: {
              id: 'po-uuid-99',
              po_number: 'PO-2026-0099',
              order_number: 'ORD-2026-0099',
              vendor_id: '22222222-2222-4222-8222-222222222222',
              vendor_name: 'Dell Partner',
              status: 'Confirmed',
              created_on: '2026-12-09T08:00:00.000Z',
              created_on_display: '09/12/2026',
              qty: 1,
              unit_price: 1000,
              subtotal: 1000,
              sgst_pct: 9,
              cgst_pct: 9,
              sgst_amt: 90,
              cgst_amt: 90,
              grand_total: 1180,
              purchase_order_items: [],
              purchase_order_status_history: [],
              purchase_order_documents: [
                {
                  id: 'doc-row-1',
                  purchase_order_id: 'po-uuid-99',
                  doc_key: 'doc-PO-2026-0099-pdf',
                  name: 'PO-2026-0099.pdf',
                  ext: 'pdf',
                  doc_type: 'Purchase Order',
                  uploaded_by: 'System',
                  uploaded_on: '09 Dec 2026',
                  storage_bucket: 'vendor-documents',
                  storage_path: 'po-pdfs/PO-2026-0099/doc-PO-2026-0099-pdf.pdf',
                  file_size: '12 KB',
                  data_url: null,
                },
              ],
            },
            error: null,
          }),
        })),
      })),
    });

    const docs = await attachPOPdfToPO('PO-2026-0099');
    expect(mockUpload).toHaveBeenCalledWith(
      'po-pdfs/PO-2026-0099/doc-PO-2026-0099-pdf.pdf',
      expect.any(Uint8Array),
      { contentType: 'application/pdf', upsert: true },
    );
    expect(mockRpc).toHaveBeenCalledWith(
      'upsert_purchase_order_document',
      expect.objectContaining({
        p_po_number: 'PO-2026-0099',
        p_doc_key: 'doc-PO-2026-0099-pdf',
        p_storage_bucket: 'vendor-documents',
        p_storage_path: 'po-pdfs/PO-2026-0099/doc-PO-2026-0099-pdf.pdf',
      }),
    );
    expect(docs).toHaveLength(1);
    expect(docs[0].storageBucket).toBe('vendor-documents');
    // Must NEVER write PO PDF to client Order Details nido_docs_<orderId>
    expect(localStorage.getItem('nido_docs_ORD-2026-0099')).toBeNull();
  });

  it('throws on failed upload so retry works without reconfirming PO or consuming stock, and generates signed download URL', async () => {
    mockUpload.mockResolvedValueOnce({ data: null, error: { message: 'Storage unavailable' } });
    await expect(
      savePODocumentToSupabase({
        poNumber: 'PO-2026-0100',
        docKey: 'doc-PO-2026-0100-pdf',
        name: 'PO-2026-0100.pdf',
        ext: 'pdf',
        docType: 'Purchase Order',
        uploadedBy: 'System',
        uploadedOn: '09 Dec 2026',
        pdfDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
      }),
    ).rejects.toThrow('Storage unavailable');
    expect(mockRpc).not.toHaveBeenCalled();

    mockCreateSignedUrl.mockResolvedValueOnce({
      data: { signedUrl: 'https://supabase.local/storage/v1/object/sign/vendor-documents/po.pdf?token=abc' },
      error: null,
    });
    const signedUrl = await getPODocumentSignedUrl('vendor-documents', 'po-pdfs/PO-2026-0100/doc-PO-2026-0100-pdf.pdf');
    expect(signedUrl).toContain('token=abc');
  });

  it('hydrates auto-assignment fields for NIDO internal views and isolates them for Client Portal queries', async () => {
    const sampleDbOrder = {
      id: '11111111-1111-4111-8111-111111111111',
      order_number: 'ORD-2026-0101',
      client_id: '22222222-2222-4222-8222-222222222222',
      client_name: 'Acme Corp',
      requester_name: 'Alice Client',
      assigned_name: 'Priya Ops',
      assigned_role: 'Procurement Manager',
      assigned_on: '09/12/2026',
      auto_assignment_status: 'assigned',
      assignment_completed: true,
      order_date: '09/12/2026',
      status: 'Pending',
      approval_status: 'Not Required',
      subtotal: 1000,
      total_gst: 180,
      total_discount: 0,
      total_amount: 1180,
      procurement_order_items: [],
    };

    // Internal NIDO query (no clientId filter) retains server-assigned user & status
    mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        order: vi.fn().mockResolvedValue({ data: [sampleDbOrder], error: null }),
      })),
    });
    const internalOrders = await loadOrdersFromSupabase();
    expect(internalOrders[0].assigned).toBe('Priya Ops');
    expect(internalOrders[0].assignedRole).toBe('Procurement Manager');
    expect(internalOrders[0].autoAssignmentStatus).toBe('assigned');
    expect(internalOrders[0].assignmentCompleted).toBe(true);

    // Client Portal query (with clientId UUID) masks internal NIDO assignment fields
    mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        order: vi.fn(() => ({
          eq: vi.fn().mockResolvedValue({ data: [sampleDbOrder], error: null }),
        })),
      })),
    });
    const clientOrders = await loadOrdersFromSupabase('22222222-2222-4222-8222-222222222222');
    expect(clientOrders[0].status).toBe('Pending');
    expect(clientOrders[0].assigned).toBe('Unassigned');
    expect(clientOrders[0].assignedRole).toBe('');
    expect(clientOrders[0].autoAssignmentStatus).toBeUndefined();
    expect(clientOrders[0].assignmentCompleted).toBe(false);
  });

  it('enforces private bucket RLS, idempotent document upsert, and idempotent server auto-assignment in migration 68', () => {
    const m68 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000068_po_pdf_storage_and_server_auto_assign.sql'),
      'utf8',
    );
    expect(m68).toContain('purchase_order_documents_po_id_doc_key_uniq');
    expect(m68).toContain('ON CONFLICT (purchase_order_id, doc_key) DO UPDATE');
    expect(m68).toContain('app.is_nido_internal()');
    expect(m68).toContain('_internal_auto_assign_procurement_order');
    expect(m68).toContain("v_order.auto_assignment_status IN ('assigned', 'disabled')");
    expect(m68).toContain("ON CONFLICT (event_id) DO NOTHING");
    expect(m68).toContain("fallbackBehavior') = 'fallback_employee'");
    expect(m68).toContain("auto_assignment_status = 'unassigned'");

    const m69 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000069_harden_auto_assign_and_po_docs.sql'),
      'utf8',
    );
    expect(m69).toContain('SET search_path = pg_catalog, public');
    expect(m69).toContain('pg_trigger_depth() = 0');
    expect(m69).toContain('REVOKE ALL ON FUNCTION public._internal_auto_assign_procurement_order(uuid) FROM PUBLIC, anon, authenticated');
    expect(m69).toContain('REVOKE ALL ON FUNCTION public.handle_new_procurement_order_defaults() FROM PUBLIC, anon, authenticated');
    expect(m69).toContain('FOR UPDATE');
    expect(m69).toContain('vendor_documents_storage_delete');

    const m70 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000070_fix_auto_assign_org_settings_table.sql'),
      'utf8',
    );
    expect(m70).toContain('public.organization_settings');
    expect(m70).toContain("scope_type = 'nido_org'");
    expect(m70).toContain('v_org_settings.settings');
    expect(m70).not.toContain('v_org.settings');

    const m71 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000071_fix_auto_assignment_user_schema.sql'),
      'utf8',
    );
    const m71Body = m71.slice(m71.indexOf('AS $$'));
    expect(m71Body).toContain('u.name');
    expect(m71Body).toContain('u.deactivated_at IS NULL');
    expect(m71Body).not.toContain('u.full_name');
    expect(m71Body).not.toContain('u.locked');
    expect(m71).toContain('SET search_path = pg_catalog, public');
    expect(m71).toContain('pg_trigger_depth() = 0');

    const m72 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000072_fix_auto_assignment_history_column.sql'),
      'utf8',
    );
    const m72Body = m72.slice(m72.indexOf('AS $$'));
    expect(m72Body).toContain('order_id, client_id, event_id, event_type, note_text, actor_name, visibility');
    expect(m72Body).not.toMatch(/\bkind\b/);
    expect(m72).toContain('SET search_path = pg_catalog, public');
    expect(m72).toContain('pg_trigger_depth() = 0');
    expect(m72).toContain('REVOKE ALL ON FUNCTION public._internal_auto_assign_procurement_order(uuid) FROM PUBLIC, anon, authenticated');

    const m73 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000073_sync_po_sequence_and_prevent_duplicate_po_number.sql'),
      'utf8',
    );
    expect(m73).toContain("WHERE ds.seq_key = 'PO'");
    expect(m73).toContain("WHERE ds.seq_key = 'ORD'");
    expect(m73).toContain('EXIT WHEN NOT EXISTS');
    expect(m73).toContain('_internal_create_draft_pos_for_order');

    const m74 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000074_initial_order_items_pending_until_po_confirm.sql'),
      'utf8',
    );
    expect(m74).toContain("SET item_status = 'Pending'");
    expect(m74).toContain('handle_procurement_item_auto_draft_po');
    expect(m74).toContain('SET search_path = pg_catalog, public');

    const m75 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000075_backfill_pending_unconfirmed_order_items.sql'),
      'utf8',
    );
    expect(m75).toContain("NEW.item_status := 'Pending'");
    expect(m75).toContain('BEFORE INSERT ON public.procurement_order_items');
    expect(m75).toContain("SET item_status = 'Pending'");

    const m76 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000076_group_draft_pos_by_vendor.sql'),
      'utf8',
    );
    expect(m76).toContain("AND status = 'Draft'");
    expect(m76).toContain('SET sub_order_ids = v_sub_ids');
    expect(m76).toContain('_internal_create_draft_pos_for_order');

    const m77 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000077_fix_profiles_lookup_in_lifecycle_rpcs.sql'),
      'utf8',
    );
    expect(m77).toContain('public._resolve_actor_name');
    expect(m77).toContain('public.nido_users');
    expect(m77).toContain('public.client_users');
    expect(m77).toContain('SET search_path = pg_catalog, public');

    const m78 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000078_clear_vendor_on_confirmed_po_cancel.sql'),
      'utf8',
    );
    expect(m78).toContain('vendor_id = CASE WHEN vendor_id = v_po.vendor_id THEN NULL ELSE vendor_id END');
    expect(m78).toContain('handle_purchase_order_item_lifecycle');
    expect(m78).toContain('public._resolve_actor_name');

    const m79 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261209000079_cancel_order_item_from_order_details.sql'),
      'utf8',
    );
    expect(m79).toContain("lower(COALESCE(NEW.cancel_source, '')) = 'order-details'");
    expect(m79).toContain("SET item_status = 'Cancelled'");

    const hydratedProforma = mapDbInvoiceToStoredInvoice({
      id: 'inv-pro-1',
      invoice_number: 'PI-00001',
      source_proforma_id: null,
      archived: false,
      client_id: '22222222-2222-4222-8222-222222222222',
      client_name: 'Alpha Solutions',
      contact_person: 'Praveen G',
      client_gstin: null,
      client_contact: null,
      client_contacts: [],
      billing_address: 'Bengaluru',
      shipping_address: 'Bengaluru',
      place_of_supply: 'Karnataka',
      invoice_date: '2026-12-09',
      due_date: null,
      originating_order_number: 'ORD-000020',
      po_reference: null,
      gross_subtotal: 1000,
      total_discount: 0,
      subtotal: 1000,
      total_tax: 180,
      shipping_charges: 0,
      platform_fee: 0,
      adjustment: 0,
      grand_total: 1180,
      terms_conditions: null,
      bank_snapshot: {},
      notes: null,
      status: 'Proforma Invoice',
      sent_at: null,
      created_at: '2026-12-09T10:00:00Z',
      updated_at: '2026-12-09T10:00:00Z',
      client_invoice_items: [
        {
          id: 'li-1',
          sub_order_id: 'SO-ORD-000020-001',
          description: 'Laptop',
          quantity: 1,
          rate: 1000,
          discount: 0,
          discount_pct: 0,
          tax_percent: 18,
          metadata: {
            productType: 'Physical',
            physicalType: 'Physical',
            fulfillmentType: 'physical',
            category: 'IT Hardware',
          },
        },
      ],
    });
    expect(isProformaInvoiceEligible(hydratedProforma)).toBe(true);
  });

  it('cleans up orphan storage objects when metadata RPC fails and blocks unauthenticated/invalid signed URL access', async () => {
    mockUpload.mockResolvedValueOnce({ data: { path: 'po-pdfs/PO-2026-0102/doc-PO-2026-0102-pdf.pdf' }, error: null });
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'Metadata write failed' } });
    mockRemove.mockResolvedValueOnce({ data: [], error: null });

    await expect(
      savePODocumentToSupabase({
        poNumber: 'PO-2026-0102',
        docKey: 'doc-PO-2026-0102-pdf',
        name: 'PO-2026-0102.pdf',
        ext: 'pdf',
        docType: 'Purchase Order',
        uploadedBy: 'System',
        uploadedOn: '09 Dec 2026',
        pdfDataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
      }),
    ).rejects.toThrow('Metadata write failed');

    expect(mockRemove).toHaveBeenCalledWith(['po-pdfs/PO-2026-0102/doc-PO-2026-0102-pdf.pdf']);

    await expect(
      getPODocumentSignedUrl('public-bucket', 'po-pdfs/PO-2026-0102/doc-PO-2026-0102-pdf.pdf'),
    ).rejects.toThrow(/Invalid private PO document storage location/i);

    mockHasSession.mockReturnValue(false);
    await expect(
      getPODocumentSignedUrl('vendor-documents', 'po-pdfs/PO-2026-0102/doc-PO-2026-0102-pdf.pdf'),
    ).rejects.toThrow(/Authentication required/i);
  });
});
