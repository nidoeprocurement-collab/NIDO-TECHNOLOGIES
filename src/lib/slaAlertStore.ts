// Tracks which SLA alerts the user has already dismissed so they don't
// reappear on the next scan cycle unless the SLA state changes.
// Primary persistence: Supabase `public.sla_alerts` via stage6bModulesApi.

import {
  fetchSlaAlertsFromSupabase,
  runBackgroundSupabaseSync,
  upsertSlaAlertInSupabase,
} from './stage6bModulesApi';

const KEY = "nido_sla_dismissed_alerts";
let cachedDismissed: Set<string> | null = null;

export async function hydrateSlaAlertsFromSupabase(): Promise<Set<string>> {
  try {
    const rows = await fetchSlaAlertsFromSupabase();
    const dismissed = new Set(
      rows.filter((r) => Boolean(r.dismissed_at)).map((r) => r.alert_key)
    );
    cachedDismissed = dismissed;
    return dismissed;
  } catch {
    return getDismissedAlerts();
  }
}

export function getDismissedAlerts(): Set<string> {
  if (cachedDismissed) return new Set(cachedDismissed);
  try {
    const raw = localStorage.getItem(KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

export function dismissAlert(key: string): void {
  const set = getDismissedAlerts();
  set.add(key);
  if (cachedDismissed !== null) cachedDismissed = set;
  try {
    localStorage.setItem(KEY, JSON.stringify([...set]));
  } catch {
    // ignore
  }
  runBackgroundSupabaseSync('SLA alert', () =>
    upsertSlaAlertInSupabase({
      alert_key: key,
      entity_type: key.split(':')[0] || 'order',
      entity_id: key.split(':')[1] || key,
      rule_name: 'sla_alert',
      threshold_minutes: 0,
      breached: true,
      escalated: false,
      dismissed_at: new Date().toISOString(),
      history: [],
    }),
  );
}

export function dismissAlerts(keys: string[]): void {
  const set = getDismissedAlerts();
  keys.forEach((k) => set.add(k));
  if (cachedDismissed !== null) cachedDismissed = set;
  try {
    localStorage.setItem(KEY, JSON.stringify([...set]));
  } catch {
    // ignore
  }
  keys.forEach((key) => {
    runBackgroundSupabaseSync('SLA alert', () =>
      upsertSlaAlertInSupabase({
        alert_key: key,
        entity_type: key.split(':')[0] || 'order',
        entity_id: key.split(':')[1] || key,
        rule_name: 'sla_alert',
        threshold_minutes: 0,
        breached: true,
        escalated: false,
        dismissed_at: new Date().toISOString(),
        history: [],
      }),
    );
  });
}

/** Remove a dismissed key (e.g. when item is resolved so it can re-alert if it re-opens) */
export function undismissAlert(key: string): void {
  const set = getDismissedAlerts();
  set.delete(key);
  if (cachedDismissed !== null) cachedDismissed = set;
  try {
    localStorage.setItem(KEY, JSON.stringify([...set]));
  } catch {
    // ignore
  }
  runBackgroundSupabaseSync('SLA alert', () =>
    upsertSlaAlertInSupabase({
      alert_key: key,
      entity_type: key.split(':')[0] || 'order',
      entity_id: key.split(':')[1] || key,
      rule_name: 'sla_alert',
      threshold_minutes: 0,
      breached: false,
      escalated: false,
      dismissed_at: null,
      history: [],
    }),
  );
}
