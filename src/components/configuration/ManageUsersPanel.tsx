"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { toast } from "sonner"
import { useNavigate } from "react-router-dom"
import {
  Search, Plus, Download, FileText, MoreHorizontal,
  Pencil, Trash2, Key, UserCheck, UserX, PauseCircle,
  MailPlus, AlertTriangle, Lock, Unlock, History,
} from "lucide-react"
import { useAuth } from "@/contexts/AuthContext"
import { supabase } from "@/lib/supabase"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import AddEditUserDialog from "./AddEditUserDialog"
import {
  type NidoUser, type NidoRole,
  getUsers, getRoles, addUser, updateUser, deleteUser, unlockUser,
  exportUsersCsv, exportUsersPdf,
  NIDO_ROLES_EVENT, NIDO_USERS_EVENT,
  MAX_FAILED_LOGIN_ATTEMPTS,
  isSystemOwner, SYSTEM_OWNER_ROLE,
} from "@/lib/nidoUsersStore"
import { loadNidoRolesAndPermissionsFromSupabase } from "@/lib/nidoRolesApi"
import {
  deactivateNidoUserInSupabase,
  loadNidoUsersFromSupabase,
  loadUserLoginHistoryFromSupabase,
  setNidoUserStatusInSupabase,
  unlockNidoUserInSupabase,
  updateNidoUserInSupabase,
} from "@/lib/nidoUsersApi"

/** Returns true when a user should be treated as locked — covers both the explicit
 *  `locked` boolean and the case where failedLoginAttempts hit the threshold but
 *  the flag wasn't persisted (edge-case migration / stale read guard). */
function isUserLocked(user: NidoUser): boolean {
  return !!user.locked || (user.failedLoginAttempts ?? 0) >= MAX_FAILED_LOGIN_ATTEMPTS;
}

// ── Status badge ───────────────────────────────────────────────────────────────
function StatusBadge({ status, locked }: { status: NidoUser["status"]; locked?: boolean }) {
  if (locked) {
    return <Badge className="bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">Locked</Badge>;
  }
  const cls =
    status === "Active" ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" :
      status === "Suspended" ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400" :
        "bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-400";
  return <Badge className={cls}>{status}</Badge>;
}

