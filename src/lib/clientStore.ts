import {
  loadClientOrganizationByIdFromSupabase,
  loadClientOrganizationsFromSupabase,
} from './clientOrganizationsApi';

// Authoritative in-memory client organization cache populated from Supabase.
// Full client datasets must never be persisted to browser storage.
const LEGACY_STORAGE_KEYS = [
  'nido_clients_v2',
  'nido_clients_archived_v1',
  'nido_clients_scoped_migration_v1',
] as const;
const LEGACY_STORAGE_PREFIXES = [
  'nido_clients_v3:',
  'nido_clients_archived_v2:',
] as const;

export interface StoredClient {
  id: string;
  name: string;
  category?: string;
  tier?: string;
  rep?: string;
  email?: string;
  phone?: string;
  mobile?: string;
  website?: string;
  contractStartDate?: string;
  contractEndDate?: string;
  status?: string;
  billingAddress?: string;
  billingCity?: string;
  billingState?: string;
  billingPincode?: string;
  [key: string]: any;
}

/**
 * The CSV contract shared by the Clients list export/template and the
 * Client Onboarding form. Keep this list aligned with the non-file fields in
 * AddClient so an imported client can be opened and edited without losing
 * information.
 */
export const CLIENT_IMPORT_HEADERS = [
  "Client ID",
  "Company Name",
  "Category",
  "Client Tier",
  "Contact Person",
  "Email",
  "Phone",
  "Mobile",
  "Website",
  "Contract Start Date",
  "Contract End Date",
  "Client Logo URL",
  "GST Treatment",
  "GSTIN",
  "ID Reference Number",
  "Source of Supply",
  "PAN Number",
  "Currency",
  "Opening Balance",
  "Payment Terms",
  "TDS Rate",
  "Bank Name",
  "Account Number",
  "IFSC Code",
  "Branch",
  "Billing Address",
  "Billing Attention",
  "Billing Country",
  "Billing Address Line 2",
  "Billing City",
  "Billing State",
  "Billing Pincode",
  "Billing Phone Country Code",
  "Billing Phone",
  "Billing Fax Number",
  "Shipping Address",
  "Shipping Attention",
  "Shipping Country",
  "Shipping Address Line 2",
  "Shipping City",
  "Shipping State",
  "Shipping Pincode",
  "Shipping Phone Country Code",
  "Shipping Phone",
  "Shipping Fax Number",
  "Same Address",
  "Status",
] as const;

const importValue = (row: Record<string, string>, ...headers: string[]) => {
  for (const header of headers) {
    const direct = row[header];
    if (direct !== undefined && String(direct).trim() !== "") {
      return String(direct).trim();
    }
    const matchingKey = Object.keys(row).find(
      (key) => key.trim().toLowerCase() === header.trim().toLowerCase(),
    );
    if (matchingKey && String(row[matchingKey] ?? "").trim() !== "") {
      return String(row[matchingKey]).trim();
    }
  }
  return "";
};

const importBoolean = (value: string) =>
  ["true", "yes", "1", "y"].includes(value.toLowerCase());

/** Parse a CSV document while preserving commas inside quoted values. */
export function parseClientCsv(csv: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    const next = csv[index + 1];
    if (character === '"' && quoted && next === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && next === "\n") index += 1;
      row.push(value);
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }

  row.push(value);
  if (row.some((cell) => cell.trim())) rows.push(row);
  if (rows.length < 2) return [];

  const headers = rows[0].map((header, index) =>
    header.replace(/^\uFEFF/, "").trim() || `Column ${index + 1}`,
  );
  return rows.slice(1).map((cells) =>
    Object.fromEntries(headers.map((header, index) => [header, (cells[index] || "").trim()])),
  );
}

