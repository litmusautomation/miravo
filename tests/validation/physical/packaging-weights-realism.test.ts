import { afterAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import { AssetModelSchema } from "../../../packages/shared/src/index.ts";
import { bootKestrel, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Carton and case weights follow the product's format: patch area, coat weight less the drying loss,
 * films, foil and board tare. A lot's short last pack is flagged and checked against its own count.
 * A stub plant plays the flow (product id, units of the cycle); Kestrel's own flow closes the loop.
 *
 * Run: bun test tests/validation/physical/packaging-weights-realism.test.ts
 */

const MODELS = resolve(import.meta.dir, "../../../packages/content/models");
const FORMATS = {
  small_product_ids: 149832,
  medium_product_ids: 4,
  extra_large_product_ids: 266256,
};
/** Product ids of the formats: bit n of the masks above. */
const ID = { small: 3, medium: 2, large: 1, extraLarge: 4 } as const;
const AREA = { small: 70, medium: 96, large: 140, extraLarge: 234 } as const;

const PLANT = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "plant" },
  members: {
    product: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
    units: { kind: "variable", data_type: "Double", access: "readwrite", default: -1 },
    gap: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
    short: { kind: "variable", data_type: "UInt32", access: "readwrite", default: 0 },
  },
});

/** Grams of one carton of `pouches` pouches of a patch of `area` cm2 (312 g/m2 less 10 %, 150 g/m2 films, 85 g/m2 foil). */
const cartonG = (pouches: number, area: number) =>
  pouches * (area / 10000) * (312 * 0.9 + 150 + 2 * 1.35 * 85) + 300 * 3 * (area / 10000);
/** Kilograms of one case of `cartons` cartons of 12 pouches (500 g/m2 board over 0.45 of 10 x 3 patch areas, 6 g tape and label). */
const caseKg = (cartons: number, area: number) =>
  (cartons * cartonG(12, area) + 500 * 0.45 * 10 * 3 * (area / 10000) + 6) / 1000;

async function boot(model: "cartoner" | "case-packer", overrides: Record<string, number> = {}) {
  const loaded = await loadAssetModel(resolve(MODELS, `${model}.asset.yaml`));
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(42), lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  runtime.registerModel(loaded);
  runtime.registerModel(PLANT);
  runtime.spawn("plant", 1, { assetName: "plant-001" });
  runtime.spawn(model, 1, {
    assetName: "packer-001",
    parameterOverrides: { ...FORMATS, ...overrides },
    inputBindings: {
      product_id: { asset: "plant-001", member: "product" },
      cycle_input_units: { asset: "plant-001", member: "units" },
      short_cycles: { asset: "plant-001", member: "short" },
      ...(model === "case-packer"
        ? { cycle_input_gap: { asset: "plant-001", member: "gap" } }
        : {}),
    },
  });
  const value = (name: string): number => {
    const v = graph.getNode("packer-001")?.members.get(name)?.value;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v !== "number") throw new Error(`${name} is not numeric: ${String(v)}`);
    return v;
  };
  const set = (member: string, v: number) => runtime.setMemberValue("plant-001", member, v);
  const run = (n: number) => {
    for (let i = 0; i < n; i++) scheduler.tick();
  };
  const mean = (member: string, n: number) => {
    let total = 0;
    for (let i = 0; i < n; i++) {
      scheduler.tick();
      total += value(member) / n;
    }
    return total;
  };
  return { value, set, run, mean };
}

