-- Sync Reference No and Serial No from purchase_order_items to procurement_order_items
-- so both internal Order Details and Client Portal Order Details display them below the product name.

ALTER TABLE public.procurement_order_items
  ADD COLUMN IF NOT EXISTS reference_number text;

-- Backfill existing procurement_order_items from non-cancelled purchase_order_items
WITH po_item_meta AS (
  SELECT
    COALESCE(poi.order_item_id::text, '') AS order_item_id_key,
    COALESCE(poi.sub_order_id, '') AS sub_order_id_key,
    NULLIF(btrim(poi.reference_number), '') AS ref_no,
    ARRAY(
      SELECT DISTINCT btrim(elem)
      FROM unnest(
        COALESCE(poi.serial_numbers, '{}'::text[])
        || CASE
             WHEN NULLIF(btrim(poi.serial_number), '') IS NOT NULL THEN ARRAY[btrim(poi.serial_number)]
             ELSE '{}'::text[]
           END
      ) AS elem
      WHERE elem IS NOT NULL AND btrim(elem) <> ''
    ) AS serials
  FROM public.purchase_order_items poi
  WHERE lower(COALESCE(poi.item_status, '')) <> 'cancelled'
    AND (
      NULLIF(btrim(poi.reference_number), '') IS NOT NULL
      OR NULLIF(btrim(poi.serial_number), '') IS NOT NULL
      OR COALESCE(array_length(poi.serial_numbers, 1), 0) > 0
    )
)
UPDATE public.procurement_order_items proc
SET
  reference_number = COALESCE(meta.ref_no, proc.reference_number),
  serial_numbers = CASE
    WHEN COALESCE(array_length(meta.serials, 1), 0) > 0 THEN
      ARRAY(
        SELECT DISTINCT btrim(elem)
        FROM unnest(COALESCE(proc.serial_numbers, '{}'::text[]) || meta.serials) AS elem
        WHERE elem IS NOT NULL AND btrim(elem) <> ''
      )
    ELSE proc.serial_numbers
  END
FROM po_item_meta meta
WHERE (
  (meta.order_item_id_key <> '' AND proc.id::text = meta.order_item_id_key)
  OR (meta.sub_order_id_key <> '' AND proc.sub_order_id = meta.sub_order_id_key)
);

CREATE OR REPLACE FUNCTION public.sync_po_item_ref_serial_to_order_item()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ref text;
  v_serials text[];
BEGIN
  IF lower(COALESCE(NEW.item_status, '')) = 'cancelled' THEN
    RETURN NEW;
  END IF;

  v_ref := NULLIF(btrim(NEW.reference_number), '');
  v_serials := ARRAY(
    SELECT DISTINCT btrim(elem)
    FROM unnest(
      COALESCE(NEW.serial_numbers, '{}'::text[])
      || CASE
           WHEN NULLIF(btrim(NEW.serial_number), '') IS NOT NULL THEN ARRAY[btrim(NEW.serial_number)]
           ELSE '{}'::text[]
         END
    ) AS elem
    WHERE elem IS NOT NULL AND btrim(elem) <> ''
  );

  IF v_ref IS NULL AND COALESCE(array_length(v_serials, 1), 0) = 0 THEN
    RETURN NEW;
  END IF;

  UPDATE public.procurement_order_items proc
  SET
    reference_number = COALESCE(v_ref, proc.reference_number),
    serial_numbers = CASE
      WHEN COALESCE(array_length(v_serials, 1), 0) > 0 THEN
        ARRAY(
          SELECT DISTINCT btrim(elem)
          FROM unnest(COALESCE(proc.serial_numbers, '{}'::text[]) || v_serials) AS elem
          WHERE elem IS NOT NULL AND btrim(elem) <> ''
        )
      ELSE proc.serial_numbers
    END
  WHERE (NEW.order_item_id IS NOT NULL AND proc.id = NEW.order_item_id)
     OR (NEW.sub_order_id IS NOT NULL AND btrim(NEW.sub_order_id) <> '' AND proc.sub_order_id = NEW.sub_order_id);

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_po_item_ref_serial ON public.purchase_order_items;
CREATE TRIGGER trg_sync_po_item_ref_serial
  AFTER INSERT OR UPDATE OF reference_number, serial_number, serial_numbers
  ON public.purchase_order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_po_item_ref_serial_to_order_item();
