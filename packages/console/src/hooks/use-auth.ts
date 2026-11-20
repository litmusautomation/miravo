import type { RuntimeSnapshot } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useRef } from "react";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { logout as apiLogout, clearSessionClientState, getBootstrap } from "@/lib/api";
import { persistConsoleUsernameHint, readConsoleUsernameHint } from "@/lib/auth-persistence";
import { enablePersistence } from "@/lib/query-persistence";

interface AuthContext {
  readonly isAuthenticated: boolean;
  readonly isLoading: boolean;
  readonly username: string;
  readonly logout: () => Promise<void>;
}

interface AuthGuardState extends AuthContext {
  readonly isError: boolean;
  readonly error: Error | null;
  readonly isVerifyingAuthenticatedSession: boolean;
  readonly retry: () => void;
  readonly runtime: RuntimeSnapshot | null;
  readonly Provider: typeof AuthCtx.Provider;
}

const AuthCtx = createContext<AuthContext | null>(null);

export function useAuth(): AuthContext {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export function useAuthGuard(): AuthGuardState {
  const transitionNavigate = useTransitionNavigate();
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["bootstrap"] as const,
    queryFn: getBootstrap,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const prevAuthenticatedRef = useRef<boolean | null>(null);
  const isAuthVerificationPending = data?.authenticated === true && isFetching;

  useEffect(() => {
    if (!data?.authenticated) {
      prevAuthenticatedRef.current = false;
      return;
    }
    enablePersistence();
    if (!prevAuthenticatedRef.current) {
      prevAuthenticatedRef.current = true;
      persistConsoleUsernameHint(data.username);
    }
  }, [data]);

  const isAuthenticated = data?.authenticated ?? false;
  const username =
    data?.authenticated === true
      ? (data.username ?? "admin")
      : isLoading
        ? readConsoleUsernameHint()
        : "";
  const runtime = data?.authenticated ? data.runtime : null;

  const logout = useCallback(async () => {
    try {
      await apiLogout();
    } catch {
      // Server unreachable — still clear client auth state below.
    }
    clearSessionClientState();
    transitionNavigate("/login", { replace: true });
  }, [transitionNavigate]);

  return {
    isAuthenticated,
    isLoading,
    isError,
    error,
    isVerifyingAuthenticatedSession: isAuthVerificationPending,
    retry: () => {
      void refetch();
    },
    username,
    logout,
    runtime,
    Provider: AuthCtx.Provider,
  };
}
