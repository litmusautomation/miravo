import type { AssetDetail } from "@miravo/shared";
import { Badge } from "@/components/ui/badge";
import { formatNumber } from "@/lib/format";

interface StationProductionProps {
  readonly detail: AssetDetail;
  readonly memberValues:
    | ReadonlyMap<string, { readonly value: number | string | boolean }>
    | undefined;
}
export function StationProduction({ detail, memberValues }: StationProductionProps) {
  if (!detail.members.state_label) return null;
  const read = (name: string) => memberValues?.get(name)?.value ?? detail.members[name]?.value;
  return (
    <section className="flex flex-wrap items-center gap-3 text-sm" aria-label="Station production">
      <Badge variant="secondary">{String(read("state_label") ?? "idle")}</Badge>
      <span>Good: {formatNumber(Number(read("good_count") ?? 0))}</span>
      <span>Scrap: {formatNumber(Number(read("scrap_count") ?? 0))}</span>
      {read("stop_reason") && (
        <span className="text-muted-foreground">{String(read("stop_reason"))}</span>
      )}
    </section>
  );
}
