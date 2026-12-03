import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GrnInspectionModal } from '@/components/procurement/GrnInspectionModal';
import * as goodsReceiptsApi from '@/lib/goodsReceiptsApi';
import * as financeApi from '@/lib/financeApi';

describe('Stage 6T Procurement, GRN Inspection & Scheduler Hardening', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('GrnInspectionModal validates accepted+rejected+damaged <= received, cumulative <= ordered, and calls process_goods_receipt RPC', async () => {
    vi.spyOn(financeApi, 'hasAuthenticatedSupabaseSession').mockResolvedValue(true);
    vi.spyOn(goodsReceiptsApi, 'loadGoodsReceiptsFromSupabase').mockResolvedValue([
      {
        id: 'grn-prev',
        grn_number: 'GRN-00001',
        purchase_order_id: 'po-uuid-1',
        po_number: 'PO-1050',
        order_id: null,
        client_id: null,
        vendor_id: 'v-uuid-1',
        received_by: 'Warehouse',
        received_date: '2026-11-28',
        status: 'Partially Received',
        inspection_notes: null,
        remarks: null,
        attachments: [],
        goods_receipt_items: [
          {
            id: 'gri-1',
            goods_receipt_id: 'grn-prev',
            purchase_order_item_id: 'poi-1',
            sub_order_id: 'PO-1050-1',
            master_catalogue_item_id: null,
            product_code: null,
            sku: 'SKU-1',
            product_name: 'Switch 24P',
            ordered_qty: 10,
            previously_received_qty: 0,
            received_qty: 4,
            accepted_qty: 4,
            rejected_qty: 0,
            damaged_qty: 0,
            shortage_qty: 0,
            excess_qty: 0,
            batch_number: null,
            serial_number: null,
            expiry_date: null,
            inspection_notes: null,
            return_requested: false,
            return_reason: null,
          },
        ],
      },
    ]);

    const processSpy = vi
      .spyOn(goodsReceiptsApi, 'processGoodsReceiptInSupabase')
      .mockResolvedValue({
        id: 'grn-new',
        grn_number: 'GRN-00002',
        purchase_order_id: 'po-uuid-1',
        po_number: 'PO-1050',
        order_id: null,
        client_id: null,
        vendor_id: 'v-uuid-1',
        received_by: 'Warehouse Admin',
        received_date: '2026-11-29',
        status: 'Received',
        inspection_notes: null,
        remarks: null,
        attachments: [],
      });

    const onOpenChange = vi.fn();
    render(
      <GrnInspectionModal
        open={true}
        onOpenChange={onOpenChange}
        poNumber="PO-1050"
        vendorName="Apex Supplies"
        receivedBy="Warehouse Admin"
        lines={[{ subOrderId: 'PO-1050-1', itemName: 'Switch 24P', orderedQty: 10 }]}
      />,
    );

    await waitFor(() => expect(screen.getByText(/GRN-00001/i)).toBeInTheDocument());

    const recvInput = screen.getByLabelText('Received qty for Switch 24P');
    const accInput = screen.getByLabelText('Accepted qty for Switch 24P');
    const rejInput = screen.getByLabelText('Rejected qty for Switch 24P');

    // Invalid: accepted + rejected > received
    fireEvent.change(recvInput, { target: { value: '5' } });
    fireEvent.change(accInput, { target: { value: '4' } });
    fireEvent.change(rejInput, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /Record Goods Receipt/i }));
    expect(screen.getByText(/cannot exceed Received/i)).toBeInTheDocument();
    expect(processSpy).not.toHaveBeenCalled();

    // Invalid: cumulative accepted + rejected (4 prev + 7 new = 11) > ordered (10)
    fireEvent.change(recvInput, { target: { value: '7' } });
    fireEvent.change(accInput, { target: { value: '7' } });
    fireEvent.change(rejInput, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Record Goods Receipt/i }));
    expect(screen.getByText(/exceeds Ordered Qty/i)).toBeInTheDocument();
    expect(processSpy).not.toHaveBeenCalled();

    // Valid: 6 received, 5 accepted, 1 rejected with reason
    fireEvent.change(recvInput, { target: { value: '6' } });
    fireEvent.change(accInput, { target: { value: '5' } });
    fireEvent.change(rejInput, { target: { value: '1' } });
    fireEvent.change(screen.getByPlaceholderText('Reason...'), { target: { value: 'Bent port' } });
    fireEvent.click(screen.getByRole('button', { name: /Record Goods Receipt/i }));

    await waitFor(() => expect(processSpy).toHaveBeenCalledTimes(1));
    expect(processSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        poNumber: 'PO-1050',
        receivedBy: 'Warehouse Admin',
        items: [
          expect.objectContaining({
            sub_order_id: 'PO-1050-1',
            received_qty: 6,
            accepted_qty: 5,
            rejected_qty: 1,
            damaged_qty: 0,
            return_requested: true,
            return_reason: 'Bent port',
          }),
        ],
      }),
    );
  }, 15000);

  it('dev-only scheduled report workflow invokes nido-dev process-scheduled-reports using secrets.NIDO_DEV_CRON_SECRET', () => {
    const workflowPath = path.resolve(
      process.cwd(),
      '.github/workflows/nido-dev-scheduled-reports.yml',
    );
    const yaml = fs.readFileSync(workflowPath, 'utf8');
    expect(yaml).toContain('eicjhhmkpqcnmwrfztit.supabase.co/functions/v1/process-scheduled-reports');
    expect(yaml).toContain('secrets.NIDO_DEV_CRON_SECRET');
    expect(yaml).toContain('x-cron-secret');
    expect(yaml).not.toContain('nido-prod');
  });
});
