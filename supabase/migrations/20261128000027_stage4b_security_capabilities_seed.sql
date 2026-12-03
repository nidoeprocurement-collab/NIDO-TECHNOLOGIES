-- Stage 4B: Populate dedicated `can_suspend_users` security capability for explicitly
-- authorized internal roles (`System Owner` and `System Administrator`).
-- Other administrative roles (such as Application Administrator) are intentionally NOT
-- granted `can_suspend_users` and remain denied by default.

INSERT INTO public.nido_role_security_capabilities (
  role_id,
  can_suspend_users
)
SELECT
  r.id,
  true
FROM public.nido_roles r
WHERE r.status = 'Active'
  AND (
    r.is_system_owner = true
    OR r.name = 'System Administrator'
  )
ON CONFLICT (role_id) DO UPDATE
SET
  can_suspend_users = EXCLUDED.can_suspend_users,
  updated_at = now();
