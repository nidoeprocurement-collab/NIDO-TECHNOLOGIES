import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import OrderDetailsPage from "@/pages/OrderDetailsPage";
import { MyOrdersProvider } from "@/contexts/MyOrdersContext";
import { supabase } from "@/lib/supabase";
import * as ordersApi from "@/lib/ordersApi";
import { resetAuthoritativePOsCache } from "@/lib/purchaseOrderStore";

const orderUuid = "11111111-1111-4111-8111-111111111111";
const clientUuid = "22222222-2222-4222-8222-222222222222";
const vendorUuid = "33333333-3333-4333-8333-333333333333";
const userUuid = "44444444-4444-4444-8444-444444444444";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: userUuid, name: "Praveen G", email: "praveengoja@gmail.com", role: "Client Admin", clientId: clientUuid },
    isAuthenticated: true,
    isClientPortalUser: true,
    isImpersonating: false,
  }),
}));

function buildOrder(createdAtIso: string, itemStatus = "Pending") {
  return {
    id: "ORD-000077",
    dbOrderId: orderUuid,
    supabaseId: orderUuid,
    clientId: clientUuid,
    client: "Alpha Solutions Pvt. Ltd.",
    createdAt: createdAtIso,
    orderDate: "Dec 10, 2026",
    orderTime: "10:00 AM",
    status: itemStatus,
    slaTime: "24h",
    slaAlert: false,
    assigned: "Pavan R K",
    assignedRole: "Platform Admin",
    assignedInitial: "P",
    assignedOn: "2026-12-10",
    assignmentCompleted: true,
    autoAssignmentStatus: "assigned",
    requester: "Praveen G",
    requesterId: "req-1",
    requesterEmail: "praveengoja@gmail.com",
    poNumber: "PO-00077",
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
        subOrderId: "SO-ORD-000077-001",
        itemStatus,
        deliveredAt: itemStatus === "Delivered" ? new Date(Date.now() - 60 * 60 * 1000).toISOString() : undefined,
        selectedVendorId: vendorUuid,
        selectedVendorName: "Alpha IT Supplies Pvt Ltd",
        productType: "physical",
        physicalType: "product",
        fulfillmentType: "physical",
        image: "",
      },
    ],
  };
}

describe("Client Portal OrderDetailsPage - 3-dot Actions menu & 2-hour cancel window", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativePOsCache();
    vi.restoreAllMocks();

    (supabase as unknown as { auth: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: userUuid } } }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: userUuid } }, error: null }),
    };
  });

  it("renders 3-dot menu (without Locked until PO confirmation) and enables cancel options within 2 hours", async () => {
    const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const order = buildOrder(thirtyMinsAgo, "Processing");
    localStorage.setItem("nido_my_orders", JSON.stringify([order]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([order as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000077"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();
    expect(screen.queryByText(/Locked until PO confirmation/i)).toBeNull();

    const cancelOrderBtn = screen.getByRole("button", { name: /Cancel Order/i }) as HTMLButtonElement;
    expect(cancelOrderBtn.disabled).toBe(false);

    fireEvent.click(screen.getAllByText("⋮")[0]);

    expect(screen.queryByText(/Update Status/i)).toBeNull();
    const cancelItemBtn = (await screen.findByText("Cancel Item")).closest("button") as HTMLButtonElement;
    expect(cancelItemBtn.disabled).toBe(false);
    const returnBtn = screen.getByText("Raise Return Request").closest("button") as HTMLButtonElement;
    expect(returnBtn.disabled).toBe(true);
  }, 15000);

  it("disables all cancel options after 2 hours while keeping Raise Return Request active when Delivered", async () => {
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const order = buildOrder(threeHoursAgo, "Delivered");
    localStorage.setItem("nido_my_orders", JSON.stringify([order]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([order as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000077"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();
    expect(screen.queryByText(/Locked until PO confirmation/i)).toBeNull();

    const cancelOrderBtn = screen.getByRole("button", { name: /Cancel Order/i }) as HTMLButtonElement;
    expect(cancelOrderBtn.disabled).toBe(true);

    fireEvent.click(screen.getAllByText("⋮")[0]);

    const cancelItemBtn = (await screen.findByText("Cancel Item")).closest("button") as HTMLButtonElement;
    expect(cancelItemBtn.disabled).toBe(true);
    const returnBtn = screen.getByText("Raise Return Request").closest("button") as HTMLButtonElement;
    expect(returnBtn.disabled).toBe(false);
  }, 15000);
});
