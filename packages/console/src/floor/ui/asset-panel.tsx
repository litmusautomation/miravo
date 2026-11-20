import type { AssetDetail, EngineStateSnapshot } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon, ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { PillLabel, StatusPill } from "@/components/console-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { useAssetOperations } from "@/hooks/use-asset-operations";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { formatLargeIntegerCount } from "@/lib/format";
import { headlineReadings } from "@/lib/headline-readings";
import { useModelSchemas } from "@/lib/model-schemas";
import { queryKeys } from "@/lib/query-keys";
import { ActionsBody, FaultsBody } from "@/pages/asset-detail-actions";
import { useEngineStore } from "@/stores/engine-store";
import type { FloorThing } from "../layouts/layout";
import type { StatusBasis } from "../runtime/status";
import { Meter } from "./meter";
import { stateLabel, stateTone } from "./state-tone";
import { useMemberHistory } from "./use-member-history";

type LineSummary = NonNullable<EngineStateSnapshot["lines"]>[number];

const METERS = 6;

function Section({
  title,
  note,
  children,
}: {
  readonly title: string;
  readonly note?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 border-t border-border/50 px-4 py-4">
      <header className="flex items-baseline justify-between gap-3">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          {title}
        </h3>
        {note ? <span className="font-mono text-[10px] text-muted-foreground">{note}</span> : null}
      </header>
      {children}
    </section>
  );
}

function PanelHeader({
  name,
  sub,
  pill,
  onBack,
}: {
  readonly name: string;
  readonly sub: string;
  readonly pill: ReactNode;
  readonly onBack: () => void;
}) {
  return (
    <header className="flex flex-col gap-2 px-4 pt-3 pb-4">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2 h-7 w-fit gap-1 px-2 text-xs text-muted-foreground"
        onClick={onBack}
      >
        <ChevronLeftIcon className="size-3.5" aria-hidden />
        Line
      </Button>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="truncate font-heading text-lg font-medium tracking-tight">{name}</h2>
          <span className="truncate font-mono text-[11px] text-muted-foreground">{sub}</span>
        </div>
        {pill}
      </div>
    </header>
  );
}

function Stat({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="font-mono text-lg font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function AssetPanel({
  thing,
  assetId,
  line,
  basis,
  onBack,
}: {
  readonly thing: FloorThing;
  readonly assetId: string;
  readonly line: LineSummary | undefined;
  readonly basis: StatusBasis;
  readonly onBack: () => void;
}) {
  const detailQuery = useQuery({
    queryKey: queryKeys.assets.detail(assetId),
    queryFn: () => fetchJSON<AssetDetail>(`/assets/${assetId}`, AdminRoutes.assetDetail),
  });
  const detail = detailQuery.data;
  const summary = useEngineStore((s) => s.assets.find((a) => a.id === assetId));
  const models = useEngineStore((s) => s.models);
  const live = useEngineStore((s) => s.memberValues.get(assetId));
  const model = summary?.model ?? detail?.assetType;
  const schemas = useModelSchemas(model ? [model] : []);
  const readings = headlineReadings(schemas.data?.[0], METERS);
  const operations = useAssetOperations(assetId, detail, () => detailQuery.refetch());

  const activeFaults = summary?.activeFaults ?? [];
  const availableFaults = models.find((m) => m.name === model)?.faultNames ?? [];
  const station = line?.stations.find((st) => st.id === assetId);
  const buffer = line?.buffers.find((b) => b.after === assetId);
  const availability = live?.get("availability_state")?.value;
  const state =
    station?.state ??
    (basis === "availability" && typeof availability === "string"
      ? availability
      : live?.get("run_command")?.value === false
        ? "stopped"
        : "running");
  const good = station?.good ?? 0;
  const scrap = station?.scrap ?? 0;
  const readingOf = (member: string): number | undefined => {
    const v = live?.get(member)?.value ?? detail?.members[member]?.value;
    return typeof v === "number" ? v : undefined;
  };
  const history = useMemberHistory(
    assetId,
    readings.map((r) => r.member),
    readingOf,
  );

  return (
    <>
      <PanelHeader
        name={thing.name}
        sub={`${assetId} · ${model ?? "…"}`}
        onBack={onBack}
        pill={
          <StatusPill tone={stateTone(state, activeFaults.length > 0)}>
            <PillLabel>{activeFaults.length > 0 ? "fault" : stateLabel(state)}</PillLabel>
          </StatusPill>
        }
      />
      {station ? (
        <Section
          title="Production"
          note={buffer ? `buffer ${buffer.level}/${buffer.capacity}` : "end of line"}
        >
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Good" value={formatLargeIntegerCount(good)} />
            <Stat label="Scrap" value={formatLargeIntegerCount(scrap)} />
            <Stat
              label="Yield"
              value={good + scrap > 0 ? `${((good / (good + scrap)) * 100).toFixed(1)}%` : "–"}
            />
          </div>
        </Section>
      ) : null}
      {readings.length > 0 ? (
        <Section title="Live" note="last 90 ticks">
          <div className="flex flex-col gap-3">
            {readings.map((r) => (
              <Meter
                key={r.member}
                reading={r}
                value={readingOf(r.member)}
                series={history.get(r.member) ?? []}
              />
            ))}
          </div>
        </Section>
      ) : null}
      {detail && Object.keys(detail.methods).length > 0 ? (
        <div className="border-t border-border/50 [&>#commands]:px-4">
          <ActionsBody
            detail={detail}
            methodArgs={operations.methodArgs}
            setMethodArgs={operations.setMethodArgs}
            onInvoke={operations.invoke}
            isPending={operations.isPending}
            pendingMethod={operations.pendingMethod}
          />
        </div>
      ) : null}
      <div className="border-t border-border/50">
        <FaultsBody
          activeFaults={activeFaults}
          availableFaults={availableFaults}
          onTriggerFault={operations.triggerFault}
          onClearFault={operations.clearFault}
        />
      </div>
      <div className="border-t border-border/50 px-4 py-3">
        <Link
          to={`/asset/${encodeURIComponent(assetId)}`}
          className={buttonVariants({ size: "sm", variant: "ghost", className: "-ml-2 gap-1" })}
        >
          Open asset page
          <ArrowUpRightIcon className="size-3.5" aria-hidden />
        </Link>
      </div>
    </>
  );
}

export { AssetPanel, Section };
