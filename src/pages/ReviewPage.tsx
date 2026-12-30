import { useState, useEffect, useRef } from "react";
import { getPrefix } from "@/lib/configService";
import { toast } from "sonner";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import { checkoutCartToOrderInSupabase, updateOrderAssignmentInSupabase } from "@/lib/ordersApi";
import { reserveAndAddToCartInSupabase } from "@/lib/cartAndStockApi";
import { supabase } from "@/lib/supabase";
import { getCatalogProducts } from "@/lib/catalogStore";
import { resolveAndAssignOrderLive } from "@/lib/liveAssignmentStore";
import { appendOrderActivityOnce } from "@/lib/orderActivityStore";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ChevronRight, ArrowLeft, Pencil, MapPin, CreditCard, Landmark, Wallet, Banknote, Building2, Lock } from "lucide-react";
import CheckoutStepper from "./CheckoutStepper";
import OrderSummaryPanel from "./OrderSummaryPanel";
import { useCart } from "@/contexts/CartContext";
import { calculateCartPricing } from "@/lib/cartPricing";
import { useMyOrders, type OrderCartItem } from "@/contexts/MyOrdersContext";
import { createApprovalRequest } from "@/lib/approvalEngine";
import { reserveVendorStock } from "@/lib/vendorStore";
import { useI18n } from "@/i18n/I18nProvider";
import { formatCurrency } from "@/lib/formatters";
import {
  DELIVERY_INSTRUCTIONS_KEY,
  ORDER_NOTES_KEY,
  limitCheckoutNote,
} from "@/lib/checkoutNotes";
import { useAuth } from "@/contexts/AuthContext";
import { getOrderRequesterOptions, ORDER_REQUESTER_KEY, normalizeOrderRequester, resolveOrderRequester } from "@/lib/orderRequester";
import { getPortalUsersByClient } from "@/lib/portalUserStore";
import { getClientForPortal, getClients } from "@/lib/clientStore";
import { createDraftPOsForOrder } from "@/lib/orderPurchaseOrderService";
import { createDraftPOsForOrderInSupabase } from "@/lib/purchaseOrdersApi";
import { isDigitalOnlyProduct } from "@/lib/productTypeRules";
import ProductConfigurationSummary from "@/components/shared/ProductConfigurationSummary";
import {
  resolveOrderConfirmationRecipient,
  sendOrderConfirmationEmail,
} from "@/lib/orderConfirmationEmail";

// ── Address helpers (mirrors CheckoutPage) ─────────────────────────────────────

interface DeliveryAddress {
  id: number;
  label: string;
  line1: string;
  line2: string;
  city?: string;
  state?: string;
  country?: string;
  zip?: string;
  phone: string;
  attention?: string;
  attentionName?: string;
  isDefault: boolean;
}

