import type { AssetDetail } from "@miravo/shared";
import { formatNumber, formatSnakeCase, formatUnit } from "@/lib/format";
import { HmiPanel } from "@/pages/asset-detail-hmi";
import { resolveMemberValue } from "@/pages/asset-detail-members";

type MemberEntry = [string, AssetDetail["members"][string]];
type MemberValueMap = Map<string, { value: number | string | boolean; quality: string }>;

interface AssetCountersHmiPanelProps {
  readonly className?: string;
  readonly counters: readonly MemberEntry[];
  readonly memberValues: MemberValueMap | undefined;
}

function AssetCountersHmiPanel({ className, counters, memberValues }: AssetCountersHmiPanelProps) {
  return (
    <HmiPanel title="Counters" subtitle="Totals, hours, and accumulators" className={className}>
      <div className="flex flex-col gap-2 p-4">
        {counters.map(([name, m]) => {
          const { value } = resolveMemberValue(memberValues, name, m);
          return (
            <div
              key={name}
              className="flex items-center justify-between rounded-[var(--miravo-radius-tight)] border border-border/60 bg-transparent px-3 py-2"
            >
              <span className="text-[10px] text-muted-foreground">{formatSnakeCase(name)}</span>
              <span className="blueprint-stat text-sm font-medium">
                {typeof value === "number" ? formatNumber(value) : String(value)}
                {m.meta.unit && (
                  <span className="ml-1 text-[10px] text-muted-foreground">
                    {formatUnit(m.meta.unit)}
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </HmiPanel>
  );
}

interface AssetNameplateHmiPanelProps {
  readonly className?: string;
  readonly detail: AssetDetail;
  readonly referenceMembers: readonly MemberEntry[];
  readonly memberValues: MemberValueMap | undefined;
}

function AssetNameplateHmiPanel({
  className,
  detail,
  referenceMembers,
  memberValues,
}: AssetNameplateHmiPanelProps) {
  const hasParameters = Object.keys(detail.parameters).length > 0;
  const hasReference = referenceMembers.length > 0;
  if (!hasParameters && !hasReference) return null;

  return (
    <HmiPanel
      title="Nameplate & configuration"
      subtitle="Design parameters, identity, and reference values"
      className={className}
    >
      <div className="flex flex-col gap-4 p-4">
        {hasParameters && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {Object.entries(detail.parameters).map(([name, p]) => (
              <div key={name} className="flex flex-col gap-0.5 py-1.5">
                <span className="text-[10px] text-muted-foreground">{formatSnakeCase(name)}</span>
                <span className="font-mono text-sm font-medium">
                  {typeof p.value === "number" ? formatNumber(p.value) : String(p.value)}
                  {p.unit && (
                    <span className="ml-1 text-[10px] text-muted-foreground">
                      {formatUnit(p.unit)}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
        {hasReference && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {referenceMembers.map(([name, m]) => {
              const { value } = resolveMemberValue(memberValues, name, m);
              return (
                <div
                  key={name}
                  className="flex flex-col gap-0.5 rounded-[var(--miravo-radius-tight)] border border-border/60 bg-transparent p-2"
                >
                  <span className="text-[10px] text-muted-foreground">{formatSnakeCase(name)}</span>
                  <span className="font-mono text-sm font-medium">
                    {typeof value === "number" ? formatNumber(value) : String(value)}
                    {m.meta.unit && (
                      <span className="ml-1 text-[10px] text-muted-foreground">
                        {formatUnit(m.meta.unit)}
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </HmiPanel>
  );
}

export { AssetCountersHmiPanel, AssetNameplateHmiPanel };
