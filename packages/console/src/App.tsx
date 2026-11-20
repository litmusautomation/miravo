import type { RuntimeSnapshot } from "@miravo/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { NuqsAdapter } from "nuqs/adapters/react-router/v7";
import {
  lazy,
  Suspense,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Toaster } from "sonner";
import { AppFooter } from "@/components/app-footer";
import { AppSidebar } from "@/components/app-sidebar";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";
import { AuthScreenLoader } from "@/components/auth-screen-loader";
import { CommandBar } from "@/components/command-bar";
import { CommandPalette } from "@/components/command-palette";
import { QueryFetchError } from "@/components/query-fetch-error";
import { RouteErrorBoundary } from "@/components/route-error-boundary";
import { RuntimeAlertsOrchestrator } from "@/components/runtime-alerts-orchestrator";
import { RuntimeFatalScreen } from "@/components/runtime-fatal-screen";
import { isDegraded, StaleRuntimeBanner } from "@/components/stale-runtime-banner";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthGuard } from "@/hooks/use-auth";
import { useWebSocket } from "@/hooks/use-websocket";
import { redirectToLoginInApp } from "@/lib/api";
import { persistConsoleUsernameHint } from "@/lib/auth-persistence";
import { buildAuthenticatedShellRoutes } from "@/lib/authenticated-routes";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryClient } from "@/lib/query-client";
import { restoreQueryCache, subscribePersistence } from "@/lib/query-persistence";
import { preloadRoute } from "@/lib/route-preload";
import { clearPersistedSnapshot, restoreSnapshot, useEngineStore } from "@/stores/engine-store";

function ShellMainColumn({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="mx-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:mx-2">
      <SidebarInset className="flex min-h-0 min-w-0 flex-1 flex-col md:mt-2 md:rounded-[var(--miravo-radius-stadium-sm)] md:overflow-hidden md:border">
        {children}
      </SidebarInset>
      <AppFooter />
    </div>
  );
}

restoreQueryCache(queryClient);

const LoginPage = lazy(async () => {
  const module = await import("@/pages/login");
  return { default: module.LoginPage };
});

function AuthGuard({
  children,
}: {
  children: (runtime: RuntimeSnapshot | null, isAuthoritativeRuntime: boolean) => React.ReactNode;
}) {
  const [optimisticRuntime] = useState<RuntimeSnapshot | null>(() => restoreSnapshot());
  const {
    isAuthenticated,
    isLoading,
    isError,
    error,
    isVerifyingAuthenticatedSession,
    retry,
    username,
    logout,
    runtime,
    Provider,
  } = useAuthGuard();

  if ((isLoading || isVerifyingAuthenticatedSession) && optimisticRuntime) {
    return (
      <Provider value={{ isAuthenticated: true, isLoading: true, username, logout }}>
        {children(optimisticRuntime, false)}
      </Provider>
    );
  }

  if (isLoading || isVerifyingAuthenticatedSession) return <AuthScreenLoader />;

  if (isError) {
    return (
      <ConsoleFaultShell className="min-h-svh">
        <div className="flex min-h-svh items-center justify-center p-6">
          <div className="w-full max-w-md">
            <QueryFetchError
              message={getErrorMessage(error, "Could not connect to Miravo server.")}
              onRetry={() => void retry()}
              isRetrying={isLoading}
            />
          </div>
        </div>
      </ConsoleFaultShell>
    );
  }

  if (!isAuthenticated) {
    clearPersistedSnapshot();
    persistConsoleUsernameHint(null);
    return <Navigate to="/login" replace />;
  }

  return (
    <Provider value={{ isAuthenticated: true, isLoading: false, username, logout }}>
      {children(runtime, true)}
    </Provider>
  );
}

function LoginGuard() {
  const { isAuthenticated, isLoading, isVerifyingAuthenticatedSession } = useAuthGuard();

  if (isLoading || isVerifyingAuthenticatedSession) return <AuthScreenLoader />;
  if (isAuthenticated) return <Navigate to="/" replace />;

  return (
    <Suspense fallback={<AuthScreenLoader />}>
      <LoginPage />
    </Suspense>
  );
}

