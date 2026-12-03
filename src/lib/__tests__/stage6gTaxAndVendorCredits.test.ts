import { describe, expect, it, vi, beforeEach } from 'vitest';
import { supabase } from '@/lib/supabase';
import { saveWithholdingRulesToSupabase } from '@/lib/taxEngine';
import { applyVendorCreditAtomicInSupabase } from '@/lib/financeApi';
import { calculateWithholdingBreakdown } from '@/lib/withholdingEngine';

describe('Stage 6G Tax Withholding Config & Vendor Credit Application', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('persists withholding rules via save_withholding_rules_atomic when authenticated', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: 'admin-1' } } as never },
      error: null,
    });
    const rule = {
      id: 'rule-1',
      transactionClassification: 'vendor_credit_note' as const,
      withholdingType: 'tds' as const,
      sectionCode: '194C',
      label: 'Contractor TDS',
      ratePct: 2,
      baseType: 'taxable' as const,
      enabled: true,
    };
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: [rule],
      error: null,
    } as never);

    const saved = await saveWithholdingRulesToSupabase([rule], 'System Owner');
    expect(saved).toEqual([rule]);
    expect(rpcSpy).toHaveBeenCalledWith('save_withholding_rules_atomic', {
      p_rules: [rule],
      p_actor_name: 'System Owner',
    });
  });

  it('calls apply_vendor_credit_atomic with idempotency key', async () => {
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { id: 'app-1', applied_amount: 1500 },
      error: null,
    } as never);

    const res = await applyVendorCreditAtomicInSupabase({
      creditNoteId: 'cn-uuid-1',
      billId: 'bill-uuid-1',
      amount: 1500,
      idempotencyKey: 'vc-apply:cn-uuid-1:bill-uuid-1',
      actorName: 'Finance Admin',
    });

    expect(res).toEqual({ id: 'app-1', applied_amount: 1500 });
    expect(rpcSpy).toHaveBeenCalledWith('apply_vendor_credit_atomic', {
      p_credit_note_id: 'cn-uuid-1',
      p_bill_id: 'bill-uuid-1',
      p_amount: 1500,
      p_idempotency_key: 'vc-apply:cn-uuid-1:bill-uuid-1',
      p_actor_name: 'Finance Admin',
    });
  });

  it('keeps unconfigured transactions at safe none / 0% withholding', () => {
    const breakdown = calculateWithholdingBreakdown({
      grossSubtotal: 10000,
      discountTotal: 0,
      gstAmount: 1800,
      transactionClassification: 'client_credit_note',
      requestedMode: 'tds',
      rules: [],
    });
    expect(breakdown.withholdingType).toBe('none');
    expect(breakdown.withholdingAmount).toBe(0);
    expect(breakdown.netSettlementAmount).toBe(11800);
  });
});
