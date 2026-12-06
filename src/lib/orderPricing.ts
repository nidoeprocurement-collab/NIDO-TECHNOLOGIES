import { computeCartGST } from "./cartGstHelper";
import { getEffectiveTaxPctForCategory } from "./taxEngine";
import { isDigitalOnlyProduct, type ProductTypeMetadata } from "./productTypeRules";
import { getCartTaxRate, getCartUnitPriceInclusive } from "./vendorCartPricing";

export interface OrderPricingItem extends ProductTypeMetadata {
  priceNum: number;
  quantity?: number;
  cartDiscountPct?: number;
  clientId?: string;
  category?: string;
  selectedVendorId?: string;
  vendorPrice?: number;
  clientSellingPriceExclGst?: number;
  gstSnapshot?: number;
  subOrderId?: string;
  checkoutUnitPriceInclusive?: number;
  checkoutUnitPriceExclGst?: number;
  checkoutGstRate?: number;
}

export interface OrderPricingSnapshot {
  shippingDeliveryFee: number;
  platformFee?: number;
  platformFeePct?: number;
  subtotal?: number;
  preSlabDiscountSubtotal?: number;
  totalGst?: number;
  total_gst?: number;
  totalDiscountAmount?: number;
  total_discount?: number;
  totalDiscountPct?: number;
}

export interface OrderPricingSource {
  id: string;
  cartItems?: OrderPricingItem[];
  totalAmount?: string;
  totalAmountNum?: number;
  initialTotalAmountNum?: number;
  checkoutPricingSnapshot?: OrderPricingSnapshot;
}

export interface OrderPricingBreakdown {
  slabs: ReturnType<typeof computeCartGST>["slabs"];
  preTaxSubtotal: number;
  discountAmount: number;
  subtotalBeforeDiscount: number;
  totalGst: number;
  cgstAmount: number;
  sgstAmount: number;
  shippingDeliveryFee: number;
  platformFee: number;
  otherAdjustments: number;
  grandTotal: number;
}

export function getOrderSubOrderId(orderId: string, item: OrderPricingItem, index: number): string {
  return item.subOrderId || `SO-${orderId}-${String(index + 1).padStart(3, "0")}`;
}

export function getOrderLineUnitPriceInclusive(item: OrderPricingItem): number {
  if (
    typeof item.checkoutUnitPriceInclusive === "number" &&
    Number.isFinite(item.checkoutUnitPriceInclusive)
  ) {
    return Math.max(0, item.checkoutUnitPriceInclusive);
  }
  const taxRate = getCartTaxRate(item) ?? getEffectiveTaxPctForCategory(item.category || "");
  return getCartUnitPriceInclusive({ ...item, priceNum: Number(item.priceNum) || 0 }, taxRate);
}