function AppContent({
  runtime,
  isAuthoritativeRuntime,
}: {
  readonly runtime: RuntimeSnapshot | null;
  readonly isAuthoritativeRuntime: boolean;
}) {
  const replaceRuntime = useEngineStore((s) => s.replaceRuntime);
  const isHydrated = useEngineStore((s) => s.lastRevision > 0 || s.connectionState === "live");
  const connectionState = useEngineStore((s) => s.connectionState);
  const fatalError = useEngineStore((s) => s.fatalError);
  const appliedAuthoritativeRuntimeRef = useRef<string | null>(null);

  useEffect(() => {
    if (connectionState !== "unauthenticated") return;
    redirectToLoginInApp();
  }, [connectionState]);

  useLayoutEffect(() => {
    if (!runtime || connectionState !== "booting") return;

    if (!isAuthoritativeRuntime) {
      if (!isHydrated) {
        replaceRuntime(runtime, { preserveConnectionState: true });
      }
      return;
    }

    const runtimeKey = `${runtime.state.factoryName}:${runtime.state.config.seed ?? "null"}:${runtime.revision}`;
    if (appliedAuthoritativeRuntimeRef.current === runtimeKey) return;

    replaceRuntime(runtime, {
      preserveConnectionState: true,
      allowSameRevision: true,
      allowRevisionRewind: true,
    });
    appliedAuthoritativeRuntimeRef.current = runtimeKey;
  }, [isAuthoritativeRuntime, isHydrated, runtime, replaceRuntime, connectionState]);

  const location = useLocation();
  const deferredLocation = useDeferredValue(location);
  useWebSocket(isHydrated);

  useEffect(() => {
    if (!isHydrated) return;
    const warm = () => {
      preloadRoute("/events");
      preloadRoute("/tags");
      preloadRoute("/integrations");
      preloadRoute("/catalog");
      preloadRoute("/models");
      preloadRoute("/control");
    };

    if ("requestIdleCallback" in window) {
      const id = window.requestIdleCallback(warm, { timeout: 2_000 });
      return () => window.cancelIdleCallback(id);
    }

    const id = globalThis.setTimeout(warm, 300);
    return () => window.clearTimeout(id);
  }, [isHydrated]);

  if (!isHydrated) return <AuthScreenLoader />;

  if (connectionState === "fatal") {
    return <RuntimeFatalScreen fatalError={fatalError} />;
  }

  const stale = isDegraded(connectionState);

  return (
    <SidebarProvider className="miravo-shell-layout flex-col">
      <RuntimeAlertsOrchestrator />
      <CommandBar />
      <div className="flex min-h-0 w-full flex-1 overflow-hidden">
        <AppSidebar />
        <ShellMainColumn>
          <StaleRuntimeBanner />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="h-0 shrink-0 md:h-2" aria-hidden />
            <div className="flex min-h-0 min-w-0 flex-1 flex-row">
              <div
                data-stale={stale ? "true" : undefined}
                className="@container/main min-h-0 min-w-0 flex-1 overflow-auto transition-opacity duration-300 data-[stale=true]:opacity-75"
              >
                <Suspense fallback={null}>
                  <Routes location={deferredLocation}>{buildAuthenticatedShellRoutes()}</Routes>
                </Suspense>
              </div>
              <div className="w-1 shrink-0 md:w-2" aria-hidden />
            </div>
            <div className="h-0 shrink-0 md:h-2" aria-hidden />
          </div>
        </ShellMainColumn>
      </div>
      <CommandPalette />
    </SidebarProvider>
  );
}

function App() {
  useEffect(() => subscribePersistence(queryClient), []);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <NuqsAdapter>
          <MotionConfig reducedMotion="user">
            <TooltipProvider>
              <Routes>
                <Route
                  path="/login"
                  element={
                    <RouteErrorBoundary>
                      <LoginGuard />
                    </RouteErrorBoundary>
                  }
                />
                <Route
                  path="/*"
                  element={
                    <RouteErrorBoundary>
                      <AuthGuard>
                        {(runtime, isAuthoritativeRuntime) => (
                          <AppContent
                            runtime={runtime}
                            isAuthoritativeRuntime={isAuthoritativeRuntime}
                          />
                        )}
                      </AuthGuard>
                    </RouteErrorBoundary>
                  }
                />
              </Routes>
              <Toaster theme="dark" richColors position="bottom-right" />
            </TooltipProvider>
          </MotionConfig>
        </NuqsAdapter>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
