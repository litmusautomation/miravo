import type { FloorFeed } from "../../runtime/feed";

export function heatingFlow(
  feed: FloorFeed,
  storeys: readonly string[],
  pump: string,
  flowPu: (id: string) => number,
) {
  const delivered = (id: string) => feed.num(id, "heating_delivered_kw");
  return (id: string): number => {
    if (!feed.num(pump, "running")) return 0;
    const branch = /^hw-[sr]t?(\d)/.exec(id);
    if (!branch) return flowPu(pump);
    const floor = storeys[Number(branch[1])];
    const total = storeys.reduce((sum, unit) => sum + delivered(unit), 0);
    return floor && total > 0 ? (flowPu(pump) * delivered(floor)) / total : 0;
  };
}