describe("Cartoner format weights", () => {
  for (const [format, id] of Object.entries(ID) as [keyof typeof ID, number][]) {
    test(`a ${format} format carton weighs 12 pouches of its patch plus board`, async () => {
      const s = await boot("cartoner");
      s.set("product", id);
      s.run(30);
      const expected = cartonG(12, AREA[format]);
      expect(s.value("expected_carton_weight_g")).toBeCloseTo(expected, 6);
      const weight = s.mean("carton_weight_g", 60);
      expect(Math.abs(weight - expected)).toBeLessThan(1);
      expect(s.value("weigh_reject_pct")).toBeLessThan(1);
    });
  }

  test("drying loss and coat weight move the target: more water off, lighter cartons", async () => {
    const wet = await boot("cartoner", { drying_loss_pct: 0 });
    const dry = await boot("cartoner", { drying_loss_pct: 30 });
    wet.run(5);
    dry.run(5);
    expect(
      wet.value("expected_carton_weight_g") - dry.value("expected_carton_weight_g"),
    ).toBeCloseTo(12 * 0.014 * 312 * 0.3, 6);
  });

  test("the lot's short last carton is flagged and checked against its own count", async () => {
    const s = await boot("cartoner");
    s.set("units", 12);
    s.run(10);
    expect(s.value("partial_pack")).toBe(0);
    s.set("units", 5);
    s.set("short", 1);
    s.run(10);
    expect(s.value("partial_pack")).toBe(1);
    expect(s.value("partial_packs_total")).toBe(1);
    expect(s.value("expected_carton_weight_g")).toBeCloseTo(cartonG(5, 140), 6);
    expect(s.value("expected_carton_weight_g")).toBeLessThan(cartonG(12, 140) - 50);
    expect(s.mean("carton_weight_g", 60)).toBeLessThan(cartonG(5, 140) + 1);
    expect(s.value("weigh_reject_pct")).toBeLessThan(1);
    s.set("units", 0);
    s.run(10);
    expect(s.value("partial_pack")).toBe(0);
    expect(s.value("expected_carton_weight_g")).toBe(0);
  });

  test("short cartons are counted from the flow's per-cycle counter: back-to-back lots, and cycles between publications", async () => {
    const s = await boot("cartoner");
    s.set("units", 5);
    s.set("short", 1);
    s.run(3);
    // a second short lot follows at once: the flag never dropped, the count still rises
    s.set("units", 7);
    s.set("short", 2);
    s.run(3);
    expect(s.value("partial_packs_total")).toBe(2);
    // three short cartons complete between two publications
    s.set("short", 5);
    s.run(3);
    expect(s.value("partial_packs_total")).toBe(5);
    s.run(30);
    expect(s.value("partial_packs_total")).toBe(5);
  });
});

describe("Case packer format weights", () => {
  for (const [format, id] of Object.entries(ID) as [keyof typeof ID, number][]) {
    test(`a ${format} format case weighs 10 cartons of its pouches plus the case`, async () => {
      const s = await boot("case-packer");
      s.set("product", id);
      s.run(30);
      const expected = caseKg(10, AREA[format]);
      expect(s.value("expected_case_weight_kg")).toBeCloseTo(expected, 6);
      expect(Math.abs(s.mean("case_weight_kg", 60) - expected)).toBeLessThan(0.03);
      expect(s.value("packed_carton_weight_g")).toBeCloseTo(cartonG(12, AREA[format]), 6);
    });
  }

  test("a short last case is flagged and weighed against its own cartons in a full-size case", async () => {
    const s = await boot("case-packer");
    s.set("units", 10);
    s.run(10);
    expect(s.value("partial_pack")).toBe(0);
    s.set("units", 3);
    s.set("short", 1);
    s.run(10);
    expect(s.value("partial_pack")).toBe(1);
    expect(s.value("partial_packs_total")).toBe(1);
    expect(s.value("expected_case_weight_kg")).toBeCloseTo(caseKg(3, 140), 6);
    expect(s.mean("case_weight_kg", 60)).toBeLessThan(caseKg(3, 140) + 0.03);
    expect(s.value("weigh_reject_pct")).toBeLessThan(1);
    expect(caseKg(10, 140) - caseKg(3, 140)).toBeCloseTo((7 * cartonG(12, 140)) / 1000, 6);
  });

  test("a full count of cartons with a six-pouch carton among them weighs six pouches less and is flagged apart from a short case", async () => {
    for (const [format, id] of Object.entries(ID) as [keyof typeof ID, number][]) {
      const s = await boot("case-packer");
      s.set("product", id);
      s.set("units", 10);
      s.set("gap", 0.5);
      s.run(10);
      const missing = (6 * (AREA[format] / 10000) * (312 * 0.9 + 150 + 2 * 1.35 * 85)) / 1000;
      expect(s.value("partial_pack")).toBe(0);
      expect(s.value("underfilled_carton")).toBe(1);
      expect(s.value("missing_pouches")).toBeCloseTo(6, 9);
      expect(s.value("expected_case_weight_kg")).toBeCloseTo(caseKg(10, AREA[format]) - missing, 6);
      expect(s.mean("case_weight_kg", 60)).toBeLessThan(caseKg(10, AREA[format]) - missing + 0.03);
      expect(s.value("weigh_reject_pct")).toBeLessThan(1);
      s.set("gap", 0);
      s.run(10);
      expect(s.value("underfilled_carton")).toBe(0);
      expect(s.value("expected_case_weight_kg")).toBeCloseTo(caseKg(10, AREA[format]), 6);
    }
  });
});

