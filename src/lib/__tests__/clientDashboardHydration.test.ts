import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadClientOrdersFromSupabase } from "@/lib/clientDataStore";
import * as ordersApi from "@/lib/ordersApi";

describe("clientDashboardHydration & loadClientOrdersFromSupabase", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("maps Supabase orders into ClientOrderRecord[] for UUID clients", async () => {
    const clientUuid = "11111111-1111-4111-8111-111111111111";
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([
      {
        id: "ORD-000020",
        client: "Alpha Solutions Pvt. Ltd.",
        orderDate: "2026-12-09",
        orderTime: "11:31 AM",
        status: "Pending",
        slaTime: "24h",
        assigned: "Unassigned",
        assignedRole: "",
        assignedInitial: "U",
        totalAmount: "₹1,76,413.40",
        totalAmountNum: 176413.4,
        requester: "Praveen G",
        requesterId: "user-1",
        requesterEmail: "praveengoja@gmail.com",
        poNumber: "PO-00017",
        cartItems: [
          {
            id: 1,
            productCode: "MPC-2026-001517",
            name: "FortiGate 100F Firewall",
            category: "Network & Security",
            price: "₹23,364.00",
            priceNum: 23364,
            quantity: 2,
            subOrderId: "SO-ORD-000020-001",
            image: "",
          },
          {
            id: 2,
            productCode: "MPC-2026-001520",
            name: "Kobra Box File",
            category: "Office Supplies",
            price: "₹554.40",
            priceNum: 554.4,
            quantity: 5,
            subOrderId: "SO-ORD-000020-002",
            image: "",
          },
        ],
        deliveryDetails: {
          attentionName: "Arun Demo",
          phone: "9000000001",
          line1: "101 Business Park",
          city: "Bengaluru",
          state: "Karnataka",
          zip: "560001",
          country: "India",
        },
        gstBreakdown: {
          subtotal: 149381.12,
          cgst: 13361.14,
          sgst: 13361.14,
          totalTax: 26722.28,
        },
      } as unknown as Awaited<ReturnType<typeof ordersApi.loadOrdersFromSupabase>>[number],
    ]);

    const mapped = await loadClientOrdersFromSupabase(clientUuid, "Alpha Solutions Pvt. Ltd.");

    expect(mapped).toHaveLength(1);
    expect(mapped[0]).toMatchObject({
      id: "ORD-000020",
      clientId: clientUuid,
      date: "2026-12-09",
      items: 7,
      amountNum: 176413.4,
      client: "Alpha Solutions Pvt. Ltd.",
      status: "Pending",
      requestedBy: "Praveen G",
      requestedById: "user-1",
      requestedByEmail: "praveengoja@gmail.com",
      poNumber: "PO-00017",
    });
    expect(mapped[0].productDetails).toHaveLength(2);
    expect(mapped[0].productDetails?.[0]).toMatchObject({
      productCode: "MPC-2026-001517",
      name: "FortiGate 100F Firewall",
      quantity: 2,
      subOrderId: "SO-ORD-000020-001",
    });
  });
});