function parseStoredAmount(order: OrderPricingSource): number {
  if (typeof order.totalAmountNum === "number" && Number.isFinite(order.totalAmountNum)) {
    return Math.max(0, order.totalAmountNum);
  }
  const parsed = Number(String(order.totalAmount || "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

/**
 * Rebuild the current customer-facing order total from the checkout snapshots.
 * Older orders did not persist discounted unit prices, so their stored original
 * total is apportioned across lines by their saved cart values instead.
 */
export function calculateRemainingOrderPricing(
  order: OrderPricingSource,
  cancelledSubOrderIds: Set<string>,
): OrderPricingBreakdown {
  const items = order.cartItems || [];
  const activeItems = items.filter(
    (item, index) => !cancelledSubOrderIds.has(getOrderSubOrderId(order.id, item, index)),
  );
  const hasCheckoutSnapshots = activeItems.length > 0 && activeItems.every(
    (item) =>
      typeof item.checkoutUnitPriceInclusive === "number" &&
      Number.isFinite(item.checkoutUnitPriceInclusive) &&
      typeof item.checkoutGstRate === "number" &&
      Number.isFinite(item.checkoutGstRate),
  );

  const gst = computeCartGST(
    activeItems.map((item) => {
      const rate = hasCheckoutSnapshots
        ? item.checkoutGstRate!
        : getCartTaxRate(item) ?? getEffectiveTaxPctForCategory(item.category || "");
      const inclusiveUnitPrice = hasCheckoutSnapshots
        ? item.checkoutUnitPriceInclusive!
        : getOrderLineUnitPriceInclusive(item);
      return {
        inclusiveAmount: inclusiveUnitPrice * Math.max(0, Number(item.quantity) || 0),
        category: item.category,
        taxRate: rate,
      };
    }),
  );
  const snapshot = order.checkoutPricingSnapshot;
  const fallbackOrderDiscountPct = snapshot
    ? Math.max(0, Math.min(99.99, Number(snapshot.totalDiscountPct) || 0))
    : 0;
  const discountAmount = activeItems.reduce((sum, item) => {
    const rawItemPct = Math.max(0, Math.min(99.99, Number(item.cartDiscountPct) || 0));
    const discountPct = rawItemPct > 0 ? rawItemPct : fallbackOrderDiscountPct;
    if (discountPct <= 0) return sum;
    const rate = hasCheckoutSnapshots
      ? item.checkoutGstRate!
      : getCartTaxRate(item) ?? getEffectiveTaxPctForCategory(item.category || "");
    const discountedUnitExclGst =
      typeof item.checkoutUnitPriceExclGst === "number" && Number.isFinite(item.checkoutUnitPriceExclGst)
        ? Math.max(0, item.checkoutUnitPriceExclGst)
        : getOrderLineUnitPriceInclusive(item) * 100 / (100 + rate);
    const discountedLineExclGst = discountedUnitExclGst * Math.max(0, Number(item.quantity) || 0);
    return sum + discountedLineExclGst * discountPct / (100 - discountPct);
  }, 0);
  const isFullOrder = cancelledSubOrderIds.size === 0;
  const resolvedTotalGst =
    gst.totalGst > 0
      ? gst.totalGst
      : isFullOrder && snapshot
        ? Math.max(0, Number(snapshot.totalGst ?? snapshot.total_gst) || 0)
        : gst.totalGst;
  const resolvedDiscountAmount =
    discountAmount > 0
      ? discountAmount
      : isFullOrder && snapshot
        ? Math.max(0, Number(snapshot.totalDiscountAmount ?? snapshot.total_discount) || 0)
        : discountAmount;
  const cgstAmount = resolvedTotalGst / 2;
  const sgstAmount = resolvedTotalGst - cgstAmount;

  if (hasCheckoutSnapshots && order.checkoutPricingSnapshot) {
    const round2 = (value: number) => Math.round(value * 100) / 100;
    const allPhysicalCount = items.filter((item) => !isDigitalOnlyProduct(item)).length;
    const activePhysicalCount = activeItems.filter((item) => !isDigitalOnlyProduct(item)).length;
    const totalOrderShipping = Math.max(0, Number(order.checkoutPricingSnapshot.shippingDeliveryFee) || 0);
    const shippingDeliveryFee =
      allPhysicalCount === 0 || activePhysicalCount === 0
        ? 0
        : activePhysicalCount === allPhysicalCount
          ? totalOrderShipping
          : round2(totalOrderShipping * (activePhysicalCount / allPhysicalCount));
    const snapshotPlatformFee = order.checkoutPricingSnapshot.platformFee;
    const hasFixedPlatformFee =
      typeof snapshotPlatformFee === "number" && Number.isFinite(snapshotPlatformFee);
    const totalOrderPlatformFee = hasFixedPlatformFee
      ? Math.max(0, snapshotPlatformFee)
      : (gst.preTaxSubtotal * Math.max(0, Number(order.checkoutPricingSnapshot.platformFeePct) || 0)) / 100;
    const platformFee =
      activeItems.length === 0
        ? 0
        : !hasFixedPlatformFee || activeItems.length === items.length
          ? totalOrderPlatformFee
          : round2(totalOrderPlatformFee * (activeItems.length / items.length));
    const grandTotal = gst.preTaxSubtotal + resolvedTotalGst + shippingDeliveryFee + platformFee;
    return {
      slabs: gst.slabs,
      preTaxSubtotal: gst.preTaxSubtotal,
      discountAmount: resolvedDiscountAmount,
      subtotalBeforeDiscount: gst.preTaxSubtotal + resolvedDiscountAmount,
      totalGst: resolvedTotalGst,
      cgstAmount,
      sgstAmount,
      shippingDeliveryFee,
      platformFee,
      otherAdjustments: 0,
      grandTotal,
    };
  }

  if (items.length === 0) {
    const grandTotal = parseStoredAmount(order);
    return {
      slabs: gst.slabs,
      preTaxSubtotal: gst.preTaxSubtotal,
      discountAmount,
      subtotalBeforeDiscount: gst.preTaxSubtotal + discountAmount,
      totalGst: gst.totalGst,
      cgstAmount,
      sgstAmount,
      shippingDeliveryFee: 0,
      platformFee: 0,
      otherAdjustments: grandTotal - gst.preTaxSubtotal - gst.totalGst,
      grandTotal,
    };
  }

  const initialTotal =
    typeof order.initialTotalAmountNum === "number" && Number.isFinite(order.initialTotalAmountNum)
      ? Math.max(0, order.initialTotalAmountNum)
      : parseStoredAmount(order);
  const allLineValue = items.reduce(
    (sum, item) => sum + (Number(item.priceNum) || 0) * Math.max(0, Number(item.quantity) || 0),
    0,
  );
  const remainingLineValue = activeItems.reduce(
    (sum, item) => sum + (Number(item.priceNum) || 0) * Math.max(0, Number(item.quantity) || 0),
    0,
  );
  const grandTotal = allLineValue > 0
    ? initialTotal * (remainingLineValue / allLineValue)
    : activeItems.length === 0
      ? 0
      : initialTotal;

  return {
    slabs: gst.slabs,
    preTaxSubtotal: gst.preTaxSubtotal,
    discountAmount,
    subtotalBeforeDiscount: gst.preTaxSubtotal + discountAmount,
    totalGst: gst.totalGst,
    cgstAmount,
    sgstAmount,
    shippingDeliveryFee: 0,
    platformFee: 0,
    otherAdjustments: grandTotal - gst.preTaxSubtotal - gst.totalGst,
    grandTotal,
  };
}
