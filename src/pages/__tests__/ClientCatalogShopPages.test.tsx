import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ClientCatalogPage from "@/pages/ClientCatalogPage";
import ShopPage from "@/pages/ShopPage";
import { CartProvider } from "@/contexts/CartContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import * as clientCatalogApi from "@/lib/clientCatalogApi";
import * as masterCatalogueApi from "@/lib/masterCatalogueApi";
import * as vendorProductsApi from "@/lib/vendorProductsApi";
import * as clientPriceEngineApi from "@/lib/clientPriceEngineApi";
import * as vendorsApi from "@/lib/vendorsApi";
import * as cartAndStockApi from "@/lib/cartAndStockApi";
import { saveClients, resetAuthoritativeClientsCache } from "@/lib/clientStore";
import { saveClientCatalog, resetAuthoritativeClientCatalogCache } from "@/lib/clientCatalogStore";

const clientUuid1 = "11111111-1111-4111-8111-111111111111";
let mockPortalMode = false;

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: mockPortalMode
      ? {
          id: "portal-user-1",
          email: "portal@beta.example.com",
          name: "Portal User",
          role: "Procurement",
          userType: "client_admin",
          clientId: clientUuid1,
          clientName: "Beta Corp",
        }
      : {
          id: "user-1",
          email: "admin@nido.example.com",
          name: "Admin User",
          role: "Super Admin",
          userType: "nido_admin",
        },
    isClientPortalUser: mockPortalMode,
    currentAuthenticatedUser: {
      id: "user-1",
      email: "admin@nido.example.com",
      name: "Admin User",
      role: "Super Admin",
      userType: "nido_internal",
    },
    effectiveUser: {
      id: "user-1",
      email: "admin@nido.example.com",
      name: "Admin User",
      role: "Super Admin",
      userType: "nido_internal",
    },
    isImpersonating: false,
  }),
}));

