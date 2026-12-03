-- ============================================================================
-- NIDO Stage 6S: Support Ticket Conversations, CC Users & Priority Persistence
-- Additive migration with tenant-isolated RLS and idempotency protection.
-- ============================================================================

ALTER TABLE public.support_tickets
  ADD COLUMN IF NOT EXISTS cc_users jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.support_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  client_id uuid NULL REFERENCES public.client_organizations(id) ON DELETE CASCADE,
  sender_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_name text NOT NULL DEFAULT 'Support Team',
  sender_role text NOT NULL DEFAULT 'Support Agent',
  message_type text NOT NULL DEFAULT 'message' CHECK (message_type IN ('message', 'internal_note', 'system')),
  body text NOT NULL,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key text NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket
  ON public.support_ticket_messages (ticket_id, created_at ASC);

ALTER TABLE public.support_ticket_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS support_ticket_messages_select ON public.support_ticket_messages;
CREATE POLICY support_ticket_messages_select ON public.support_ticket_messages
  FOR SELECT TO authenticated
  USING (
    (app.is_nido_internal() AND (app.is_system_owner() OR app.has_nido_permission('support', 'view')))
    OR (
      NOT app.is_nido_internal()
      AND message_type <> 'internal_note'
      AND client_id = app.current_client_id()
    )
  );

DROP POLICY IF EXISTS support_ticket_messages_insert ON public.support_ticket_messages;
CREATE POLICY support_ticket_messages_insert ON public.support_ticket_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    (app.is_nido_internal() AND (app.is_system_owner() OR app.has_nido_permission('support', 'edit') OR app.has_nido_permission('support', 'create')))
    OR (
      NOT app.is_nido_internal()
      AND message_type = 'message'
      AND client_id = app.current_client_id()
    )
  );

REVOKE ALL ON TABLE public.support_ticket_messages FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.support_ticket_messages TO authenticated, service_role;
