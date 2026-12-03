import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bizNotif from '@/lib/businessNotifications';
import { processGoodsReceiptInSupabase } from '@/lib/goodsReceiptsApi';
import { upsertSupportTicketInSupabase } from '@/lib/stage6bModulesApi';
import {
  evaluateContractAndRenewalReminders,
  upsertClientRenewalInSupabase,
  upsertVendorContractInSupabase,
} from '@/lib/stage6hOperationalApi';
import { getVendorDocumentSignedUrl, uploadVendorDocumentFile } from '@/lib/vendorsApi';
import { supabase } from '@/lib/supabase';

describe('Stage 6O GRN, Vendor Docs, Support, and Contract/Renewal Workflows', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches GRN notification after atomic RPC succeeds and rejects excess receipts cleanly', async () => {
    const notifySpy = vi.spyOn(bizNotif, 'notifyBusinessEvent').mockResolvedValue(null);
    const rpcMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          id: 'grn-1',
          grn_number: 'GRN-1001',
          po_number: 'PO-1001',
          status: 'Partially Received',
          client_id: '11111111-1111-4111-8111-111111111111',
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'Received quantity (10) exceeds remaining PO quantity (4)' },
      });
    (supabase as unknown as { rpc: unknown }).rpc = rpcMock;

    const grn = await processGoodsReceiptInSupabase({
      poNumber: 'PO-1001',
      receivedBy: 'Warehouse Lead',
      items: [{ sub_order_id: 'SUB-1', received_qty: 6, accepted_qty: 6 }],
      idempotencyKey: 'grn-idem-1',
    });
    expect(grn.grn_number).toBe('GRN-1001');
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'procurement_notification',
        documentNumber: 'GRN-1001',
        dedupeKey: 'grn-GRN-1001-Partially Received',
      }),
    );

    await expect(
      processGoodsReceiptInSupabase({
        poNumber: 'PO-1001',
        receivedBy: 'Warehouse Lead',
        items: [{ sub_order_id: 'SUB-1', received_qty: 10 }],
      }),
    ).rejects.toThrow('exceeds remaining PO quantity');
    expect(notifySpy).toHaveBeenCalledTimes(1);
  });

  it('validates vendor document MIME type & 5MB limit and generates private signed URLs', async () => {
    const badFile = new File(['abc'], 'doc.exe', { type: 'application/x-msdownload' });
    await expect(uploadVendorDocumentFile('VND-001', badFile)).rejects.toThrow('Only PDF, PNG, or JPEG');

    const tooBig = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'doc.pdf', {
      type: 'application/pdf',
    });
    await expect(uploadVendorDocumentFile('VND-001', tooBig)).rejects.toThrow('5 MB');

    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    const signedMock = vi.fn().mockResolvedValue({
      data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/vendor-documents/a.pdf?token=abc' },
      error: null,
    });
    (supabase as unknown as { storage: unknown }).storage = {
      from: vi.fn(() => ({ upload: uploadMock, createSignedUrl: signedMock })),
    };

    const validPdf = new File(['%PDF-1.4'], 'gst.pdf', { type: 'application/pdf' });
    const uploaded = await uploadVendorDocumentFile('VND-001', validPdf);
    expect(uploaded.path).toContain('VND-001/');
    const url = await getVendorDocumentSignedUrl(uploaded.path);
    expect(url).toContain('token=abc');
    expect(signedMock).toHaveBeenCalledWith(uploaded.path, 300);
  });

  it('dispatches support ticket and contract/renewal notifications after commit with dedupe', async () => {
    const notifySpy = vi.spyOn(bizNotif, 'notifyBusinessEvent').mockResolvedValue(null);
    const singleMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: { id: '33333333-3333-4333-8333-333333333333' },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          id: '11111111-1111-4111-8111-111111111111',
          contract_ref: 'VCNT-101',
          title: 'Annual Hardware SLA',
          status: 'Expiring Soon',
          end_date: '2026-12-10',
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          id: '44444444-4444-4444-8444-444444444444',
          client_id: '22222222-2222-4222-8222-222222222222',
          client_name: 'Acme',
          product_name: 'M365 E3',
          renewal_date: '2026-12-05',
          status: 'Due Soon',
        },
        error: null,
      });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const upsertMock = vi.fn(() => ({ select: selectMock }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ upsert: upsertMock }));
    (supabase as unknown as { rpc: unknown }).rpc = vi.fn().mockResolvedValue({
      data: { authenticated: true, user_type: 'nido_internal', client_id: null },
      error: null,
    });

    await upsertSupportTicketInSupabase({
      id: '33333333-3333-4333-8333-333333333333',
      ticket_number: 'TKT-501',
      client_id: '22222222-2222-4222-8222-222222222222',
      client_name: 'Acme',
      subject: 'Switch port down',
      description: 'Urgent',
      category: 'Network',
      priority: 'high',
      status: 'open',
      created_date: '2026-11-29',
      created_by_name: 'User A',
      created_by_id: null,
      created_by_email: 'usera@acme.test',
      department: 'IT',
      assigned_to: null,
      assigned_role: null,
      resolution_notes: '',
      comments: [],
      attachments: [],
      history: [],
    });

    await upsertVendorContractInSupabase({
      contract_ref: 'VCNT-101',
      title: 'Annual Hardware SLA',
      status: 'Expiring Soon',
    });

    await upsertClientRenewalInSupabase({
      client_id: '22222222-2222-4222-8222-222222222222',
      client_name: 'Acme',
      product_name: 'M365 E3',
      status: 'Due Soon',
    });

    expect(notifySpy).toHaveBeenCalledTimes(3);

    const { dueContracts, dueRenewals } = evaluateContractAndRenewalReminders(
      [
        {
          id: 'c1',
          contract_ref: 'VCNT-101',
          vendor_id: null,
          vendor_name: 'V',
          title: 'T',
          contract_type: 'MSA',
          start_date: '2026-01-01',
          end_date: '2026-12-10',
          contract_value: 1000,
          currency: 'INR',
          payment_terms: 'Net 30',
          status: 'Active',
          auto_renewal: false,
          renewal_reminder: '30 days',
          owner_name: 'Ops',
          contacts: {},
          terms: {},
          details: {},
          attachments: [],
          history: [],
          archived: false,
        },
      ],
      [
        {
          id: 'r1',
          client_id: '22222222-2222-4222-8222-222222222222',
          client_name: 'Acme',
          order_id: null,
          sub_order_id: null,
          license_ref: 'LIC-1',
          product_name: 'M365',
          brand: 'Microsoft',
          license_type: 'SaaS',
          seats: '10',
          renewal_date: '2026-12-05',
          current_expiry_date: '2026-12-05',
          renewal_start_date: null,
          renewal_term: '1 Year',
          amount: 5000,
          auto_renew: 'Disabled',
          status: 'Upcoming',
          reminder_days: 30,
          last_reminded_at: null,
          notes: '',
          history: [],
        },
      ],
      '2026-11-29',
    );
    expect(dueContracts).toHaveLength(1);
    expect(dueRenewals).toHaveLength(1);
  });
});
