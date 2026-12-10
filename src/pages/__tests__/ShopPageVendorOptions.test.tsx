import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ShopPage from "@/pages/ShopPage";
import { CartProvider } from "@/contexts/CartContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import * as clientCatalogApi from "@/lib/clientCatalogApi";
import * as clientPriceEngineApi from "@/lib/clientPriceEngineApi";
import * as cartAndStockApi from "@/lib/cartAndStockApi";
import { saveClientCatalog, resetAuthoritativeClientCatalogCache } from "@/lib/clientCatalogStore";

const clientUuid = "22222222-2222-4222-8222-222222222222";
const userUuid = "44444444-4444-4444-8444-444444444444";
const masterPhysUuid = "aaaa1111-1111-4111-8111-111111111111";
const masterDigUuid = "bbbb2222-2222-4222-8222-222222222222";
const vendorAUuid = "33333333-3333-4333-8333-333333333333";
const vendorBUuid = "44444444-3333-4333-8333-333333333334";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: userUuid, name: "Praveen G", email: "praveengoja@gmail.com", role: "Client Admin", clientId: clientUuid },
    isAuthenticated: true,
    isClientPortalUser: true,
    isImpersonating: false,
  }),
}));

describe("Client Portal ShopPage - Vendor selection dropdowns (Physical & Digital)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativeClientCatalogCache();
    vi.restoreAllMocks();
  });

  it("loads real vendor names in both Physical and Digital product dropdowns from get_shop_vendor_options", async () => {
    const entries = [
      {
        id: "cci-phys-1",
        masterCatalogueItemId: masterPhysUuid,
        productCode: "MPC-2026-000101",
        sku: "SKU-PHYS-1",
        name: "Kobra Box File Heavy Duty Lever Arch File",
        category: "Office Supplies",
        productType: "physical",
        physicalType: "Physical Product",
        roles: [],
        availability: "In Stock",
        price: "₹560.00",
        priceNum: 560,
        img: "",
        moq: 5,
        leadTime: "1 Days",
      },
      {
        id: "cci-dig-1",
        masterCatalogueItemId: masterDigUuid,
        productCode: "MPC-2026-000102",
        sku: "SKU-DIG-1",
        name: "Microsoft 365 Business Standard",
        category: "Software & Licenses",
        productType: "digital",
        physicalType: "Digital License",
        roles: [],
        availability: "In Stock",
        price: "₹9,600.00",
        priceNum: 9600,
        img: "",
        moq: 1,
        leadTime: "Instant",
      },
    ];

    vi.spyOn(clientPriceEngineApi, "loadClientPricingSettingsFromSupabase").mockResolvedValue(undefined as any);
    vi.spyOn(clientCatalogApi, "loadClientCatalogFromSupabase").mockImplementation(async (cid) => {
      saveClientCatalog(cid, entries as any);
      return entries as any;
    });

    vi.spyOn(cartAndStockApi, "loadShopVendorOptionsFromSupabase").mockImplementation(async (_cid, masterId) => {
      if (masterId === masterPhysUuid) {
        return [
          {
            vendor_id: vendorAUuid,
            vendor_name: "Alpha IT Supplies Pvt Ltd",
            vendor_rating: 4.8,
            payment_terms: "Net 30",
            vendor_product_id: "vp-1",
            vendor_product_code: "VPC-00001",
            base_price: 560,
            moq: 5,
            lead_time: "1 Days",
            physical_stock: 100,
            reserved_stock: 0,
            available_stock: 100,
            incoming_stock: 0,
            digital_availability: null,
            variations: [],
          },
        ] as any;
      }
      return [
        {
          vendor_id: vendorBUuid,
          vendor_name: "Beta Cloud Solutions Pvt Ltd",
          vendor_rating: 4.9,
          payment_terms: "Net 30",
          vendor_product_id: "vp-2",
          vendor_product_code: "VPC-00002",
          base_price: 9600,
          moq: 1,
          lead_time: "Instant",
          physical_stock: 0,
          reserved_stock: 0,
          available_stock: 0,
          incoming_stock: 0,
          digital_availability: "available",
          variations: [],
        },
      ] as any;
    });

    render(
      <MemoryRouter>
        <I18nProvider>
          <CartProvider>
            <ShopPage />
          </CartProvider>
        </I18nProvider>
      </MemoryRouter>,
    );

    // Physical tab: open Select Vendor dropdown and verify Alpha IT Supplies Pvt Ltd appears
    expect(await screen.findByText("Kobra Box File Heavy Duty Lever Arch File")).toBeTruthy();
    const selectVendorButtons = await screen.findAllByRole("button", { name: /Select Vendor/i });
    fireEvent.click(selectVendorButtons[0]);

    expect(await screen.findByText("Alpha IT Supplies Pvt Ltd")).toBeTruthy();

    // Switch to Digital Products tab and verify Beta Cloud Solutions Pvt Ltd appears (never generic "Vendor")
    fireEvent.click(screen.getByRole("tab", { name: /Digital Products/i }));
    expect(await screen.findByText("Microsoft 365 Business Standard")).toBeTruthy();
    expect(await screen.findByText("Beta Cloud Solutions Pvt Ltd")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /^Vendor$/i })).toBeNull();
  }, 15000);

  it("migration 86 handles assigned_vendor_ids as jsonb rather than uuid[]", () => {
    const sqlBody = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261210000086_fix_get_shop_vendor_options_jsonb.sql"),
      "utf8",
    )
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sqlBody).toContain("jsonb_array_elements_text(cci.assigned_vendor_ids)");
    expect(sqlBody).toContain("jsonb_array_length(cci.assigned_vendor_ids)");
    expect(sqlBody).not.toMatch(/\barray_length\(\s*cci\.assigned_vendor_ids/);
    expect(sqlBody).not.toMatch(/\bANY\(\s*cci\.assigned_vendor_ids/);
  });
});
