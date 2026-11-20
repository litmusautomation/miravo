import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { BLUEPRINT_PRIMARY_CARD_SHELL } from "@/lib/blueprint-card-classes";
import { cn } from "@/lib/utils";

const PANEL_FOOTER_LINK_CLASS =
  "inline-flex items-center gap-1 rounded-[var(--miravo-radius-tight)] outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

type StatusPillTone = "live" | "idle" | "fault" | "off";

const PILL_DOT_CLASS: Readonly<Record<StatusPillTone, string>> = {
  live: "bg-success shadow-[0_0_0_1px_color-mix(in_srgb,var(--success)_50%,transparent),0_0_12px_color-mix(in_srgb,var(--success)_42%,transparent)]",
  idle: "bg-warning/85 shadow-[0_0_0_1px_color-mix(in_srgb,var(--warning)_50%,transparent),0_0_12px_color-mix(in_srgb,var(--warning)_38%,transparent)]",
  fault:
    "bg-destructive shadow-[0_0_0_1px_color-mix(in_srgb,var(--destructive)_50%,transparent),0_0_12px_color-mix(in_srgb,var(--destructive)_38%,transparent)]",
  off: "bg-muted-foreground/55",
};

function StatusPill({
  tone,
  children,
  className,
}: {
  readonly tone: StatusPillTone;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-2 rounded-[var(--miravo-radius-pill)] border border-border/60 bg-background/60 px-2.5 py-1 backdrop-blur-sm",
        className,
      )}
    >
      <span className="relative flex size-1.5 items-center justify-center">
        <span className={cn("size-1.5 rounded-full", PILL_DOT_CLASS[tone])} />
        {tone === "live" && (
          <span className="absolute inset-0 animate-ping rounded-full bg-success/60" />
        )}
      </span>
      <span className="text-[11px] leading-none text-muted-foreground">{children}</span>
    </div>
  );
}

function PillLabel({ children }: { readonly children: ReactNode }) {
  return <span className="text-[10px] uppercase tracking-[0.14em]">{children}</span>;
}

interface ConsolePanelProps {
  readonly icon: LucideIcon;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly aside?: ReactNode;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
  readonly id?: string;
  readonly className?: string;
  readonly bodyClassName?: string;
}

function ConsolePanel({
  icon: Icon,
  title,
  description,
  aside,
  footer,
  children,
  id,
  className,
  bodyClassName,
}: ConsolePanelProps) {
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      aria-label={typeof title === "string" ? title : undefined}
      className={cn(
        BLUEPRINT_PRIMARY_CARD_SHELL,
        "flex min-w-0 scroll-mt-4 flex-col outline-none hover:border-border",
        className,
      )}
    >
      <header className="flex items-start justify-between gap-3 border-b border-border/60 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div
            className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] border border-border/60 bg-background/70 text-muted-foreground"
            aria-hidden
          >
            <Icon className="size-3.5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-heading text-sm font-semibold tracking-tight text-foreground">
              {title}
            </h2>
            {description ? (
              <p className="mt-0.5 text-pretty text-xs text-muted-foreground">{description}</p>
            ) : null}
          </div>
        </div>
        {aside ? <div className="flex shrink-0 items-center gap-2">{aside}</div> : null}
      </header>
      {children !== undefined ? (
        <div className={cn("flex min-w-0 flex-col px-4 py-4", bodyClassName)}>{children}</div>
      ) : null}
      {footer ? (
        <div className="mt-auto flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/60 bg-background/40 px-4 py-2.5 text-xs text-muted-foreground">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

export type { StatusPillTone };
export { ConsolePanel, PANEL_FOOTER_LINK_CLASS, PillLabel, StatusPill };
