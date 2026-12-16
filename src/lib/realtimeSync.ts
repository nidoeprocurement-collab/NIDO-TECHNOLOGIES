import { useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { hasAuthenticatedSupabaseSession } from '@/lib/financeApi';
import { hydrateClientsFromSupabase } from '@/lib/clientStore';
import { hydrateMasterCatalogueFromSupabase } from '@/lib/masterCatalogueApi';
import { hydrateClientCatalogFromSupabase } from '@/lib/clientCatalogApi';
import { hydrateInvoicesFromSupabase } from '@/lib/invoiceStore';
import { loadVendorsFromSupabase } from '@/lib/vendorsApi';
import { loadVendorProductsFromSupabase } from '@/lib/vendorProductsApi';
import { loadPurchaseOrdersFromSupabase } from '@/lib/purchaseOrdersApi';
import { replacePOsFromSupabase } from '@/lib/purchaseOrderStore';
import { hydrateSupportTicketsFromSupabase } from '@/lib/supportTicketStore';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import { invalidateEgressCache } from '@/lib/egressCache';

const REALTIME_TABLES = [
  'client_organizations',
  'master_catalogue_items',
  'client_catalogue_items',
  'vendors',
  'vendor_products',
  'client_pricing_settings',
  'client_price_slabs',
  'client_invoices',
  'procurement_orders',
  'procurement_order_items',
  'order_status_history',
  'item_status_history',
  'purchase_orders',
  'purchase_order_items',
  'goods_receipts',
  'delivery_tracking',
  'return_requests',
  'return_request_items',
  'return_receipts',
  'credit_notes',
  'support_tickets',
  'cart_items',
] as const;

type RealtimeTable = (typeof REALTIME_TABLES)[number];

const DEBOUNCE_MS = 800;
const FOCUS_REFRESH_COOLDOWN_MS = 120000;

function dispatchWindowEvent(name: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(name));
  }
}

