import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

type PostgresHandler = () => void;

const mocks = vi.hoisted(() => {
  const tableHandlers = new Map<string, PostgresHandler>();
  const channelMock = {
    on: vi.fn((_event: string, filter: { table?: string }, cb: PostgresHandler) => {
      if (filter?.table) {
        tableHandlers.set(filter.table, cb);
      }
      return channelMock;
    }),
    subscribe: vi.fn(() => channelMock),
  };

  return {
    tableHandlers,
    channelMock,
    supabaseChannel: vi.fn(() => channelMock),
    supabaseRemoveChannel: vi.fn(async () => 'ok'),
    hasAuthenticatedSupabaseSession: vi.fn(async () => true),
    hydrateClientsFromSupabase: vi.fn(async () => []),
    hydrateMasterCatalogueFromSupabase: vi.fn(async () => []),
    hydrateClientCatalogFromSupabase: vi.fn(async () => []),
    hydrateInvoicesFromSupabase: vi.fn(async () => []),
    loadVendorsFromSupabase: vi.fn(async () => []),
    loadVendorProductsFromSupabase: vi.fn(async () => []),
    loadPurchaseOrdersFromSupabase: vi.fn(async () => []),
    replacePOsFromSupabase: vi.fn(),
    hydrateSupportTicketsFromSupabase: vi.fn(async () => []),
    authState: {
      isAuthenticated: true,
      isClientPortalUser: true,
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        clientId: '22222222-2222-4222-8222-222222222222',
      },
    },
  };
});

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => mocks.authState,
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: mocks.supabaseChannel,
    removeChannel: mocks.supabaseRemoveChannel,
  },
}));

vi.mock('@/lib/financeApi', () => ({
  hasAuthenticatedSupabaseSession: mocks.hasAuthenticatedSupabaseSession,
}));

vi.mock('@/lib/clientStore', () => ({
  hydrateClientsFromSupabase: mocks.hydrateClientsFromSupabase,
}));

vi.mock('@/lib/masterCatalogueApi', () => ({
  hydrateMasterCatalogueFromSupabase: mocks.hydrateMasterCatalogueFromSupabase,
}));

vi.mock('@/lib/clientCatalogApi', () => ({
  hydrateClientCatalogFromSupabase: mocks.hydrateClientCatalogFromSupabase,
}));

vi.mock('@/lib/invoiceStore', () => ({
  hydrateInvoicesFromSupabase: mocks.hydrateInvoicesFromSupabase,
}));

vi.mock('@/lib/vendorsApi', () => ({
  loadVendorsFromSupabase: mocks.loadVendorsFromSupabase,
}));

vi.mock('@/lib/vendorProductsApi', () => ({
  loadVendorProductsFromSupabase: mocks.loadVendorProductsFromSupabase,
}));

vi.mock('@/lib/purchaseOrdersApi', () => ({
  loadPurchaseOrdersFromSupabase: mocks.loadPurchaseOrdersFromSupabase,
}));

vi.mock('@/lib/purchaseOrderStore', () => ({
  replacePOsFromSupabase: mocks.replacePOsFromSupabase,
}));

vi.mock('@/lib/supportTicketStore', () => ({
  hydrateSupportTicketsFromSupabase: mocks.hydrateSupportTicketsFromSupabase,
}));

import { RealtimeSyncManager } from '@/lib/realtimeSync';

async function flushAsync() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('RealtimeSyncManager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.tableHandlers.clear();
    mocks.hasAuthenticatedSupabaseSession.mockResolvedValue(true);
    mocks.authState.isAuthenticated = true;
    mocks.authState.isClientPortalUser = true;
    mocks.authState.user = {
      id: '11111111-1111-4111-8111-111111111111',
      clientId: '22222222-2222-4222-8222-222222222222',
    };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('subscribes to core tables and removes the channel on unmount', async () => {
    const { unmount } = render(React.createElement(RealtimeSyncManager));
    await flushAsync();

    expect(mocks.supabaseChannel).toHaveBeenCalledWith(
      'nido-live-sync:11111111-1111-4111-8111-111111111111',
    );
    expect(mocks.tableHandlers.size).toBe(22);
    expect(mocks.tableHandlers.has('client_invoices')).toBe(true);
    expect(mocks.tableHandlers.has('purchase_orders')).toBe(true);
    expect(mocks.tableHandlers.has('purchase_order_items')).toBe(true);
    expect(mocks.tableHandlers.has('procurement_orders')).toBe(true);
    expect(mocks.tableHandlers.has('procurement_order_items')).toBe(true);
    expect(mocks.tableHandlers.has('order_status_history')).toBe(true);
    expect(mocks.tableHandlers.has('item_status_history')).toBe(true);
    expect(mocks.tableHandlers.has('return_requests')).toBe(true);
    expect(mocks.tableHandlers.has('return_request_items')).toBe(true);
    expect(mocks.tableHandlers.has('return_receipts')).toBe(true);
    expect(mocks.tableHandlers.has('credit_notes')).toBe(true);
    expect(mocks.tableHandlers.has('client_catalogue_items')).toBe(true);
    expect(mocks.channelMock.subscribe).toHaveBeenCalledTimes(1);

    unmount();
    expect(mocks.supabaseRemoveChannel).toHaveBeenCalledWith(mocks.channelMock);
  });

  it('debounces burst table updates and triggers invoice, PO, order, and catalog refreshes', async () => {
    const ordersListener = vi.fn();
    const shopListener = vi.fn();
    const catalogListener = vi.fn();
    window.addEventListener('nidoOrdersRefreshRequested', ordersListener);
    window.addEventListener('nidoShopRefreshRequested', shopListener);
    window.addEventListener('clientCatalogUpdated', catalogListener);

    try {
      render(React.createElement(RealtimeSyncManager));
      await flushAsync();

      const invoiceHandler = mocks.tableHandlers.get('client_invoices');
      invoiceHandler?.();
      invoiceHandler?.();
      invoiceHandler?.();

      mocks.tableHandlers.get('purchase_orders')?.();
      mocks.tableHandlers.get('procurement_orders')?.();
      mocks.tableHandlers.get('client_catalogue_items')?.();

      expect(mocks.hydrateInvoicesFromSupabase).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(300);
      await flushAsync();

      expect(mocks.hydrateInvoicesFromSupabase).toHaveBeenCalledTimes(1);
      expect(mocks.hydrateInvoicesFromSupabase).toHaveBeenCalledWith(true);

      expect(mocks.loadPurchaseOrdersFromSupabase).toHaveBeenCalledTimes(1);
      expect(mocks.replacePOsFromSupabase).toHaveBeenCalledTimes(1);

      expect(mocks.hydrateClientCatalogFromSupabase).toHaveBeenCalledWith(
        '22222222-2222-4222-8222-222222222222',
        true,
      );
      expect(ordersListener).toHaveBeenCalled();
      expect(shopListener).toHaveBeenCalled();
      expect(catalogListener).toHaveBeenCalled();
    } finally {
      window.removeEventListener('nidoOrdersRefreshRequested', ordersListener);
      window.removeEventListener('nidoShopRefreshRequested', shopListener);
      window.removeEventListener('clientCatalogUpdated', catalogListener);
    }
  });
});
