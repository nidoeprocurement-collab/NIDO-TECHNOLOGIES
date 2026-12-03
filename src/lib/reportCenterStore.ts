import type {
  ReportCreateDraft,
  ReportExportFormat,
  ReportRunStatus,
  ScheduleStatus,
} from "@/components/reports/report-center/ReportsCenterUI";
import { supabase } from "./supabase";
import { hasAuthenticatedSupabaseSession } from "./financeApi";
import { runBackgroundSupabaseSync } from "./stage6bModulesApi";
import {
  deleteSavedReportInSupabase,
  fetchReportExecutionHistoryFromSupabase,
  fetchSavedReportsFromSupabase,
  insertReportExecutionHistoryInSupabase,
  resolveCurrentUserClientId,
  upsertSavedReportInSupabase,
} from "./stage6iTransactionAndReportApi";

const SCHEDULES_KEY = "nido_reports_center_schedules_v1";
const HISTORY_KEY = "nido_reports_center_history_v1";
const LEGACY_REPORT_DATA_PURGED_KEY = "nido_reports_legacy_data_purged_v1";
const REPORT_CENTER_UPDATED_EVENT = "nidoReportCenterUpdated";
const MAX_HISTORY_ITEMS = 50;
const MAX_HISTORY_STORAGE_CHARS = 3_000_000;

export interface StoredReportCenterSchedule {
  id: string;
  name: string;
  reportType: string;
  module: string;
  frequency: string;
  recipients: string[];
  nextRun: string;
  status: ScheduleStatus;
  dateRange: string;
  entityIds: string[];
  allEntities: boolean;
  draft: ReportCreateDraft;
  createdAt: string;
  updatedAt: string;
}

export interface StoredReportCenterHistory {
  id: string;
  name: string;
  scope: string;
  scopeDetail?: string;
  scopeHeader?: string;
  reportType: string;
  module: string;
  generatedAt: string;
  generatedAtIso: string;
  period: string;
  source: string;
  delivery: string;
  status: ReportRunStatus;
  format: ReportExportFormat;
  rowCount: number;
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
  draft?: ReportCreateDraft;
  error?: string;
}

function safeRead<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value as T[] : [];
  } catch {
    return [];
  }
}

function notifyUpdated(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REPORT_CENTER_UPDATED_EVENT));
}

function purgeLegacyReportDataOnce(): void {
  if (typeof window === "undefined") return;
  const storage = window.localStorage;
  if (storage.getItem(LEGACY_REPORT_DATA_PURGED_KEY) === "1") return;
  storage.removeItem(HISTORY_KEY);
  storage.removeItem(SCHEDULES_KEY);
  storage.setItem(LEGACY_REPORT_DATA_PURGED_KEY, "1");
  notifyUpdated();
}

