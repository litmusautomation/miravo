import { PlusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export const INTEGRATIONS_NO_TARGETS_SHELL =
  "rounded-(--miravo-radius-stadium-sm) border border-dashed border-border/55 bg-muted/10";

function IntegrationsNoTargetsDefaultDescription() {
  return (
    <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
      Add a target to get started.
    </p>
  );
}

function IntegrationsNoTargetsAddTargetButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button type="button" size="sm" className="h-7 shrink-0 gap-1.5 text-xs" onClick={onClick}>
      <PlusIcon className="size-3.5" aria-hidden />
      Add Target
    </Button>
  );
}

interface IntegrationsNoTargetsPlaceholderProps {
  readonly titleId: string;
  readonly frameIcon: ReactNode;
  readonly description: ReactNode;
  readonly children: ReactNode;
}

function IntegrationsNoTargetsPlaceholder({
  titleId,
  frameIcon,
  description,
  children,
}: IntegrationsNoTargetsPlaceholderProps) {
  return (
    <section aria-labelledby={titleId} className={INTEGRATIONS_NO_TARGETS_SHELL}>
      <div className="flex flex-col items-center gap-4 px-4 py-10 text-center">
        <div className="flex size-12 items-center justify-center rounded-(--miravo-radius-stadium-sm) border border-dashed border-border/50">
          {frameIcon}
        </div>
        <div className="max-w-sm">
          <h2
            id={titleId}
            className="font-heading text-sm font-semibold tracking-tight text-foreground"
          >
            No targets yet
          </h2>
          {description}
        </div>
        {children}
      </div>
    </section>
  );
}

export {
  IntegrationsNoTargetsAddTargetButton,
  IntegrationsNoTargetsDefaultDescription,
  IntegrationsNoTargetsPlaceholder,
};
