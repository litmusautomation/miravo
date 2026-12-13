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
import { getErrorMessage } from "@/lib/get-error-message";
import { useModelSchemas } from "@/lib/model-schemas";
import { queryKeys } from "@/lib/query-keys";
import { ActionsBody, FaultsBody } from "@/pages/asset-detail-actions";
import { useEngineStore } from "@/stores/engine-store";
import type { FloorThing } from "../layouts/layout";
import type { AssetStatus } from "../runtime/status";
import { inspectorReadings } from "./inspector-readings";
import { Meter } from "./meter";
import { LAMP_TONE, stateLabel } from "./state-tone";
import { PanelError } from "./status-kit";
import { useMemberHistory } from "./use-member-history";

type LineSummary = NonNullable<EngineStateSnapshot["lines"]>[number];

function commandDetail(detail: AssetDetail, metered: boolean): AssetDetail {
  if (!metered) return detail;
  const methods = { ...detail.methods };
  delete methods.StartFill;
  delete methods.StopFill;
  delete methods.SetOutletValvePosition;
  return { ...detail, methods };
}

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
  back,
  onBack,
}: {
  readonly name: string;
  readonly sub: string;
  readonly pill: ReactNode;
  readonly back: string;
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
        {back}
      </Button>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="font-heading text-lg font-medium tracking-tight [overflow-wrap:anywhere]">
            {name}
          </h2>
          <span className="font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
            {sub}
          </span>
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

/**
 * The Production section's note: the buffer the station feeds, or "end of line" for the line's last
 * station. A station of a parallel pool shares its pool's buffer, listed under the pool's first
 * station, so it gets no note rather than a false end of line.
 */
function productionNote(line: LineSummary | undefined, assetId: string): string | undefined {
  const buffer = line?.buffers.find((b) => b.after === assetId);
  if (buffer) return `buffer ${buffer.level}/${buffer.capacity}`;
  return line?.stations.at(-1)?.id === assetId ? "end of line" : undefined;
}

function AssetPanel({
  thing,
  assetId,
  line,
  status,
  back,
  onBack,
}: {
  readonly thing: FloorThing;
  readonly assetId: string;
  readonly line: LineSummary | undefined;
  readonly status: (key: string) => AssetStatus;
  readonly back: string;
  readonly onBack: () => void;
}) {
  const detailQuery = useQuery({
    queryKey: queryKeys.assets.detail(assetId),
    queryFn: () => fetchJSON<AssetDetail>(`/assets/${assetId}`, AdminRoutes.assetDetail),
  });
  const detail = detailQuery.data;
  const summary = useEngineStore((s) => s.assets.find((a) => a.id === assetId));
  const models = useEngineStore((s) => s.models);
  const snapshot = useEngineStore((s) => s.assetDetails.find((a) => a.id === assetId));
  const live = useEngineStore((s) => s.memberValues.get(assetId));
  const model = summary?.model ?? detail?.assetType;
  const schemas = useModelSchemas(model ? [model] : []);
  const parameters = detail?.parameters ?? snapshot?.parameters;
  const readings = inspectorReadings(
    schemas.data?.[0],
    snapshot?.display.headline ?? [],
    parameters?.medium_gas?.value,
  );
  const metered = model === "storage-tank" && parameters?.metered?.value === 1;
  const commands = detail && commandDetail(detail, metered);
  const operations = useAssetOperations(assetId, detail, () => detailQuery.refetch());

  const activeFaults = summary?.activeFaults ?? [];
  const availableFaults = models.find((m) => m.name === model)?.faultNames ?? [];
  const station = line?.stations.find((st) => st.id === assetId);
  const [state, lamp, quality] = status(thing.key);
  const memberOf = (member: string) => live?.get(member)?.value ?? detail?.members[member]?.value;
  const good = station?.good ?? 0;
  const scrap = station?.scrap ?? 0;
  const readingOf = (member: string): number | undefined => {
    const v = memberOf(member);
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
        back={back}
        onBack={onBack}
        pill={
          <div className="flex flex-col items-end gap-1.5">
            <StatusPill tone={LAMP_TONE[lamp]}>
              <PillLabel>{stateLabel(state)}</PillLabel>
            </StatusPill>
            {quality?.length ? (
              <StatusPill tone="idle">
                <PillLabel>quality</PillLabel>
              </StatusPill>
            ) : null}
          </div>
        }
      />
      {station ? (
        <Section title="Production" note={productionNote(line, assetId)}>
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
      {detailQuery.isError && !detail ? (
        <div className="border-t border-border/50">
          <PanelError
            title="Couldn't load commands"
            message={getErrorMessage(detailQuery.error, "The asset details request failed.")}
            onRetry={() => void detailQuery.refetch()}
            isRetrying={detailQuery.isFetching}
          />
        </div>
      ) : null}
      {metered ? (
        <p className="px-4 pb-4 text-xs text-muted-foreground">
          This tank uses metered flows. Adjust the equipment that supplies or draws liquid to change
          its level.
        </p>
      ) : null}
      {commands && Object.keys(commands.methods).length > 0 ? (
        <div className="border-t border-border/50 [&>#commands]:px-4">
          <ActionsBody
            detail={commands}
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

export { AssetPanel, productionNote, Section };
