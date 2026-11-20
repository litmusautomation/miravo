import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface PageErrorPanelProps {
  /** a11y role — fetch faults use `alert`; runtime recovery uses `status` by default */
  readonly role?: "alert" | "status";
  readonly "aria-live"?: "polite" | "assertive";
  readonly "aria-atomic"?: boolean;
  readonly className?: string;
  readonly eyebrow: string;
  /** Large stencil label (e.g. ERR, EXC). */
  readonly stamp: string;
  readonly title: string;
  readonly children?: ReactNode;
  readonly detailLabel?: string;
  readonly detail: string;
  readonly primaryLabel: string;
  readonly onPrimary: () => void;
  readonly primaryIcon?: ReactNode;
  readonly primaryDisabled?: boolean;
  readonly primaryBusy?: boolean;
  readonly secondaryLabel?: string;
  readonly onSecondary?: () => void;
}

function PageErrorPanel({
  role = "status",
  "aria-live": ariaLive = "polite",
  "aria-atomic": ariaAtomic = true,
  className,
  eyebrow,
  stamp,
  title,
  children,
  detailLabel = "Technical detail",
  detail,
  primaryLabel,
  onPrimary,
  primaryIcon,
  primaryDisabled,
  primaryBusy,
  secondaryLabel,
  onSecondary,
}: PageErrorPanelProps) {
  return (
    <div
      role={role}
      aria-live={ariaLive}
      aria-atomic={ariaAtomic}
      className={cn(
        "relative overflow-hidden rounded-[var(--miravo-radius-stadium-lg)] border border-primary/20 bg-transparent",
        className,
      )}
    >
      <div className="p-5 sm:p-6">
        <div className="min-w-0 space-y-4">
          <div className="space-y-3">
            <p className="font-mono text-[0.65rem] uppercase tracking-[0.38em] text-muted-foreground">
              {eyebrow}
            </p>
            <div className="flex items-end gap-3">
              <span
                className="font-heading text-3xl font-black leading-none tracking-[-0.06em] text-transparent [-webkit-text-stroke:1px_color-mix(in_srgb,var(--primary)_50%,transparent)] sm:text-4xl"
                aria-hidden
              >
                {stamp}
              </span>
              <div className="mb-1.5 h-px min-w-8 flex-1 bg-linear-to-r from-primary/55 to-transparent" />
            </div>
            <h2 className="text-lg font-semibold tracking-[-0.03em] text-foreground sm:text-xl">
              {title}
            </h2>
            {children ? (
              <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
                {children}
              </div>
            ) : null}
          </div>

          <div className="rounded-[var(--miravo-radius-stadium-sm)] border border-border/80 bg-background/55 p-4 backdrop-blur-sm">
            <div className="mb-2 font-mono text-[0.65rem] uppercase tracking-[0.28em] text-muted-foreground">
              {detailLabel}
            </div>
            <p className="wrap-break-word font-mono text-sm leading-relaxed text-primary">
              {detail}
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button
              type="button"
              onClick={onPrimary}
              disabled={Boolean(primaryDisabled || primaryBusy)}
              aria-busy={primaryBusy}
              className={cn(
                "inline-flex w-full items-center justify-center gap-2 rounded-[var(--miravo-radius-stadium-sm)] border border-foreground/15 bg-foreground px-4 py-2.5 font-medium text-background shadow-none transition hover:bg-foreground/90 sm:w-auto",
                primaryBusy && "pointer-events-none opacity-90",
              )}
            >
              {primaryIcon}
              {primaryLabel}
            </Button>
            {secondaryLabel && onSecondary ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="sm:self-center"
                onClick={onSecondary}
              >
                {secondaryLabel}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export { PageErrorPanel };
