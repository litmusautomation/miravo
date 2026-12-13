import { resolveDetroit } from "./acme-detroit/assets";
import { type AnyFloorEntry, type LineSummary, ownedLine, type ResolveInput } from "./layout";

const FLOORS: ReadonlyMap<string, () => Promise<AnyFloorEntry>> = new Map([
  ["acme-detroit", () => import("./acme-detroit").then((m) => m.detroitFloor)],
  ["smart-factory", () => import("./smart-factory").then((m) => m.smartFactoryFloor)],
  ["water-treatment", () => import("./water-treatment").then((m) => m.waterFloor)],
  ["district-heating", () => import("./district-heating").then((m) => m.heatingFloor)],
  ["pharma-cleanroom", () => import("./pharma-cleanroom").then((m) => m.pharmaFloor)],
  ["commercial-building", () => import("./commercial-building").then((m) => m.buildingFloor)],
  ["backup-power", () => import("./backup-power").then((m) => m.backupFloor)],
  ["proveit-kestrel-pharma", () => import("./proveit-kestrel-pharma").then((m) => m.kestrelFloor)],
]);

function hasFloor(
  templateId: string,
  assetIds: readonly string[],
  {
    assets,
    lines,
  }: { readonly assets: ResolveInput["assets"]; readonly lines: readonly LineSummary[] },
): boolean {
  if (templateId !== "acme-detroit") return FLOORS.has(templateId);
  const line = ownedLine(lines, new Set(assetIds));
  return resolveDetroit({ template: { assetIds }, assets, line }).status === "ready";
}

function floorHref(templateId: string): string {
  return `/floor/${encodeURIComponent(templateId)}`;
}

const loading = new Map<string, Promise<AnyFloorEntry>>();

function loadFloor(templateId: string): Promise<AnyFloorEntry> {
  let entry = loading.get(templateId);
  if (!entry) {
    const load = FLOORS.get(templateId);
    if (!load)
      throw new Error(
        `No floor for template '${templateId}'. Add it to FLOORS in layouts/registry.ts.`,
      );
    entry = load();
    loading.set(templateId, entry);
  }
  return entry;
}

export { floorHref, hasFloor, loadFloor };
