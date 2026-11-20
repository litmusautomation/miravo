import { ActivityIcon } from "lucide-react";
import { INTEGRATIONS_NO_TARGETS_SHELL } from "./integrations-no-targets-placeholder";

function IntegrationsOperationLogEmptyPlaceholder() {
  return (
    <section
      aria-labelledby="integrations-operation-log-empty-title"
      className={INTEGRATIONS_NO_TARGETS_SHELL}
    >
      <div className="flex flex-col items-center gap-4 px-4 py-8 text-center sm:py-10">
        <div className="flex size-12 items-center justify-center rounded-(--miravo-radius-stadium-sm) border border-dashed border-border/50">
          <ActivityIcon className="size-6 text-muted-foreground/45" aria-hidden />
        </div>
        <div className="max-w-sm">
          <h2
            id="integrations-operation-log-empty-title"
            className="font-heading text-sm font-semibold tracking-tight text-foreground"
          >
            No operations yet
          </h2>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-muted-foreground">
            Apply from the Factory page, or clean up from a target. Finished runs show up here with
            full detail.
          </p>
        </div>
      </div>
    </section>
  );
}

export { IntegrationsOperationLogEmptyPlaceholder };
