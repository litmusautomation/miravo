import { ActivityIcon, ChevronRightIcon, Loader2Icon, XIcon } from "lucide-react";
import { motion } from "motion/react";
import { Link } from "react-router-dom";
import { DeployProgress, OperationResolutionHint } from "@/components/deploy-progress";
import { FloatingEdgeOperationPanel } from "@/components/floating-edge-operation-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import type { IntegrationStreamApi } from "@/hooks/use-integration-stream";
import { integrationOperationStreamHeading } from "@/lib/integration-operation-stream-heading";
import { cn } from "@/lib/utils";

function IntegrationOperationStreamPanel({
  stream,
  onReset,
}: {
  readonly stream: IntegrationStreamApi;
  readonly onReset: () => void;
}) {
  if (!stream.operation && stream.status !== "running") {
    return null;
  }

  const { title, subtitle } = integrationOperationStreamHeading(stream);
  const isFinished = stream.status === "complete";
  const isStreamError = stream.status === "error";
  const isRunning = stream.status === "running";
  const showActivityFooter = isFinished || isStreamError;
  const cancelling = stream.cancelRequested;

  async function handleCancel() {
    await stream.cancel().catch(() => {});
  }

  return (
    <FloatingEdgeOperationPanel
      title={title}
      subtitle={subtitle}
      canDismiss={!isRunning}
      footerAction={
        isRunning && stream.operation?.operationId ? (
          <div className="ml-auto shrink-0">
            <button
              type="button"
              onClick={handleCancel}
              disabled={cancelling}
              aria-busy={cancelling}
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "group h-8 gap-1.5 px-3 text-xs",
                cancelling
                  ? "cursor-not-allowed"
                  : "hover:bg-destructive/12 hover:text-destructive hover:border-destructive/35",
              )}
            >
              {cancelling ? (
                <>
                  <Loader2Icon
                    className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                    aria-hidden
                  />
                  <motion.span
                    animate={{ opacity: [1, 0.72, 1] }}
                    transition={{
                      duration: 1.25,
                      repeat: Number.POSITIVE_INFINITY,
                      ease: "easeInOut",
                    }}
                    className="font-medium text-foreground"
                  >
                    Cancelling…
                  </motion.span>
                </>
              ) : (
                <>
                  <XIcon
                    className="size-3.5 shrink-0 text-foreground/65 group-hover:text-destructive"
                    aria-hidden
                  />
                  <motion.span
                    animate={{ opacity: [1, 0.88, 1] }}
                    transition={{
                      duration: 2.2,
                      repeat: Number.POSITIVE_INFINITY,
                      ease: "easeInOut",
                    }}
                  >
                    Cancel
                  </motion.span>
                </>
              )}
            </button>
          </div>
        ) : showActivityFooter ? (
          <div className="flex w-full flex-col gap-1.5">
            <div className="flex min-w-0 w-full flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <Link
                to="/integrations?tab=activity"
                className={cn(
                  buttonVariants({ variant: "ghost", size: "xs" }),
                  "group inline-flex h-6 shrink-0 items-center gap-1.5 px-2 text-[11px] font-medium text-foreground/80",
                  "hover:bg-primary/12 hover:text-primary",
                )}
              >
                <ActivityIcon
                  className="size-3 shrink-0 text-foreground/70 group-hover:text-primary"
                  aria-hidden
                />
                View full activity
                <ChevronRightIcon
                  className="size-2.5 shrink-0 text-foreground/50 group-hover:text-primary"
                  aria-hidden
                />
              </Link>
              <div className="flex shrink-0 items-center">
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  className="h-6 px-2.5 text-[11px] font-medium"
                  onClick={onReset}
                >
                  Close
                </Button>
              </div>
            </div>
            {stream.operation?.status === "cancelled" || (isStreamError && stream.operation) ? (
              <OperationResolutionHint
                type={stream.operation.type}
                errorMessage={stream.operation.error}
                className="mt-2.5 w-full min-w-0"
              />
            ) : null}
          </div>
        ) : undefined
      }
      onDismiss={onReset}
    >
      {stream.operation ? (
        <DeployProgress operation={stream.operation} logs={stream.logs} />
      ) : (
        <div className="flex flex-col gap-2 py-1">
          <div className="flex items-center gap-2">
            <Loader2Icon className="size-3.5 animate-spin text-primary" aria-hidden />
            <span className="text-xs text-foreground/78">Connecting to Litmus Edge…</span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-muted/55">
            <motion.div
              className="h-full w-2/5 rounded-full bg-primary"
              animate={{ x: ["-100%", "250%"] }}
              transition={{
                duration: 1.2,
                repeat: Number.POSITIVE_INFINITY,
                ease: "easeInOut",
              }}
            />
          </div>
        </div>
      )}
    </FloatingEdgeOperationPanel>
  );
}

export { IntegrationOperationStreamPanel };
