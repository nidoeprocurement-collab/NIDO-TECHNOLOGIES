-- ============================================================================
-- NIDO Stage 6D: RBAC-Gated User Document Number Allocation RPC (F-07)
-- ============================================================================
-- public.allocate_document_number(text, text) is intentionally restricted to
-- service_role for system sequences (CL, VND, ORD, PO, TXN, etc.).
-- This additive wrapper allows authenticated internal NIDO users to allocate
-- sequential numbers ONLY for allowlisted user-created document types:
-- INV, PRO_INV, QT, SO, PMT, EXP, BILL, CN, DN.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.allocate_user_document_number(
  p_seq_key text,
  p_custom_prefix text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_seq text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to allocate document numbers'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT app.is_nido_internal() THEN
    RAISE EXCEPTION 'Only internal NIDO users can allocate document numbers'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_seq := upper(btrim(COALESCE(p_seq_key, '')));
  IF v_seq NOT IN ('INV', 'PRO_INV', 'QT', 'SO', 'PMT', 'EXP', 'BILL', 'CN', 'DN') THEN
    RAISE EXCEPTION 'Document sequence "%" is not permitted for client allocation', p_seq_key
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN public.allocate_document_number(v_seq, p_custom_prefix);
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_user_document_number(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_user_document_number(text, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.allocate_user_document_number(text, text) IS
  'Stage 6D: RBAC-gated wrapper over allocate_document_number for allowlisted internal user document sequences.';
