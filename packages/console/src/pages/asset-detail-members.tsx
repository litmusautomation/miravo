import type { AssetDetail } from "@miravo/shared";
import { motion } from "motion/react";
import { type RefObject, useId, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Tooltip as RechartsTooltip,
  ReferenceDot,
  ResponsiveContainer,
  YAxis,
} from "recharts";
import { CopyButton } from "@/components/copy-button";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  buildMemberUnsPath,
  formatIdentifierDisplay,
  formatNumber,
  formatSnakeCase,
  formatUnit,
  STRING_ENUM_ALARM_VALUES,
  STRING_ENUM_WARNING_VALUES,
} from "@/lib/format";
import { HmiPanel } from "@/pages/asset-detail-hmi";

const NON_TIMESERIES_UNITS: ReadonlySet<string> = new Set(["pu", "h"]);
const SETPOINT_SUFFIXES = ["_reference", "_baseline", "_setpoint", "_command"];

const CHART_COLOR = "var(--color-primary)";
const CHART_BG = "var(--color-background)";

const LIVE_WINDOW_TICKS = 60;
const VARIANCE_EPSILON = 1e-4;

type MemberEntry = [string, AssetDetail["members"][string]];

type MemberValueMap = Map<string, { value: number | string | boolean; quality: string }>;

function resolveMemberValue(
  memberValues: MemberValueMap | undefined,
  name: string,
  member: AssetDetail["members"][string],
) {
  const live = memberValues?.get(name);
  return {
    value: live?.value ?? member.value,
    quality: live?.quality ?? member.quality,
  };
}

function getProcessVariables(detail: AssetDetail): MemberEntry[] {
  return Object.entries(detail.members).filter(
    ([name, m]) =>
      m.meta.kind === "variable" &&
      m.meta.access === "read" &&
      m.meta.dataType === "Double" &&
      m.meta.euRange !== null &&
      !NON_TIMESERIES_UNITS.has(m.meta.unit ?? "") &&
      !SETPOINT_SUFFIXES.some((s) => name.endsWith(s)),
  );
}

function isLiveInWindow(
  history: ReadonlyArray<{ value: number; tick: number }>,
  currentTick: number,
): boolean {
  if (history.length < 2) return false;
  const cutoff = currentTick - LIVE_WINDOW_TICKS;
  let baseline: number | undefined;
  for (const point of history) {
    if (point.tick < cutoff) continue;
    if (baseline === undefined) {
      baseline = point.value;
      continue;
    }
    if (Math.abs(point.value - baseline) > VARIANCE_EPSILON) return true;
  }
  return false;
}

function MiniSparkline({
  data,
  chartHeight = 34,
  live = false,
}: {
  data: Array<{ value: number; tick: number }>;
  chartHeight?: number;
  live?: boolean;
}) {
  const gradientId = useId();
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const d of data) {
    if (d.value < min) min = d.value;
    if (d.value > max) max = d.value;
  }
  const lastPoint = data[data.length - 1];
  const totalH = chartHeight + 14;
  return (
    <div className="flex min-h-0 w-full flex-col overflow-hidden" style={{ height: totalH }}>
      <div style={{ height: chartHeight, width: "100%" }}>
        <ResponsiveContainer width="100%" height={chartHeight}>
          <AreaChart
            data={data}
            margin={{ top: 3, right: 4, bottom: 2, left: 0 }}
            onMouseMove={(state) => {
              const val = state?.activePayload?.[0]?.value;
              if (typeof val === "number") setHoverValue(val);
            }}
            onMouseLeave={() => setHoverValue(null)}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={CHART_COLOR} stopOpacity={0.32} />
                <stop offset="100%" stopColor={CHART_COLOR} stopOpacity={0} />
              </linearGradient>
            </defs>
            <YAxis domain={["auto", "auto"]} hide />
            {/* Hidden Tooltip required to enable Recharts active data point tracking */}
            <RechartsTooltip content={() => null} cursor={false} />
            <Area
              type="monotone"
              dataKey="value"
              stroke={CHART_COLOR}
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill={`url(#${gradientId})`}
              isAnimationActive={false}
              dot={false}
              activeDot={{ r: 3, fill: CHART_COLOR, stroke: CHART_BG, strokeWidth: 1 }}
            />
            {lastPoint ? (
              <ReferenceDot
                x={lastPoint.tick}
                y={lastPoint.value}
                r={2.25}
                fill={CHART_COLOR}
                stroke={CHART_BG}
                strokeWidth={1.25}
                isFront
                ifOverflow="extendDomain"
              />
            ) : null}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <span className="flex items-center gap-1.5 text-[10px] leading-none tabular-nums text-muted-foreground">
        {live ? (
          <span
            aria-hidden
            className="relative inline-flex size-1.5 shrink-0 items-center justify-center"
          >
            <span className="absolute inline-flex size-2 animate-ping rounded-full bg-primary/50" />
            <span className="relative inline-flex size-1.5 rounded-full bg-primary" />
          </span>
        ) : null}
        {hoverValue !== null ? (
          <span className="font-medium text-primary">{formatNumber(hoverValue)}</span>
        ) : (
          <span>
            {formatNumber(min)}–{formatNumber(max)}
          </span>
        )}
      </span>
    </div>
  );
}

