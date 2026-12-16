import { createInitialTransactionSettingsState, DYNAMIC_VARIABLES } from './mockData';
import { hasAuthenticatedSupabaseSession } from '../financeApi';
import { loadDefaultNidoOrgSettingsFromSupabase } from '../settingsApi';
import { isValidUuid, runBackgroundSupabaseSync } from '../stage6bModulesApi';
import { CACHE_STALE_TIMES, getCachedOrFetch, invalidateEgressCache } from '../egressCache';
import {
  deleteBankAccountFromSupabase,
  deleteDigitalSignatureFromSupabase,
  deleteDocumentSettingFromSupabase,
  fetchBankAccountsFromSupabase,
  fetchDigitalSignaturesFromSupabase,
  fetchDocumentSettingsFromSupabase,
  getOrganizationSignatureSignedUrl,
  upsertBankAccountInSupabase,
  upsertDigitalSignatureInSupabase,
  upsertDocumentSettingInSupabase,
} from '../stage6iTransactionAndReportApi';
import type {
  BankAccountSetting,
  DigitalSignatureSetting,
  DocumentSignatureAssignment,
  DocumentTermsSetting,
  EmailActivityLogItem,
  EmailBrandingSetting,
  EmailTemplateSetting,
  TransactionSettingsStoreState,
} from './types';

// Temporary frontend-only storage key. Replace these service methods with API calls during backend integration.
const STORAGE_KEY = 'nido_transaction_settings_frontend_v1';

export function loadTransactionSettings(): TransactionSettingsStoreState {
  const fallback = createInitialTransactionSettingsState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<TransactionSettingsStoreState>;
    const savedTerms = Array.isArray(parsed.documentTerms) ? parsed.documentTerms : [];
    const reconciledDocumentTerms = fallback.documentTerms.map((baseDoc) => {
      const existing = savedTerms.find(
        (d) => d.category === baseDoc.category && d.documentType === baseDoc.documentType,
      );
      if (!existing) return baseDoc;
      return {
        ...baseDoc,
        termsHtml: existing.termsHtml ?? baseDoc.termsHtml,
        isEnabled: typeof existing.isEnabled === 'boolean' ? existing.isEnabled : baseDoc.isEnabled,
        useDefault: typeof existing.useDefault === 'boolean' ? existing.useDefault : baseDoc.useDefault,
        currentVersion: existing.currentVersion ?? baseDoc.currentVersion,
        versions: Array.isArray(existing.versions) && existing.versions.length > 0 ? existing.versions : baseDoc.versions,
        updatedAt: existing.updatedAt ?? baseDoc.updatedAt,
        updatedBy: existing.updatedBy ?? baseDoc.updatedBy,
      };
    });

    return {
      defaultTermsHtml: parsed.defaultTermsHtml ?? fallback.defaultTermsHtml,
      documentTerms: reconciledDocumentTerms,
      bankAccounts: Array.isArray(parsed.bankAccounts)
        ? parsed.bankAccounts
        : fallback.bankAccounts,
      signatures: Array.isArray(parsed.signatures)
        ? parsed.signatures
        : fallback.signatures,
      signatureAssignments: Array.isArray(parsed.signatureAssignments) && parsed.signatureAssignments.length > 0
        ? parsed.signatureAssignments
        : fallback.signatureAssignments,
      emailTemplates: Array.isArray(parsed.emailTemplates) && parsed.emailTemplates.length > 0
        ? parsed.emailTemplates
        : fallback.emailTemplates,
      emailBranding: parsed.emailBranding ? { ...fallback.emailBranding, ...parsed.emailBranding } : fallback.emailBranding,
      emailLogs: Array.isArray(parsed.emailLogs) ? parsed.emailLogs : fallback.emailLogs,
    };
  } catch {
    return fallback;
  }
}

