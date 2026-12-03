-- Stage 6B Priority 1: Revoke unnecessary anonymous and write privileges
-- on public.nido_impersonation_sessions while preserving authenticated SELECT
-- and service_role management via manage-impersonation Edge Function.

BEGIN;

REVOKE ALL ON TABLE public.nido_impersonation_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.nido_impersonation_sessions TO authenticated;
GRANT ALL ON TABLE public.nido_impersonation_sessions TO service_role;

COMMIT;
