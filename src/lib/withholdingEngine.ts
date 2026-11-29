// ─── NIDO Transaction-Aware TDS/TCS Withholding Engine ────────────────────────
// Computes gross document total, withholding (TDS or TCS) from approved
// organization configuration, and net settlement amount separately.
// Never invents statutory rates or overwrites gross document totals.

export type TransactionClassification =
  | 'client_credit_note'
  | 'client_debit_note'
  | 'vendor_credit_note'
  | 'vendor_debit_note';

export type WithholdingType = 'none' | 'tds' | 'tcs';
export type WithholdingBaseType = 'taxable' | 'gross';
export type SettlementDirection = 'deducted_from_payable' | 'added_to_collection' | 'none';

export interface WithholdingRuleConfig {
  id: string;
  transactionClassification: TransactionClassification;
  withholdingType: WithholdingType;
  sectionCode: string;
  label: string;
  ratePct: number;
  baseType: WithholdingBaseType;
  enabled: boolean;
}

export interface WithholdingCalculationInput {
  grossSubtotal: number;
  discountTotal?: number;
  gstAmount: number;
  shippingCharges?: number;
  adjustment?: number;
  transactionClassification: TransactionClassification;
  requestedMode?: WithholdingType;
  sectionCode?: string;
  rules?: WithholdingRuleConfig[];
}

export interface WithholdingBreakdown {
  transactionClassification: TransactionClassification;
  grossSubtotal: number;
  discountTotal: number;
  taxableAmount: number;
  gstAmount: number;
  shippingCharges: number;
  adjustment: number;
  grossTotal: number;
  withholdingType: WithholdingType;
  withholdingSection: string | null;
  withholdingRate: number;
  withholdingBaseType: WithholdingBaseType;
  withholdingBaseAmount: number;
  withholdingAmount: number;
  netSettlementAmount: number;
  settlementDirection: SettlementDirection;
}

const round2 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

export function calculateWithholdingBreakdown(input: WithholdingCalculationInput): WithholdingBreakdown {
  const grossSubtotal = Math.max(0, round2(input.grossSubtotal));
  const discountTotal = Math.min(grossSubtotal, Math.max(0, round2(input.discountTotal ?? 0)));
  const taxableAmount = Math.max(0, round2(grossSubtotal - discountTotal));
  const gstAmount = Math.max(0, round2(input.gstAmount));
  const shippingCharges = Math.max(0, round2(input.shippingCharges ?? 0));
  const adjustment = round2(input.adjustment ?? 0);
  const grossTotal = Math.max(0, round2(taxableAmount + gstAmount + shippingCharges + adjustment));

  const rules = Array.isArray(input.rules) ? input.rules : [];
  const matched = rules.find((r) => {
    if (!r.enabled) return false;
    if (r.transactionClassification !== input.transactionClassification) return false;
    if (input.sectionCode && r.sectionCode.toLowerCase() !== input.sectionCode.toLowerCase()) return false;
    if (input.requestedMode && input.requestedMode !== 'none' && r.withholdingType !== input.requestedMode) return false;
    return true;
  });

  const withholdingType: WithholdingType = matched && matched.ratePct > 0 && matched.withholdingType !== 'none'
    ? matched.withholdingType
    : 'none';
  const withholdingRate = withholdingType === 'none' ? 0 : Math.min(100, Math.max(0, round2(matched?.ratePct ?? 0)));
  const withholdingBaseType: WithholdingBaseType = matched?.baseType === 'gross' ? 'gross' : 'taxable';
  const withholdingBaseAmount = withholdingType === 'none'
    ? 0
    : withholdingBaseType === 'gross' ? grossTotal : taxableAmount;
  const withholdingAmount = withholdingType === 'none'
    ? 0
    : round2(withholdingBaseAmount * (withholdingRate / 100));

  let netSettlementAmount = grossTotal;
  let settlementDirection: SettlementDirection = 'none';
  if (withholdingType === 'tds') {
    netSettlementAmount = Math.max(0, round2(grossTotal - withholdingAmount));
    settlementDirection = 'deducted_from_payable';
  } else if (withholdingType === 'tcs') {
    netSettlementAmount = round2(grossTotal + withholdingAmount);
    settlementDirection = 'added_to_collection';
  }

  return {
    transactionClassification: input.transactionClassification,
    grossSubtotal,
    discountTotal,
    taxableAmount,
    gstAmount,
    shippingCharges,
    adjustment,
    grossTotal,
    withholdingType,
    withholdingSection: matched?.sectionCode ?? input.sectionCode ?? null,
    withholdingRate,
    withholdingBaseType,
    withholdingBaseAmount,
    withholdingAmount,
    netSettlementAmount,
    settlementDirection,
  };
}
