import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isProformaInvoiceEligible } from '@/lib/invoiceStore';

const ROOT = process.cwd();

describe('Regression guards for egress projections, Proforma Invoices, and SQL RPCs', () => {
  it('keeps required pricing, tax, and metadata columns in CLIENT_INVOICE_SUMMARY_COLUMNS', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/lib/financeApi.ts'), 'utf8');
    const match = src.match(/const CLIENT_INVOICE_SUMMARY_COLUMNS =\s*'([^']+)'/);
    expect(match).not.toBeNull();
    const cols = match![1];
    for (const required of [
      'gross_subtotal',
      'total_discount',
      'shipping_charges',
      'platform_fee',
      'adjustment',
      'hsn_sac',
      'quantity',
      'rate',
      'discount',
      'discount_pct',
      'tax_percent',
      'tax_type',
      'metadata',
    ]) {
      expect(cols).toContain(required);
    }
  });

  it('keeps tracking, delivery timestamp, reference/serial, and tax columns in PROCUREMENT_ORDER_SUMMARY_SELECT', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/lib/ordersApi.ts'), 'utf8');
    const match = src.match(/const PROCUREMENT_ORDER_SUMMARY_SELECT =\s*'([^']+)'/);
    expect(match).not.toBeNull();
    const cols = match![1];
    for (const required of [
      'carrier',
      'dispatch_notes',
      'delivered_at',
      'shipped_at',
      'reference_number',
      'serial_numbers',
      'gst_rate',
      'hsn_snapshot',
      'specs',
      'lead_time',
    ]) {
      expect(cols).toContain(required);
    }
  });

  it('validates Proforma Invoice eligibility for physical/hybrid vs digital items', () => {
    expect(
      isProformaInvoiceEligible({
        lineItems: [
          {
            id: '1',
            description: 'Laptop',
            quantity: 1,
            rate: 50000,
            taxPercent: 18,
            productType: 'Physical Product',
            physicalType: 'Physical Product',
            fulfillmentType: 'physical',
          },
        ],
      }),
    ).toBe(true);

    expect(
      isProformaInvoiceEligible({
        lineItems: [
          {
            id: '2',
            description: 'Cloud License',
            quantity: 1,
            rate: 5000,
            taxPercent: 18,
            productType: 'Digital Product',
            physicalType: 'Digital Product',
            fulfillmentType: 'digital',
          },
        ],
      }),
    ).toBe(false);
  });

  it('keeps save_client_invoice_atomic client_contacts as jsonb and orders:view RLS policy intact', () => {
    const fixSql = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations/20261218000004_fix_save_client_invoice_atomic_client_contacts.sql'),
      'utf8',
    );
    expect(fixSql).toContain("COALESCE(p_payload->'client_contacts', '[]'::jsonb)");
    expect(fixSql).not.toContain('jsonb_array_elements_text');
    expect(fixSql).toContain("app.has_nido_permission('orders', 'edit')");

    const rlsSql = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations/20261218000002_allow_orders_role_proforma_access.sql'),
      'utf8',
    );
    expect(rlsSql).toContain("app.has_nido_permission('orders', 'view')");
  });
});
