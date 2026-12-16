import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { isSupabaseUuid } from '@/lib/nidoRolesApi';
import { loadDashboardSummaryFromSupabase, type DashboardSummaryMetrics } from '@/lib/dashboardApi';
import { loadOrdersPageFromSupabase, loadOrderStatusCountsFromSupabase } from '@/lib/ordersApi';
import { loadClientInvoicesPageFromSupabase, loadInvoicePaymentSummaryFromSupabase } from '@/lib/financeApi';
import { loadClientAccessDataFromSupabase } from '@/lib/clientAccessApi';
import { hydrateServiceRequestsFromSupabase } from '@/lib/serviceRequestsStore';
import { hydrateClientCatalogFromSupabase } from '@/lib/clientCatalogApi';
import { hydrateSupportTicketsFromSupabase } from '@/lib/supportTicketStore';
import { loadNotificationsFromSupabase, type DbNotificationRow } from '@/lib/notificationsApi';
import { formatCurrency } from '@/lib/formatters';
import {
  ShoppingBag,
  Clock,
  CheckCircle2,
  Wrench,
  FileText,
  Bell,
  Zap,
  ArrowRight,
  Users,
  Package,
  CircleDollarSign,
  Headphones,
} from 'lucide-react';
import { Link } from 'react-router-dom';

const COMPLETED_STATUSES = new Set(['Delivered', 'Completed', 'Activated & Completed']);
const TERMINAL_OR_COMPLETED = new Set(['Delivered', 'Completed', 'Activated & Completed', 'Cancelled']);

