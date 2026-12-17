import { supabase } from "@/lib/supabase";
import { isSupabaseUuid } from "@/lib/nidoRolesApi";
import { invalidateEgressCache } from "@/lib/egressCache";

export interface ClientGeneralSettings {
  emailOrders: boolean;
  emailServices: boolean;
  sms: boolean;
}

const STORAGE_KEY = "nido_client_general_settings";

const DEFAULT_SETTINGS: ClientGeneralSettings = {
  emailOrders: true,
  emailServices: true,
  sms: false,
};

function getAllSettings(): Record<string, ClientGeneralSettings> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) as Record<string, ClientGeneralSettings> : {};
  } catch {
    return {};
  }
}

export function getClientGeneralSettings(clientId: string): ClientGeneralSettings {
  return { ...DEFAULT_SETTINGS, ...(getAllSettings()[clientId] || {}) };
}

export async function hydrateClientGeneralSettingsFromSupabase(
  clientId: string,
): Promise<ClientGeneralSettings> {
  if (!isSupabaseUuid(clientId)) return getClientGeneralSettings(clientId);
  try {
    const { data, error } = await supabase
      .from("client_organizations")
      .select("metadata")
      .eq("id", clientId)
      .maybeSingle();
    if (error || !data) return getClientGeneralSettings(clientId);
    const meta = (data as { metadata?: Record<string, unknown> | null }).metadata;
    const remote = meta && typeof meta.generalSettings === "object" && meta.generalSettings !== null
      ? (meta.generalSettings as Partial<ClientGeneralSettings>)
      : null;
    if (!remote) return getClientGeneralSettings(clientId);
    const merged: ClientGeneralSettings = { ...DEFAULT_SETTINGS, ...remote };
    const all = getAllSettings();
    all[clientId] = merged;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    window.dispatchEvent(new Event("clientConfigurationUpdated"));
    return merged;
  } catch {
    return getClientGeneralSettings(clientId);
  }
}

export function saveClientGeneralSettings(
  clientId: string,
  settings: ClientGeneralSettings,
): void {
  const all = getAllSettings();
  all[clientId] = settings;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  window.dispatchEvent(new Event("clientConfigurationUpdated"));

  if (isSupabaseUuid(clientId)) {
    void (async () => {
      try {
        const { data } = await supabase
          .from("client_organizations")
          .select("metadata")
          .eq("id", clientId)
          .maybeSingle();
        const existingMeta = ((data as { metadata?: Record<string, unknown> | null } | null)?.metadata || {});
        await supabase
          .from("client_organizations")
          .update({
            metadata: {
              ...existingMeta,
              generalSettings: settings,
            },
          })
          .eq("id", clientId);
        invalidateEgressCache("client_organizations");
      } catch {
        // Keep local cache on transient network errors
      }
    })();
  }
}
