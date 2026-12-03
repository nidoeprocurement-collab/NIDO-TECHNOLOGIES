import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const { rpcMock, fromMock, getSessionMock, toastMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  fromMock: vi.fn(),
  getSessionMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('../supabase', () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
    auth: {
      getSession: getSessionMock,
    },
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  toast: toastMock,
}));

import {
  isValidUuid,
  resolveAuthoritativeTenantContext,
  runBackgroundSupabaseSync,
  upsertContractInSupabase,
  upsertExpenseInSupabase,
  upsertPaymentReceiptInSupabase,
  upsertQuoteInSupabase,
  upsertRecurringInvoiceInSupabase,
  upsertSalesOrderInSupabase,
  upsertServiceRequestInSupabase,
  upsertSlaAlertInSupabase,
  upsertSupportTicketInSupabase,
  validateLegacyRecordForMigration,
} from '../stage6bModulesApi';

describe('Stage 6B — Security Hardening & Remaining Supabase Modules', () => {
  it('revokes PUBLIC and anon privileges on nido_impersonation_sessions in migration 000025', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261127000025_stage6b_security_hardening_impersonation_grants.sql',
      ),
      'utf8',
    );
    expect(sql).toContain('REVOKE ALL ON TABLE public.nido_impersonation_sessions FROM PUBLIC, anon');
    expect(sql).toContain('GRANT SELECT ON TABLE public.nido_impersonation_sessions TO authenticated');
    expect(sql).toContain('GRANT ALL ON TABLE public.nido_impersonation_sessions TO service_role');
  });

  it('documents VITE_SUPABASE_PUBLISHABLE_KEY in .env.example and removes passwordResetService stub', () => {
    const envExample = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
    expect(envExample).toContain('VITE_SUPABASE_PUBLISHABLE_KEY');
    expect(envExample).not.toContain('VITE_SUPABASE_ANON_KEY');
    expect(existsSync(resolve(process.cwd(), 'src/lib/passwordResetService.ts'))).toBe(false);
    expect(existsSync(resolve(process.cwd(), 'src/pages/ForgotPasswordPage.tsx'))).toBe(false);
  });

  it('defines all 9 Stage 6B tables with RLS, tenant isolation, and RBAC policies in migration 000026', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261127000026_stage6b_remaining_modules.sql',
      ),
      'utf8',
    );
    const tables = [
      'client_contracts',
      'service_requests',
      'support_tickets',
      'sla_alerts',
      'sales_quotes',
      'sales_orders',
      'recurring_invoices',
      'payment_receipts',
      'expenses',
    ];
    for (const table of tables) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${table}`);
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon');
    expect(sql).toContain('app.current_client_id()');
    expect(sql).toContain('app.is_nido_internal()');
    expect(sql).toContain('app.has_nido_permission');
  });

  it('validates legacy records safely before migration without throwing', () => {
    expect(validateLegacyRecordForMigration({ id: 'REC-1', amount: 1200, date: '2026-11-27' })).toEqual({
      valid: true,
    });
    expect(validateLegacyRecordForMigration({ id: '' })).toEqual({
      valid: false,
      reason: 'missing_identifier',
    });
    expect(validateLegacyRecordForMigration({ id: 'REC-2', amount: -50 })).toEqual({
      valid: false,
      reason: 'invalid_amount',
    });
    expect(validateLegacyRecordForMigration({ id: 'REC-3', date: 'not-a-date' })).toEqual({
      valid: false,
      reason: 'invalid_date',
    });
  });
});

describe('Stage 6D — Authoritative Supabase Persistence & Tenant Context', () => {
  const CLIENT_A = '11111111-1111-4111-8111-111111111111';
  const CLIENT_B = '22222222-2222-4222-8222-222222222222';
  const REC_ID = '33333333-3333-4333-8333-333333333333';

  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({
      data: { session: { user: { id: 'user-1' } } },
    });
  });

  it('validates UUID format strictly', () => {
    expect(isValidUuid(CLIENT_A)).toBe(true);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(isValidUuid(null)).toBe(false);
  });

  it('resolves authoritative client_id for client_portal and rejects cross-tenant or missing client_id', async () => {
    rpcMock.mockResolvedValueOnce({
      data: { authenticated: true, user_scope: 'client_portal', profile: { client_id: CLIENT_A } },
      error: null,
    });
    await expect(resolveAuthoritativeTenantContext(null)).resolves.toEqual({
      userScope: 'client_portal',
      clientId: CLIENT_A,
    });

    rpcMock.mockResolvedValueOnce({
      data: { authenticated: true, user_scope: 'client_portal', profile: { client_id: CLIENT_A } },
      error: null,
    });
    await expect(resolveAuthoritativeTenantContext(CLIENT_B)).rejects.toThrow(
      /Cross-tenant client_id is not permitted/i,
    );

    rpcMock.mockResolvedValueOnce({
      data: { authenticated: true, user_scope: 'client_portal', profile: { client_id: null } },
      error: null,
    });
    await expect(resolveAuthoritativeTenantContext(null)).rejects.toThrow(
      /Missing client organization context/i,
    );
  });

  it('allows valid UUID or null for nido_internal and rejects malformed UUIDs or unauthenticated callers', async () => {
    rpcMock.mockResolvedValueOnce({
      data: { authenticated: true, user_scope: 'nido_internal', profile: { client_id: null } },
      error: null,
    });
    await expect(resolveAuthoritativeTenantContext(CLIENT_B)).resolves.toEqual({
      userScope: 'nido_internal',
      clientId: CLIENT_B,
    });

    rpcMock.mockResolvedValueOnce({
      data: { authenticated: true, user_scope: 'nido_internal', profile: { client_id: null } },
      error: null,
    });
    await expect(resolveAuthoritativeTenantContext('bad-id')).rejects.toThrow(
      /Invalid client organization UUID/i,
    );

    rpcMock.mockResolvedValueOnce({
      data: { authenticated: false },
      error: null,
    });
    await expect(resolveAuthoritativeTenantContext(null)).rejects.toThrow(
      /Authentication required/i,
    );
  });

  it('injects authoritative client_id on upsert across all 9 modules and enforces SLA alert_key idempotency', async () => {
    const upsertCalls: Array<{ table: string; payload: Record<string, unknown>; options?: unknown }> = [];
    fromMock.mockImplementation((table: string) => ({
      upsert: (payload: Record<string, unknown>, options?: unknown) => {
        upsertCalls.push({ table, payload, options });
        return {
          select: () => ({
            single: async () => ({ data: payload, error: null }),
          }),
        };
      },
    }));
    rpcMock.mockResolvedValue({
      data: { authenticated: true, user_scope: 'client_portal', profile: { client_id: CLIENT_A } },
      error: null,
    });

    await upsertContractInSupabase({
      id: REC_ID, contract_number: 'CNT-1', client_id: null, client_name: 'Acme',
      contract_name: 'MSA', contract_type: 'MSA', start_date: null, end_date: null,
      contract_value: 1000, status: 'Active', terms_conditions: '', sections: {}, attachments: [], history: [],
    });
    await upsertServiceRequestInSupabase({
      id: REC_ID, request_number: 'SR-1', client_id: null, request_type: 'Support',
      item_asset: 'Laptop', asset_tag: 'A1', location: 'BLR', request_date: '2026-11-27',
      request_date_ts: 1, status: 'Open', priority: 'Medium', next_appointment: '', requested_by: 'User',
      auto_assigned: false, resolution_notes: '', payload: {}, history: [],
    });
    await upsertSupportTicketInSupabase({
      id: REC_ID, ticket_number: 'TKT-1', client_id: null, client_name: 'Acme',
      subject: 'Help', description: '', category: 'General', priority: 'medium', status: 'open',
      created_date: '2026-11-27', resolution_notes: '', comments: [], attachments: [], history: [],
    });
    await upsertSlaAlertInSupabase({
      alert_key: 'order:ORD-1', entity_type: 'order', entity_id: 'ORD-1', rule_name: 'sla_alert',
      threshold_minutes: 30, breached: true, escalated: false, dismissed_at: '2026-11-27T00:00:00Z', history: [],
    });
    await upsertQuoteInSupabase({
      id: REC_ID, quote_number: 'QT-1', client_id: null, client_name: 'Acme',
      quote_date: '2026-11-27', contact_person: '', billing_address: '', shipping_address: '',
      emails: [], line_items: [], gst_slabs: [], subtotal: 100, total_tax: 18, adjustment: 0,
      shipping_charges: 0, grand_total: 118, terms_conditions: '', customer_notes: '',
      supporting_docs: [], status: 'Draft', archived: false, history: [],
    });
    await upsertSalesOrderInSupabase({
      id: REC_ID, order_number: 'SO-1', client_id: null, client_name: 'Acme',
      order_date: '2026-11-27', contact_person: '', billing_address: '', shipping_address: '',
      emails: [], line_items: [], gst_slabs: [], subtotal: 100, total_tax: 18, adjustment: 0,
      shipping_charges: 0, grand_total: 118, terms_conditions: '', customer_notes: '',
      status: 'Draft', fulfillment_refs: [], history: [], archived: false,
    });
    await upsertRecurringInvoiceInSupabase({
      id: REC_ID, profile_name: 'Monthly', client_id: null, client_name: 'Acme',
      subtotal: 100, tax_amount: 18, grand_total: 118, frequency: 'monthly', status: 'active',
      start_date: '2026-11-27', next_invoice_date: '2026-12-27', payment_terms: 'Net 30',
      invoice_template: {}, invoices_sent: 0, generated_invoices: [], execution_history: [],
    });
    await upsertPaymentReceiptInSupabase({
      id: REC_ID, payment_number: 'PR-1', client_id: null, customer_name: 'Acme',
      invoice_number: 'INV-1', payment_date: '2026-11-27', payment_mode: 'UPI',
      amount_received: 118, tax_deducted: 'no', status: 'paid', archived: false,
      product_details: [], attachments: [], allocation_history: [],
    });
    await upsertExpenseInSupabase({
      id: REC_ID, expense_number: 'EXP-1', client_id: null, expense_date: '2026-11-27',
      expense_account: 'IT', reference_number: 'EXP-1', vendor_name: 'Vendor', paid_through: 'Bank',
      customer_name: 'Acme', status: 'NON-BILLABLE', approval_status: 'Pending', amount: 500,
      expense_type: 'Services', sac: '', gst_treatment: '', source_of_supply: '', destination_of_supply: '',
      reverse_charge: false, tax_label: '', tax_percent: 0, tax_amount: 0, amount_is: 'Tax Exclusive',
      invoice_number: '', notes: '', reporting_tags: [], receipts: [], audit_history: [],
    });

    expect(upsertCalls).toHaveLength(9);
    for (const call of upsertCalls) {
      expect(call.payload.client_id).toBe(CLIENT_A);
    }
    const slaCall = upsertCalls.find((c) => c.table === 'sla_alerts');
    expect(slaCall?.options).toEqual({ onConflict: 'alert_key' });
  });

  it('surfaces destructive toast and invokes onFailure when runBackgroundSupabaseSync fails', async () => {
    const onFailure = vi.fn();
    const onSuccess = vi.fn();
    runBackgroundSupabaseSync(
      'expense',
      async () => {
        throw new Error('new row violates row-level security policy');
      },
      onSuccess,
      onFailure,
    );

    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'destructive',
        title: 'Failed to save expense',
        description: 'new row violates row-level security policy',
      }),
    );
  });

  it('skips Supabase write cleanly when no active session exists', async () => {
    getSessionMock.mockResolvedValueOnce({ data: { session: null } });
    const op = vi.fn().mockResolvedValue('ok');
    runBackgroundSupabaseSync('quote', op);
    await new Promise((r) => setTimeout(r, 20));
    expect(op).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('eliminates silent .catch(() => undefined) across all Stage 6B/6D stores and expense pages', () => {
    const files = [
      'src/lib/clientDataStore.ts',
      'src/lib/serviceRequestsStore.ts',
      'src/lib/supportTicketStore.ts',
      'src/lib/slaAlertStore.ts',
      'src/lib/quoteStore.ts',
      'src/lib/salesOrderStore.ts',
      'src/lib/recurringInvoiceStore.ts',
      'src/lib/paymentReceiptStore.ts',
      'src/pages/ExpensesPage.tsx',
      'src/pages/NewExpensePage.tsx',
    ];
    for (const rel of files) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(content).not.toContain('.catch(() => undefined)');
      expect(content).not.toContain('.catch(() => { })');
    }
  });
});
