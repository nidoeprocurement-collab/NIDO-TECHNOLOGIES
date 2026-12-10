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

let mockIsClientPortalUser = false;

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: mockIsClientPortalUser
      ? { id: userUuid, name: "Praveen G", email: "praveengoja@gmail.com", role: "Client Admin", clientId: clientUuid }
      : { id: userUuid, name: "Pavan R K", email: "pavan@nidotech.com", role: "Platform Admin" },
    isAuthenticated: true,
    isClientPortalUser: mockIsClientPortalUser,
    isImpersonating: false,
  }),
}));

describe("OrderDetailsPage - Tracking Info NIDO save & Client Portal visibility", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativePOsCache();
    vi.restoreAllMocks();
    mockIsClientPortalUser = false;

    (supabase as unknown as { auth: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: userUuid } } }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: userUuid } }, error: null }),
    };

    upsertAuthoritativePO({
      dbPoId: "77777777-7777-4777-8777-777777777777",
      poNumber: "PO-00055",
      orderId: "ORD-000055",
      subOrderId: "SO-ORD-000055-001",
      subOrderIds: ["SO-ORD-000055-001"],
      vendorId: vendorUuid,
      vendorName: "Alpha IT Supplies Pvt Ltd",
      item: "Apple iPhone 18 Pro Glacier 256GB",
      sku: "SKU-1",
      qty: 1,
      unitPrice: 33293.7,
      subtotal: 33293.7,
      sgstPct: 9,
      cgstPct: 9,
      sgstAmt: 2996.43,
      cgstAmt: 2996.43,
      grandTotal: 39286.56,
      paymentTerms: "Net 30",
      status: "Delivered",
      createdOn: "2026-12-09T15:00:00Z",
      createdOnDisplay: "09/12/2026",
      items: [
        {
          subOrderId: "SO-ORD-000055-001",
          item: "Apple iPhone 18 Pro Glacier 256GB",
          sku: "SKU-1",
          productCode: "MPC-2026-001519",
          qty: 1,
          unitPrice: 33293.7,
          lineSubtotal: 33293.7,
          gstPct: 18,
          status: "Delivered",
        },
      ],
      documents: [],
      notes: [],
    });
  }, 15000);

  it("saves carrier, trackingNumber, trackingLink, and note from AddTrackingModal to Supabase", async () => {
    const baseOrder = {
      id: "ORD-000055",
      dbOrderId: orderUuid,
      supabaseId: orderUuid,
      clientId: clientUuid,
      client: "Alpha Solutions Pvt. Ltd.",
      orderDate: "Dec 09, 2026",
      orderTime: "08:45 PM",
      status: "Pending Shipping",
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
      poNumber: "PO-00055",
      totalAmount: "₹33,293.70",
      totalAmountNum: 33293.7,
      cartItems: [
        {
          id: 1,
          productCode: "MPC-2026-001519",
          name: "Apple iPhone 18 Pro Glacier 256GB",
          category: "Telecommunication",
          price: "₹33,293.70",
          priceNum: 33293.7,
          quantity: 1,
          subOrderId: "SO-ORD-000055-001",
          itemStatus: "Pending Shipping",
          selectedVendorId: vendorUuid,
          selectedVendorName: "Alpha IT Supplies Pvt Ltd",
          productType: "physical",
          physicalType: "product",
          fulfillmentType: "physical",
          image: "",
        },
      ],
    };

    localStorage.setItem("nido_my_orders", JSON.stringify([baseOrder]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([baseOrder as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);

    const updateSpy = vi
      .spyOn(itemLifecycleApi, "updateProcurementOrderItemStatusInSupabase")
      .mockResolvedValue({ item_status: "Shipped" });

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000055"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();

    fireEvent.click(screen.getAllByText("⋮")[0]);
    const updateStatusBtn = await screen.findByText("Update Status");
    fireEvent.mouseEnter(updateStatusBtn.parentElement!);
    const shippedBtns = await screen.findAllByText("Shipped");
    fireEvent.click(shippedBtns[shippedBtns.length - 1]);

    expect(await screen.findByText("Add Tracking Info")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("e.g. 1Z999AA1234567890"), {
      target: { value: "BLUEDART-998877" },
    });
    fireEvent.change(screen.getByPlaceholderText("e.g. Shipped on Apr 17, 2026"), {
      target: { value: "Dispatched from Bangalore hub" },
    });
    fireEvent.change(screen.getByPlaceholderText("e.g. https://... or Track Package"), {
      target: { value: "https://track.example.com/BLUEDART-998877" },
    });
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "BlueDart" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save Tracking" }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: orderUuid,
          subOrderId: "SO-ORD-000055-001",
          newStatus: "Shipped",
          carrier: "BlueDart",
          trackingNumber: "BLUEDART-998877",
          trackingLink: "https://track.example.com/BLUEDART-998877",
          note: "Dispatched from Bangalore hub",
        }),
      );
    });
  }, 15000);

  it("displays all NIDO-entered tracking details to the Client Portal user", async () => {
    mockIsClientPortalUser = true;

    const hydratedOrder = {
      id: "ORD-000055",
      dbOrderId: orderUuid,
      supabaseId: orderUuid,
      clientId: clientUuid,
      client: "Alpha Solutions Pvt. Ltd.",
      orderDate: "Dec 09, 2026",
      orderTime: "08:45 PM",
      status: "Shipped",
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
      poNumber: "PO-00055",
      totalAmount: "₹33,293.70",
      totalAmountNum: 33293.7,
      cartItems: [
        {
          id: 1,
          productCode: "MPC-2026-001519",
          name: "Apple iPhone 18 Pro Glacier 256GB",
          category: "Telecommunication",
          price: "₹33,293.70",
          priceNum: 33293.7,
          quantity: 1,
          subOrderId: "SO-ORD-000055-001",
          itemStatus: "Shipped",
          carrier: "BlueDart",
          trackingNumber: "BLUEDART-998877",
          trackingLink: "https://track.example.com/BLUEDART-998877",
          dispatchNotes: "Dispatched from Bangalore hub",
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

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000055"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("BLUEDART-998877")).toBeTruthy();
    expect(screen.getByText("BlueDart")).toBeTruthy();
    expect(screen.getByText("Dispatched from Bangalore hub")).toBeTruthy();
    const link = screen.getByRole("link", { name: "https://track.example.com/BLUEDART-998877" });
    expect(link.getAttribute("href")).toBe("https://track.example.com/BLUEDART-998877");
  });
});
