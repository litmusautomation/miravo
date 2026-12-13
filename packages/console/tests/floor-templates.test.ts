import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  buildingThings,
  resolveBuildingIds,
} from "../src/floor/layouts/commercial-building/assets";
import { heatingThings, resolveHeatingIds } from "../src/floor/layouts/district-heating/assets";
import type { FloorThing, Resolution, ResolveInput } from "../src/floor/layouts/layout";
import { pharmaThings, resolvePharmaIds } from "../src/floor/layouts/pharma-cleanroom/assets";
import {
  kestrelThings,
  resolveKestrelIds,
} from "../src/floor/layouts/proveit-kestrel-pharma/assets";
import { resolveWaterIds, waterThings } from "../src/floor/layouts/water-treatment/assets";

interface TemplateFile {
  readonly namespace: { readonly enterprise: string; readonly site: string };
  readonly areas: readonly {
    readonly name: string;
    readonly lines: readonly {
      readonly name: string;
      readonly assets: readonly {
        readonly id?: string;
        readonly model: string;
        readonly count?: number;
      }[];
    }[];
  }[];
}

async function load(templateId: string): Promise<ResolveInput> {
  const path = join(
    import.meta.dir,
    `../../content/templates/${templateId}/${templateId}.miravo.yaml`,
  );
  const file = Bun.YAML.parse(await Bun.file(path).text()) as TemplateFile;
  const { enterprise, site } = file.namespace;
  const assets = file.areas.flatMap((area) =>
    area.lines.flatMap((line) =>
      line.assets.flatMap((a, i) =>
        Array.from({ length: a.id ? 1 : (a.count ?? 1) }, (_, n) => {
          const id = a.id ?? `${line.name}-${a.model}-${i}-${n}`;
          return { id, model: a.model, browsePath: [enterprise, site, area.name, line.name, id] };
        }),
      ),
    ),
  );
  return { template: { assetIds: assets.map((a) => a.id) }, assets, line: undefined };
}

const FLOORS = [
  {
    template: "water-treatment",
    resolve: resolveWaterIds,
    things: async () => bind(resolveWaterIds(await load("water-treatment")), waterThings),
  },
  {
    template: "district-heating",
    resolve: resolveHeatingIds,
    things: async () => bind(resolveHeatingIds(await load("district-heating")), heatingThings),
  },
  {
    template: "pharma-cleanroom",
    resolve: resolvePharmaIds,
    things: async () => bind(resolvePharmaIds(await load("pharma-cleanroom")), pharmaThings),
  },
  {
    template: "commercial-building",
    resolve: resolveBuildingIds,
    things: async () => bind(resolveBuildingIds(await load("commercial-building")), buildingThings),
  },
  {
    template: "proveit-kestrel-pharma",
    resolve: resolveKestrelIds,
    things: async () =>
      bind(resolveKestrelIds(await load("proveit-kestrel-pharma")), kestrelThings),
  },
];

function bind<Ids>(
  result: Resolution<Ids>,
  things: (ids: Ids) => readonly FloorThing[],
): readonly FloorThing[] {
  if (result.status !== "ready") throw new Error(`template resolved to '${result.status}'`);
  return things(result.ids);
}

describe("built-in floors against their templates", () => {
  for (const floor of FLOORS)
    test(`${floor.template}: every asset of the template is on the floor, once`, async () => {
      const { template } = await load(floor.template);
      const drawn = (await floor.things()).map((t) => t.assetId);
      expect(drawn.length).toBe(new Set(drawn).size);
      expect([...drawn].sort()).toEqual([...template.assetIds].sort());
    });

  for (const floor of FLOORS)
    test(`${floor.template}: an extra unit beside a drawn one is a mismatch`, async () => {
      const input = await load(floor.template);
      const [first] = input.assets;
      if (!first) throw new Error("template has no assets");
      const extra = {
        ...first,
        id: "!extra",
        browsePath: [...(first.browsePath ?? []).slice(0, 4), "!extra"],
      };
      const assets = [...input.assets, extra];
      const template = { assetIds: assets.map((a) => a.id) };
      expect(floor.resolve({ ...input, template, assets }).status).toBe("mismatch");
    });
});
