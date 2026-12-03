-- ============================================================================
-- NIDO Stage 6O: GRN Location Association, Private Vendor Docs Bucket & Audit
-- ============================================================================

-- 1. Optional warehouse/location association on Goods Receipts
ALTER TABLE public.goods_receipts
  ADD COLUMN IF NOT EXISTS location_id uuid NULL REFERENCES public.organization_locations(id) ON DELETE SET NULL;

-- 2. Private Storage bucket for Vendor Documents (internal NIDO staff only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'vendor-documents',
  'vendor-documents',
  false,
  5242880,
  ARRAY['application/pdf', 'image/png', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS vendor_documents_storage_select ON storage.objects;
CREATE POLICY vendor_documents_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (app.is_system_owner() OR app.has_nido_permission('vendors', 'view'))
  );

DROP POLICY IF EXISTS vendor_documents_storage_insert ON storage.objects;
CREATE POLICY vendor_documents_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (app.is_system_owner() OR app.has_nido_permission('vendors', 'edit') OR app.has_nido_permission('vendors', 'create'))
  );

DROP POLICY IF EXISTS vendor_documents_storage_delete ON storage.objects;
CREATE POLICY vendor_documents_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'vendor-documents'
    AND app.is_nido_internal()
    AND (app.is_system_owner() OR app.has_nido_permission('vendors', 'edit'))
  );

-- 3. Audit triggers for GRNs, Vendor Contracts, and Client Renewals
CREATE OR REPLACE FUNCTION public.audit_stage6o_operational_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.nido_provisioning_audit (
    event_type, outcome, actor_auth_user_id, target_scope, details
  ) VALUES (
    TG_TABLE_NAME || '_change',
    'success',
    auth.uid(),
    'nido_internal',
    jsonb_build_object(
      'table', TG_TABLE_NAME,
      'operation', TG_OP,
      'record_id', COALESCE(NEW.id, OLD.id)
    )
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_goods_receipts ON public.goods_receipts;
CREATE TRIGGER trg_audit_goods_receipts
  AFTER INSERT OR UPDATE ON public.goods_receipts
  FOR EACH ROW EXECUTE FUNCTION public.audit_stage6o_operational_change();

DROP TRIGGER IF EXISTS trg_audit_vendor_contracts ON public.vendor_contracts;
CREATE TRIGGER trg_audit_vendor_contracts
  AFTER INSERT OR UPDATE OR DELETE ON public.vendor_contracts
  FOR EACH ROW EXECUTE FUNCTION public.audit_stage6o_operational_change();

DROP TRIGGER IF EXISTS trg_audit_client_renewals ON public.client_renewals;
CREATE TRIGGER trg_audit_client_renewals
  AFTER INSERT OR UPDATE OR DELETE ON public.client_renewals
  FOR EACH ROW EXECUTE FUNCTION public.audit_stage6o_operational_change();
