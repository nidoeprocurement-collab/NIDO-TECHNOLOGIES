import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  orderMaybeSingle: vi.fn(),
  historySelectOrder: vi.fn(),
  historyUpsertMaybeSingle: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: mocks.getUser,
    },
    from: vi.fn((table: string) => {
      if (table === 'procurement_orders') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: mocks.orderMaybeSingle,
            })),
          })),
        };
      }
      if (table === 'order_status_history') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              order: mocks.historySelectOrder,
            })),
          })),
          upsert: vi.fn(() => ({
            select: vi.fn(() => ({
              maybeSingle: mocks.historyUpsertMaybeSingle,
            })),
          })),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }),
  },
}));

import {
  appendOrderNoteInSupabase,
  loadOrderNotesFromSupabase,
} from '@/lib/ordersApi';
import { appendOrderActivity } from '@/lib/orderActivityStore';

describe('Order Notes & Process History Supabase Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } },
    });
    mocks.orderMaybeSingle.mockResolvedValue({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        client_id: '22222222-2222-4222-8222-222222222222',
      },
      error: null,
    });
  });

  it('loads order notes and process history from Supabase order_status_history', async () => {
    mocks.historySelectOrder.mockResolvedValue({
      data: [
        {
          id: 'h1',
          order_id: '11111111-1111-4111-8111-111111111111',
          client_id: '22222222-2222-4222-8222-222222222222',
          event_id: 'client-note-1',
          event_type: 'note',
          note_text: 'Please deliver before 5 PM.',
          visibility: 'External Note',
          actor_name: 'Client Buyer',
          created_at: '2026-12-08T10:00:00.000Z',
        },
        {
          id: 'h2',
          order_id: '11111111-1111-4111-8111-111111111111',
          client_id: '22222222-2222-4222-8222-222222222222',
          event_id: 'activity-po-1',
          event_type: 'status-change',
          note_text: 'Purchase Order PO-1001 confirmed.',
          visibility: 'Internal Note',
          actor_name: 'System Owner',
          created_at: '2026-12-08T09:50:00.000Z',
        },
      ],
      error: null,
    });

    const notes = await loadOrderNotesFromSupabase('ORD-2026-0001');
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatchObject({
      id: 'client-note-1',
      author: 'Client Buyer',
      text: 'Please deliver before 5 PM.',
      visibility: 'External Note',
    });
    expect(notes[1]).toMatchObject({
      id: 'activity-po-1',
      author: 'System Owner',
      visibility: 'Internal Note',
      kind: 'status-change',
    });
  });

  it('persists manual and activity notes to Supabase and dispatches orderNotesUpdated', async () => {
    const listener = vi.fn();
    window.addEventListener('orderNotesUpdated', listener);

    mocks.historyUpsertMaybeSingle.mockResolvedValue({
      data: {
        id: 'h3',
        order_id: '11111111-1111-4111-8111-111111111111',
        client_id: '22222222-2222-4222-8222-222222222222',
        event_id: 'note_custom_1',
        event_type: 'note',
        note_text: 'Client asked for GST invoice copy.',
        visibility: 'External Note',
        actor_name: 'Client User',
        created_at: '2026-12-08T10:15:00.000Z',
      },
      error: null,
    });

    try {
      const saved = await appendOrderNoteInSupabase({
        orderIdOrNumber: 'ORD-2026-0001',
        eventId: 'note_custom_1',
        eventType: 'note',
        noteText: 'Client asked for GST invoice copy.',
        visibility: 'External Note',
        actorName: 'Client User',
      });

      expect(saved?.text).toBe('Client asked for GST invoice copy.');
      expect(listener).toHaveBeenCalled();

      appendOrderActivity('ORD-2026-0001', 'Purchase Order PO-1001 confirmed.', {
        actor: 'Ops Lead',
        eventType: 'status-change',
        id: 'act_1',
      });
      await vi.waitFor(() => {
        expect(mocks.historyUpsertMaybeSingle).toHaveBeenCalledTimes(2);
      });
    } finally {
      window.removeEventListener('orderNotesUpdated', listener);
    }
  });
});
