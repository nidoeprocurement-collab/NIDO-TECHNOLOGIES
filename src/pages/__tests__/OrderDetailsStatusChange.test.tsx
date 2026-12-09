import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import OrderDetailsPage from "@/pages/OrderDetailsPage";
import { MyOrdersProvider } from "@/contexts/MyOrdersContext";
import { supabase } from "@/lib/supabase";
import * as itemLifecycleApi from "@/lib/itemLifecycleApi";
import * as ordersApi from "@/lib/ordersApi";
import { upsertAuthoritativePO, resetAuthoritativePOsCache } from "@/lib/purchaseOrderStore";

const orderUuid = "11111111-1111-4111-8111-111111111111";
const clientUuid = "22222222-2222-4222-8222-222222222222";
const vendorUuid = "33333333-3333-4333-8333-333333333333";
const userUuid = "44444444-4444-4444-8444-444444444444";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: userUuid, name: "Pavan R K", email: "pavan@nidotech.com", role: "Platform Admin" },
    isAuthenticated: true,
    isClientPortalUser: false,
    isImpersonating: false,
  }),
}));

describe("OrderDetailsPage - Live item status change without blank screen", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativePOsCache();
    vi.restoreAllMocks();

    (supabase as unknown as { auth: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: userUuid } } }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: userUuid } }, error: null }),
    };

    const hydratedOrder = {
      id: "ORD-000023",
      dbOrderId: orderUuid,
      supabaseId: orderUuid,
      clientId: clientUuid,
      client: "Alpha Solutions Pvt. Ltd.",
      orderDate: "Dec 09, 2026",
      orderTime: "08:45 PM",
      status: "Processing",
      slaTime: "24h",
      slaAlert: false,
      assigned: "Pavan R K",
      assignedRole: "Platform Admin",
      assignedInitial: "P",
      assignedOn: "2026-12-09",
      assignmentCompleted: true,
      autoAssignmentStatus: "assigned",
      requester: "Praveen G",
      requesterId: "req-1",
      requesterEmail: "praveengoja@gmail.com",
      poNumber: "PO-00021",
      totalAmount: "₹99,881.10",
      totalAmountNum: 99881.1,
      cartItems: [
        {
          id: 1,
          productCode: "MPC-2026-001519",
          name: "Apple iPhone 18 Pro Glacier 256GB",
          category: "Telecommunication",
          price: "₹33,293.70",
          priceNum: 33293.7,
          quantity: 3,
          subOrderId: "SO-ORD-000023-001",
          itemStatus: "Processing",
          selectedVendorId: vendorUuid,
          selectedVendorName: "Alpha IT Supplies Pvt Ltd",
          productType: "physical",
          physicalType: "product",
          fulfillmentType: "physical",
          image: "",
        },
      ],
    };

    localStorage.setItem("nido_my_orders", JSON.stringify([hydratedOrder]));

    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([hydratedOrder as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);

    upsertAuthoritativePO({
      dbPoId: "77777777-7777-4777-8777-777777777777",
      poNumber: "PO-00021",
      orderId: "ORD-000023",
      subOrderId: "SO-ORD-000023-001",
      subOrderIds: ["SO-ORD-000023-001"],
      vendorId: vendorUuid,
      vendorName: "Alpha IT Supplies Pvt Ltd",
      item: "Apple iPhone 18 Pro Glacier 256GB",
      sku: "SKU-1",
      qty: 3,
      unitPrice: 33293.7,
      subtotal: 99881.1,
      sgstPct: 9,
      cgstPct: 9,
      sgstAmt: 8989.3,
      cgstAmt: 8989.3,
      grandTotal: 117859.7,
      paymentTerms: "Net 30",
      status: "Delivered",
      createdOn: "2026-12-09T15:00:00Z",
      createdOnDisplay: "09/12/2026",
      items: [
        {
          subOrderId: "SO-ORD-000023-001",
          item: "Apple iPhone 18 Pro Glacier 256GB",
          sku: "SKU-1",
          productCode: "MPC-2026-001519",
          qty: 3,
          unitPrice: 33293.7,
          lineSubtotal: 99881.1,
          gstPct: 18,
          status: "Delivered",
        },
      ],
      documents: [],
      notes: [],
    });
  });

  it("updates item status from Processing to Pending Shipping without crashing", async () => {
    const updateSpy = vi
      .spyOn(itemLifecycleApi, "updateProcurementOrderItemStatusInSupabase")
      .mockResolvedValue({ item_status: "Pending Shipping" });

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000023"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();

    const menuButton = screen.getAllByText("⋮")[0];
    fireEvent.click(menuButton);

    const updateStatusBtn = await screen.findByText("Update Status");
    fireEvent.mouseEnter(updateStatusBtn.parentElement!);

    const pendingShippingBtns = await screen.findAllByText("Pending Shipping");
    fireEvent.click(pendingShippingBtns[pendingShippingBtns.length - 1]);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: orderUuid,
          subOrderId: "SO-ORD-000023-001",
          newStatus: "Pending Shipping",
        }),
      );
    });

    expect(screen.getByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();
  });
});
