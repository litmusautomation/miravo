import { formatNumber, formatSnakeCase, formatUnit } from "@/lib/format";
import type { InspectorReading } from "./inspector-readings";
import { HISTORY } from "./use-member-history";

const LABELS = new Map([
  ["flow_m3h", "Flow"],
  ["totalized_m3", "Total volume"],
  ["gas_pressure_mbar", "Gas pressure"],
  ["gas_temperature_degc", "Gas temperature"],
]);

const W = 100;
const H = 22;

function trendPath(series: readonly number[], min: number, max: number): string {
  if (series.length < 2) return "";
  const span = max - min || 1;
  const from = HISTORY - series.length;
  return series
    .map((v, i) => {
      const x = ((from + i) / (HISTORY - 1)) * W;
      const y = H - 3 - ((Math.min(max, Math.max(min, v)) - min) / span) * (H - 6);
      return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join("");
}

function Meter({
  reading,
  value,
  series,
}: {
  readonly reading: InspectorReading;
  readonly value: number | undefined;
  readonly series: readonly number[];
}) {
  const { member, unit, range } = reading;
  const [min, max] = range ?? [Math.min(0, ...series), Math.max(0, ...series)];
  const fill =
    !range || value === undefined || max <= min
      ? 0
      : Math.max(0, Math.min(1, (value - min) / (max - min)));
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-xs text-muted-foreground">
          {LABELS.get(member) ?? formatSnakeCase(member)}
        </span>
        <span className="shrink-0 font-mono text-sm font-semibold tabular-nums">
          {value === undefined ? "–" : formatNumber(value)}
          <span className="ml-1 text-[10px] font-medium text-muted-foreground">
            {formatUnit(unit)}
          </span>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-6 w-full overflow-visible"
        role="img"
        aria-label={`${member} trend`}
      >
        <rect x="0" y={H - 1.2} width={W} height="1.2" className="fill-border" />
        <rect x="0" y={H - 1.2} width={fill * W} height="1.2" className="fill-info/70" />
        <path
          d={trendPath(series, min, max)}
          className="fill-none stroke-info"
          strokeWidth="1"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

export { Meter };
