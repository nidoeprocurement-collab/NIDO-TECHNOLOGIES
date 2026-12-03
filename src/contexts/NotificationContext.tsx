import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import {
  createUserNotificationInSupabase,
  loadNotificationsFromSupabase,
  markAllNotificationsReadInSupabase,
  markNotificationReadInSupabase,
  type DbNotificationRow,
} from '@/lib/notificationsApi';
import { hasAuthenticatedSupabaseSession } from '@/lib/financeApi';

interface NotificationContextValue {
  notifications: DbNotificationRow[];
  unreadCount: number;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  markAsRead: (notificationId: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  createNotification: typeof createUserNotificationInSupabase;
}

const NotificationContext = createContext<NotificationContextValue>({
  notifications: [],
  unreadCount: 0,
  loading: false,
  error: null,
  refresh: async () => {},
  markAsRead: async () => {},
  markAllAsRead: async () => {},
  createNotification: createUserNotificationInSupabase,
});

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [notifications, setNotifications] = useState<DbNotificationRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!user?.id || !(await hasAuthenticatedSupabaseSession())) {
      setNotifications([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const rows = await loadNotificationsFromSupabase(50);
      setNotifications(rows.filter((n) => n.recipient_user_id === user.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!user?.id || typeof (supabase as { channel?: unknown })?.channel !== 'function') return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    void hasAuthenticatedSupabaseSession().then((authed) => {
      if (!authed) return;
      channel = supabase
        .channel(`notifications:${user.id}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notifications',
            filter: `recipient_user_id=eq.${user.id}`,
          },
          () => {
            void refresh();
          },
        )
        .subscribe();
    });
    return () => {
      if (channel && typeof (supabase as { removeChannel?: unknown })?.removeChannel === 'function') {
        void supabase.removeChannel(channel);
      }
    };
  }, [user?.id, refresh]);

  const markAsRead = useCallback(async (notificationId: string) => {
    await markNotificationReadInSupabase(notificationId);
    setNotifications((prev) =>
      prev.map((n) =>
        n.id === notificationId ? { ...n, is_read: true, read_at: new Date().toISOString() } : n,
      ),
    );
  }, []);

  const markAllAsRead = useCallback(async () => {
    await markAllNotificationsReadInSupabase();
    const now = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => (n.is_read ? n : { ...n, is_read: true, read_at: now })));
  }, []);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications],
  );

  const value = useMemo<NotificationContextValue>(
    () => ({
      notifications,
      unreadCount,
      loading,
      error,
      refresh,
      markAsRead,
      markAllAsRead,
      createNotification: createUserNotificationInSupabase,
    }),
    [notifications, unreadCount, loading, error, refresh, markAsRead, markAllAsRead],
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationContextValue {
  return useContext(NotificationContext);
}
