import type { LoadedTemplate } from "@miravo/shared";
import type { LineSummary } from "@/stores/engine-store";

function templateLineSummaries(
  template: Pick<LoadedTemplate, "assetIds">,
  lines: readonly LineSummary[],
): Map<string, LineSummary> {
  const owned = new Set(template.assetIds);
  return new Map(
    lines.filter((l) => l.stations.some((st) => owned.has(st.id))).map((l) => [l.line, l]),
  );
}

export { templateLineSummaries };