// ── Reset Password dialog ──────────────────────────────────────────────────────
export function ResetPasswordDialog({
  user, open, onOpenChange,
}: { user: NidoUser | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [newPw, setNewPw] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => { if (open) { setNewPw(""); setErr(""); } }, [open]);

  const handleSave = () => {
    if (newPw.length < 6) { setErr("Password must be at least 6 characters."); return; }
    if (user) {
      updateUser(user.id, { password: newPw, forcePasswordChange: false });
      toast.success("Password reset", { description: `${user.name}'s password has been updated.` });
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Key size={18} /> Reset Password</DialogTitle>
          <DialogDescription>Set a new password for <strong>{user?.name}</strong>.</DialogDescription>
        </DialogHeader>
        <div>
          <Label className="mb-2 block text-sm font-medium">New Password</Label>
          <Input
            type="password"
            value={newPw}
            onChange={e => { setNewPw(e.target.value); setErr(""); }}
            placeholder="Minimum 6 characters"
          />
          {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSave}>Reset Password</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── View Login History dialog ──────────────────────────────────────────────────
export function LoginHistoryDialog({
  user, open, onOpenChange,
}: { user: NidoUser | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [remoteHistory, setRemoteHistory] = useState<Array<{ timestamp: string; result: string }> | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !user?.email) {
      setRemoteHistory(null);
      return;
    }
    let active = true;
    setLoading(true);
    void loadUserLoginHistoryFromSupabase(user.email)
      .then((rows) => {
        if (active) setRemoteHistory(rows);
      })
      .catch(() => {
        if (active) setRemoteHistory(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, user?.email]);

  const localHistory = [...(user?.loginHistory ?? [])].reverse();
  const baseHistory = remoteHistory && remoteHistory.length > 0 ? remoteHistory : localHistory;
  const history =
    baseHistory.length > 0
      ? baseHistory
      : user?.lastLogin
        ? [{ timestamp: user.lastLogin, result: "success" }]
        : [];
  const resultLabel: Record<string, string> = {
    success: "Signed in",
    logged_out: "Signed out",
    invalid_password: "Failed — wrong password",
    invalid_credentials: "Failed — wrong password",
    inactive: "Blocked — account disabled",
    suspended: "Blocked — account suspended",
    locked: "Blocked — account locked",
  };
  const resultCls: Record<string, string> = {
    success: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
    logged_out: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
    invalid_password: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
    invalid_credentials: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
    inactive: "bg-muted text-muted-foreground",
    suspended: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
    locked: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><History size={18} /> Login History</DialogTitle>
          <DialogDescription>Recent sign-in attempts for <strong>{user?.name}</strong>.</DialogDescription>
        </DialogHeader>
        <div className="max-h-80 overflow-y-auto space-y-2">
          {loading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Loading login history...</p>
          ) : history.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No login history recorded yet.</p>
          ) : null}
          {!loading && history.map((h, idx) => (
            <div key={idx} className="flex items-center justify-between border-b border-border pb-2 last:border-0">
              <span className="text-sm text-muted-foreground">{new Date(h.timestamp).toLocaleString()}</span>
              <Badge className={resultCls[h.result] ?? "bg-muted text-muted-foreground"}>
                {resultLabel[h.result] ?? h.result}
              </Badge>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Per-row actions dropdown ───────────────────────────────────────────────────
export function ActionsMenu({
  user,
  onEdit,
  onRefresh,
}: { user: NidoUser; onEdit: () => void; onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, right: 16 });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pendingConfirmAction, setPendingConfirmAction] = useState<"disable" | "suspend" | "invite" | null>(null);
  const [confirmingAction, setConfirmingAction] = useState(false);
  const [invitationSentOpen, setInvitationSentOpen] = useState(false);
  const [resending, setResending] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const menuHeight = 390;
      const opensAbove = rect.bottom + menuHeight + 4 > window.innerHeight;
      setMenuPosition({
        top: opensAbove
          ? Math.max(8, rect.top - menuHeight - 4)
          : rect.bottom + 4,
        right: Math.max(8, window.innerWidth - rect.right),
      });
    };
    const close = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    updatePosition();
    document.addEventListener("mousedown", close);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  const act = (fn: () => void) => { fn(); setOpen(false); };

  const handleStatus = async (status: NidoUser["status"]) => {
    try {
      if (UUID_RE.test(user.id)) {
        await setNidoUserStatusInSupabase(user.id, status);
      }
      updateUser(user.id, { status });
      onRefresh();
      toast.success(`User ${status === "Active" ? "enabled" : status === "Inactive" ? "disabled" : "suspended"}`,
        { description: `${user.name} is now ${status}.` });
    } catch (err) {
      toast.error("Status update failed", {
        description: err instanceof Error ? err.message : "Unable to update user status in Supabase.",
      });
    }
  };

  const handleConfirmWarningAction = async () => {
    if (!pendingConfirmAction || confirmingAction) return;
    setConfirmingAction(true);
    try {
      if (pendingConfirmAction === "disable") {
        await handleStatus("Inactive");
      } else if (pendingConfirmAction === "suspend") {
        await handleStatus("Suspended");
      } else if (pendingConfirmAction === "invite") {
        await handleSendInvitation();
      }
      setPendingConfirmAction(null);
    } finally {
      setConfirmingAction(false);
    }
  };

  const handleSendInvitation = async () => {
    setResending(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(user.email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        const msg =
          error.status === 429 || /rate limit|too many/i.test(error.message ?? "")
            ? "Too many invitation emails were sent recently. Please wait before trying again."
            : error.message || "Unable to resend invitation email.";
        toast.error("Resend failed", { description: msg });
        return;
      }
      updateUser(user.id, {
        invitationStatus: "sent",
        invitationSentAt: new Date().toISOString(),
      });
      onRefresh();
      setInvitationSentOpen(true);
    } catch {
      toast.error("Resend failed", { description: "Unable to resend invitation email." });
    } finally {
      setResending(false);
    }
  };

  const handleUnlock = async () => {
    try {
      if (UUID_RE.test(user.id)) {
        await unlockNidoUserInSupabase(user.id);
      }
      unlockUser(user.id);
      onRefresh();
      toast.success("Account unlocked", { description: `${user.name} can now sign in again.` });
    } catch (err) {
      toast.error("Unlock failed", {
        description: err instanceof Error ? err.message : "Unable to unlock user.",
      });
    }
  };

  const handleDelete = () => {
    setDeleteOpen(true);
  };

  const confirmDelete = async () => {
    try {
      if (UUID_RE.test(user.id)) {
        await deactivateNidoUserInSupabase(user.id);
        updateUser(user.id, { status: "Inactive" });
        toast.success("User deactivated", { description: `${user.name} has been deactivated in Supabase.` });
      } else {
        deleteUser(user.id);
        toast.success("User removed");
      }
      onRefresh();
      setDeleteOpen(false);
    } catch (err) {
      toast.error("Could not deactivate user", {
        description: err instanceof Error ? err.message : "Unable to deactivate user.",
      });
    }
  };

  const itemCls = "w-full flex items-center gap-2.5 px-3 py-2 text-sm text-left text-foreground hover:bg-muted rounded transition-colors cursor-pointer";

  return (
    <>
      <div className="relative" ref={ref}>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="icon"
          aria-label={`Actions for ${user.name}`}
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          <MoreHorizontal size={16} />
        </Button>

        {open && createPortal(
          <div
            ref={menuRef}
            className="fixed max-h-[calc(100vh-16px)] overflow-y-auto bg-card text-foreground border border-border rounded-lg shadow-2xl z-[9999] w-[240px] py-1"
            style={{ top: menuPosition.top, right: menuPosition.right }}
            role="menu"
          >
            <button className={itemCls} onClick={() => act(onEdit)}>
              <Pencil size={14} className="text-muted-foreground" /> Edit User
            </button>
            <button className={itemCls} onClick={() => { setHistoryOpen(true); setOpen(false); }}>
              <History size={14} className="text-muted-foreground" /> View Login History
            </button>
            <div className="my-1 border-t border-border" />
            {isUserLocked(user) && (
              <button className={itemCls} onClick={() => act(handleUnlock)}>
                <Unlock size={14} className="text-green-600" /> Unlock Account
              </button>
            )}
            {user.status !== "Active" && (
              <button className={itemCls} onClick={() => act(() => handleStatus("Active"))}>
                <UserCheck size={14} className="text-green-600" /> Enable Account
              </button>
            )}
            {user.status === "Active" && (
              <button className={itemCls} onClick={() => act(() => setPendingConfirmAction("disable"))}>
                <UserX size={14} className="text-muted-foreground" /> Disable Account
              </button>
            )}
            {user.status === "Active" && (
              <button className={itemCls} onClick={() => act(() => setPendingConfirmAction("suspend"))}>
                <PauseCircle size={14} className="text-amber-600" /> Suspend Account
              </button>
            )}
            <div className="my-1 border-t border-border" />
            <button
              className={itemCls}
              disabled={resending}
              onClick={() => act(() => setPendingConfirmAction("invite"))}
            >
              <MailPlus size={14} className="text-muted-foreground" />
              {resending ? "Sending Invitation..." : user.invitationStatus === "sent" ? "Resend Invitation" : "Send Invitation"}
            </button>
            <div className="my-1 border-t border-border" />
            <button data-confirmation-skip className={`${itemCls} text-red-600`} onClick={() => act(handleDelete)}>
              <Trash2 size={14} /> Delete User
            </button>
          </div>,
          document.body,
        )}
      </div>

      <LoginHistoryDialog user={user} open={historyOpen} onOpenChange={setHistoryOpen} />
      <Dialog open={Boolean(pendingConfirmAction)} onOpenChange={(isOpen) => { if (!isOpen && !confirmingAction) setPendingConfirmAction(null); }}>
        <DialogContent data-confirmation-skip className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle size={18} className="text-amber-600" />
              {pendingConfirmAction === "disable"
                ? "Disable Account"
                : pendingConfirmAction === "suspend"
                  ? "Suspend Account"
                  : user.invitationStatus === "sent"
                    ? "Resend Invitation"
                    : "Send Invitation"}
            </DialogTitle>
            <DialogDescription>
              {pendingConfirmAction === "disable" ? (
                <>
                  Are you sure you want to disable <strong>{user.name}</strong> ({user.email})? They will no longer be able to sign in until re-enabled.
                </>
              ) : pendingConfirmAction === "suspend" ? (
                <>
                  Are you sure you want to suspend <strong>{user.name}</strong> ({user.email})? Their account access will be temporarily blocked.
                </>
              ) : (
                <>
                  Are you sure you want to {user.invitationStatus === "sent" ? "resend" : "send"} an onboarding invitation email to <strong>{user.name}</strong> ({user.email})?
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={confirmingAction} onClick={() => setPendingConfirmAction(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant={pendingConfirmAction === "invite" ? "default" : "destructive"}
              disabled={confirmingAction}
              onClick={() => void handleConfirmWarningAction()}
            >
              {confirmingAction
                ? "Processing..."
                : pendingConfirmAction === "disable"
                  ? "Yes, Disable Account"
                  : pendingConfirmAction === "suspend"
                    ? "Yes, Suspend Account"
                    : user.invitationStatus === "sent"
                      ? "Yes, Resend Invitation"
                      : "Yes, Send Invitation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={invitationSentOpen} onOpenChange={setInvitationSentOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MailPlus size={18} className="text-green-600" />
              Invitation Sent
            </DialogTitle>
            <DialogDescription>
              An invitation email has been sent to <strong>{user.email}</strong>.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setInvitationSentOpen(false)}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent data-confirmation-skip className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete User</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete <strong>{user.name}</strong> ({user.email})?
              This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button variant="destructive" onClick={confirmDelete}>Delete User</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ProtectedOwnerBadge() {
  return (
    <span
      title="System Owner is protected and cannot be changed or removed"
      className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700"
    >
      <Lock size={13} /> Protected
    </span>
  );
}

// ── Main panel ─────────────────────────────────────────────────────────────────
interface ProvisionedInviteBanner {
  name: string;
  email: string;
  employeeId: string;
  profileId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function extractEdgeFunctionErrorMessage(
  error: unknown,
  data: unknown,
  fallback: string,
): Promise<string> {
  if (data && typeof data === "object" && "error" in data && typeof (data as { error: unknown }).error === "string") {
    return (data as { error: string }).error
  }
  if (error && typeof error === "object" && "context" in error) {
    const ctx = (error as { context?: Response }).context
    if (ctx && typeof ctx.json === "function") {
      try {
        const body = await ctx.clone().json()
        if (body && typeof body.error === "string") return body.error
      } catch {
        // Ignore parse failure and fall back below.
      }
    }
  }
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export default function ManageUsersPanel() {
  useAuth()
  const navigate = useNavigate()

  const [search, setSearch] = useState("")
  const [users, setUsers] = useState<NidoUser[]>([])
  const [roles, setRoles] = useState<NidoRole[]>([])
  const [userDialogOpen, setUserDialogOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<NidoUser | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [lastProvisionedInvite, setLastProvisionedInvite] = useState<ProvisionedInviteBanner | null>(null)
  const [resendingBanner, setResendingBanner] = useState(false)
  const pageSize = 10

  const refresh = () => {
    setUsers(getUsers());
    setRoles(prev => {
      const local = getRoles();
      const dbRoles = prev.filter(r => UUID_RE.test(r.id));
      if (dbRoles.length === 0) return local;
      const seenNames = new Set(dbRoles.map(r => r.name.toLowerCase()));
      return [...dbRoles, ...local.filter(r => !seenNames.has(r.name.toLowerCase()))];
    });
  }

  useEffect(() => {
    refresh()
    let mounted = true;
    const loadRemoteRoles = async () => {
      try {
        const result = await loadNidoRolesAndPermissionsFromSupabase({ autoSyncIfMissing: "if_empty" });
        if (!mounted) return;
        const assignable = result.roles.filter(
          (r) => r.name !== SYSTEM_OWNER_ROLE && UUID_RE.test(r.id),
        );
        if (assignable.length > 0) {
          setRoles(assignable);
        }
      } catch {
        // Keep local roles fallback when Supabase table lookup is unavailable.
      }
    };
    void loadRemoteRoles();
    void (async () => {
      try {
        const remoteUsers = await loadNidoUsersFromSupabase();
        if (mounted && remoteUsers.length > 0) {
          setUsers(remoteUsers);
        }
      } catch {
        // Keep local users fallback when Supabase nido_users lookup is unavailable.
      }
    })();
    const handler = () => refresh()
    const handleStorage = (event: StorageEvent) => {
      if (event.key === "nido_config_users" || event.key === "nido_config_roles") handler()
    }
    window.addEventListener(NIDO_ROLES_EVENT, handler)
    window.addEventListener(NIDO_USERS_EVENT, handler)
    window.addEventListener("storage", handleStorage)
    return () => {
      mounted = false;
      window.removeEventListener(NIDO_ROLES_EVENT, handler)
      window.removeEventListener(NIDO_USERS_EVENT, handler)
      window.removeEventListener("storage", handleStorage)
    }
  }, [])

  const parseEmpSerial = (empId?: string): number => {
    const match = String(empId || "").match(/(\d+)\s*$/);
    return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
  };

  const filteredUsers = users
    .filter(u =>
      u.name.toLowerCase().includes(search.toLowerCase()) ||
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      u.department.toLowerCase().includes(search.toLowerCase()) ||
      u.role.toLowerCase().includes(search.toLowerCase()) ||
      (u.employeeId || "").toLowerCase().includes(search.toLowerCase())
    )
    .slice()
    .sort((a, b) => {
      const aOwner = isSystemOwner(a) ? 0 : 1;
      const bOwner = isSystemOwner(b) ? 0 : 1;
      if (aOwner !== bOwner) return aOwner - bOwner;
      const serialDiff = parseEmpSerial(a.employeeId) - parseEmpSerial(b.employeeId);
      if (serialDiff !== 0) return serialDiff;
      return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    });
  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize))
  const paginatedUsers = filteredUsers.slice((currentPage - 1) * pageSize, currentPage * pageSize)

  useEffect(() => {
    setCurrentPage(1)
  }, [search])

  useEffect(() => {
    setCurrentPage(page => Math.min(page, totalPages))
  }, [totalPages])

  const handleAddUser = () => { setEditingUser(null); setUserDialogOpen(true); }
  const handleEditUser = (user: NidoUser) => {
    if (isSystemOwner(user)) {
      toast.error("System Owner is protected", { description: "The System Owner account must remain unchanged." })
      return
    }
    setEditingUser(user)
    setUserDialogOpen(true)
  }

  const handleSaveUser = async (values: Omit<NidoUser, "id">): Promise<boolean> => {
    try {
      if (editingUser) {
        if (isSystemOwner(editingUser)) {
          toast.error("System Owner is protected", { description: "The System Owner account must remain unchanged." })
          return false
        }
        const duplicate = users.some(u => u.id !== editingUser.id && u.email.toLowerCase() === values.email.toLowerCase())
        if (duplicate) { toast.error("Email already in use"); return false; }
        if (UUID_RE.test(editingUser.id)) {
          const matchedRoleId = roles.find(
            r => r.name.toLowerCase() === values.role.toLowerCase() && UUID_RE.test(r.id),
          )?.id;
          await updateNidoUserInSupabase(editingUser.id, {
            name: values.name,
            role_id: matchedRoleId,
            department: values.department || "",
            designation: values.designation || undefined,
            job_title: values.jobTitle || undefined,
            phone: values.phone || undefined,
          });
        }
        updateUser(editingUser.id, values)
        toast.success("User updated", { description: `${values.name}'s details have been saved.` })
        refresh()
        return true
      }

      const duplicate = users.some(u => u.email.toLowerCase() === values.email.toLowerCase())
      if (duplicate) {
        toast.error("Email already in use")
        return false
      }

      let resolvedRoleId = roles.find(
        r => r.name.toLowerCase() === values.role.toLowerCase() && r.status === "Active" && UUID_RE.test(r.id),
      )?.id

      if (!resolvedRoleId) {
        try {
          const synced = await loadNidoRolesAndPermissionsFromSupabase({ autoSyncIfMissing: true });
          const matched = synced.roles.find(
            r => r.name.toLowerCase() === values.role.toLowerCase() && r.name !== SYSTEM_OWNER_ROLE && UUID_RE.test(r.id),
          );
          if (matched) {
            if (matched.status !== "Active") {
              toast.error("Selected role is inactive", {
                description: "Please activate the role before assigning it to a user.",
              });
              return false;
            }
            resolvedRoleId = matched.id;
            setRoles(synced.roles.filter(r => r.name !== SYSTEM_OWNER_ROLE && UUID_RE.test(r.id)));
          }
        } catch (syncErr) {
          toast.error("Unable to synchronize roles with Supabase", {
            description: syncErr instanceof Error ? syncErr.message : "Role lookup failed.",
          });
          return false;
        }
      }

      if (!resolvedRoleId) {
        toast.error("Selected role is unavailable for provisioning", {
          description: "Please ensure the role exists and is active in Supabase.",
        })
        return false
      }

      const { data, error } = await supabase.functions.invoke("provision-internal-user", {
        body: {
          email: values.email,
          name: values.name,
          employee_id: values.employeeId,
          role_id: resolvedRoleId,
          phone: values.phone || undefined,
          department: values.department || undefined,
          designation: values.designation || undefined,
          job_title: values.jobTitle || undefined,
        },
      })

      if (error || !data?.success) {
        const msg = await extractEdgeFunctionErrorMessage(
          error,
          data,
          "Unable to provision internal user.",
        )
        toast.error("User provisioning failed", { description: msg })
        return false
      }

      const createdEmployeeId = String(data.employee_id || values.employeeId)
      addUser({
        ...values,
        employeeId: createdEmployeeId,
        password: "",
        forcePasswordChange: true,
        invitationStatus: "sent",
        invitationSentAt: new Date().toISOString(),
      })

      setLastProvisionedInvite({
        name: values.name,
        email: values.email,
        employeeId: createdEmployeeId,
        profileId: typeof data.profile_id === "string" ? data.profile_id : undefined,
      })

      toast.success("Invitation sent", {
        description: `${values.name} (${values.email}) has been invited and must set a password via onboarding.`,
      })
      refresh()
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to save this user."
      toast.error("User could not be saved", { description: message })
      return false
    }
  }

  const handleResendBannerInvitation = async () => {
    if (!lastProvisionedInvite || resendingBanner) return
    setResendingBanner(true)
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(lastProvisionedInvite.email, {
        redirectTo: `${window.location.origin}/reset-password`,
      })
      if (error) {
        const msg =
          error.status === 429 || /rate limit|too many/i.test(error.message ?? "")
            ? "Too many invitation emails were sent recently. Please wait before trying again."
            : error.message || "Unable to resend invitation email."
        toast.error("Resend failed", { description: msg })
        return
      }
      toast.success("Invitation resent", {
        description: `A fresh invitation link has been sent to ${lastProvisionedInvite.email}.`,
      })
    } catch {
      toast.error("Resend failed", { description: "Unable to resend invitation email." })
    } finally {
      setResendingBanner(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Actions bar */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-sm text-muted-foreground">Manage NIDO internal platform employees and their access.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => { if (!filteredUsers.length) { toast.info("Nothing to export"); return; } exportUsersCsv(filteredUsers); toast.success("CSV exported"); }}>
            <Download className="mr-2 h-4 w-4" /> Export CSV
          </Button>
          <Button variant="outline" onClick={() => { if (!filteredUsers.length) { toast.info("Nothing to export"); return; } exportUsersPdf(filteredUsers); toast.success("PDF exported"); }}>
            <FileText className="mr-2 h-4 w-4" /> Export PDF
          </Button>
          <Button onClick={handleAddUser}><Plus className="mr-2 h-4 w-4" /> Add User</Button>
        </div>
      </div>

      {/* Search */}
      <div className="relative w-full max-w-xs">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input placeholder="Search users…" className="pl-10" value={search} onChange={e => setSearch(e.target.value)} />
      </div>

      {lastProvisionedInvite && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-green-200 bg-green-50 p-4 text-sm text-green-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-green-100 text-green-800 border border-green-300">Invitation Sent</Badge>
              <span className="font-semibold">{lastProvisionedInvite.name}</span>
              <span className="text-xs text-green-800">({lastProvisionedInvite.email})</span>
            </div>
            <p className="text-xs text-green-800">
              Employee ID {lastProvisionedInvite.employeeId} has been provisioned with forced password setup via NIDO onboarding.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={resendingBanner}
              onClick={() => void handleResendBannerInvitation()}
            >
              <MailPlus className="mr-1.5 h-3.5 w-3.5" />
              {resendingBanner ? "Resending..." : "Resend Invitation"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setLastProvisionedInvite(null)}
            >
              Dismiss
            </Button>
          </div>
        </div>
      )}

      {/* Table */}
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b bg-muted/40">
                {["Emp ID", "Name", "Email", "Role", "Department", "Status", "Last Login", "Actions"].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paginatedUsers.map(user => (
                <tr key={user.id} className="border-b hover:bg-muted/20">
                  <td className="px-4 py-3 text-xs font-mono">
                    {user.employeeId ? (
                      <button
                        type="button"
                        onClick={() => navigate(`/configuration/nido-users/users/${encodeURIComponent(user.id)}/profile`)}
                        className="text-primary hover:underline font-semibold"
                        title={`View ${user.name}'s profile`}
                      >
                        {user.employeeId}
                      </button>
                    ) : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-sm">{user.name}</div>
                    {user.designation && <div className="text-xs text-muted-foreground">{user.designation}</div>}
                    {user.invitationStatus === "sent" && (
                      <span className="inline-flex items-center gap-1 text-xs text-blue-600 mt-0.5 mr-2">
                        <MailPlus size={10} /> Invitation Sent
                      </span>
                    )}
                    {user.forcePasswordChange && (
                      <span className="inline-flex items-center gap-1 text-xs text-amber-600 mt-0.5">
                        <AlertTriangle size={10} /> Password change required
                      </span>
                    )}
                    {isUserLocked(user) && (
                      <span className="inline-flex items-center gap-1 text-xs text-red-600 mt-0.5">
                        <Lock size={10} /> Locked
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm text-muted-foreground">{user.email}</td>
                  <td className="px-4 py-3 text-sm">{user.role}</td>
                  <td className="px-4 py-3 text-sm">{user.department}</td>
                  <td className="px-4 py-3"><StatusBadge status={user.status} locked={isUserLocked(user)} /></td>
                  <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">{user.lastLogin ?? "Never"}</td>
                  <td className="px-4 py-3">
                    {isSystemOwner(user) ? (
                      <ProtectedOwnerBadge />
                    ) : (
                      <ActionsMenu user={user} onEdit={() => handleEditUser(user)} onRefresh={refresh} />
                    )}
                  </td>
                </tr>
              ))}
              {filteredUsers.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-sm text-muted-foreground">
                    No users match your search.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="flex flex-col gap-3 border-t px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <span>
              {filteredUsers.length === 0
                ? "Showing 0 users"
                : `Showing ${(currentPage - 1) * pageSize + 1}–${Math.min(currentPage * pageSize, filteredUsers.length)} of ${filteredUsers.length} matching users (${users.length} total)`}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
              >
                Previous
              </Button>
              <span className="min-w-20 text-center">Page {currentPage} of {totalPages}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <AddEditUserDialog
        open={userDialogOpen}
        onOpenChange={setUserDialogOpen}
        user={editingUser}
        roles={roles}
        onSave={handleSaveUser}
        fullScreen={!editingUser}
      />
    </div>
  )
}
