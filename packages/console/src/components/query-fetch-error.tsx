import { RefreshCw } from "lucide-react";
import { PageErrorPanel } from "@/components/page-error-panel";
import { cn } from "@/lib/utils";

interface QueryFetchErrorProps {
  readonly message: string;
  readonly onRetry: () => void;
  readonly isRetrying?: boolean;
}

function QueryFetchError({ message, onRetry, isRetrying }: QueryFetchErrorProps) {
  return (
    <PageErrorPanel
      role="alert"
      eyebrow="Data link fault"
      stamp="ERR"
      title={"Couldn't reach Miravo"}
      detail={message}
      primaryLabel="Retry request"
      onPrimary={onRetry}
      primaryBusy={Boolean(isRetrying)}
      primaryIcon={
        <RefreshCw className={cn("size-4 shrink-0", isRetrying && "animate-spin")} aria-hidden />
      }
    >
      <p>
        <span className="text-foreground">Most often:</span> the Miravo admin server isn&apos;t
        running, or this browser can&apos;t reach it (wrong host, port, or firewall).
      </p>
      <p>
        Start or restart Miravo if needed, use the correct link to the Miravo Console, then try
        again.
      </p>
    </PageErrorPanel>
  );
}

export { QueryFetchError };