/** Convert one complete template row into the shape consumed by AddClient. */
export function clientFromImportRow(
  row: Record<string, string>,
  fallbackId: string,
): StoredClient {
  const id = importValue(row, "Client ID", "ID", "client_id") || fallbackId;
  const name = importValue(row, "Company Name", "Client Name", "Name", "company_name", "name");
  const category = importValue(row, "Category");
  const tier = importValue(row, "Client Tier");
  const rep = importValue(row, "Contact Person");
  const billingAddress = importValue(row, "Billing Address");
  const billingAddressLine2 = importValue(row, "Billing Address Line 2");
  const shippingAddress = importValue(row, "Shipping Address");
  const shippingAddressLine2 = importValue(row, "Shipping Address Line 2");
  const billingPhoneCountryCode =
    importValue(row, "Billing Phone Country Code") || "+91";
  const shippingPhoneCountryCode =
    importValue(row, "Shipping Phone Country Code") || "+91";
  const openingBalance = importValue(row, "Opening Balance");
  const paymentTerms = importValue(row, "Payment Terms");
  const tdsRate = importValue(row, "TDS Rate");
  const bankName = importValue(row, "Bank Name");
  const accountNumber = importValue(row, "Account Number");
  const ifscCode = importValue(row, "IFSC Code");

  return {
    id,
    name: name || id,
    company_name: name,
    category,
    client_tier: tier,
    tier,
    contact_person: rep,
    rep,
    email: importValue(row, "Email"),
    phone: importValue(row, "Phone"),
    mobile: importValue(row, "Mobile"),
    website: importValue(row, "Website"),
    contract_start_date: importValue(row, "Contract Start Date"),
    contract_end_date: importValue(row, "Contract End Date"),
    contractStartDate: importValue(row, "Contract Start Date"),
    contractEndDate: importValue(row, "Contract End Date"),
    client_logo_url: importValue(row, "Client Logo URL"),
    gst_treatment: importValue(row, "GST Treatment"),
    gstin: importValue(row, "GSTIN"),
    id_reference_number: importValue(row, "ID Reference Number"),
    source_of_supply: importValue(row, "Source of Supply"),
    pan_number: importValue(row, "PAN Number"),
    currency: importValue(row, "Currency") || "INR",
    opening_balance: openingBalance,
    openingBalance,
    payment_terms: paymentTerms,
    paymentTerms,
    tds_rate: tdsRate,
    tdsRate,
    bank_name: bankName,
    bankName,
    account_number: accountNumber,
    accountNumber,
    ifsc_code: ifscCode,
    ifscCode,
    branch: importValue(row, "Branch"),
    billing_address: billingAddress,
    billingAddress,
    billing_attention: importValue(row, "Billing Attention"),
    billingAttention: importValue(row, "Billing Attention"),
    billing_country: importValue(row, "Billing Country"),
    billingCountry: importValue(row, "Billing Country"),
    billing_address_line2: billingAddressLine2,
    billingAddressLine2,
    billing_city: importValue(row, "Billing City"),
    billingCity: importValue(row, "Billing City"),
    billing_state: importValue(row, "Billing State"),
    billingState: importValue(row, "Billing State"),
    billing_pincode: importValue(row, "Billing Pincode"),
    billingPincode: importValue(row, "Billing Pincode"),
    billing_phone_country_code: billingPhoneCountryCode,
    billingPhoneCountryCode,
    billing_phone: importValue(row, "Billing Phone"),
    billingPhone: importValue(row, "Billing Phone"),
    billing_fax_number: importValue(row, "Billing Fax Number"),
    billingFaxNumber: importValue(row, "Billing Fax Number"),
    shipping_address: shippingAddress,
    shippingAddress,
    shipping_attention: importValue(row, "Shipping Attention"),
    shippingAttention: importValue(row, "Shipping Attention"),
    shipping_country: importValue(row, "Shipping Country"),
    shippingCountry: importValue(row, "Shipping Country"),
    shipping_address_line2: shippingAddressLine2,
    shippingAddressLine2,
    shipping_city: importValue(row, "Shipping City"),
    shippingCity: importValue(row, "Shipping City"),
    shipping_state: importValue(row, "Shipping State"),
    shippingState: importValue(row, "Shipping State"),
    shipping_pincode: importValue(row, "Shipping Pincode"),
    shippingPincode: importValue(row, "Shipping Pincode"),
    shipping_phone_country_code: shippingPhoneCountryCode,
    shippingPhoneCountryCode,
    shipping_phone: importValue(row, "Shipping Phone"),
    shippingPhone: importValue(row, "Shipping Phone"),
    shipping_fax_number: importValue(row, "Shipping Fax Number"),
    shippingFaxNumber: importValue(row, "Shipping Fax Number"),
    same_address: importBoolean(importValue(row, "Same Address")),
    status: importValue(row, "Status") || "active",
  };
}

export interface SkippedClientImportItem {
  id: string;
  name: string;
  reason: string;
}