interface ProcessFaceplateProps {
  readonly detail: AssetDetail;
  readonly processVariables: MemberEntry[];
  readonly memberValues: MemberValueMap | undefined;
  readonly historyRef: RefObject<Map<string, Array<{ value: number; tick: number }>>>;
  readonly tick: number;
  readonly showQuality: boolean;
}

function ProcessFaceplate({
  detail,
  processVariables,
  memberValues,
  historyRef,
  tick,
  showQuality,
}: ProcessFaceplateProps) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: memberValues is the tick trigger; historyRef.current is read inside.
  const { liveMap, orderedVariables } = useMemo(() => {
    const map = new Map<string, boolean>();
    const live: MemberEntry[] = [];
    const quiet: MemberEntry[] = [];
    for (const entry of processVariables) {
      const isLive = isLiveInWindow(historyRef.current.get(entry[0]) ?? [], tick);
      map.set(entry[0], isLive);
      (isLive ? live : quiet).push(entry);
    }
    return { liveMap: map, orderedVariables: [...live, ...quiet] };
  }, [processVariables, memberValues, tick, historyRef]);

  if (processVariables.length === 0) {
    return (
      <HmiPanel
        title="Process"
        subtitle="No continuous analog readings defined for this asset"
        className="opacity-90"
      >
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">
          This asset exposes no continuous process variables. Discrete states, flags, and commands
          are available in the Tags section below.
        </p>
      </HmiPanel>
    );
  }

  return (
    <HmiPanel title="Process" subtitle="Live tag readings — trend is ~2 min at 1 Hz">
      <ul className="divide-y divide-border/40">
        {orderedVariables.map(([name, m]) => {
          const { value, quality } = resolveMemberValue(memberValues, name, m);
          const history = historyRef.current.get(name) ?? [];
          const memberUnsPath = buildMemberUnsPath(detail.browsePath, name);
          const isLive = liveMap.get(name) ?? false;
          const showTrend = history.length >= 2;
          const unitLabel = formatUnit(m.meta.unit);
          const labelText = formatSnakeCase(name);

          return (
            <motion.li
              key={name}
              layout="position"
              transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
              className="flex flex-col gap-2.5 bg-background px-4 py-3 sm:flex-row sm:items-center sm:gap-5 sm:py-3.5"
            >
              <div className="flex min-w-0 items-center gap-1 sm:w-44 sm:shrink-0">
                <Tooltip>
                  <TooltipTrigger
                    className="min-w-0 flex-1 cursor-default truncate text-left text-[11px] font-medium uppercase tracking-[var(--miravo-tracking-eyebrow)] text-muted-foreground"
                    render={<span />}
                  >
                    {labelText}
                  </TooltipTrigger>
                  <TooltipContent side="top" align="start" className="max-w-xs">
                    {labelText}
                  </TooltipContent>
                </Tooltip>
                <CopyButton value={memberUnsPath} label="Copy Topic / UNS path" />
              </div>

              <div className="relative h-[56px] min-w-0 flex-1">
                <div
                  aria-hidden
                  className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border/30"
                />
                {showTrend ? (
                  <MiniSparkline data={history} chartHeight={42} live={isLive} />
                ) : (
                  <p className="flex h-full items-center text-[10px] uppercase tracking-widest text-muted-foreground">
                    Collecting trend…
                  </p>
                )}
              </div>

              <div className="flex items-baseline gap-2 sm:min-w-36 sm:shrink-0 sm:justify-end">
                <span className="blueprint-stat text-2xl font-semibold leading-none tabular-nums text-foreground">
                  {typeof value === "number" ? formatNumber(value) : String(value)}
                </span>
                {unitLabel && (
                  <span className="text-xs font-medium text-muted-foreground">{unitLabel}</span>
                )}
                {showQuality && quality !== "good" && (
                  <Badge
                    variant={quality === "uncertain" ? "secondary" : "destructive"}
                    className="shrink-0 text-[10px]"
                  >
                    {quality}
                  </Badge>
                )}
              </div>
            </motion.li>
          );
        })}
      </ul>
    </HmiPanel>
  );
}

