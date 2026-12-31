import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { authEnabled } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import type { OperatorRole } from "@/lib/auth/roles";
import { roleCan, type OperatorCapability } from "@/lib/auth/roles";

export type MeResponse = {
  ok: true;
  authRequired: boolean;
  user: { id: string; email: string | null } | null;
  role: OperatorRole | null;
  capabilities: Record<string, boolean>;
  /** True while onboarding has not provisioned a board for this operator yet. */
  firstRun?: boolean;
};

/**
 * How long the shell waits for onboarding to provision a board before letting
 * the operator through anyway. Onboarding is a different request than this one,
 * so the answer only changes on a poll; a wait with no ceiling is a lockout.
 */
const FIRST_RUN_BUDGET_MS = 10_000;
const FIRST_RUN_POLL_MS = 1_000;

/**
 * Gate the operator shell when the server requires human sessions.
 * Uses GET /api/agent/me (authRequired) so local open mode works without
 * baking VITE_AUTH_ENABLED=false, while deploy with BETTER_AUTH_URL enforces login.
 */
export function OperatorGate({ children }: { children: ReactNode }) {
  const { user, isPending } = useCurrentUserState();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [meError, setMeError] = useState(false);
  const [firstRunExpired, setFirstRunExpired] = useState(false);

  // Re-ask on sign-in change, and while onboarding is still provisioning: the
  // welcome board is created by a different request, so the flag only clears on
  // a fresh read. Bounded, then we render the shell regardless.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const startedAt = Date.now();
    const load = async () => {
      try {
        const res = await fetch("/api/agent/me", { cache: "no-store" });
        const data = (await res.json()) as MeResponse;
        if (cancelled) return;
        setMe(data);
        setMeError(false);
        if (data.firstRun) {
          if (Date.now() - startedAt < FIRST_RUN_BUDGET_MS) {
            timer = window.setTimeout(load, FIRST_RUN_POLL_MS);
          } else {
            setFirstRunExpired(true);
          }
        }
      } catch {
        if (!cancelled) setMeError(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [user?.id]);

  // Still loading me or session
  if (!me && !meError) {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg text-sm text-fg-muted">
        Loading…
      </div>
    );
  }

  const requireAuth = me?.authRequired === true || (meError && authEnabled);

  if (!requireAuth) {
    return <>{children}</>;
  }

  if (authEnabled && isPending) {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg text-sm text-fg-muted">
        Loading session…
      </div>
    );
  }

  if (!user) {
    return <RedirectToSignIn />;
  }

  // First-run: onboarding is provisioning the welcome board. Wait, but never
  // past the budget — after it, the shell renders and the operator can work
  // (the folder they land on is the same one the flash used to show).
  if (me?.firstRun && !firstRunExpired) {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg text-sm text-fg-muted">
        Setting up your board…
      </div>
    );
  }

  return <>{children}</>;
}

/** Fetch /api/agent/me for role-aware UI chrome. */
export function useOperatorMe() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/agent/me", { cache: "no-store" });
        const data = (await res.json()) as MeResponse;
        if (!cancelled) setMe(data);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "me failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const role = me?.role ?? (!me?.authRequired ? ("admin" as OperatorRole) : null);
  const can = (cap: OperatorCapability) => {
    if (me && !me.authRequired) return true;
    return role ? roleCan(role, cap) : false;
  };

  return { me, error, role, can };
}
