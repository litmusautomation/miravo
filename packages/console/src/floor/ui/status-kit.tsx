import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import type { StatusPillTone } from "@/components/console-panel";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const DOT: Readonly<Record<StatusPillTone, string>> = {
  live: "bg-success",
  idle: "bg-warning",
  fault: "bg-destructive",
  off: "bg-muted-foreground/50",
};

function Kpi({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{label}</span>
      <span className="font-mono text-lg font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function PanelError({
  title,
  message,
  onRetry,
  isRetrying,
}: {
  readonly title: string;
  readonly message: string;
  readonly onRetry: () => void;
  readonly isRetrying: boolean;
}) {
  return (
    <div
      role="alert"
      className="m-4 flex flex-col gap-2 rounded-[var(--miravo-radius-tight)] border border-destructive/30 bg-destructive/8 px-3 py-2.5"
    >
      <p className="text-xs font-medium text-destructive">{title}</p>
      <p className="break-words text-[11px] text-muted-foreground">{message}</p>
      <Button
        size="sm"
        variant="outline"
        className="w-fit gap-1.5"
        disabled={isRetrying}
        onClick={onRetry}
      >
        <RefreshCwIcon className={cn("size-3.5", isRetrying && "animate-spin")} aria-hidden />
        Retry
      </Button>
    </div>
  );
}

const ROW =
  "flex w-full items-center gap-2.5 rounded-[var(--miravo-radius-tight)] px-2 py-2 text-left";

function StatusRow({
  tone,
  name,
  note,
  onSelect,
}: {
  readonly tone: StatusPillTone;
  readonly name: string;
  readonly note: string;
  readonly onSelect?: () => void;
}) {
  const content = (
    <>
      <span className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} />
      <span className="min-w-0 flex-1 truncate text-sm" title={name}>
        {name}
      </span>
      <span
        className="max-w-[55%] shrink-0 truncate text-right font-mono text-[11px] text-muted-foreground tabular-nums"
        title={note}
      >
        {note}
      </span>
    </>
  );
  if (!onSelect) return <li className={ROW}>{content}</li>;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          ROW,
          "group outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {content}
        <ChevronRightIcon
          className="size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5"
          aria-hidden
        />
      </button>
    </li>
  );
}

export { Kpi, PanelError, StatusRow };
