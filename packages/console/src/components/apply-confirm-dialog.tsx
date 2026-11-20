import { CircleHelpIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface DetailRowProps {
  readonly label: string;
  readonly help?: string | undefined;
  readonly mono?: boolean | undefined;
  readonly children: ReactNode;
}

function DetailRow({ label, help, mono = false, children }: DetailRowProps) {
  return (
    <div className="grid grid-cols-2 items-start gap-x-4 border-b border-border/35 py-2.5 first:pt-0">
      {help ? (
        <dt className="min-w-0 pt-px">
          <span className="inline-flex max-w-full items-center gap-1">
            <span className="text-[11px] font-medium leading-snug text-muted-foreground">
              {label}
            </span>
            <Tooltip>
              <TooltipTrigger
                type="button"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={`About ${label}`}
              >
                <CircleHelpIcon className="size-3" aria-hidden />
              </TooltipTrigger>
              <TooltipContent side="top" align="start" className="max-w-xs text-left">
                {help}
              </TooltipContent>
            </Tooltip>
          </span>
        </dt>
      ) : (
        <dt className="min-w-0 pt-px text-[11px] font-medium text-muted-foreground">{label}</dt>
      )}
      {mono ? (
        <dd className="min-w-0 break-all font-mono text-[11px] leading-normal text-foreground/90">
          {children}
        </dd>
      ) : (
        <dd className="min-w-0 wrap-break-word font-medium text-foreground">{children}</dd>
      )}
    </div>
  );
}

export { DetailRow };