export interface ClientBulkImportResult {
  imported: StoredClient[];
  skipped: SkippedClientImportItem[];
}

/**
 * Evaluate bulk-imported rows against already-added clients in the platform.
 * Any row whose Client ID or Client Name matches an existing client (or an
 * earlier row in the same import file) is not imported and is returned in `skipped`.
 */
export function evaluateClientBulkImport(
  rows: Record<string, string>[],
  existingClients: StoredClient[],
  prefix = "CL-",
): ClientBulkImportResult {
  const existingIds = new Set(
    existingClients
      .flatMap((client) => [String(client.id || "").trim().toLowerCase(), String(client.clientCode || "").trim().toLowerCase()])
      .filter(Boolean),
  );
  const existingNames = new Set(
    existingClients
      .map((client) => String(client.company_name || client.name || "").trim().toLowerCase())
      .filter(Boolean),
  );

  let maxIdNum = existingClients.reduce((max, client) => {
    const num = parseInt(String(client.id || "").replace(/^\D+/, ""), 10);
    return Number.isFinite(num) ? Math.max(max, num) : max;
  }, 0);

  const imported: StoredClient[] = [];
  const skipped: SkippedClientImportItem[] = [];

  for (const row of rows) {
    const hasAnyValue = Object.values(row).some((val) => String(val ?? "").trim() !== "");
    if (!hasAnyValue) continue;

    const rawId = importValue(row, "Client ID", "ID", "client_id");
    const rawName = importValue(row, "Company Name", "Client Name", "Name", "company_name", "name");

    if (!rawName && !rawId) continue;

    const normalizedId = rawId.trim().toLowerCase();
    const normalizedName = rawName.trim().toLowerCase();

    const duplicateId = Boolean(normalizedId && existingIds.has(normalizedId));
    const duplicateName = Boolean(normalizedName && existingNames.has(normalizedName));

    if (duplicateId || duplicateName) {
      const reason =
        duplicateId && duplicateName
          ? "Client ID and Client Name already exist"
          : duplicateId
            ? "Client ID already exists"
            : "Client Name already exists";
      skipped.push({
        id: rawId || "—",
        name: rawName || "—",
        reason,
      });
      continue;
    }

    if (!rawName) {
      skipped.push({
        id: rawId || "—",
        name: "—",
        reason: "Missing Client Name",
      });
      continue;
    }

    let finalId = rawId.trim();
    if (!finalId) {
      do {
        maxIdNum += 1;
        finalId = `${prefix}${String(maxIdNum).padStart(5, "0")}`;
      } while (existingIds.has(finalId.toLowerCase()));
    } else {
      const parsedNum = parseInt(finalId.replace(/^\D+/, ""), 10);
      if (Number.isFinite(parsedNum)) {
        maxIdNum = Math.max(maxIdNum, parsedNum);
      }
    }

    const client = clientFromImportRow(row, finalId);
    existingIds.add(client.id.trim().toLowerCase());
    existingNames.add(client.name.trim().toLowerCase());
    imported.push(client);
  }

  return { imported, skipped };
}

const exportValue = (value: unknown) => String(value ?? "");

/** Return values in the same order as CLIENT_IMPORT_HEADERS for CSV export. */
export function clientToImportValues(client: StoredClient): string[] {
  return [
    client.clientCode || client.id,
    client.company_name || client.name,
    client.category,
    client.client_tier || client.tier,
    client.contact_person || client.rep,
    client.email,
    client.phone,
    client.mobile,
    client.website,
    client.contract_start_date || client.contractStartDate,
    client.contract_end_date || client.contractEndDate,
    client.client_logo_url,
    client.gst_treatment,
    client.gstin,
    client.id_reference_number,
    client.source_of_supply,
    client.pan_number,
    client.currency || "INR",
    client.opening_balance ?? client.openingBalance,
    client.payment_terms ?? client.paymentTerms,
    client.tds_rate ?? client.tdsRate,
    client.bank_name ?? client.bankName,
    client.account_number ?? client.accountNumber,
    client.ifsc_code ?? client.ifscCode,
    client.branch,
    client.billing_address || client.billingAddress,
    client.billing_attention || client.billingAttention,
    client.billing_country || client.billingCountry,
    client.billing_address_line2 || client.billingAddressLine2,
    client.billing_city || client.billingCity,
    client.billing_state || client.billingState,
    client.billing_pincode || client.billingPincode,
    client.billing_phone_country_code || client.billingPhoneCountryCode,
    client.billing_phone || client.billingPhone,
    client.billing_fax_number || client.billingFaxNumber,
    client.shipping_address || client.shippingAddress,
    client.shipping_attention || client.shippingAttention,
    client.shipping_country || client.shippingCountry,
    client.shipping_address_line2 || client.shippingAddressLine2,
    client.shipping_city || client.shippingCity,
    client.shipping_state || client.shippingState,
    client.shipping_pincode || client.shippingPincode,
    client.shipping_phone_country_code || client.shippingPhoneCountryCode,
    client.shipping_phone || client.shippingPhone,
    client.shipping_fax_number || client.shippingFaxNumber,
    client.same_address ? "Yes" : "No",
    client.status || "active",
  ].map(exportValue);
}

