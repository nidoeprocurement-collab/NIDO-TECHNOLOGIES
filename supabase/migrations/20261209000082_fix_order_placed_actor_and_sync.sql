-- Format the "Order ... was placed." history entry actor_name as
-- "Client Name (User Name)" instead of the user's email, and backfill existing rows.

CREATE OR REPLACE FUNCTION public._format_order_placed_actor_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_client_name text;
  v_user_name text;
  v_req_name text;
BEGIN
  IF COALESCE(NEW.event_id, '') LIKE 'activity_order_placed_%' THEN
    SELECT o.client_name, o.requester_name
    INTO v_client_name, v_req_name
    FROM public.procurement_orders o
    WHERE o.id = NEW.order_id;

    v_user_name := NULLIF(btrim(public._resolve_actor_name(NEW.actor_user_id, '')), '');
    IF v_user_name IS NULL OR v_user_name ~ '^[^@]+@[^@]+\.[^@]+$' THEN
      v_user_name := COALESCE(NULLIF(btrim(v_req_name), ''), v_user_name, NULLIF(btrim(NEW.actor_name), ''));
    END IF;

    IF NULLIF(btrim(v_client_name), '') IS NOT NULL AND NULLIF(btrim(v_user_name), '') IS NOT NULL THEN
      NEW.actor_name := btrim(v_client_name) || ' (' || btrim(v_user_name) || ')';
    ELSIF NULLIF(btrim(v_client_name), '') IS NOT NULL THEN
      NEW.actor_name := btrim(v_client_name);
    ELSIF NULLIF(btrim(v_user_name), '') IS NOT NULL THEN
      NEW.actor_name := btrim(v_user_name);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_format_order_placed_actor_name ON public.order_status_history;
CREATE TRIGGER trg_format_order_placed_actor_name
  BEFORE INSERT ON public.order_status_history
  FOR EACH ROW
  EXECUTE FUNCTION public._format_order_placed_actor_name();

-- Backfill existing "Order ... was placed." rows
UPDATE public.order_status_history osh
SET actor_name = CASE
  WHEN NULLIF(btrim(o.client_name), '') IS NOT NULL
   AND COALESCE(
         NULLIF(btrim(
           CASE
             WHEN public._resolve_actor_name(osh.actor_user_id, '') ~ '^[^@]+@[^@]+\.[^@]+$' THEN NULL
             ELSE public._resolve_actor_name(osh.actor_user_id, '')
           END
         ), ''),
         NULLIF(btrim(o.requester_name), '')
       ) IS NOT NULL
    THEN btrim(o.client_name) || ' (' || COALESCE(
      NULLIF(btrim(
        CASE
          WHEN public._resolve_actor_name(osh.actor_user_id, '') ~ '^[^@]+@[^@]+\.[^@]+$' THEN NULL
          ELSE public._resolve_actor_name(osh.actor_user_id, '')
        END
      ), ''),
      NULLIF(btrim(o.requester_name), '')
    ) || ')'
  ELSE COALESCE(NULLIF(btrim(o.client_name), ''), osh.actor_name)
END
FROM public.procurement_orders o
WHERE osh.order_id = o.id
  AND osh.event_id LIKE 'activity_order_placed_%';
