import { supabase } from '@/lib/supabase';
import { isValidUuid } from '@/lib/stage6bModulesApi';

export interface DbBankAccountRow {
  id: string;
  nido_org_id: string | null;
  account_holder_name: string;
  bank_name: string;
  branch_name: string;
  account_number: string;
  ifsc_code: string;
  swift_code: string;
  account_type: 'Current' | 'Savings';
  bank_address: string;
  upi_id: string;
  payment_instructions: string;
  qr_code_data_url?: string | null;
  is_default: boolean;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface DbDigitalSignatureRow {
  id: string;
  nido_org_id: string | null;
  signature_name: string;
  authorized_person: string;
  designation: string;
  description: string;
  storage_path: string | null;
  is_active: boolean;
  is_default: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface DbDocumentSettingRow {
  id: string;
  nido_org_id: string | null;
  setting_kind: 'document_terms' | 'email_template' | 'signature_assignment' | 'document_footer';
  setting_key: string;
  payload: Record<string, unknown>;
  current_version: number;
  is_enabled: boolean;
}

export interface DbSavedReportRow {
  id: string;
  owner_user_id: string;
  nido_org_id: string | null;
  client_id: string | null;
  title: string;
  description: string;
  report_type: string;
  module: string;
  config: Record<string, unknown>;
  filters: Record<string, unknown>;
  is_scheduled: boolean;
  frequency: 'Daily' | 'Weekly' | 'Monthly' | null;
  schedule_status: 'Active' | 'Paused';
  next_run_at: string | null;
  last_run_at: string | null;
  recipients: string[];
  created_at: string;
  updated_at: string;
}

export interface DbReportExecutionHistoryRow {
  id: string;
  report_id: string | null;
  owner_user_id: string;
  client_id: string | null;
  report_name: string;
  report_type: string;
  module: string;
  format: string;
  delivery: string;
  status: string;
  row_count: number;
  error_message: string | null;
  executed_at: string;
}

function assertFrom() {
  if (typeof (supabase as { from?: unknown })?.from !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
}

async function fetchExistingIfNewer<T extends { updated_at?: string }>(
  table: string,
  id: string,
  expectedUpdatedAt?: string,
): Promise<T | null> {
  if (!expectedUpdatedAt || !isValidUuid(id)) return null;
  const expectedMs = Date.parse(expectedUpdatedAt);
  if (!Number.isFinite(expectedMs)) return null;
  try {
    const { data } = await supabase.from(table).select('*').eq('id', id).maybeSingle();
    const serverUpdatedAt = (data as { updated_at?: string } | null)?.updated_at;
    if (serverUpdatedAt && Date.parse(serverUpdatedAt) > expectedMs) {
      return data as T;
    }
  } catch {
    // Allow write path if pre-check query is unavailable in unit-test mocks
  }
  return null;
}

export async function resolveCurrentUserClientId(authUserId: string): Promise<string | null> {
  if (!isValidUuid(authUserId)) return null;
  try {
    const { data } = await supabase
      .from('app_user_profiles')
      .select('client_id, user_type')
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    const row = data as { client_id?: string | null; user_type?: string | null } | null;
    if (row?.user_type === 'client_portal' && row.client_id) {
      return row.client_id;
    }
  } catch {
    // Fallback to null when profile lookup is unavailable
  }
  return null;
}

export async function fetchBankAccountsFromSupabase(): Promise<DbBankAccountRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('organization_bank_accounts')
    .select('*')
    .order('is_default', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load bank accounts.');
  return Array.isArray(data) ? (data as DbBankAccountRow[]) : [];
}

export async function upsertBankAccountInSupabase(
  row: Partial<DbBankAccountRow> & {
    account_holder_name: string;
    bank_name: string;
    account_number: string;
    ifsc_code: string;
    expected_updated_at?: string;
  },
): Promise<DbBankAccountRow> {
  assertFrom();
  const { expected_updated_at, ...payload } = row;
  const targetId = payload.id && isValidUuid(payload.id) ? payload.id : crypto.randomUUID();
  const newer = await fetchExistingIfNewer<DbBankAccountRow>('organization_bank_accounts', targetId, expected_updated_at);
  if (newer) return newer;
  const { data, error } = await supabase
    .from('organization_bank_accounts')
    .upsert({ ...payload, id: targetId }, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save bank account.');
  return data as DbBankAccountRow;
}

export async function fetchDigitalSignaturesFromSupabase(): Promise<DbDigitalSignatureRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('organization_digital_signatures')
    .select('*')
    .order('is_default', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load digital signatures.');
  return Array.isArray(data) ? (data as DbDigitalSignatureRow[]) : [];
}

export async function upsertDigitalSignatureInSupabase(
  row: Partial<DbDigitalSignatureRow> & {
    signature_name: string;
    authorized_person: string;
    expected_updated_at?: string;
  },
): Promise<DbDigitalSignatureRow> {
  assertFrom();
  const { expected_updated_at, ...payload } = row;
  const targetId = payload.id && isValidUuid(payload.id) ? payload.id : crypto.randomUUID();
  const newer = await fetchExistingIfNewer<DbDigitalSignatureRow>('organization_digital_signatures', targetId, expected_updated_at);
  if (newer) return newer;
  const { data, error } = await supabase
    .from('organization_digital_signatures')
    .upsert({ ...payload, id: targetId }, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save digital signature.');
  return data as DbDigitalSignatureRow;
}

export async function deleteBankAccountFromSupabase(id: string): Promise<void> {
  assertFrom();
  if (!isValidUuid(id)) return;
  const { error } = await supabase
    .from('organization_bank_accounts')
    .delete()
    .eq('id', id);
  if (error) throw new Error(error.message || 'Unable to delete bank account.');
}

export async function deleteDigitalSignatureFromSupabase(id: string): Promise<void> {
  assertFrom();
  if (!isValidUuid(id)) return;
  const { error } = await supabase
    .from('organization_digital_signatures')
    .delete()
    .eq('id', id);
  if (error) throw new Error(error.message || 'Unable to delete digital signature.');
}

const ALLOWED_SIG_MIMES = new Set(['image/png', 'image/jpeg']);
const MAX_SIG_BYTES = 2 * 1024 * 1024;

export async function uploadOrganizationSignatureFile(signatureId: string, file: File): Promise<string> {
  if (!ALLOWED_SIG_MIMES.has(file.type.toLowerCase())) {
    throw new Error('Only PNG or JPEG signature images are allowed.');
  }
  if (file.size > MAX_SIG_BYTES) {
    throw new Error('Signature image must be under 2 MB.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const storagePath = `${signatureId}/${Date.now()}_${safeName}`;
  const { error } = await supabase.storage
    .from('organization-signatures')
    .upload(storagePath, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(error.message || 'Unable to upload signature image.');
  return storagePath;
}

export async function getOrganizationSignatureSignedUrl(storagePath: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from('organization-signatures')
    .createSignedUrl(storagePath, 300);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Unable to generate signed URL for signature.');
  }
  return data.signedUrl;
}

export async function fetchDocumentSettingsFromSupabase(): Promise<DbDocumentSettingRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('organization_document_settings')
    .select('*');
  if (error) throw new Error(error.message || 'Unable to load document settings.');
  return Array.isArray(data) ? (data as DbDocumentSettingRow[]) : [];
}

export async function upsertDocumentSettingInSupabase(
  row: Omit<DbDocumentSettingRow, 'id'>,
): Promise<DbDocumentSettingRow> {
  assertFrom();
  const { data, error } = await supabase
    .from('organization_document_settings')
    .upsert(row, { onConflict: 'nido_org_id,setting_kind,setting_key' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save document setting.');
  return data as DbDocumentSettingRow;
}

export async function deleteDocumentSettingFromSupabase(
  settingKind: DbDocumentSettingRow['setting_kind'],
  settingKey: string,
): Promise<void> {
  assertFrom();
  const { error } = await supabase
    .from('organization_document_settings')
    .delete()
    .eq('setting_kind', settingKind)
    .eq('setting_key', settingKey);
  if (error) throw new Error(error.message || 'Unable to delete document setting.');
}

export async function fetchSavedReportsFromSupabase(): Promise<DbSavedReportRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('saved_reports')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message || 'Unable to load saved reports.');
  return Array.isArray(data) ? (data as DbSavedReportRow[]) : [];
}

export async function upsertSavedReportInSupabase(
  row: Partial<DbSavedReportRow> & {
    owner_user_id: string;
    title: string;
    report_type: string;
    module: string;
    expected_updated_at?: string;
  },
): Promise<DbSavedReportRow> {
  assertFrom();
  const { expected_updated_at, ...payload } = row;
  const targetId = payload.id && isValidUuid(payload.id) ? payload.id : crypto.randomUUID();
  const newer = await fetchExistingIfNewer<DbSavedReportRow>('saved_reports', targetId, expected_updated_at);
  if (newer) return newer;
  const { data, error } = await supabase
    .from('saved_reports')
    .upsert({ ...payload, id: targetId }, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to save report configuration.');
  return data as DbSavedReportRow;
}

export async function deleteSavedReportInSupabase(reportId: string): Promise<void> {
  if (!isValidUuid(reportId)) return;
  assertFrom();
  const { error } = await supabase.from('saved_reports').delete().eq('id', reportId);
  if (error) throw new Error(error.message || 'Unable to delete report configuration.');
}

export async function fetchReportExecutionHistoryFromSupabase(limit = 50): Promise<DbReportExecutionHistoryRow[]> {
  assertFrom();
  const { data, error } = await supabase
    .from('report_execution_history')
    .select('*')
    .order('executed_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message || 'Unable to load report execution history.');
  return Array.isArray(data) ? (data as DbReportExecutionHistoryRow[]) : [];
}

export async function insertReportExecutionHistoryInSupabase(
  row: Omit<DbReportExecutionHistoryRow, 'id' | 'executed_at'>,
): Promise<DbReportExecutionHistoryRow> {
  assertFrom();
  const { data, error } = await supabase
    .from('report_execution_history')
    .insert(row)
    .select('*')
    .single();
  if (error) throw new Error(error.message || 'Unable to record report execution.');
  return data as DbReportExecutionHistoryRow;
}