export function RealtimeSyncManager(): null {
  const { isAuthenticated, user, isClientPortalUser } = useAuth();

  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;
    if (typeof (supabase as { channel?: unknown })?.channel !== 'function') return;

    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    let disposed = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let lastFocusSyncAt = 0;

    const scheduleRefresh = (key: string, fn: () => Promise<unknown> | void) => {
      const existing = timers.get(key);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        timers.delete(key);
        if (disposed) return;
        void Promise.resolve(fn()).catch(() => {
          // Non-fatal background sync error; pages keep their own explicit error states.
        });
      }, DEBOUNCE_MS);
      timers.set(key, timer);
    };

    const handleTableChange = (table: RealtimeTable) => {
      switch (table) {
        case 'client_organizations':
          scheduleRefresh('clients', () => {
            invalidateEgressCache('client_organizations');
            return hydrateClientsFromSupabase(true);
          });
          break;
        case 'master_catalogue_items':
          if (!isClientPortalUser) {
            scheduleRefresh('master_catalogue', () => hydrateMasterCatalogueFromSupabase(true));
          } else if (user.clientId && isSupabaseUuid(user.clientId)) {
            scheduleRefresh('client_catalogue', () =>
              hydrateClientCatalogFromSupabase(user.clientId!, true).then(() => {
                dispatchWindowEvent('nidoShopRefreshRequested');
              }),
            );
          }
          break;
        case 'client_catalogue_items':
          scheduleRefresh('client_catalogue', async () => {
            if (isClientPortalUser && user.clientId && isSupabaseUuid(user.clientId)) {
              await hydrateClientCatalogFromSupabase(user.clientId, true);
            }
            dispatchWindowEvent('clientCatalogUpdated');
            dispatchWindowEvent('nidoShopRefreshRequested');
          });
          break;
        case 'vendors':
          if (!isClientPortalUser) {
            scheduleRefresh('vendors', () => {
              invalidateEgressCache('vendors');
              return loadVendorsFromSupabase();
            });
          } else {
            scheduleRefresh('shop_refresh', () => dispatchWindowEvent('nidoShopRefreshRequested'));
          }
          break;
        case 'vendor_products':
          if (!isClientPortalUser) {
            scheduleRefresh('vendor_products', () => loadVendorProductsFromSupabase());
          } else {
            scheduleRefresh('shop_refresh', () => dispatchWindowEvent('nidoShopRefreshRequested'));
          }
          break;
        case 'client_pricing_settings':
        case 'client_price_slabs':
          scheduleRefresh('pricing', () => {
            dispatchWindowEvent('priceEngineSettingsUpdated');
            dispatchWindowEvent('nidoShopRefreshRequested');
          });
          break;
        case 'client_invoices':
          scheduleRefresh('invoices', () => {
            invalidateEgressCache('client_invoices');
            invalidateEgressCache('dashboard');
            invalidateEgressCache('reports');
            return hydrateInvoicesFromSupabase(true);
          });
          break;
        case 'procurement_orders':
        case 'procurement_order_items':
          scheduleRefresh('orders', () => {
            invalidateEgressCache('procurement_orders');
            invalidateEgressCache('dashboard');
            invalidateEgressCache('reports');
            dispatchWindowEvent('nidoOrdersRefreshRequested');
          });
          break;
        case 'order_status_history':
          scheduleRefresh('order_notes', () => dispatchWindowEvent('orderNotesUpdated'));
          break;
        case 'item_status_history':
          scheduleRefresh('item_history', () => {
            dispatchWindowEvent('itemHistoryUpdated');
            dispatchWindowEvent('nidoOrdersRefreshRequested');
          });
          break;
        case 'purchase_orders':
        case 'purchase_order_items':
        case 'goods_receipts':
        case 'delivery_tracking':
          scheduleRefresh('purchase_orders', async () => {
            invalidateEgressCache('purchase_orders');
            invalidateEgressCache('dashboard');
            invalidateEgressCache('reports');
            const rows = await loadPurchaseOrdersFromSupabase();
            replacePOsFromSupabase(rows);
            dispatchWindowEvent('nidoOrdersRefreshRequested');
          });
          break;
        case 'return_requests':
        case 'return_request_items':
        case 'return_receipts':
          scheduleRefresh('returns', () => {
            dispatchWindowEvent('returnRequestsUpdated');
            dispatchWindowEvent('nidoOrdersRefreshRequested');
          });
          break;
        case 'credit_notes':
          scheduleRefresh('credit_notes', () => dispatchWindowEvent('creditNotesUpdated'));
          break;
        case 'support_tickets':
          scheduleRefresh('support_tickets', () => hydrateSupportTicketsFromSupabase());
          break;
        case 'cart_items':
          scheduleRefresh('cart', () => dispatchWindowEvent('nidoCartRefreshRequested'));
          break;
      }
    };

    const syncOnFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusSyncAt < FOCUS_REFRESH_COOLDOWN_MS) return;
      lastFocusSyncAt = now;

      // Realtime subscriptions already push row-level updates; avoid forced
      // full-table reloads on every tab focus. Only notify active listeners.
      if (isClientPortalUser && user.clientId && isSupabaseUuid(user.clientId)) {
        scheduleRefresh('focus_shop', () => dispatchWindowEvent('nidoShopRefreshRequested'));
      }
    };

    void hasAuthenticatedSupabaseSession().then((authed) => {
      if (!authed || disposed) return;
      const ch = supabase.channel(`nido-live-sync:${user.id}`);
      for (const table of REALTIME_TABLES) {
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          () => handleTableChange(table),
        );
      }
      channel = ch.subscribe();
    });

    window.addEventListener('focus', syncOnFocus);
    document.addEventListener('visibilitychange', syncOnFocus);

    return () => {
      disposed = true;
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      window.removeEventListener('focus', syncOnFocus);
      document.removeEventListener('visibilitychange', syncOnFocus);
      if (channel && typeof (supabase as { removeChannel?: unknown })?.removeChannel === 'function') {
        void supabase.removeChannel(channel);
      }
    };
  }, [isAuthenticated, user?.id, user?.clientId, isClientPortalUser]);

  return null;
}
