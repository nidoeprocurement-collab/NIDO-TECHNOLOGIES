-- Resolve requester_name from client_users / nido_users / auth user metadata
-- so Requested By displays the person's full name instead of their email address.
CREATE OR REPLACE FUNCTION public.resolve_procurement_order_requester_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_resolved_name text;
BEGIN
  IF NEW.requester_user_id IS NOT NULL AND (
    NEW.requester_name IS NULL
    OR btrim(NEW.requester_name) = ''
    OR NEW.requester_name LIKE '%@%'
    OR NEW.requester_name = 'User'
  ) THEN
    SELECT COALESCE(
      NULLIF(btrim(cu.name), ''),
      NULLIF(btrim(nu.name), ''),
      NULLIF(btrim(au.raw_user_meta_data->>'full_name'), ''),
      NULLIF(btrim(au.raw_user_meta_data->>'name'), '')
    )
    INTO v_resolved_name
    FROM auth.users au
    LEFT JOIN public.client_users cu ON cu.auth_user_id = au.id
    LEFT JOIN public.nido_users nu ON nu.auth_user_id = au.id
    WHERE au.id = NEW.requester_user_id
    LIMIT 1;

    IF v_resolved_name IS NOT NULL AND v_resolved_name NOT LIKE '%@%' THEN
      NEW.requester_name := v_resolved_name;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_resolve_procurement_order_requester_name ON public.procurement_orders;
CREATE TRIGGER trg_resolve_procurement_order_requester_name
  BEFORE INSERT ON public.procurement_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.resolve_procurement_order_requester_name();

-- Backfill any existing orders where requester_name stored an email address.
UPDATE public.procurement_orders po
SET requester_name = resolved.full_name
FROM (
  SELECT
    au.id AS auth_id,
    COALESCE(
      NULLIF(btrim(cu.name), ''),
      NULLIF(btrim(nu.name), ''),
      NULLIF(btrim(au.raw_user_meta_data->>'full_name'), ''),
      NULLIF(btrim(au.raw_user_meta_data->>'name'), '')
    ) AS full_name
  FROM auth.users au
  LEFT JOIN public.client_users cu ON cu.auth_user_id = au.id
  LEFT JOIN public.nido_users nu ON nu.auth_user_id = au.id
) resolved
WHERE po.requester_user_id = resolved.auth_id
  AND resolved.full_name IS NOT NULL
  AND resolved.full_name NOT LIKE '%@%'
  AND (
    po.requester_name IS NULL
    OR btrim(po.requester_name) = ''
    OR po.requester_name LIKE '%@%'
    OR po.requester_name = 'User'
  );