function OperationalField({
  name,
  value,
  dataType,
  unit,
  access,
}: {
  name: string;
  value: number | string | boolean;
  dataType: string;
  unit: string | null;
  access: string;
}) {
  const label = formatSnakeCase(name);
  const isWritable = access === "readwrite";

  const isBinaryPu = unit === "pu" && (value === 0 || value === 1);
  if (dataType === "Boolean" || typeof value === "boolean" || isBinaryPu) {
    const isOn = value === true || value === "true" || value === 1;
    const isFaultSignal = name.includes("fault");
    return (
      <div
        className={`flex min-h-9 min-w-0 items-center justify-between gap-2 rounded-[var(--miravo-radius-tight)] border px-2 py-1 ${
          isFaultSignal && isOn ? "border-destructive/30 bg-transparent" : ""
        }`}
      >
        <span className="min-w-0 flex-1 truncate text-left text-[10px] leading-snug text-muted-foreground">
          {label}
          {isWritable && <span className="ml-1 text-[8px] text-primary">CMD</span>}
        </span>
        <span
          className={`shrink-0 font-mono text-xs font-medium tabular-nums ${
            isFaultSignal && isOn
              ? "text-destructive"
              : isOn
                ? "text-success"
                : "text-muted-foreground"
          }`}
        >
          {isOn ? "ON" : "OFF"}
        </span>
      </div>
    );
  }

  if (dataType === "String") {
    const strVal = String(value);
    const isEmpty = strVal === "none" || strVal === "";
    const isAlarm =
      STRING_ENUM_ALARM_VALUES.has(strVal) || (name.includes("fault_code") && !isEmpty);
    const isWarning = !isAlarm && STRING_ENUM_WARNING_VALUES.has(strVal);
    return (
      <div
        className={`flex min-h-0 min-w-0 flex-col justify-center gap-1 rounded-[var(--miravo-radius-tight)] border px-2 py-2 ${
          isAlarm
            ? "border-destructive/30 bg-transparent"
            : isWarning
              ? "border-warning/30 bg-warning/5"
              : ""
        }`}
      >
        <span className="wrap-break-word text-[10px] leading-tight text-muted-foreground">
          {label}
        </span>
        {isEmpty ? (
          <span
            className={`wrap-break-word font-mono text-sm font-medium leading-snug text-muted-foreground`}
          >
            —
          </span>
        ) : (
          <span
            title={strVal}
            className={`wrap-break-word font-mono text-sm font-medium leading-snug ${
              isAlarm ? "text-destructive" : isWarning ? "text-warning" : "text-foreground"
            }`}
          >
            {formatIdentifierDisplay(strVal)}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-9 min-w-0 items-center justify-between gap-2 rounded-[var(--miravo-radius-tight)] border px-2 py-1">
      <span className="min-w-0 flex-1 truncate text-left text-[10px] leading-snug text-muted-foreground">
        {label}
        {isWritable && <span className="ml-1 text-[8px] text-primary">CMD</span>}
      </span>
      <span className="shrink-0 text-right font-mono text-xs font-medium tabular-nums">
        {typeof value === "number" ? formatNumber(value) : String(value)}
        {unit && <span className="ml-1 text-[10px] text-muted-foreground">{formatUnit(unit)}</span>}
      </span>
    </div>
  );
}

function sortWritableFirst(entries: readonly MemberEntry[]): MemberEntry[] {
  return [...entries].sort((a, b) => {
    const aw = a[1].meta.access === "readwrite";
    const bw = b[1].meta.access === "readwrite";
    if (aw !== bw) return aw ? -1 : 1;
    return a[0].localeCompare(b[0]);
  });
}

interface TagsPanelProps {
  readonly stringEnumMembers: readonly MemberEntry[];
  readonly nonStringOperationalMembers: readonly MemberEntry[];
  readonly memberValues: MemberValueMap | undefined;
  readonly className?: string;
}

function TagsPanel({
  stringEnumMembers,
  nonStringOperationalMembers,
  memberValues,
  className,
}: TagsPanelProps) {
  const sortedStates = useMemo(() => sortWritableFirst(stringEnumMembers), [stringEnumMembers]);
  const sortedFlags = useMemo(
    () => sortWritableFirst(nonStringOperationalMembers),
    [nonStringOperationalMembers],
  );

  const gridClass =
    "grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,12.5rem),1fr))]";

  return (
    <HmiPanel title="Tags" subtitle="Mode, status flags, and control tags" className={className}>
      <div className="flex min-w-0 flex-col gap-5 p-4">
        {sortedStates.length > 0 && (
          <div className="flex flex-col gap-2">
            {sortedFlags.length > 0 && (
              <h3 className="blueprint-title text-muted-foreground">States</h3>
            )}
            <div className={gridClass}>
              {sortedStates.map(([name, m]) => {
                const { value } = resolveMemberValue(memberValues, name, m);
                return (
                  <OperationalField
                    key={name}
                    name={name}
                    value={value}
                    dataType={m.meta.dataType}
                    unit={m.meta.unit}
                    access={m.meta.access}
                  />
                );
              })}
            </div>
          </div>
        )}
        {sortedFlags.length > 0 && (
          <div className="flex flex-col gap-2">
            {sortedStates.length > 0 && (
              <h3 className="blueprint-title text-muted-foreground">Flags &amp; commands</h3>
            )}
            <div className={gridClass}>
              {sortedFlags.map(([name, m]) => {
                const { value } = resolveMemberValue(memberValues, name, m);
                return (
                  <OperationalField
                    key={name}
                    name={name}
                    value={value}
                    dataType={m.meta.dataType}
                    unit={m.meta.unit}
                    access={m.meta.access}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>
    </HmiPanel>
  );
}

export { getProcessVariables, ProcessFaceplate, resolveMemberValue, SETPOINT_SUFFIXES, TagsPanel };