export async function hydrateTransactionSettingsFromSupabase(force = false): Promise<void> {
  try {
    if (!(await hasAuthenticatedSupabaseSession())) return;
    await getCachedOrFetch(
      'transaction_settings:all',
      CACHE_STALE_TIMES.ORG_SETTINGS_MS,
      async () => {
        const [bankRows, sigRows, docRows] = await Promise.all([
          fetchBankAccountsFromSupabase().catch(() => []),
          fetchDigitalSignaturesFromSupabase().catch(() => []),
          fetchDocumentSettingsFromSupabase().catch(() => []),
        ]);
        const current = loadTransactionSettings();
        const next: TransactionSettingsStoreState = { ...current };

        if (bankRows.length > 0) {
          next.bankAccounts = bankRows.map((b) => ({
            id: b.id,
            accountHolderName: b.account_holder_name,
            bankName: b.bank_name,
            branchName: b.branch_name,
            accountNumber: b.account_number,
            ifscCode: b.ifsc_code,
            swiftCode: b.swift_code,
            accountType: b.account_type,
            bankAddress: b.bank_address,
            upiId: b.upi_id,
            paymentInstructions: b.payment_instructions,
            qrCodeDataUrl: b.qr_code_data_url ?? undefined,
            isDefault: b.is_default,
            isActive: b.is_active,
            createdAt: b.created_at ?? '',
            updatedAt: b.updated_at ?? '',
          }));
        }

        if (sigRows.length > 0) {
          next.signatures = await Promise.all(
            sigRows.map(async (s) => {
              let signedUrl: string | undefined;
              if (s.storage_path) {
                signedUrl = await getOrganizationSignatureSignedUrl(s.storage_path).catch(() => undefined);
              }
              return {
                id: s.id,
                signatureName: s.signature_name,
                authorizedPerson: s.authorized_person,
                designation: s.designation,
                description: s.description,
                storagePath: s.storage_path ?? undefined,
                signatureImageDataUrl: signedUrl,
                isActive: s.is_active,
                isDefault: s.is_default,
                createdAt: s.created_at ?? '',
                updatedAt: s.updated_at ?? '',
              };
            }),
          );
        }

        const termsRows = docRows.filter((d) => d.setting_kind === 'document_terms');
        if (termsRows.length > 0) {
          next.documentTerms = termsRows.map((d) => d.payload as unknown as DocumentTermsSetting);
        }
        const tplRows = docRows.filter((d) => d.setting_kind === 'email_template');
        if (tplRows.length > 0) {
          next.emailTemplates = tplRows.map((d) => d.payload as unknown as EmailTemplateSetting);
        }
        const assignRows = docRows.filter((d) => d.setting_kind === 'signature_assignment');
        if (assignRows.length > 0) {
          next.signatureAssignments = assignRows.map((d) => d.payload as unknown as DocumentSignatureAssignment);
        }
        const defaultTermsRow = docRows.find((d) => d.setting_kind === 'document_footer' && d.setting_key === 'default_terms');
        if (defaultTermsRow && typeof defaultTermsRow.payload?.defaultTermsHtml === 'string') {
          next.defaultTermsHtml = defaultTermsRow.payload.defaultTermsHtml;
        }
        const brandingRow = docRows.find((d) => d.setting_kind === 'document_footer' && d.setting_key === 'email_branding');
        if (brandingRow && brandingRow.payload && Object.keys(brandingRow.payload).length > 0) {
          next.emailBranding = {
            ...next.emailBranding,
            ...(brandingRow.payload as unknown as Partial<EmailBrandingSetting>),
          };
        }
        const logsRow = docRows.find((d) => d.setting_kind === 'document_footer' && d.setting_key === 'email_logs');
        if (logsRow && Array.isArray(logsRow.payload?.logs)) {
          next.emailLogs = logsRow.payload.logs as EmailActivityLogItem[];
        }

        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        return true;
      },
      { force },
    );
  } catch {
    // Offline/non-config fallback
  }
}