describe("Packaging weights across the parameter ranges", () => {
  test("product ids up to 52 pick their format from the masks; larger ids pack the large format", async () => {
    const small = 2 ** 45;
    for (const model of ["cartoner", "case-packer"] as const) {
      const s = await boot(model, { small_product_ids: small });
      s.set("product", 45);
      s.run(5);
      expect(s.value("is_small")).toBe(1);
      expect(s.value("format_patch_area_cm2")).toBe(AREA.small);
      s.set("product", 44);
      s.run(2);
      expect(s.value("is_small")).toBe(0);
      expect(s.value("format_patch_area_cm2")).toBe(AREA.large);
      s.set("product", 60);
      s.run(2);
      expect(s.value("format_patch_area_cm2")).toBe(AREA.large);
    }
  });

  test("a 60-pouch carton of 1000 cm2 patches weighs what its parts weigh, not the old 600 g clamp", async () => {
    const s = await boot("cartoner", { pouches_per_carton: 60, patch_area_cm2: 1000 });
    s.run(30);
    const expected = cartonG(60, 1000);
    expect(expected).toBeGreaterThan(4000);
    expect(s.value("expected_carton_weight_g")).toBeCloseTo(expected, 6);
    expect(Math.abs(s.mean("carton_weight_g", 60) - expected)).toBeLessThan(2);
    expect(s.value("weigh_reject_pct")).toBeLessThan(1);
    expect(s.value("pouch_weight_g")).toBeCloseTo(66.03, 2);
    expect(s.value("carton_tare_g")).toBeCloseTo(90, 6);
  });

  test("a 60-carton case of 1000 cm2 patches weighs what its parts weigh, not the old 30 kg clamp", async () => {
    const s = await boot("case-packer", { cartons_per_case: 60, patch_area_cm2: 1000 });
    s.run(30);
    const expected = (60 * cartonG(12, 1000) + 500 * 0.45 * 60 * 3 * 0.1 + 6) / 1000;
    expect(expected).toBeGreaterThan(56);
    expect(s.value("expected_case_weight_kg")).toBeCloseTo(expected, 6);
    expect(Math.abs(s.mean("case_weight_kg", 60) - expected)).toBeLessThan(0.1);
    expect(s.value("weigh_reject_pct")).toBeLessThan(1);
  });
});

describe("Kestrel packing weights", () => {
  const rigs: KestrelRig[] = [];
  afterAll(async () => {
    await Promise.all(rigs.map((r) => r.close()));
  });

  test("each lot's cartons and cases weigh its format's target, and the short last packs are flagged", async () => {
    const rig = await bootKestrel({ multiplier: 60 });
    rigs.push(rig);
    const areaOf = (code: string): number => {
      if (code.endsWith("-xl")) return AREA.extraLarge;
      if (code.endsWith("-m")) return AREA.medium;
      if (code.endsWith("-s")) return AREA.small;
      return AREA.large;
    };
    const formats = new Set<number>();
    let cartonCode = "";
    let lastCarton = "";
    let lastCase = "";
    for (let t = 0; t < 400; t++) {
      rig.tick();
      if (rig.value("cartoner-01", "state_label") === "running") {
        const area = areaOf(String(rig.value("cartoner-01", "product_code")));
        formats.add(area);
        const n = rig.num("cartoner-01", "pouches_in_carton");
        const expected = rig.num("cartoner-01", "expected_carton_weight_g");
        // a model reads the previous substep: judge a pack once its product and count held for a tick
        const now = `${String(rig.value("cartoner-01", "product_code"))}/${n}`;
        if (n > 0 && now === lastCarton) {
          expect(expected).toBeCloseTo(cartonG(n, area), 3);
          expect(rig.value("cartoner-01", "partial_pack")).toBe(n < 12);
        }
        lastCarton = now;
        cartonCode = String(rig.value("cartoner-01", "product_code"));
      }
      if (rig.value("case-packer-01", "state_label") === "running") {
        const area = areaOf(String(rig.value("case-packer-01", "product_code")));
        const n = rig.num("case-packer-01", "cartons_in_case");
        const now = `${String(rig.value("case-packer-01", "product_code"))}/${n}`;
        if (n > 0 && now === lastCase) {
          expect(rig.num("case-packer-01", "expected_case_weight_kg")).toBeCloseTo(
            caseKg(n, area),
            3,
          );
          expect(rig.num("case-packer-01", "packed_carton_weight_g")).toBeCloseTo(
            cartonG(12, area),
            3,
          );
        }
        lastCase = now;
      }
      if (
        formats.size > 1 &&
        rig.num("cartoner-01", "partial_packs_total") >= 1 &&
        rig.num("case-packer-01", "partial_packs_total") >= 1
      )
        break;
    }
    expect(cartonCode).not.toBe("");
    expect(formats.size).toBeGreaterThan(1);
    expect(rig.num("cartoner-01", "partial_packs_total")).toBeGreaterThanOrEqual(1);
    expect(rig.num("case-packer-01", "partial_packs_total")).toBeGreaterThanOrEqual(1);
  });
});
