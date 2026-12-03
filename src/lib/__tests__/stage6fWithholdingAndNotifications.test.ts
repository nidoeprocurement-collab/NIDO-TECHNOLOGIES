import { describe, expect, it, vi, beforeEach } from 'vitest';
import { calculateWithholdingBreakdown, type WithholdingRuleConfig } from '@/lib/withholdingEngine';
import { markAllNotificationsReadInSupabase } from '@/lib/notificationsApi';
import { supabase } from '@/lib/supabase';

const SAMPLE_RULES: WithholdingRuleConfig[] = [
  {
    id: 'r-tds',
    transactionClassification: 'vendor_credit_note',
    withholdingType: 'tds',
    sectionCode: '194C',
    label: 'Configured Vendor TDS',
    ratePct: 2,
    baseType: 'taxable',
    enabled: true,
  },
  {
    id: 'r-tcs',
    transactionClassification: 'client_debit_note',
    withholdingType: 'tcs',
    sectionCode: '206C(1H)',
    label: 'Configured Client TCS',
    ratePct: 0.1,
    baseType: 'gross',
    enabled: true,
  },
];

describe('Stage 6F Transaction-Aware TDS/TCS Withholding & Notifications', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('applies TDS on configured vendor transaction without overwriting grossTotal', () => {
    const res = calculateWithholdingBreakdown({
      grossSubtotal: 10000,
      discountTotal: 500,
      gstAmount: 1710,
      shippingCharges: 200,
      adjustment: 100,
      transactionClassification: 'vendor_credit_note',
      requestedMode: 'tds',
      rules: SAMPLE_RULES,
    });

    expect(res.taxableAmount).toBe(9500);
    expect(res.grossTotal).toBe(11510);
    expect(res.withholdingType).toBe('tds');
    expect(res.withholdingBaseAmount).toBe(9500);
    expect(res.withholdingAmount).toBe(190);
    expect(res.netSettlementAmount).toBe(11320);
    expect(res.settlementDirection).toBe('deducted_from_payable');
  });

  it('applies TCS on configured client transaction and adds to collection', () => {
    const res = calculateWithholdingBreakdown({
      grossSubtotal: 10000,
      discountTotal: 0,
      gstAmount: 1800,
      transactionClassification: 'client_debit_note',
      requestedMode: 'tcs',
      rules: SAMPLE_RULES,
    });

    expect(res.grossTotal).toBe(11800);
    expect(res.withholdingType).toBe('tcs');
    expect(res.withholdingBaseAmount).toBe(11800);
    expect(res.withholdingAmount).toBe(11.8);
    expect(res.netSettlementAmount).toBe(11811.8);
    expect(res.settlementDirection).toBe('added_to_collection');
  });

  it('returns zero withholding when no approved rule is configured', () => {
    const res = calculateWithholdingBreakdown({
      grossSubtotal: 5000,
      gstAmount: 900,
      transactionClassification: 'client_credit_note',
      requestedMode: 'tds',
      rules: SAMPLE_RULES,
    });

    expect(res.grossTotal).toBe(5900);
    expect(res.withholdingType).toBe('none');
    expect(res.withholdingAmount).toBe(0);
    expect(res.netSettlementAmount).toBe(5900);
    expect(res.settlementDirection).toBe('none');
  });

  it('calls mark_all_notifications_read RPC', async () => {
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: 3, error: null } as never);
    const updated = await markAllNotificationsReadInSupabase();
    expect(updated).toBe(3);
    expect(rpcSpy).toHaveBeenCalledWith('mark_all_notifications_read');
  });
});