export function saveTransactionSettings(state: TransactionSettingsStoreState): void {
  const previous = loadTransactionSettings();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in frontend prototype mode
  }
  const deletedBankIds = previous.bankAccounts
    .filter((prevItem) => !state.bankAccounts.some((nextItem) => nextItem.id === prevItem.id))
    .map((item) => item.id);
  const deletedSignatureIds = previous.signatures
    .filter((prevItem) => !state.signatures.some((nextItem) => nextItem.id === prevItem.id))
    .map((item) => item.id);
  const deletedTemplateKeys = previous.emailTemplates
    .filter((prevItem) => !state.emailTemplates.some((nextItem) => nextItem.id === prevItem.id))
    .map((item) => item.templateCode || item.id);

  const prevBankById = new Map(previous.bankAccounts.map((item) => [item.id, item]));
  const prevSigById = new Map(previous.signatures.map((item) => [item.id, item]));
  const prevTermsByKey = new Map(previous.documentTerms.map((item) => [`${item.category}:${item.documentType}`, item]));
  const prevTplById = new Map(previous.emailTemplates.map((item) => [item.id, item]));
  const prevAssignByDoc = new Map(previous.signatureAssignments.map((item) => [item.documentType, item]));

  const changedBankAccounts = state.bankAccounts.filter(
    (b) => JSON.stringify(b) !== JSON.stringify(prevBankById.get(b.id)),
  );
  const changedSignatures = state.signatures.filter(
    (s) => JSON.stringify(s) !== JSON.stringify(prevSigById.get(s.id)),
  );
  const changedTerms = state.documentTerms.filter(
    (t) => JSON.stringify(t) !== JSON.stringify(prevTermsByKey.get(`${t.category}:${t.documentType}`)),
  );
  const changedTemplates = state.emailTemplates.filter(
    (tpl) => JSON.stringify(tpl) !== JSON.stringify(prevTplById.get(tpl.id)),
  );
  const changedAssignments = state.signatureAssignments.filter(
    (a) => JSON.stringify(a) !== JSON.stringify(prevAssignByDoc.get(a.documentType)),
  );
  const defaultTermsChanged = previous.defaultTermsHtml !== state.defaultTermsHtml;
  const brandingChanged = JSON.stringify(previous.emailBranding) !== JSON.stringify(state.emailBranding);
  const logsChanged = JSON.stringify(previous.emailLogs) !== JSON.stringify(state.emailLogs);

  if (
    deletedBankIds.length === 0 &&
    deletedSignatureIds.length === 0 &&
    deletedTemplateKeys.length === 0 &&
    changedBankAccounts.length === 0 &&
    changedSignatures.length === 0 &&
    changedTerms.length === 0 &&
    changedTemplates.length === 0 &&
    changedAssignments.length === 0 &&
    !defaultTermsChanged &&
    !brandingChanged &&
    !logsChanged
  ) {
    return;
  }

  invalidateEgressCache('transaction_settings');

  runBackgroundSupabaseSync('transaction settings', async () => {
    if (!(await hasAuthenticatedSupabaseSession())) return;
    const { organization } = await loadDefaultNidoOrgSettingsFromSupabase().catch(() => ({ organization: null }));
    const nidoOrgId = organization?.id ?? null;

    await Promise.allSettled([
      ...deletedBankIds.map((id) => deleteBankAccountFromSupabase(id)),
      ...deletedSignatureIds.map((id) => deleteDigitalSignatureFromSupabase(id)),
      ...deletedTemplateKeys.map((key) => deleteDocumentSettingFromSupabase('email_template', key)),
      ...changedBankAccounts.map((b) =>
        upsertBankAccountInSupabase({
          id: isValidUuid(b.id) ? b.id : crypto.randomUUID(),
          nido_org_id: nidoOrgId,
          account_holder_name: b.accountHolderName,
          bank_name: b.bankName,
          branch_name: b.branchName,
          account_number: b.accountNumber,
          ifsc_code: b.ifscCode,
          swift_code: b.swiftCode,
          account_type: b.accountType,
          bank_address: b.bankAddress,
          upi_id: b.upiId,
          payment_instructions: b.paymentInstructions,
          qr_code_data_url: b.qrCodeDataUrl ?? null,
          is_default: b.isDefault,
          is_active: b.isActive,
          expected_updated_at: b.updatedAt || undefined,
        }),
      ),
      ...changedSignatures.map((s) =>
        upsertDigitalSignatureInSupabase({
          id: isValidUuid(s.id) ? s.id : crypto.randomUUID(),
          nido_org_id: nidoOrgId,
          signature_name: s.signatureName,
          authorized_person: s.authorizedPerson,
          designation: s.designation,
          description: s.description,
          storage_path: s.storagePath ?? null,
          is_active: s.isActive,
          is_default: s.isDefault,
          expected_updated_at: s.updatedAt || undefined,
        }),
      ),
      ...changedTerms.map((t) =>
        upsertDocumentSettingInSupabase({
          nido_org_id: nidoOrgId,
          setting_kind: 'document_terms',
          setting_key: `${t.category}:${t.documentType}`,
          payload: t as unknown as Record<string, unknown>,
          current_version: t.currentVersion,
          is_enabled: t.isEnabled,
        }),
      ),
      ...changedTemplates.map((tpl) =>
        upsertDocumentSettingInSupabase({
          nido_org_id: nidoOrgId,
          setting_kind: 'email_template',
          setting_key: tpl.templateCode || tpl.id,
          payload: tpl as unknown as Record<string, unknown>,
          current_version: 1,
          is_enabled: true,
        }),
      ),
      ...changedAssignments.map((a) =>
        upsertDocumentSettingInSupabase({
          nido_org_id: nidoOrgId,
          setting_kind: 'signature_assignment',
          setting_key: a.documentType,
          payload: a as unknown as Record<string, unknown>,
          current_version: 1,
          is_enabled: a.isEnabled,
        }),
      ),
      ...(defaultTermsChanged
        ? [
          upsertDocumentSettingInSupabase({
            nido_org_id: nidoOrgId,
            setting_kind: 'document_footer',
            setting_key: 'default_terms',
            payload: { defaultTermsHtml: state.defaultTermsHtml },
            current_version: 1,
            is_enabled: true,
          }),
        ]
        : []),
      ...(brandingChanged
        ? [
          upsertDocumentSettingInSupabase({
            nido_org_id: nidoOrgId,
            setting_kind: 'document_footer',
            setting_key: 'email_branding',
            payload: state.emailBranding as unknown as Record<string, unknown>,
            current_version: 1,
            is_enabled: true,
          }),
        ]
        : []),
      ...(logsChanged
        ? [
          upsertDocumentSettingInSupabase({
            nido_org_id: nidoOrgId,
            setting_kind: 'document_footer',
            setting_key: 'email_logs',
            payload: { logs: state.emailLogs.slice(0, 100) },
            current_version: 1,
            is_enabled: true,
          }),
        ]
        : []),
    ]);
  });
}

