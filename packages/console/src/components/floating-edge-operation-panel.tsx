import { RadioIcon, XIcon } from "lucide-react";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useEffect } from "react";
import { EdgePanelShell } from "@/components/deploy-tab-shell";
import { Button } from "@/components/ui/button";

interface FloatingEdgeOperationPanelProps {
  readonly title: string;
  readonly subtitle?: string | null;
  readonly footerAction?: ReactNode;
  readonly canDismiss?: boolean | undefined;
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}

function FloatingEdgeOperationPanel({
  title,
  subtitle,
  footerAction,
  canDismiss = true,
  onDismiss,
  children,
}: FloatingEdgeOperationPanelProps) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && canDismiss) {
        onDismiss();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [canDismiss, onDismiss]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 16 }}
      transition={{ type: "spring", stiffness: 380, damping: 30 }}
      className="pointer-events-none fixed bottom-4 left-4 right-4 z-[60] sm:left-auto sm:w-full sm:max-w-md"
    >
      <EdgePanelShell className="pointer-events-auto flex flex-col overflow-hidden border-border/70 bg-background p-0 shadow-lg shadow-black/15 ring-1 ring-border/50 backdrop-blur-sm sm:p-0 bg-background shadow-black/50">
        <div className="flex shrink-0 items-start gap-2 border-b border-border/45 p-2.5 pb-2 sm:p-3 sm:pb-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <RadioIcon className="size-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0">
              <p className="font-heading text-xs font-semibold tracking-tight text-foreground">
                {title}
              </p>
              {subtitle ? (
                <p className="text-[11px] leading-snug text-foreground/80">{subtitle}</p>
              ) : null}
            </div>
          </div>
          {canDismiss ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-foreground/70 hover:bg-muted/80 hover:text-foreground"
              onClick={onDismiss}
              aria-label="Dismiss operation panel"
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          ) : null}
        </div>

        <div
          className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-2.5 sm:px-3 sm:pt-3"
          data-edge-op-scroll=""
        >
          {children}
        </div>

        {footerAction ? (
          <div className="flex w-full shrink-0 min-w-0 items-center gap-2 border-t border-border/40 bg-muted/15 p-2.5 sm:p-3">
            {footerAction}
          </div>
        ) : null}
      </EdgePanelShell>
    </motion.div>
  );
}

export { FloatingEdgeOperationPanel };
