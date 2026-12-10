import { useState } from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/lib/supabase";

const mockAuthPayload = {
  authenticated: true,
  user_scope: "nido_internal",
  profile: {
    id: "u-1",
    email: "pavan@nidotech.com",
    name: "Pavan R K",
    user_type: "nido_admin",
  },
  role: {
    id: "role-1",
    name: "Platform Admin",
    is_system_owner: true,
  },
  permissions: {
    clients: { view: true, create: true, edit: true, delete: true },
  },
};

function ModalHost() {
  const { isAuthenticated, accessDenied } = useAuth();
  const [open, setOpen] = useState(false);

  if (!isAuthenticated || accessDenied) {
    return <div>UNAUTHENTICATED</div>;
  }

  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open Add User
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add User Modal</DialogTitle>
          </DialogHeader>
          <input aria-label="Full Name" defaultValue="Draft User" />
          <button type="button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

describe("Window switch persistence across AuthContext and Dialog", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (supabase as unknown as { auth: unknown; rpc: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { user: { id: "u-1" } } },
        error: null,
      }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    };
  });

  it("keeps open modal intact on window focus/visibilitychange even if background auth refresh fails transiently", async () => {
    const rpcMock = vi
      .fn()
      .mockResolvedValueOnce({ data: mockAuthPayload, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "Network error" } });

    (supabase as unknown as { rpc: unknown }).rpc = rpcMock;

    render(
      <AuthProvider>
        <ModalHost />
      </AuthProvider>,
    );

    const openBtn = await screen.findByRole("button", { name: "Open Add User" });
    fireEvent.click(openBtn);
    expect(await screen.findByText("Add User Modal")).toBeTruthy();

    // Simulate switching away and back to the browser window
    fireEvent(document, new Event("visibilitychange"));
    fireEvent(window, new Event("focus"));

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledTimes(2);
    });

    // Modal and typed state must remain open
    expect(screen.queryByText("UNAUTHENTICATED")).toBeNull();
    expect(screen.getByText("Add User Modal")).toBeTruthy();
    expect((screen.getByLabelText("Full Name") as HTMLInputElement).value).toBe("Draft User");

    // Clicking Cancel explicitly closes the modal
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByText("Add User Modal")).toBeNull();
    });
  });
});