export function validateIfscCode(ifsc: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.trim().toUpperCase());
}

export function validateAccountNumber(accountNumber: string): boolean {
  return /^[0-9]{6,22}$/.test(accountNumber.trim());
}

export function validateSwiftCode(swift: string): boolean {
  if (!swift.trim()) return true;
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(swift.trim().toUpperCase());
}

export function validateImageUpload(
  file: File,
  maxBytes: number = 2 * 1024 * 1024,
): { valid: boolean; error?: string } {
  const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg'];
  if (!allowedTypes.includes(file.type.toLowerCase())) {
    return { valid: false, error: 'Only PNG, JPG, or JPEG images are supported.' };
  }
  if (file.size > maxBytes) {
    return { valid: false, error: `File size must be under ${(maxBytes / (1024 * 1024)).toFixed(1)} MB.` };
  }
  return { valid: true };
}

export function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export function resolveDynamicVariablesWithSamples(text: string): {
  resolved: string;
  unresolvedTokens: string[];
} {
  let resolved = text;
  for (const item of DYNAMIC_VARIABLES) {
    resolved = resolved.split(item.token).join(item.sampleValue);
  }
  const matches = resolved.match(/\{\{[a-z0-9_]+\}\}/gi) || [];
  return {
    resolved,
    unresolvedTokens: Array.from(new Set(matches)),
  };
}

export function stripHtmlToPlainText(html: string): string {
  const tmp = document.createElement('div');
  tmp.innerHTML = html
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  return (tmp.textContent || tmp.innerText || '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function createDocumentTermsSnapshot(
  termsList: DocumentTermsSetting[],
  documentType: string,
): { termsHtml: string; version: number; isEnabled: boolean } | null {
  const found = termsList.find((item) => item.documentType === documentType);
  if (!found) return null;
  return {
    termsHtml: found.termsHtml,
    version: found.currentVersion,
    isEnabled: found.isEnabled,
  };
}

export function getDefaultBankAccount(accounts: BankAccountSetting[]): BankAccountSetting | undefined {
  return accounts.find((a) => a.isDefault && a.isActive) || accounts.find((a) => a.isActive);
}

export function getAssignedSignatureForDocument(
  documentType: string,
  signatures: DigitalSignatureSetting[],
  assignments: DocumentSignatureAssignment[],
): {
  signature?: DigitalSignatureSetting;
  assignment?: DocumentSignatureAssignment;
} {
  const assignment = assignments.find((a) => a.documentType === documentType);
  if (assignment && !assignment.isEnabled) {
    return { assignment };
  }
  const matchedSignature = assignment
    ? signatures.find((s) => s.id === assignment.signatureId && s.isActive)
    : undefined;
  const fallbackSignature = signatures.find((s) => s.isDefault && s.isActive) || signatures.find((s) => s.isActive);
  return {
    signature: matchedSignature || fallbackSignature,
    assignment,
  };
}

export function appendSimulatedEmailLog(
  logs: EmailActivityLogItem[],
  entry: Omit<EmailActivityLogItem, 'id' | 'sentAt'>,
): EmailActivityLogItem[] {
  const next: EmailActivityLogItem = {
    ...entry,
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    sentAt: new Date().toISOString(),
  };
  return [next, ...logs].slice(0, 100);
}

export function updateEmailBranding(
  current: EmailBrandingSetting,
  patch: Partial<EmailBrandingSetting>,
): EmailBrandingSetting {
  return { ...current, ...patch };
}

export function upsertTemplate(
  templates: EmailTemplateSetting[],
  template: EmailTemplateSetting,
): EmailTemplateSetting[] {
  const idx = templates.findIndex((t) => t.id === template.id);
  if (idx >= 0) {
    return templates.map((t) => (t.id === template.id ? template : t));
  }
  return [template, ...templates];
}