const LEGACY_DEMO_CLIENTS: Array<{ id: string; name: string; email: string }> = [
  { id: "CI-00019", name: "Raj Manufacturing", email: "rajesh@gmail.com" },
  { id: "CI-00018", name: "Tech Solutions Ltd", email: "amit@gmail.com" },
  { id: "CI-00017", name: "Global Exports", email: "priya@gmail.com" },
  { id: "CI-00016", name: "Express IT Services", email: "vikram@gmail.com" },
  { id: "CI-00015", name: "Digital Innovations", email: "anita@gmail.com" },
];

function isLegacyDemoRecord(client: StoredClient): boolean {
  return LEGACY_DEMO_CLIENTS.some(
    demo =>
      demo.id === client.id &&
      (client.name === demo.name || client.email === demo.email),
  );
}

/**
 * Legacy helper retained for backward compatibility with callers.
 * All clients in the store are now live user-managed records, never read-only demo seeds.
 */
export function isSharedClient(_clientId: string): boolean {
  return false;
}

let inMemoryClients: StoredClient[] = [];
let inMemoryArchivedClients: ArchivedClient[] = [];
let clientsHydratedFromSupabase = false;
let hydrateClientsPromise: Promise<StoredClient[]> | null = null;
const inFlightClientByIdPromises = new Map<string, Promise<StoredClient | undefined>>();

export interface ArchivedClient extends StoredClient {
  archivedOn: string;
}

function dispatchClientsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('nidoClientsUpdated'));
  }
}

function cleanupLegacyClientStorageKeys(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    const keysToRemove = new Set<string>();
    if (typeof localStorage.key === 'function') {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key && LEGACY_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
          keysToRemove.add(key);
        }
      }
    }
    for (const key of Object.keys(localStorage)) {
      if (LEGACY_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        keysToRemove.add(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}

export function isClientsHydrated(): boolean {
  return clientsHydratedFromSupabase;
}

export function resetAuthoritativeClientsCache(): void {
  inMemoryClients = [];
  inMemoryArchivedClients = [];
  clientsHydratedFromSupabase = false;
  hydrateClientsPromise = null;
  inFlightClientByIdPromises.clear();
}

export function replaceClientsFromSupabase(remoteClients: StoredClient[]): StoredClient[] {
  const live = remoteClients.filter((client) => !isLegacyDemoRecord(client));
  const active = live
    .filter((client) => String(client.status ?? '').toLowerCase() !== 'archived')
    .map((client) => ({ ...client }));
  const archived: ArchivedClient[] = live
    .filter((client) => String(client.status ?? '').toLowerCase() === 'archived')
    .map((client) => ({
      ...client,
      archivedOn: client.archivedAt
        ? String(client.archivedAt).split('T')[0]
        : new Date().toISOString().split('T')[0],
    }));
  inMemoryClients = active;
  inMemoryArchivedClients = archived;
  clientsHydratedFromSupabase = true;
  cleanupLegacyClientStorageKeys();
  dispatchClientsUpdated();
  return inMemoryClients.map((client) => ({ ...client }));
}

export async function hydrateClientsFromSupabase(force = false): Promise<StoredClient[]> {
  if (!force && clientsHydratedFromSupabase) {
    return inMemoryClients.map((client) => ({ ...client }));
  }
  if (!force && hydrateClientsPromise) {
    return hydrateClientsPromise;
  }

  hydrateClientsPromise = (async () => {
    try {
      const remote = await loadClientOrganizationsFromSupabase(force);
      return replaceClientsFromSupabase(remote);
    } finally {
      hydrateClientsPromise = null;
    }
  })();

  return hydrateClientsPromise;
}

export async function hydrateClientByIdFromSupabase(
  clientId: string,
): Promise<StoredClient | undefined> {
  const trimmed = String(clientId ?? '').trim();
  if (!trimmed) return undefined;

  const cached = getClientForPortal(trimmed);
  if (cached) return cached;

  const existingPromise = inFlightClientByIdPromises.get(trimmed);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      const remote = await loadClientOrganizationByIdFromSupabase(trimmed);
      if (!remote || isLegacyDemoRecord(remote)) return undefined;
      if (String(remote.status ?? '').toLowerCase() === 'archived') {
        const archivedRecord: ArchivedClient = {
          ...remote,
          archivedOn: remote.archivedAt
            ? String(remote.archivedAt).split('T')[0]
            : new Date().toISOString().split('T')[0],
        };
        inMemoryArchivedClients = [
          archivedRecord,
          ...inMemoryArchivedClients.filter((c) => c.id !== remote.id),
        ];
      } else {
        const idx = inMemoryClients.findIndex((c) => c.id === remote.id);
        if (idx >= 0) {
          inMemoryClients[idx] = { ...remote };
        } else {
          inMemoryClients = [{ ...remote }, ...inMemoryClients];
        }
      }
      dispatchClientsUpdated();
      return { ...remote };
    } finally {
      inFlightClientByIdPromises.delete(trimmed);
    }
  })();

  inFlightClientByIdPromises.set(trimmed, promise);
  return promise;
}