export default function ClientPortalDashboard() {
  const { user } = useAuth();
  const clientId = user?.clientId ?? '';
  const clientName = user?.clientName ?? 'Your Company';

  const [summary, setSummary] = useState<DashboardSummaryMetrics | null>(null);
  const [orderCounts, setOrderCounts] = useState<{ total: number; byStatus: Record<string, number> } | null>(null);
  const [recentOrders, setRecentOrders] = useState<Awaited<ReturnType<typeof loadOrdersPageFromSupabase>>['rows']>([]);
  const [recentInvoices, setRecentInvoices] = useState<Awaited<ReturnType<typeof loadClientInvoicesPageFromSupabase>>['rows']>([]);
  const [invoicesTotalCount, setInvoicesTotalCount] = useState<number>(0);
  const [outstandingInvoiceCount, setOutstandingInvoiceCount] = useState<number | null>(null);
  const [portalUsersCount, setPortalUsersCount] = useState<number>(0);
  const [activeServicesCount, setActiveServicesCount] = useState<number>(0);
  const [catalogCount, setCatalogCount] = useState<number>(0);
  const [openTicketsCount, setOpenTicketsCount] = useState<number>(0);
  const [notifications, setNotifications] = useState<DbNotificationRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (!isSupabaseUuid(clientId)) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.allSettled([
      loadDashboardSummaryFromSupabase(clientId),
      loadOrderStatusCountsFromSupabase(clientId),
      loadOrdersPageFromSupabase({ clientId, page: 1, pageSize: 10 }),
      loadClientInvoicesPageFromSupabase({ clientId, page: 1, pageSize: 10 }),
      loadInvoicePaymentSummaryFromSupabase({ clientId, documentTab: 'invoice' }),
      loadClientAccessDataFromSupabase(clientId),
      hydrateServiceRequestsFromSupabase(),
      hydrateClientCatalogFromSupabase(clientId),
      hydrateSupportTicketsFromSupabase(),
      loadNotificationsFromSupabase(5),
    ]).then((results) => {
      if (cancelled) return;
      const [
        summaryRes,
        countsRes,
        ordersRes,
        invoicesRes,
        ,
        accessRes,
        servicesRes,
        catalogRes,
        ticketsRes,
        notifRes,
      ] = results;

      if (summaryRes.status === 'fulfilled' && summaryRes.value) {
        setSummary(summaryRes.value);
      }
      if (countsRes.status === 'fulfilled' && countsRes.value) {
        setOrderCounts(countsRes.value);
      }
      if (ordersRes.status === 'fulfilled') {
        setRecentOrders(ordersRes.value.rows);
      }
      if (invoicesRes.status === 'fulfilled') {
        setRecentInvoices(invoicesRes.value.rows);
        setInvoicesTotalCount(invoicesRes.value.totalCount);
        const openCount = invoicesRes.value.rows.filter((inv) =>
          ['Pending', 'Overdue', 'Sent', 'Partially Paid'].includes(inv.status),
        ).length;
        setOutstandingInvoiceCount(openCount);
      }
      if (accessRes.status === 'fulfilled') {
        setPortalUsersCount(accessRes.value.users.length);
      }
      if (servicesRes.status === 'fulfilled') {
        const clientServices = servicesRes.value.filter(
          (sr) => sr.clientId === clientId && !['Cancelled', 'Closed', 'Completed'].includes(String(sr.status || '')),
        );
        setActiveServicesCount(clientServices.length);
      }
      if (catalogRes.status === 'fulfilled') {
        setCatalogCount(catalogRes.value.length);
      }
      if (ticketsRes.status === 'fulfilled') {
        const openTickets = ticketsRes.value.filter(
          (t) => t.clientId === clientId && !['resolved', 'closed'].includes(String(t.status || '').toLowerCase()),
        );
        setOpenTicketsCount(openTickets.length);
      }
      if (notifRes.status === 'fulfilled') {
        setNotifications(notifRes.value);
      }
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [clientId]);

  const totalOrdersCount = orderCounts ? orderCounts.total : (summary?.total_orders ?? recentOrders.length);
  const completedOrdersCount = orderCounts
    ? Object.entries(orderCounts.byStatus)
        .filter(([st]) => COMPLETED_STATUSES.has(st))
        .reduce((acc, [, n]) => acc + n, 0)
    : (summary?.completed_orders ?? recentOrders.filter((o) => COMPLETED_STATUSES.has(o.status)).length);
  const pendingOrdersCount = orderCounts
    ? Object.entries(orderCounts.byStatus)
        .filter(([st]) => !TERMINAL_OR_COMPLETED.has(st))
        .reduce((acc, [, n]) => acc + n, 0)
    : (summary?.pending_orders ?? recentOrders.filter((o) => !TERMINAL_OR_COMPLETED.has(o.status)).length);
  const totalSpentAmount = summary?.total_procurement_spend
    ?? recentOrders.filter((o) => o.status !== 'Cancelled').reduce((sum, o) => sum + (o.totalAmountNum || 0), 0);

  const stats = [
    {
      label: 'Total Orders',
      value: totalOrdersCount,
      icon: <ShoppingBag size={22} className="text-blue-600" />,
      bg: 'bg-blue-50',
      href: '/portal/orders',
    },
    {
      label: 'Pending Orders',
      value: pendingOrdersCount,
      icon: <Clock size={22} className="text-orange-600" />,
      bg: 'bg-orange-50',
      href: '/portal/orders',
    },
    {
      label: 'Completed Orders',
      value: completedOrdersCount,
      icon: <CheckCircle2 size={22} className="text-green-600" />,
      bg: 'bg-green-50',
      href: '/portal/orders',
    },
    {
      label: 'Total Spent',
      value: formatCurrency(totalSpentAmount, undefined, { decimals: 0 }),
      icon: <CircleDollarSign size={22} className="text-emerald-600" />,
      bg: 'bg-emerald-50',
      href: '/portal/reports',
    },
    {
      label: 'Active Services',
      value: activeServicesCount,
      icon: <Wrench size={22} className="text-purple-600" />,
      bg: 'bg-purple-50',
      href: '/portal/services',
    },
    {
      label: 'Products',
      value: catalogCount,
      icon: <Package size={22} className="text-sky-600" />,
      bg: 'bg-sky-50',
      href: '/portal/catalog',
    },
    {
      label: 'Outstanding Invoices',
      value: summary ? summary.outstanding_invoices_count : (outstandingInvoiceCount ?? invoicesTotalCount),
      icon: <FileText size={22} className="text-red-600" />,
      bg: 'bg-red-50',
      href: '/portal/invoices',
    },
    {
      label: 'Open Support Tickets',
      value: openTicketsCount,
      icon: <Headphones size={22} className="text-violet-600" />,
      bg: 'bg-violet-50',
      href: '/portal/support',
    },
    {
      label: 'Portal Users',
      value: portalUsersCount,
      icon: <Users size={22} className="text-indigo-600" />,
      bg: 'bg-indigo-50',
      href: '/portal/users',
    },
  ];

  const activityItems = useMemo(() => {
    const list: Array<{ id: string; title: string; subtitle: string; badge: string; date: string; href: string }> = [];
    for (const o of recentOrders.slice(0, 5)) {
      list.push({
        id: `ord-${o.id}`,
        title: `Order ${o.id}`,
        subtitle: `${o.cartItems?.length || 0} item(s) • ${o.totalAmount}`,
        badge: o.status,
        date: o.orderDate || '',
        href: `/portal/orders/${o.id}`,
      });
    }
    for (const inv of recentInvoices.slice(0, 5)) {
      list.push({
        id: `inv-${inv.id}`,
        title: `Invoice ${inv.invoiceNumber}`,
        subtitle: formatCurrency(Number(inv.grandTotal) || 0, undefined, { decimals: 2 }),
        badge: inv.status,
        date: inv.invoiceDate || '',
        href: `/portal/invoices/${inv.id}`,
      });
    }
    return list.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
  }, [recentOrders, recentInvoices]);

  const quickActions = [
    { label: 'Browse Catalog', path: '/portal/catalog', icon: <Package size={16} /> },
    { label: 'Place an Order', path: '/portal/catalog', icon: <ShoppingBag size={16} /> },
    { label: 'View Invoices', path: '/portal/invoices', icon: <FileText size={16} /> },
    { label: 'Raise a Support Ticket', path: '/portal/support', icon: <Bell size={16} /> },
  ];

  return (
    <div className="min-h-screen bg-white p-6">
      {/* Header */}
      <div className="bg-transparent border-b border-gray-200/70 mb-8">
        <div className="max-w-7xl px-2 py-4">
          <p className="text-xs text-gray-500">Portal / Dashboard</p>
          <h1 className="text-2xl font-bold">Welcome, {user?.name}</h1>
          <p className="text-sm text-gray-500 mt-0.5">{clientName} — Client Portal</p>
        </div>
      </div>

      <div className="max-w-7xl px-2">
        {/* Stats Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
          {stats.map((s) => (
            <Link
              key={s.label}
              to={s.href}
              className="bg-white border border-gray-200 rounded-xl p-4 flex flex-col gap-2 hover:border-blue-300 hover:shadow-sm transition-all"
            >
              <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${s.bg}`}>
                {s.icon}
              </div>
              <p className="text-2xl font-bold text-gray-900">{loading ? '—' : s.value}</p>
              <p className="text-xs text-gray-500 leading-tight">{s.label}</p>
            </Link>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Recent Activity */}
          <div className="lg:col-span-2 bg-white border border-gray-200 rounded-xl">
            <div className="px-6 py-3 border-b border-gray-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">Recent Activity</h2>
              <Link to="/portal/orders" className="text-xs font-medium text-blue-600 hover:underline">
                View all orders
              </Link>
            </div>
            {activityItems.length === 0 ? (
              <div className="px-6 py-10 flex flex-col items-center justify-center text-center">
                <div className="w-12 h-12 bg-gray-50 rounded-full flex items-center justify-center mb-3">
                  <Clock size={22} className="text-gray-400" />
                </div>
                <p className="text-sm font-medium text-gray-600">
                  {loading ? 'Loading activity...' : 'No activity yet'}
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  Your orders, invoices, and service updates will appear here.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {activityItems.map((item) => (
                  <Link
                    key={item.id}
                    to={item.href}
                    className="px-6 py-3.5 flex items-center justify-between hover:bg-gray-50/80 transition-colors"
                  >
                    <div>
                      <p className="text-sm font-semibold text-gray-900">{item.title}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{item.subtitle}</p>
                    </div>
                    <div className="text-right">
                      <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-100">
                        {item.badge}
                      </span>
                      <p className="text-[11px] text-gray-400 mt-1">{item.date}</p>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>

          {/* Quick Actions + Notifications */}
          <div className="flex flex-col gap-4">
            <div className="bg-white border border-gray-200 rounded-xl">
              <div className="px-6 py-3 border-b border-gray-100">
                <h2 className="text-sm font-semibold text-gray-900">Quick Actions</h2>
              </div>
              <div className="p-4 space-y-2">
                {quickActions.map((a) => (
                  <Link
                    key={a.label}
                    to={a.path}
                    className="flex items-center justify-between px-2 py-2.5 rounded-lg text-sm text-gray-700 hover:bg-blue-50 hover:text-blue-700 transition-colors group"
                  >
                    <span className="flex items-center gap-2">
                      {a.icon}
                      {a.label}
                    </span>
                    <ArrowRight size={14} className="text-gray-300 group-hover:text-blue-500" />
                  </Link>
                ))}
              </div>
            </div>

            <div className="bg-white border border-gray-200 rounded-xl">
              <div className="px-6 py-3 border-b border-gray-100">
                <h2 className="text-sm font-semibold text-gray-900">Notifications</h2>
              </div>
              {notifications.length === 0 ? (
                <div className="px-6 py-6 flex flex-col items-center text-center">
                  <Bell size={20} className="text-gray-300 mb-2" />
                  <p className="text-xs text-gray-400">No new notifications</p>
                </div>
              ) : (
                <div className="divide-y divide-gray-100">
                  {notifications.map((n) => (
                    <div key={n.id} className="px-5 py-3">
                      <p className="text-xs font-semibold text-gray-800">{n.title}</p>
                      <p className="text-[11px] text-gray-500 mt-0.5 line-clamp-2">{n.description}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Portal Info Banner */}
        <div className="mt-6 bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 flex items-start gap-3">
          <div className="w-8 h-8 shrink-0 bg-blue-600 rounded-lg flex items-center justify-center mt-0.5">
            <Zap size={16} className="text-white" />
          </div>
          <div>
            <p className="text-sm font-semibold text-blue-900">Your dedicated procurement portal</p>
            <p className="text-xs text-blue-700 mt-0.5">
              All data shown here belongs exclusively to <strong>{clientName}</strong>. Use the sidebar to navigate to your catalog, orders, services, and more.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
