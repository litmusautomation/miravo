import { isGeneratedFactoryName } from "@miravo/shared";
import { PlusIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { PillLabel, StatusPill, type StatusPillTone } from "@/components/console-panel";
import { buttonVariants } from "@/components/ui/button";
import { formatSlugOrSegmentDisplay } from "@/lib/format";
import { useEngineStore } from "@/stores/engine-store";

const ENGINE_TONE: Readonly<Record<string, StatusPillTone>> = {
  running: "live",
  paused: "idle",
  stopped: "fault",
};

function FactoryHeader() {
  const { factoryName, engineState, seed, speed, bootTemplate } = useEngineStore(
    useShallow((s) => ({
      factoryName: s.factoryName,
      engineState: s.engineState,
      seed: s.seed,
      speed: s.speedMultiplier,
      bootTemplate: s.bootTemplate,
    })),
  );

  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            {factoryName && !isGeneratedFactoryName(factoryName)
              ? formatSlugOrSegmentDisplay(factoryName)
              : "Factory"}
          </h1>
          <StatusPill tone={ENGINE_TONE[engineState] ?? "off"}>
            <PillLabel>{engineState}</PillLabel>
          </StatusPill>
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
          {factoryName ? (
            <>
              <span>
                id <span className="text-foreground">{factoryName}</span>
              </span>
              <span aria-hidden className="h-3 w-px bg-border/60" />
            </>
          ) : null}
          <span>
            seed <span className="text-foreground">{seed ?? "-"}</span>
          </span>
          <span aria-hidden className="h-3 w-px bg-border/60" />
          <span>
            <span className="text-foreground">{speed}×</span> speed
          </span>
          {bootTemplate ? (
            <>
              <span aria-hidden className="h-3 w-px bg-border/60" />
              <span>
                booted with <span className="text-foreground">{bootTemplate.name}</span>
              </span>
            </>
          ) : null}
        </p>
      </div>
      <Link to="/catalog" className={buttonVariants({ size: "sm" })}>
        <PlusIcon className="size-3.5" aria-hidden />
        Load template
      </Link>
    </header>
  );
}

export { FactoryHeader };