function loadAddresses(clientId: string): DeliveryAddress[] {
  try {
    const raw = localStorage.getItem(`nido_delivery_addresses_${clientId}`);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return [];
}

function selectedAddressKey(clientId: string) {
  return `nido_selected_delivery_address_${clientId}`;
}

function formatPrice(n: number) {
  return formatCurrency(n, undefined, { decimals: 0 });
}

export default function ReviewPage() {
  const navigate = useNavigate();
  const location = useLocation();
  useI18n();
  const { items: cart, consumeCart } = useCart();
  const { addOrder, setOrders } = useMyOrders();
  const [isPlacingOrder, setIsPlacingOrder] = useState(false);
  const orderPlacedRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `idem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  );
  const { user, isClientPortalUser } = useAuth();
  const isPortalFlow = location.pathname.startsWith("/portal/");
  const catalogPath = isPortalFlow ? "/portal/catalog" : "/shop";
  const cartPath = isPortalFlow ? "/portal/shop/cart" : "/shop/cart";
  const checkoutPath = isPortalFlow ? "/portal/shop/checkout" : "/shop/checkout";
  const paymentPath = isPortalFlow ? "/portal/shop/checkout/payment" : "/shop/checkout/payment";
  const orderConfirmationPath = isPortalFlow ? "/portal/shop/order-confirmation" : "/shop/order-confirmation";

  const clientId = isClientPortalUser
    ? (user?.clientId || cart.find((item) => item.clientId)?.clientId || "")
    : (localStorage.getItem("nido_shop_selected_client") || "");
  const requesterStorageKey = isClientPortalUser && user?.id
    ? `${ORDER_REQUESTER_KEY}:${user.id}`
    : ORDER_REQUESTER_KEY;
  const [addresses, setAddresses] = useState<DeliveryAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<number | null>(null);
  const [deliveryInstructions, setDeliveryInstructions] = useState("");

  useEffect(() => {
    const loadedAddresses = loadAddresses(clientId);
    setAddresses(loadedAddresses);
    const savedId = Number(localStorage.getItem(selectedAddressKey(clientId)));
    const savedAddress = Number.isFinite(savedId)
      ? loadedAddresses.find((address) => address.id === savedId)
      : undefined;
    const nextAddressId = savedAddress?.id
      ?? loadedAddresses.find((address) => address.isDefault)?.id
      ?? loadedAddresses[0]?.id
      ?? null;
    setSelectedAddressId(nextAddressId);
    setDeliveryInstructions(limitCheckoutNote(localStorage.getItem(DELIVERY_INSTRUCTIONS_KEY) || ""));
  }, [clientId]);

  const requiresDeliveryDetails = cart.some((item) => !isDigitalOnlyProduct(item));
  const selectedAddr = requiresDeliveryDetails
    ? addresses.find((a) => a.id === selectedAddressId) ?? null
    : null;

  // Read saved payment terms (selected on the checkout page)
  const paymentTermsStorageKey = clientId
    ? `nido_payment_terms:${encodeURIComponent(clientId)}`
    : "nido_payment_terms";
  const paymentTermModeStorageKey = clientId
    ? `nido_payment_term_mode:${encodeURIComponent(clientId)}`
    : "nido_payment_term_mode";
  const selectedPaymentTerms = clientId
    ? localStorage.getItem(paymentTermsStorageKey) ?? ""
    : localStorage.getItem(paymentTermsStorageKey) || "Net 30";
  const selectedPaymentTermMode = localStorage.getItem(paymentTermModeStorageKey)
    || localStorage.getItem("nido_payment_term_mode")
    || (selectedPaymentTerms === "Prepaid" ? "prepaid" : "postpaid");
  const paymentTermsLabel = (() => {
    if (selectedPaymentTermMode === "prepaid") {
      return "Prepaid (Payment before order processing)";
    }
    const map: Record<string, string> = {
      "Net 30": "Net 30 (Payment due in 30 days)",
      "Net 45": "Net 45 (Payment due in 45 days)",
      "Net 60": "Net 60 (Payment due in 60 days)",
      "Net 90": "Net 90 (Payment due in 90 days)",
      "Immediate": "Immediate (Payment on delivery)",
      "Advance": "Advance (Payment before dispatch)",
    };
    return map[selectedPaymentTerms] || selectedPaymentTerms;
  })();

  // Read saved payment selection
  const savedPayment: Record<string, string> = (() => {
    try { return JSON.parse(localStorage.getItem("nido_payment_selection") || "{}"); } catch { return {}; }
  })();
  const paymentMethodId: string = savedPayment.paymentMethod || "card";

  const PAYMENT_LABELS: Record<string, string> = {
    card: "Credit / Debit Card",
    netbanking: "Net Banking",
    upi: "UPI",
    wallets: "Wallet",
    neft: "NEFT / RTGS",
    ban: "Company BAN",
  };
  const WALLET_NAMES: Record<string, string> = {
    phonepe: "PhonePe", paytm: "Paytm", amazonpay: "Amazon Pay",
    googlepay: "Google Pay", mobikwik: "MobiKwik",
  };

  function getPaymentSummary() {
    const label = PAYMENT_LABELS[paymentMethodId] ?? paymentMethodId;
    switch (paymentMethodId) {
      case "card": {
        const last4 = savedPayment.cardNumber?.replace(/\s/g, "").slice(-4) || "";
        const name = savedPayment.cardName || "";
        return { label, detail: last4 ? `**** **** **** ${last4}${name ? ` • ${name}` : ""}` : "Card details entered" };
      }
      case "netbanking":
        return { label, detail: savedPayment.netBankingBank || "Bank selected" };
      case "upi":
        return { label, detail: savedPayment.upiId || "UPI ID entered" };
      case "wallets": {
        const wName = WALLET_NAMES[savedPayment.selectedWallet] ?? savedPayment.selectedWallet ?? "Wallet selected";
        const mob = savedPayment.walletMobile ? ` • +91 ${savedPayment.walletMobile}` : "";
        return { label, detail: `${wName}${mob}` };
      }
      case "neft":
        return { label, detail: savedPayment.neftAccountName ? `${savedPayment.neftAccountName} • ${savedPayment.neftBankName || ""}` : "Bank account entered" };
      case "ban":
        return { label, detail: "Billed to company account" };
      default:
        return { label, detail: "" };
    }
  }

  function getPaymentIcon() {
    switch (paymentMethodId) {
      case "card": return <CreditCard size={14} className="text-white" />;
      case "netbanking": return <Landmark size={14} className="text-white" />;
      case "wallets": return <Wallet size={14} className="text-white" />;
      case "neft": return <Banknote size={14} className="text-white" />;
      case "ban": return <Building2 size={14} className="text-white" />;
      default: return <CreditCard size={14} className="text-white" />;
    }
  }

  const paymentSummary = getPaymentSummary();

  const cartPricing = calculateCartPricing(cart);
  const {
    slabs: gstSlabs,
    totalGst,
    preSlabDiscountSubtotal,
    totalDiscountAmount,
    totalDiscountPct,
    preTaxSubtotal: subtotal,
    shippingDeliveryFee,
    platformFee,
    grandTotal: totalAmount,
  } = cartPricing;
  const orderItemRows = cart.map((item, index) => {
    const linePricing = cartPricing.lines[index];
    const unitPriceExclTax = linePricing?.checkoutUnitPriceExclGst ?? item.priceNum;
    const baseUnitPrice = linePricing
      ? linePricing.taxRate > 0
        ? linePricing.baseUnitPriceInclusive * 100 / (100 + linePricing.taxRate)
        : linePricing.baseUnitPriceInclusive
      : item.priceNum;
    const taxableAmount = unitPriceExclTax * item.quantity;
    const taxAmount = linePricing
      ? Math.max(0, (linePricing.checkoutUnitPriceInclusive - linePricing.checkoutUnitPriceExclGst) * item.quantity)
      : 0;
    const totalAmount = (linePricing?.checkoutUnitPriceInclusive ?? item.priceNum) * item.quantity;
    const discountAmount = linePricing
      ? linePricing.combinedDiscountPerUnitExclGst * item.quantity
      : 0;

    return {
      item,
      baseUnitPrice,
      unitPriceExclTax,
      taxableAmount,
      taxRate: linePricing?.taxRate ?? 0,
      taxAmount,
      totalAmount,
      discountAmount,
      discountPct: linePricing?.combinedDiscountPct ?? 0,
    };
  });
  const orderItemTotals = orderItemRows.reduce(
    (totals, row) => ({
      quantity: totals.quantity + row.item.quantity,
      discountAmount: totals.discountAmount + row.discountAmount,
      taxableAmount: totals.taxableAmount + row.taxableAmount,
      taxAmount: totals.taxAmount + row.taxAmount,
      totalAmount: totals.totalAmount + row.totalAmount,
    }),
    { quantity: 0, discountAmount: 0, taxableAmount: 0, taxAmount: 0, totalAmount: 0 },
  );
  const handlePlaceOrder = async () => {
    const now = new Date();
    const today = now.toISOString().split("T")[0];
    const itemsSnapshot = cart.map((i, index) => {
      const linePricing = cartPricing.lines[index];
      return {
        ...i,
        cartDiscountPct: linePricing.combinedDiscountPct,
        checkoutUnitPriceInclusive: linePricing.checkoutUnitPriceInclusive,
        checkoutUnitPriceExclGst: linePricing.checkoutUnitPriceExclGst,
        checkoutGstRate: linePricing.taxRate,
      };
    });
    const orderNotes = limitCheckoutNote(localStorage.getItem(ORDER_NOTES_KEY) || "").trim();
    const orderDate = now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const orderTime = now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    const formattedTotal = formatCurrency(totalAmount);
    const poRef = Date.now().toString().slice(-6);
    const requesterOptions = getOrderRequesterOptions(
      getPortalUsersByClient(cart[0]?.clientId || clientId).filter(user => user.status === "active"),
    );
    const selectedRequesterValue = normalizeOrderRequester(localStorage.getItem(requesterStorageKey));
    const requester = resolveOrderRequester(
      selectedRequesterValue,
      user?.name,
      requesterOptions,
    );
    const orderedBy = user?.name?.trim() || "Owner";
    const orderedFor = requesterOptions.find(option => option.value === selectedRequesterValue)?.label
      || "Ordered by self";
    const selectedClientId = cart[0]?.clientId || clientId || "";
    const selectedClient = isClientPortalUser
      ? getClientForPortal(selectedClientId)
      : getClients().find(candidate => candidate.id === selectedClientId);
    const clientName = selectedClient?.name || user?.clientName || selectedClientId || "—";

    const useSupabaseCheckout =
      isSupabaseUuid(selectedClientId) &&
      Boolean(user?.id && isSupabaseUuid(user.id));

    let orderNumber: string;
    if (useSupabaseCheckout) {
      if (isPlacingOrder) return;
      setIsPlacingOrder(true);
      try {
        // Ensure every cart item is synced/reserved in Supabase cart_items before checkout
        const unsyncedItems = cart.filter((i) => !i.dbCartItemId);
        if (unsyncedItems.length > 0) {
          const catalog = getCatalogProducts();
          for (const item of unsyncedItems) {
            let masterId = item.masterCatalogueItemId && isSupabaseUuid(item.masterCatalogueItemId)
              ? item.masterCatalogueItemId
              : "";
            if (!masterId && item.productCode) {
              const code = String(item.productCode).trim().toLowerCase();
              const match = catalog.find(
                (c) => isSupabaseUuid(c.id) && (c.id.toLowerCase() === code || c.masterProductCode.trim().toLowerCase() === code)
              );
              masterId = match?.id || "";
            }
            if (!masterId && item.productCode) {
              const { data } = await supabase
                .from("master_catalogue_items")
                .select("id")
                .eq("master_product_code", item.productCode)
                .maybeSingle();
              masterId = (data as { id?: string } | null)?.id || "";
            }
            if (!isSupabaseUuid(masterId) || !item.selectedVendorId || !isSupabaseUuid(item.selectedVendorId)) {
              throw new Error(`Item "${item.name}" is missing vendor or catalogue sync. Please remove and re-add it from the Shop.`);
            }
            await reserveAndAddToCartInSupabase(selectedClientId, masterId, item, item.quantity);
          }
        }
        const createdOrder = await checkoutCartToOrderInSupabase({
          idempotencyKey: idempotencyKeyRef.current,
          clientId: selectedClientId,
          orderedFor,
          paymentMethod: paymentSummary.label,
          paymentDetail: paymentSummary.detail,
          paymentTerms: paymentTermsLabel,
          orderNotes,
          deliveryAddress: selectedAddr
            ? [selectedAddr.line1, selectedAddr.line2, selectedAddr.city, selectedAddr.state, selectedAddr.zip]
              .filter(Boolean).join(", ")
            : "",
          deliveryDetails: selectedAddr
            ? {
              label: selectedAddr.label,
              attentionName: selectedAddr.attentionName || selectedAddr.attention || "",
              line1: selectedAddr.line1,
              line2: selectedAddr.line2,
              city: selectedAddr.city,
              state: selectedAddr.state,
              country: selectedAddr.country,
              zip: selectedAddr.zip,
              phone: selectedAddr.phone,
              instructions: deliveryInstructions,
            }
            : {},
          checkoutPricingSnapshot: {
            preSlabDiscountSubtotal,
            totalDiscountAmount,
            totalDiscountPct,
            subtotal,
            totalGst,
            shippingDeliveryFee,
            platformFee,
            totalAmount,
          },
          subtotal,
          totalGst,
          totalDiscount: totalDiscountAmount,
          shippingDeliveryFee,
          platformFee: cartPricing.platformFee,
          totalAmount,
        });
        orderNumber = createdOrder.id;
        let finalOrder = createdOrder;
        const alreadyAssignedAtCreate = Boolean(
          createdOrder.assigned &&
          createdOrder.assigned !== "Unassigned" &&
          createdOrder.assigned !== "Assignment pending" &&
          createdOrder.assigned !== "—",
        );
        try {
          if (!alreadyAssignedAtCreate) {
          const clientTier = String(selectedClient?.client_tier || selectedClient?.tier || "");
          const liveAssignment = await resolveAndAssignOrderLive({ clientTier });
          if (liveAssignment.status === "assigned" && liveAssignment.assignedEmployeeName) {
            const assignedOn = new Date().toISOString().split("T")[0];
            await updateOrderAssignmentInSupabase(
              createdOrder.id,
              {
                assignedName: liveAssignment.assignedEmployeeName,
                assignedRole: liveAssignment.assignedRole,
                assignedOn,
                assignmentCompleted: true,
                autoAssignmentStatus: "assigned",
              },
              createdOrder.dbOrderId,
            ).catch(() => undefined);
            appendOrderActivityOnce(
              createdOrder.id,
              `activity_assignment_${createdOrder.id}`,
              `Order ${createdOrder.id} automatically assigned to ${liveAssignment.assignedEmployeeName}${liveAssignment.assignedRole ? ` (${liveAssignment.assignedRole})` : ""}.`,
              { actor: "Auto Assignment", eventType: "activity" },
            );
            finalOrder = {
              ...createdOrder,
              assigned: liveAssignment.assignedEmployeeName,
              assignedRole: liveAssignment.assignedRole,
              assignedInitial: liveAssignment.assignedEmployeeName.charAt(0).toUpperCase() || "U",
              assignedOn,
              autoAssignmentStatus: "assigned",
              assignmentCompleted: true,
            };
          } else if (liveAssignment.status === "disabled" || liveAssignment.status === "unassigned") {
            await updateOrderAssignmentInSupabase(
              createdOrder.id,
              {
                assignedName: createdOrder.assigned || "Unassigned",
                assignedRole: createdOrder.assignedRole || "",
                assignmentCompleted: false,
                autoAssignmentStatus: liveAssignment.status,
              },
              createdOrder.dbOrderId,
            ).catch(() => undefined);
            finalOrder = {
              ...createdOrder,
              autoAssignmentStatus: liveAssignment.status,
            };
          }
          }
        } catch {
          // Non-blocking: order is already persisted
        }
        setOrders((prev) => [finalOrder, ...prev.filter((o) => o.id !== finalOrder.id)]);
      } catch (err) {
        setIsPlacingOrder(false);
        toast.error(err instanceof Error ? err.message : "Unable to place order. Please try again.");
        return;
      }
      setIsPlacingOrder(false);
    } else {
      orderNumber = addOrder({
        clientId: selectedClientId,
        client: clientName,
        clientColor: "#2563eb",
        clientInitial: "N",
        poNumber: `${getPrefix("purchaseOrder") || "PO-"}${poRef}`,
        requester: orderedBy,
        requesterId: user?.id || "",
        requesterEmail: user?.email || "",
        orderedFor,
        // Hold every newly placed order until the centralized approval
        // evaluation completes. Orders without a matching workflow are
        // released immediately below, while matching workflows keep POs
        // blocked until final approval.
        deferPurchaseOrders: true,
        requesterRole: user?.role || "System Owner",
        requesterInitial: orderedBy.charAt(0).toUpperCase() || "O",
        requesterColor: "#6b46c1",
        assigned: "Admin",
        assignedRole: "Admin",
        assignedInitial: "A",
        assignedColor: "#276749",
        orderDate,
        orderTime,
        status: "Processing",
        slaTime: "02:00",
        slaAlert: false,
        totalAmount: formattedTotal,
        totalAmountNum: totalAmount,
        checkoutPricingSnapshot: {
          preSlabDiscountSubtotal,
          totalDiscountAmount,
          totalDiscountPct,
          subtotal,
          totalGst,
          shippingDeliveryFee,
          platformFee,
          totalAmount,
        },
        paymentMethod: paymentSummary.label,
        paymentDetail: paymentSummary.detail,
        paymentTerms: paymentTermsLabel,
        orderNotes,
        deliveryAddress: selectedAddr
          ? [selectedAddr.line1, selectedAddr.line2, selectedAddr.city, selectedAddr.state, selectedAddr.zip]
            .filter(Boolean).join(", ")
          : "",
        deliveryDetails: selectedAddr
          ? {
            label: selectedAddr.label,
            attentionName: selectedAddr.attentionName || selectedAddr.attention || "",
            line1: selectedAddr.line1,
            line2: selectedAddr.line2,
            city: selectedAddr.city,
            state: selectedAddr.state,
            country: selectedAddr.country,
            zip: selectedAddr.zip,
            phone: selectedAddr.phone,
            instructions: deliveryInstructions,
          }
          : undefined,
        cartItems: itemsSnapshot.map((i) => ({
          id: i.id,
          name: i.name,
          image: i.image,
          priceNum: i.priceNum,
          quantity: i.quantity,
          category: i.category,
          specs: Array.isArray(i.specs) ? i.specs : i.specs ? [i.specs] : [],
          moq: i.moq,
          productType: i.productType,
          physicalType: i.physicalType,
          fulfillmentType: i.fulfillmentType,
          commercialTerms: i.commercialTerms,
          clientId: i.clientId,
          productCode: i.productCode,
          vendorAllocations: i.vendorAllocations,
          // Vendor snapshot locked at add-to-cart time — travels with the order
          selectedVendorId: i.selectedVendorId,
          selectedVendorName: i.selectedVendorName,
          vendorPrice: i.vendorPrice,
          clientSellingPriceExclGst: i.clientSellingPriceExclGst,
          landedCost: i.landedCost,
          gstSnapshot: i.gstSnapshot,
          checkoutUnitPriceInclusive: i.checkoutUnitPriceInclusive,
          checkoutUnitPriceExclGst: i.checkoutUnitPriceExclGst,
          checkoutGstRate: i.checkoutGstRate,
          cartDiscountPct: i.cartDiscountPct,
          hsnSnapshot: i.hsnSnapshot,
          vendorRating: i.vendorRating,
          configuration: i.configuration,
          configurationPriceAdjustment: i.configurationPriceAdjustment,
          stockReservationId: `res_${i.productCode || i.id}_${i.selectedVendorId || "none"}_${Date.now()}`,
        })) satisfies OrderCartItem[],
      });
    }

    // Evaluate the selected client's active portal workflow immediately after
    // the order is created. If no workflow matches, the existing order flow
    // remains unchanged; matching requests become visible in the portal.
    try {
      const approvalRequests = await createApprovalRequest({
        module: "Order",
        trigger: "Order created",
        reference: orderNumber,
        amount: totalAmount,
        requestedBy: user?.id || "system",
        requestedByName: orderedBy,
        requestedByRole: user?.role || "",
        userType: user?.userType || "nido_admin",
        clientId: selectedClientId,
        clientName,
        context: {
          amount: totalAmount,
          orderNumber,
          client: selectedClientId,
          requester,
        },
      });
      // If no active workflow matched, release the order immediately so the
      // normal non-approval checkout path is unchanged. Matching NIDO or
      // client workflows keep POs blocked until final approval.
      if (approvalRequests.length === 0) {
        if (useSupabaseCheckout) {
          if (!isClientPortalUser) {
            await createDraftPOsForOrderInSupabase(orderNumber, paymentTermsLabel);
          }
        } else {
          createDraftPOsForOrder(orderNumber, itemsSnapshot.map((item) => ({
            ...item,
            subOrderId: item.subOrderId,
          })), paymentTermsLabel);
        }
      }
    } catch {
      // Order is already created; do not block navigation to the confirmation page.
    }

    if (!useSupabaseCheckout) {
      // Reserve stock locally only in offline/non-Supabase fallback mode;
      // Supabase checkout transitions reservations already created at add-to-cart.
      for (const item of itemsSnapshot) {
        if (!item.productCode) continue;
        for (const alloc of (item.vendorAllocations || [])) {
          if (alloc.vendorId && alloc.allocated > 0) {
            reserveVendorStock(alloc.vendorId, item.productCode, alloc.allocated);
          }
        }
      }
    }

    const portalUsersForClient = getPortalUsersByClient(selectedClientId);
    const matchedRequesterUser = portalUsersForClient.find(
      (portalUser) => portalUser.name?.trim().toLowerCase() === requester.trim().toLowerCase(),
    );
    const confirmationEmail = resolveOrderConfirmationRecipient({
      isClientPortalUser,
      userEmail: user?.email,
      clientEmail: selectedClient?.email,
      requesterEmail: matchedRequesterUser?.email,
    });
    const formattedDeliveryAddress = selectedAddr
      ? [selectedAddr.line1, selectedAddr.line2, selectedAddr.city, selectedAddr.state, selectedAddr.zip]
        .filter(Boolean)
        .join(", ")
      : "";

    void sendOrderConfirmationEmail({
      toEmail: confirmationEmail,
      recipientName: orderedBy,
      clientName,
      orderNumber,
      orderDate: today,
      paymentMethod: paymentSummary.label,
      paymentTerms: paymentTermsLabel,
      deliveryAddress: formattedDeliveryAddress,
      items: orderItemRows.map((row) => ({
        name: row.item.name,
        quantity: row.item.quantity,
        image: row.item.image,
        productCode: row.item.productCode,
        baseUnitPrice: row.baseUnitPrice,
        discountPct: row.discountPct,
        discountAmount: row.discountAmount,
        unitPriceExclTax: row.unitPriceExclTax,
        taxableAmount: row.taxableAmount,
        taxRate: row.taxRate,
        taxAmount: row.taxAmount,
        lineTotal: row.totalAmount,
      })),
      subtotal,
      discountAmount: totalDiscountAmount,
      totalGst,
      shippingFee: shippingDeliveryFee,
      platformFee,
      totalAmount,
    })
      .then((emailResult) => {
        if (emailResult.sent) {
          toast.success(`Confirmation email sent to ${confirmationEmail}`);
        } else if (emailResult.deduplicated) {
          toast.info(`Confirmation email already sent to ${confirmationEmail}`);
        } else {
          toast.warning(
            `Order placed, but confirmation email could not be sent to ${confirmationEmail || "recipient"}: ${emailResult.error || "Email service unavailable"}`,
          );
        }
      })
      .catch(() => {
        toast.warning(`Order placed, but confirmation email could not be sent to ${confirmationEmail || "recipient"}.`);
      });

    orderPlacedRef.current = true;
    toast.info("Order placed! You have 1 hour to cancel the order or any item in it.");
    localStorage.removeItem(DELIVERY_INSTRUCTIONS_KEY);
    localStorage.removeItem(ORDER_NOTES_KEY);
    localStorage.removeItem(selectedAddressKey(clientId));
    navigate(`${orderConfirmationPath}/${orderNumber}`, {
      replace: true,
      state: {
        orderNumber,
        orderDate: today,
        items: itemsSnapshot,
        subtotal,
        gst: totalGst,
        gstSlabs,
        shipping: shippingDeliveryFee,
        platformFee,
        total: totalAmount,
        address: selectedAddr
          ? { label: selectedAddr.label, line1: selectedAddr.line1, line2: selectedAddr.line2 ?? "", city: selectedAddr.city ?? "", state: selectedAddr.state ?? "", zip: selectedAddr.zip ?? "", phone: selectedAddr.phone }
          : null,
        paymentMethod: paymentSummary.label,
        paymentDetail: paymentSummary.detail,
        paymentTerms: paymentTermsLabel,
        clientEmail: confirmationEmail,
        clientName,
      },
    });
    consumeCart();
  };

  if (cart.length === 0 && !orderPlacedRef.current) {
    return <Navigate to={cartPath} replace />;
  }

  return (
    <div className="min-h-screen w-full min-w-0 bg-white py-6">
      <div className="w-full min-w-0">
        {/* Breadcrumb */}
        <div className="flex items-center gap-1.5 text-sm text-gray-500 mb-4">
          <button onClick={() => navigate(catalogPath)} className="hover:text-blue-600">Home</button>
          <ChevronRight size={14} />
          <span>Shopping</span>
          <ChevronRight size={14} />
          <button onClick={() => navigate(cartPath)} className="hover:text-blue-600">My Cart</button>
          <ChevronRight size={14} />
          <button onClick={() => navigate(checkoutPath)} className="hover:text-blue-600">Checkout</button>
          <ChevronRight size={14} />
          <button onClick={() => navigate(paymentPath)} className="hover:text-blue-600">Payment</button>
          <ChevronRight size={14} />
          <span className="text-gray-900 font-medium">Review &amp; Place Order</span>
        </div>

        <h1 className="text-2xl font-bold text-gray-900 mb-1">Review &amp; Place Order</h1>
        <p className="text-sm text-gray-500 mb-6">Please review your order details before placing the order</p>

        <CheckoutStepper current={3} />

        <div className="flex flex-col lg:flex-row gap-[2mm] items-stretch lg:items-start">
          {/* Left */}
          <div className="flex-1 min-w-0 space-y-4">

            {/* Delivery Details */}
            <div className="bg-white border border-gray-200 rounded-xl p-6">
              {requiresDeliveryDetails ? (
                <>
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="font-semibold text-gray-900">Delivery Details</h2>
                    <button onClick={() => navigate(checkoutPath)} className="flex items-center gap-1 text-xs text-blue-600 hover:underline">
                      <Pencil size={11} /> Edit
                    </button>
                  </div>
                  {selectedAddr ? (
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center shrink-0">
                        <MapPin size={18} className="text-blue-500" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="font-medium text-sm text-gray-900">{selectedAddr.label}</span>
                          {selectedAddr.isDefault && (
                            <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">Default</span>
                          )}
                        </div>
                        <p className="text-xs text-gray-500 leading-relaxed">
                          {selectedAddr.line1}
                          {selectedAddr.line2 && <><br />{selectedAddr.line2}</>}
                          <br />{selectedAddr.phone}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-400">No delivery address selected. <button onClick={() => navigate(checkoutPath)} className="text-blue-600 hover:underline">Add one</button></p>
                  )}
                </>
              ) : (
                <div>
                  <h2 className="font-semibold text-gray-900">Digital delivery</h2>
                  <p className="mt-1 text-sm text-gray-500">No physical delivery address is required for this order.</p>
                </div>
              )}
            </div>

            {/* Payment Method */}
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold text-gray-900 text-sm">Payment Method</h2>
                <button onClick={() => navigate(paymentPath)} className="flex items-center gap-1 text-xs text-blue-600 hover:underline">
                  <Pencil size={11} /> Edit
                </button>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-10 h-7 bg-blue-600 rounded flex items-center justify-center shrink-0">
                  {getPaymentIcon()}
                </div>
                <div>
                  <p className="text-sm font-medium text-gray-900">{paymentSummary.label}</p>
                  {paymentSummary.detail && (
                    <p className="text-xs text-gray-500">{paymentSummary.detail}</p>
                  )}
                </div>
              </div>
            </div>

            {/* Order Items */}
            <div className="bg-white border border-gray-300 rounded-lg overflow-hidden">
              <div className="flex items-center justify-between px-2 py-2 border-b border-gray-100">
                <h2 className="font-semibold text-gray-900">Order Items ({cart.length})</h2>
                <button onClick={() => navigate(cartPath)} className="flex items-center gap-1 text-xs text-blue-600 hover:underline">
                  <Pencil size={11} /> Edit Cart
                </button>
              </div>
              {cart.length === 0 ? (
                <div className="py-12 text-center text-gray-400 text-sm">No items in cart</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1040px] table-fixed border-collapse">
                    <colgroup>
                      <col style={{ width: "27%" }} />
                      <col style={{ width: "10%" }} />
                      <col style={{ width: "10%" }} />
                      <col style={{ width: "12%" }} />
                      <col style={{ width: "6%" }} />
                      <col style={{ width: "11%" }} />
                      <col style={{ width: "7%" }} />
                      <col style={{ width: "9%" }} />
                      <col style={{ width: "8%" }} />
                    </colgroup>
                    <thead>
                      <tr className="bg-gray-100 border-b border-gray-300">
                        <th className="text-left text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Item</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Base Unit<br />Price</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Discount</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Unit Price<br />(Excl. Tax)</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Qty</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Taxable<br />Amount</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Tax<br />Rate</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3 border-r border-gray-300">Tax<br />Amount</th>
                        <th className="text-center text-[11px] font-semibold text-gray-800 uppercase tracking-wide px-2 py-3">Total<br />Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderItemRows.map((row) => {
                        const { item, baseUnitPrice, unitPriceExclTax, taxableAmount, taxRate, taxAmount, totalAmount, discountAmount, discountPct } = row;
                        const hasDiscount = discountPct > 0;
                        return (
                          <tr key={item.id} className="border-b border-gray-300 last:border-0">
                            <td className="py-3 px-2 border-r border-gray-300 align-middle">
                              <div className="flex items-center gap-3">
                                <img src={item.image} alt={item.name} className="w-12 h-12 object-cover rounded-lg border border-gray-200 shrink-0" />
                                <div className="min-w-0">
                                  <p className="font-medium text-sm leading-snug text-gray-900">{item.name}</p>
                                  {isDigitalOnlyProduct(item) && (
                                    <ProductConfigurationSummary
                                      configuration={item.configuration}
                                      priceAdjustment={item.configurationPriceAdjustment}
                                    />
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle text-sm text-gray-900">
                              {formatPrice(baseUnitPrice)}
                            </td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle">
                              {hasDiscount ? (
                                <div className="text-sm font-medium leading-snug text-green-800">
                                  <div>{Number(discountPct.toFixed(2))}%</div>
                                  <div>({formatPrice(discountAmount)})</div>
                                </div>
                              ) : (
                                <span className="text-sm text-gray-400">—</span>
                              )}
                            </td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle text-sm text-gray-900">
                              {formatPrice(unitPriceExclTax)}
                            </td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle text-sm text-gray-900">{item.quantity}</td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle text-sm text-gray-900">
                              {formatPrice(taxableAmount)}
                            </td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle text-sm text-gray-900">
                              {taxRate}%
                            </td>
                            <td className="py-3 px-2 border-r border-gray-300 text-center align-middle text-sm text-gray-900">
                              {formatPrice(taxAmount)}
                            </td>
                            <td className="py-3 px-2 text-center align-middle text-sm font-semibold text-gray-900">
                              {formatPrice(totalAmount)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-gray-100 border-t border-gray-300">
                        <td className="py-2 px-2 border-r border-gray-300 text-sm font-semibold text-gray-900">Total</td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">—</td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">
                          {formatPrice(orderItemTotals.discountAmount)}
                        </td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">—</td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">{orderItemTotals.quantity}</td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">
                          {formatPrice(orderItemTotals.taxableAmount)}
                        </td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">—</td>
                        <td className="py-2 px-2 border-r border-gray-300 text-center text-sm font-semibold text-gray-900">
                          {formatPrice(orderItemTotals.taxAmount)}
                        </td>
                        <td className="py-2 px-2 text-center text-sm font-semibold text-gray-900">
                          {formatPrice(orderItemTotals.totalAmount)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex items-center justify-center gap-2 pt-2">
              <button
                onClick={() => navigate(paymentPath)}
                className="flex items-center gap-2 border border-gray-300 rounded-lg px-2 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                <ArrowLeft size={15} />
                Back to Payment
              </button>
              <button
                onClick={handlePlaceOrder}
                className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg px-2 py-2 text-sm transition-colors"
              >
                <Lock size={15} />
                Place Order
              </button>
            </div>
          </div>

          {/* Right */}
          <OrderSummaryPanel showItemList={false} className="lg:w-[340px]" />
        </div>
      </div>
    </div>
  );
}