export function getClients(): StoredClient[] {
  return inMemoryClients
    .filter((client) => !isLegacyDemoRecord(client))
    .map((client) => ({ ...client }));
}

/**
 * Resolve one client for a portal session or detail lookup from in-memory cache.
 */
export function getClientForPortal(clientId: string): StoredClient | undefined {
  if (!clientId) return undefined;
  const active = inMemoryClients.find(
    (client) => client.id === clientId && !isLegacyDemoRecord(client),
  );
  if (active) return { ...active };
  const archived = inMemoryArchivedClients.find(
    (client) => client.id === clientId && !isLegacyDemoRecord(client),
  );
  return archived ? { ...archived } : undefined;
}

export function saveClients(clients: StoredClient[]): void {
  inMemoryClients = clients
    .filter((client) => !isLegacyDemoRecord(client))
    .map((client) => ({ ...client }));
  clientsHydratedFromSupabase = true;
  dispatchClientsUpdated();
}

export function addClient(client: StoredClient): void {
  if (isLegacyDemoRecord(client)) return;
  const existing = [...inMemoryClients];
  const idx = existing.findIndex((c) => c.id === client.id);
  if (idx > -1) {
    existing[idx] = { ...client };
  } else {
    existing.unshift({ ...client });
  }
  saveClients(existing);
}

export function getArchivedClients(): ArchivedClient[] {
  return inMemoryArchivedClients
    .filter((client) => !isLegacyDemoRecord(client))
    .map((client) => ({ ...client }));
}

export function saveArchivedClients(clients: ArchivedClient[]): void {
  inMemoryArchivedClients = clients
    .filter((client) => !isLegacyDemoRecord(client))
    .map((client) => ({ ...client }));
  dispatchClientsUpdated();
}

export function archiveClientById(clientId: string): ArchivedClient | undefined {
  const current = getClients();
  const target = current.find((client) => client.id === clientId);
  if (!target) return undefined;
  const archivedRecord: ArchivedClient = {
    ...target,
    status: 'archived',
    archivedOn: new Date().toISOString().split('T')[0],
  };
  saveClients(current.filter((client) => client.id !== clientId));
  const archived = getArchivedClients().filter((client) => client.id !== clientId);
  saveArchivedClients([archivedRecord, ...archived]);
  return archivedRecord;
}

export function restoreArchivedClient(clientId: string): StoredClient | undefined {
  const archived = getArchivedClients();
  const target = archived.find((client) => client.id === clientId);
  if (!target) return undefined;
  const { archivedOn: _archivedOn, ...restored } = target;
  const restoredClient: StoredClient = {
    ...restored,
    status: restored.status === 'archived' ? 'active' : restored.status || 'active',
  };
  saveArchivedClients(archived.filter((client) => client.id !== clientId));
  addClient(restoredClient);
  return restoredClient;
}