describe("ClientCatalogPage & ShopPage Supabase integration", () => {
  const sampleEntry: clientCatalogApi.HydratedClientCatalogEntry = {
    clientCatalogItemId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    masterCatalogueItemId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    productCode: "MPC-2026-000001",
    sku: "SKU-LAP-01",
    name: "Enterprise Laptop Pro",
    category: "IT Hardware",
    physicalType: "Physical Product",
    roles: ["Procurement"],
    preference: "Primary",
    cpc: "CPC-00001",
    price: "₹64,900.00",
    priceNum: 64900,
    availability: "In Stock",
    img: "",
    publishStatus: "published",
    visibility: "visible",
    status: "Active",
  };

  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    mockPortalMode = false;
    resetAuthoritativeClientsCache();
    resetAuthoritativeClientCatalogCache();
    saveClients([{ id: clientUuid1, name: "Beta Corp", status: "Active" }]);
    localStorage.setItem("nido_shop_selected_client", clientUuid1);
  });

  it("loads ClientCatalogPage from Supabase and recovers via Retry on error", async () => {
    vi.spyOn(masterCatalogueApi, "loadMasterCatalogueFromSupabase").mockResolvedValue([]);
    vi.spyOn(clientCatalogApi, "migrateLocalClientCatalogToSupabaseIfNeeded").mockResolvedValue({
      migrated: 0,
      skipped: 0,
      invalid: 0,
    });
    vi.spyOn(vendorProductsApi, "loadVendorProductsFromSupabase").mockResolvedValue([]);
    vi.spyOn(clientPriceEngineApi, "loadClientPricingSettingsFromSupabase").mockResolvedValue({
      settings: {
        perUnitCharges: [],
        overheadPct: 0,
        profitPct: 0,
        discountPct: 0,
        shippingDeliveryFee: 0,
        platformFee: 0,
        roundOff: "none",
      },
      profitSettings: {
        minProfitPct: 0,
        minProfitAmount: 0,
        maxDiscountAllowed: 0,
        enableManualOverride: false,
        enableMarketPriceValidation: false,
        enableSmartPricing: false,
      },
      slabs: [],
      globalCategoryRules: [],
      productProfitRules: [],
      retailMarketPrices: {},
    });
    const loadCatalogSpy = vi
      .spyOn(clientCatalogApi, "loadClientCatalogFromSupabase")
      .mockRejectedValueOnce(new Error("Catalogue timeout"))
      .mockResolvedValueOnce([sampleEntry]);

    render(
      <MemoryRouter>
        <ClientCatalogPage clientId={clientUuid1} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Unable to sync client catalogue: Catalogue timeout/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.getByText("Enterprise Laptop Pro")).toBeTruthy();
    });
    expect(loadCatalogSpy).toHaveBeenCalledTimes(2);
  });

  it("hydrates ShopPage from Supabase for the selected client", async () => {
    vi.spyOn(masterCatalogueApi, "loadMasterCatalogueFromSupabase").mockResolvedValue([]);
    vi.spyOn(vendorsApi, "loadVendorsFromSupabase").mockResolvedValue([]);
    vi.spyOn(vendorProductsApi, "loadVendorProductsFromSupabase").mockResolvedValue([]);
    vi.spyOn(clientPriceEngineApi, "loadClientPricingSettingsFromSupabase").mockResolvedValue({
      settings: {
        perUnitCharges: [],
        overheadPct: 0,
        profitPct: 0,
        discountPct: 0,
        shippingDeliveryFee: 0,
        platformFee: 0,
        roundOff: "none",
      },
      profitSettings: {
        minProfitPct: 0,
        minProfitAmount: 0,
        maxDiscountAllowed: 0,
        enableManualOverride: false,
        enableMarketPriceValidation: false,
        enableSmartPricing: false,
      },
      slabs: [],
      globalCategoryRules: [],
      productProfitRules: [],
      retailMarketPrices: {},
    });
    vi.spyOn(clientCatalogApi, "loadClientCatalogFromSupabase").mockImplementation(async (cid) => {
      saveClientCatalog(cid, [sampleEntry]);
      return [sampleEntry];
    });

    render(
      <I18nProvider>
        <MemoryRouter>
          <CartProvider>
            <ShopPage />
          </CartProvider>
        </MemoryRouter>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Enterprise Laptop Pro")).toBeTruthy();
    });
  });

  it("places Physical/Hybrid products in Physical tab and Digital products in Digital tab even with misleading keywords in names", async () => {
    const entries: clientCatalogApi.HydratedClientCatalogEntry[] = [
      {
        ...sampleEntry,
        productCode: "MPC-2026-001517",
        name: "FortiGate 100F Firewall + 1Y UTM Subscription",
        category: "Network & Security",
        productType: "Hybrid Product",
        physicalType: "Hybrid Product",
      },
      {
        ...sampleEntry,
        productCode: "MPC-2026-001514",
        name: "Microsoft 365 Business Standard",
        category: "Software & Licenses",
        productType: "Digital",
        physicalType: "Digital License",
      },
    ];
    vi.spyOn(masterCatalogueApi, "loadMasterCatalogueFromSupabase").mockResolvedValue([]);
    vi.spyOn(vendorsApi, "loadVendorsFromSupabase").mockResolvedValue([]);
    vi.spyOn(vendorProductsApi, "loadVendorProductsFromSupabase").mockResolvedValue([]);
    vi.spyOn(clientPriceEngineApi, "loadClientPricingSettingsFromSupabase").mockResolvedValue({
      settings: {
        perUnitCharges: [],
        overheadPct: 0,
        profitPct: 0,
        discountPct: 0,
        shippingDeliveryFee: 0,
        platformFee: 0,
        roundOff: "none",
      },
      profitSettings: {
        minProfitPct: 0,
        minProfitAmount: 0,
        maxDiscountAllowed: 0,
        enableManualOverride: false,
        enableMarketPriceValidation: false,
        enableSmartPricing: false,
      },
      slabs: [],
      globalCategoryRules: [],
      productProfitRules: [],
      retailMarketPrices: {},
    });
    vi.spyOn(clientCatalogApi, "loadClientCatalogFromSupabase").mockImplementation(async (cid) => {
      saveClientCatalog(cid, entries);
      return entries;
    });

    render(
      <I18nProvider>
        <MemoryRouter>
          <CartProvider>
            <ShopPage />
          </CartProvider>
        </MemoryRouter>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("FortiGate 100F Firewall + 1Y UTM Subscription")).toBeTruthy();
    });
    expect(screen.queryByText("Microsoft 365 Business Standard")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /Digital Products/i }));

    await waitFor(() => {
      expect(screen.getByText("Microsoft 365 Business Standard")).toBeTruthy();
    });
    expect(screen.queryByText("FortiGate 100F Firewall + 1Y UTM Subscription")).toBeNull();
  });

  it("populates Select Vendor dropdown in Client Portal even when client pricing rules query fails", async () => {
    mockPortalMode = true;
    const assignedVendorId = "4a2b95e0-e475-4b1d-9629-dac8c4a7b193";
    const entry: clientCatalogApi.HydratedClientCatalogEntry = {
      ...sampleEntry,
      preferredVendorIds: [assignedVendorId],
    };

    vi.spyOn(clientPriceEngineApi, "loadClientPricingSettingsFromSupabase").mockRejectedValue(
      new Error("permission denied for table global_category_pricing_rules"),
    );
    vi.spyOn(clientCatalogApi, "loadClientCatalogFromSupabase").mockImplementation(async (cid) => {
      saveClientCatalog(cid, [entry]);
      return [entry];
    });
    const vendorOptsSpy = vi.spyOn(cartAndStockApi, "loadShopVendorOptionsFromSupabase").mockResolvedValue([
      {
        vendor_id: assignedVendorId,
        vendor_name: "Alpha IT Supplies Pvt Ltd",
        vendor_rating: 4.8,
        payment_terms: "Net 30",
        vendor_product_id: "vp-1",
        vendor_product_code: "VPC-001",
        base_price: 55000,
        moq: 1,
        lead_time: "3 Days",
        physical_stock: 20,
        reserved_stock: 0,
        available_stock: 20,
        incoming_stock: 0,
        digital_availability: null,
        variations: [],
      },
    ]);

    render(
      <I18nProvider>
        <MemoryRouter>
          <CartProvider>
            <ShopPage />
          </CartProvider>
        </MemoryRouter>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Enterprise Laptop Pro")).toBeTruthy();
      expect(vendorOptsSpy).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByText("Select Vendor"));
    expect(screen.getByPlaceholderText("Search vendor...")).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText("Alpha IT Supplies Pvt Ltd")).toBeTruthy();
    });
  });
});
