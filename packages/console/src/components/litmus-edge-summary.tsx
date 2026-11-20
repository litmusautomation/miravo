import { useQuery } from "@tanstack/react-query";
import { countEdgeCells, useEdgeCells } from "@/lib/factory-edge-status";
import { fetchTargets } from "@/lib/integration-api";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";

function LitmusEdgeSummary() {
  const targetsQuery = useQuery({
    queryKey: queryKeys.integrations.targets(),
    queryFn: () => fetchTargets(),
  });
  const { cells } = useEdgeCells();
  const targets = targetsQuery.data?.length ?? 0;
  const { applied, failed } = countEdgeCells(cells);
  const dot = failed > 0 ? "bg-destructive" : applied > 0 ? "bg-success" : "bg-muted-foreground/50";
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
      {targets === 0 ? (
        <span className="font-sans">No target yet</span>
      ) : (
        <span className="truncate">
          {targets} {targets === 1 ? "target" : "targets"} ·{" "}
          <span className="text-foreground">{applied}</span> applied
          {failed > 0 ? <span className="text-destructive"> · {failed} failed</span> : null}
        </span>
      )}
    </span>
  );
}

export { LitmusEdgeSummary };
