import { RefreshCw } from "lucide-react";
import type { ErrorInfo, ReactNode } from "react";
import { Component } from "react";
import { useLocation } from "react-router-dom";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";
import { PageErrorPanel } from "@/components/page-error-panel";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { getErrorMessage } from "@/lib/get-error-message";

function toRouteError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(getErrorMessage(error, "The route failed with a non-standard error value."));
}

interface Props {
  readonly children: ReactNode;
}

interface State {
  readonly error: Error | null;
}

interface RouteErrorFallbackProps {
  readonly error: Error;
}

function RouteErrorFallback({ error }: RouteErrorFallbackProps) {
  const transitionNavigate = useTransitionNavigate();
  const { pathname } = useLocation();
  const isLoginRoute = pathname === "/login";

  const reload = () => {
    window.location.reload();
  };

  const secondaryLabel = isLoginRoute ? undefined : "Go to Factory";
  const onSecondary = isLoginRoute
    ? undefined
    : () => {
        transitionNavigate("/");
      };

  return (
    <ConsoleFaultShell className="min-h-full px-6 py-8 md:px-8">
      <div className="mx-auto flex min-h-[calc(100svh-9rem)] w-full max-w-md items-center justify-center">
        <PageErrorPanel
          eyebrow="Render fault"
          stamp="EXC"
          title="Something went wrong"
          detail={error.message}
          primaryLabel="Try again"
          onPrimary={reload}
          primaryIcon={<RefreshCw className="size-4 shrink-0" aria-hidden />}
          secondaryLabel={secondaryLabel}
          onSecondary={onSecondary}
        >
          <p>
            This page hit an unexpected error while rendering. Try again reloads the page
            {isLoginRoute ? "." : "; you can also return to the factory overview."}
          </p>
        </PageErrorPanel>
      </div>
    </ConsoleFaultShell>
  );
}

class RouteErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: toRouteError(error) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[RouteErrorBoundary]", toRouteError(error), info.componentStack);
  }

  override render() {
    if (this.state.error) {
      return <RouteErrorFallback error={this.state.error} />;
    }
    return this.props.children;
  }
}

export { RouteErrorBoundary };
