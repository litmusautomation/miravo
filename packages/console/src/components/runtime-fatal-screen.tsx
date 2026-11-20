import { RefreshCw } from "lucide-react";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";
import { PageErrorPanel } from "@/components/page-error-panel";
import { requestReconnect } from "@/lib/ws-controller";
import { useEngineStore } from "@/stores/engine-store";

interface RuntimeFatalScreenProps {
  readonly fatalError: string | null;
}

function RuntimeFatalScreen({ fatalError }: RuntimeFatalScreenProps) {
  const keepTrying = () => {
    const store = useEngineStore.getState();
    store.resetReconnectAttempts();
    store.markConnection("reconnecting");
    requestReconnect();
  };

  return (
    <ConsoleFaultShell className="min-h-svh">
      <div className="flex min-h-svh items-center justify-center p-6">
        <div className="w-full max-w-md">
          <PageErrorPanel
            role="alert"
            aria-live="assertive"
            eyebrow="Runtime link lost"
            stamp="OFF"
            title="Cannot reach Miravo"
            detail={fatalError ?? "The runtime link went quiet and will not come back on its own."}
            primaryLabel="Keep trying"
            onPrimary={keepTrying}
            primaryIcon={<RefreshCw className="size-4 shrink-0" aria-hidden />}
            secondaryLabel="Hard reload"
            onSecondary={() => window.location.reload()}
          >
            <p>
              <span className="text-foreground">Most often:</span> the Miravo server was stopped,
              crashed, or this browser can no longer reach it (network, VPN, or reverse proxy).
            </p>
          </PageErrorPanel>
        </div>
      </div>
    </ConsoleFaultShell>
  );
}

export { RuntimeFatalScreen };
