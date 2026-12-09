import { describe, expect, it } from "vitest";
import { normalizeOrdersForList } from "@/lib/orderListData";
import { mapDbOrderRowToMyOrder, type DbProcurementOrderRow } from "@/lib/ordersApi";
import { getActivityActor, setActivityActorName } from "@/lib/orderActivityStore";

describe("My Orders deduplication & active-item total alignment", () => {
  it("deduplicates duplicate order IDs in normalizeOrdersForList", () => {
    const { orders } = normalizeOrdersForList([
      { id: "ORD-000017", client: "Alpha", requester: "Praveen", status: "Processing", totalAmount: "₹48,356.66" },
      { id: "ORD-000017", client: "Alpha", requester: "Praveen", status: "Processing", totalAmount: "₹48,356.66" },
      { id: "ORD-000021", client: "Alpha", requester: "Praveen", status: "Processing", totalAmount: "₹58,450.36" },
    ]);

    expect(orders.map((o) => o.id)).toEqual(["ORD-000017", "ORD-000021"]);
  });

  it("recalculates active order total in mapDbOrderRowToMyOrder when some items are Cancelled", () => {
    const row = {
      id: "11111111-1111-4111-8111-111111111111",
      order_number: "ORD-000021",
      client_id: "22222222-2222-4222-8222-222222222222",
      client_name: "Alpha Solutions Pvt. Ltd.",
      approval_status: "Not Required",
      po_number: "PO-00014",
      requester_user_id: "33333333-3333-4333-8333-333333333333",
      requester_email: "praveengoja@gmail.com",
      requester_name: "Praveen G",
      ordered_for: "Ordered by self",
      defer_purchase_orders: false,
      requester_role: "Platform Admin",
      assigned_user_id: null,
      assigned_name: "Pavan R K",
      assigned_role: "Platform Admin",
      assigned_on: "2026-12-09",
      assignment_notes: null,
      assignment_completed: true,
      auto_assignment_status: "assigned",
      order_date: "Dec 09, 2026",
      order_time: "11:52 AM",
      status: "Processing",
      sla_time: "24h",
      sla_alert: false,
      subtotal: 62000,
      total_discount: 0,
      total_gst: 11160,
      shipping_delivery_fee: 200,
      platform_fee: 81.22,
      total_amount: 73441.22,
      initial_total_amount: 73441.22,
      total_amount_display: "₹73,441.22",
      checkout_pricing_snapshot: {
        shippingDeliveryFee: 200,
        platformFee: 81.22,
      },
      payment_method: "Net 30",
      payment_detail: null,
      payment_terms: "Net 30",
      order_notes: null,
      delivery_address: null,
      delivery_details: null,
      cancel_reason: null,
      created_by_name: "Praveen G",
      created_at: "2026-12-09T06:22:00Z",
      updated_by_name: "Pavan R K",
      updated_at: "2026-12-09T13:04:00Z",
      update_count: 1,
      procurement_order_items: [
        {
          id: "item-1",
          order_id: "11111111-1111-4111-8111-111111111111",
          sub_order_id: "SO-ORD-000021-001",
          client_id: "22222222-2222-4222-8222-222222222222",
          master_catalogue_item_id: null,
          vendor_id: null,
          vendor_product_id: null,
          product_code: "MPC-1",
          sku_code: "SKU-1",
          product_name: "Samsung Galaxy S25",
          category: "Electronics",
          product_type: "physical",
          physical_type: "product",
          fulfillment_type: "physical",
          commercial_terms: {},
          selected_vendor_name: "Beta",
          quantity: 1,
          unit_price: 12616.56,
          vendor_price: 12616.56,
          landed_cost: 12616.56,
          gst_rate: 18,
          checkout_unit_price_incl_gst: 14887.54,
          checkout_unit_price_excl_gst: 12616.56,
          checkout_gst_rate: 18,
          discount_pct: 0,
          hsn_snapshot: null,
          vendor_rating: null,
          configuration: null,
          configuration_price_adjustment: 0,
          stock_reservation_id: null,
          item_status: "Cancelled",
          shipped_at: null,
          delivered_at: null,
          cancelled_at: "2026-12-09T12:00:00Z",
          cancel_reason: "Out of stock",
          carrier: null,
          tracking_number: null,
          tracking_link: null,
          dispatch_notes: null,
          serial_numbers: null,
          dispatched_qty: 0,
          delivered_qty: 0,
          returned_qty: 0,
        },
        {
          id: "item-2",
          order_id: "11111111-1111-4111-8111-111111111111",
          sub_order_id: "SO-ORD-000021-002",
          client_id: "22222222-2222-4222-8222-222222222222",
          master_catalogue_item_id: null,
          vendor_id: null,
          vendor_product_id: null,
          product_code: "MPC-2",
          sku_code: "SKU-2",
          product_name: "FortiGate 100F Firewall",
          category: "Network & Security",
          product_type: "physical",
          physical_type: "product",
          fulfillment_type: "physical",
          commercial_terms: {},
          selected_vendor_name: "Alpha IT",
          quantity: 2,
          unit_price: 23364,
          vendor_price: 23364,
          landed_cost: 23364,
          gst_rate: 18,
          checkout_unit_price_incl_gst: 27569.52,
          checkout_unit_price_excl_gst: 23364,
          checkout_gst_rate: 18,
          discount_pct: 0,
          hsn_snapshot: null,
          vendor_rating: null,
          configuration: null,
          configuration_price_adjustment: 0,
          stock_reservation_id: null,
          item_status: "Processing",
          shipped_at: null,
          delivered_at: null,
          cancelled_at: null,
          cancel_reason: null,
          carrier: null,
          tracking_number: null,
          tracking_link: null,
          dispatch_notes: null,
          serial_numbers: null,
          dispatched_qty: 0,
          delivered_qty: 0,
          returned_qty: 0,
        },
      ],
    } as unknown as DbProcurementOrderRow;

    const mapped = mapDbOrderRowToMyOrder(row);

    expect(mapped.dbOrderId).toBe("11111111-1111-4111-8111-111111111111");
    expect((mapped as { supabaseId?: string }).supabaseId).toBe("11111111-1111-4111-8111-111111111111");
    expect(mapped.initialTotalAmountNum).toBe(73441.22);
    expect(mapped.totalAmountNum).toBeCloseTo(57827.73, 2);
    expect(mapped.totalAmount).toBe("₹57,827.73");
  });

  it("uses the authenticated user name for getActivityActor instead of System Owner", () => {
    setActivityActorName("Pavan R K");
    expect(getActivityActor("System Owner")).toBe("Pavan R K");
    setActivityActorName(null);
    expect(getActivityActor("System Owner")).toBe("System Owner");
  });
});