function writeList<T>(key: string, records: T[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(key, JSON.stringify(records));
  notifyUpdated();
}

function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `report-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getReportCenterSchedules(): StoredReportCenterSchedule[] {
  purgeLegacyReportDataOnce();
  return safeRead<StoredReportCenterSchedule>(SCHEDULES_KEY)
    .filter((record) => Boolean(record?.id && record.name && record.module));
}

export async function hydrateReportCenterFromSupabase(): Promise<void> {
  try {
    if (!(await hasAuthenticatedSupabaseSession())) return;
    const [reports, history] = await Promise.all([
      fetchSavedReportsFromSupabase(),
      fetchReportExecutionHistoryFromSupabase(),
    ]);
    if (reports.length > 0) {
      const mappedSchedules: StoredReportCenterSchedule[] = reports
        .filter((r) => r.is_scheduled)
        .map((r) => ({
          id: r.id,
          name: r.title,
          reportType: r.report_type,
          module: r.module,
          frequency: r.frequency || "Weekly",
          recipients: Array.isArray(r.recipients) ? r.recipients : [],
          nextRun: r.next_run_at || "",
          status: (r.schedule_status === "Paused" ? "Paused" : "Active") as ScheduleStatus,
          dateRange: String(r.filters?.dateRange || "This Month"),
          entityIds: Array.isArray(r.filters?.entityIds) ? (r.filters.entityIds as string[]) : [],
          allEntities: Boolean(r.filters?.allEntities ?? true),
          draft: (r.config || {}) as unknown as ReportCreateDraft,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
      writeList(SCHEDULES_KEY, mappedSchedules);
    }
    if (history.length > 0) {
      const mappedHistory: StoredReportCenterHistory[] = history.map((h) => ({
        id: h.id,
        name: h.report_name,
        scope: h.client_id ? "Client" : "Organization",
        reportType: h.report_type,
        module: h.module,
        generatedAt: new Date(h.executed_at).toLocaleString(),
        generatedAtIso: h.executed_at,
        period: "",
        source: "Supabase",
        delivery: h.delivery,
        status: (h.status.includes("Failed") ? "Failed" : "Completed") as ReportRunStatus,
        format: (h.format as ReportExportFormat) || "CSV",
        rowCount: h.row_count,
        columns: [],
        rows: [],
        error: h.error_message ?? undefined,
      }));
      writeList(HISTORY_KEY, mappedHistory);
    }
  } catch {
    // Keep offline fallback
  }
}

export function saveReportCenterSchedule(
  schedule: Omit<StoredReportCenterSchedule, "id" | "createdAt" | "updatedAt"> & { id?: string; createdAt?: string },
): StoredReportCenterSchedule {
  const current = getReportCenterSchedules();
  const now = new Date().toISOString();
  const existing = schedule.id ? current.find((record) => record.id === schedule.id) : undefined;
  const saved: StoredReportCenterSchedule = {
    ...schedule,
    id: schedule.id ?? createId(),
    createdAt: schedule.createdAt ?? existing?.createdAt ?? now,
    updatedAt: now,
  };
  writeList(SCHEDULES_KEY, [saved, ...current.filter((record) => record.id !== saved.id)]);
  syncScheduleToSupabase(saved, existing?.updatedAt);
  return saved;
}

export function toIsoNextRunAt(value?: string | null): string | null {
  if (!value || !value.trim()) return null;
  const trimmed = value.trim();
  const istMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s*IST$/i);
  if (istMatch) {
    return `${istMatch[1]}T${istMatch[2]}:${istMatch[3] ?? "00"}+05:30`;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function syncScheduleToSupabase(saved: StoredReportCenterSchedule, expectedUpdatedAt?: string): void {
  runBackgroundSupabaseSync("saved report schedule", async () => {
    const { data } = await supabase.auth.getSession();
    const uid = data?.session?.user?.id;
    if (!uid) return;
    const clientId = await resolveCurrentUserClientId(uid);
    await upsertSavedReportInSupabase({
      id: saved.id,
      owner_user_id: uid,
      client_id: clientId,
      title: saved.name,
      report_type: saved.reportType,
      module: saved.module,
      config: saved.draft as unknown as Record<string, unknown>,
      filters: { dateRange: saved.dateRange, entityIds: saved.entityIds, allEntities: saved.allEntities },
      is_scheduled: true,
      frequency: (saved.frequency === "Daily" || saved.frequency === "Weekly" || saved.frequency === "Monthly") ? saved.frequency : "Weekly",
      schedule_status: String(saved.status).toLowerCase() === "paused" ? "Paused" : "Active",
      next_run_at: toIsoNextRunAt(saved.nextRun),
      recipients: saved.recipients,
      expected_updated_at: expectedUpdatedAt,
    });
  });
}

export function updateReportCenterSchedule(
  id: string,
  updates: Partial<Pick<StoredReportCenterSchedule, "status" | "nextRun" | "name" | "reportType" | "module" | "frequency" | "recipients" | "dateRange" | "entityIds" | "allEntities" | "draft">>,
): StoredReportCenterSchedule | undefined {
  const current = getReportCenterSchedules();
  const existing = current.find((record) => record.id === id);
  if (!existing) return undefined;
  const updated = { ...existing, ...updates, updatedAt: new Date().toISOString() };
  writeList(SCHEDULES_KEY, current.map((record) => record.id === id ? updated : record));
  syncScheduleToSupabase(updated, existing.updatedAt);
  return updated;
}

export function deleteReportCenterSchedule(id: string): void {
  writeList(SCHEDULES_KEY, getReportCenterSchedules().filter((record) => record.id !== id));
  runBackgroundSupabaseSync("delete saved report", async () => {
    if (await hasAuthenticatedSupabaseSession()) {
      await deleteSavedReportInSupabase(id);
    }
  });
}

export function getReportCenterHistory(): StoredReportCenterHistory[] {
  purgeLegacyReportDataOnce();
  return safeRead<StoredReportCenterHistory>(HISTORY_KEY)
    .filter((record) => Boolean(record?.id && record.name && record.generatedAtIso))
    .sort((left, right) => right.generatedAtIso.localeCompare(left.generatedAtIso));
}

export function saveReportCenterHistory(record: Omit<StoredReportCenterHistory, "id"> & { id?: string }): StoredReportCenterHistory {
  const saved: StoredReportCenterHistory = { ...record, id: record.id ?? createId() };
  let records = [saved, ...getReportCenterHistory().filter((item) => item.id !== saved.id)].slice(0, MAX_HISTORY_ITEMS);
  while (records.length) {
    const serialized = JSON.stringify(records);
    if (serialized.length <= MAX_HISTORY_STORAGE_CHARS) {
      writeList(HISTORY_KEY, records);
      runBackgroundSupabaseSync("report execution history", async () => {
        const { data } = await supabase.auth.getSession();
        const uid = data?.session?.user?.id;
        if (!uid) return;
        const clientId = await resolveCurrentUserClientId(uid);
        await insertReportExecutionHistoryInSupabase({
          report_id: null,
          owner_user_id: uid,
          client_id: clientId,
          report_name: saved.name,
          report_type: saved.reportType,
          module: saved.module,
          format: saved.format,
          delivery: saved.delivery,
          status: saved.status,
          row_count: saved.rowCount,
          error_message: saved.error ?? null,
        });
      });
      return saved;
    }
    records = records.slice(0, records.length - 1);
  }
  throw new Error("Report history could not be saved because browser storage is full.");
}

export function reportCenterUpdatedEventName(): string {
  return REPORT_CENTER_UPDATED_EVENT;
}
