import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../validation/kestrel-rig.ts";

/**
 * One 16 h run of the built-in Kestrel plant in 30 s steps through the production scheduler:
 * trailer and door windows, route totals, the dock door, the cutter's campaign changeover, pack
 * weights of partial lots, QA holds at the dock and dock staging.
 *
 * Run: bun test tests/soak/kestrel-dispatch.test.ts --timeout 1800000
 */

const HOUR = 3600;
const STEP = 30;
const CYCLE = 2 * HOUR;
const DOCKED = 45 * 60;
const DOOR = 45;
const DOCK = "dock-counter-01";
const CUTTER = "die-cutter-01";
/** Lots seeded into the dock buffer, QA-released before boot; they take lot numbers 1 to 36. */
const DOCK_STOCK_LOTS = 36;
const CENTERS = Array.from(
  { length: 14 },
  (_, i) => `shipped_dc_${String(i + 1).padStart(2, "0")}`,
);
const AREA = { small: 70, medium: 96, large: 140, extraLarge: 234 } as const;

const areaOf = (code: string): number => {
  if (code.endsWith("-xl")) return AREA.extraLarge;
  if (code.endsWith("-m")) return AREA.medium;
  if (code.endsWith("-s")) return AREA.small;
  return AREA.large;
};
/** Grams of one carton of `pouches` pouches of a patch of `area` cm2 (312 g/m2 less 10 %, 150 g/m2 films, 85 g/m2 foil). */
const cartonG = (pouches: number, area: number) =>
  pouches * (area / 10000) * (312 * 0.9 + 150 + 2 * 1.35 * 85) + 300 * 3 * (area / 10000);
/** Kilograms of one case of `cartons` cartons (500 g/m2 board over 0.45 of 10 x 3 patch areas, 6 g tape and label). */
const caseKg = (cartons: number, area: number) =>
  (cartons * cartonG(12, area) + 500 * 0.45 * 10 * 3 * (area / 10000) + 6) / 1000;

interface Run {
  readonly rig: KestrelRig;
  readonly offWindowShipments: number;
  readonly perTrailer: readonly number[];
  readonly trailerCenters: readonly number[];
  readonly door: ReadonlyMap<number, { presence: number; docked: number; open: unknown }>;
  readonly cutter: readonly { lot: string; cleaning: boolean }[];
  readonly packs: { cartons: number; cases: number; formats: Set<number>; misweighed: string[] };
  readonly atTwoHours: {
    shipped: number;
    qa: unknown;
    packed: number;
    released: number;
  };
  readonly stagingGap: number;
}

let run: Run;
let activeRig: KestrelRig | undefined;
beforeAll(async () => {
  const started = performance.now();
  const rig = await bootKestrel({ multiplier: STEP });
  activeRig = rig;
  const sent = () => CENTERS.map((c) => rig.num(DOCK, c));
  let previous = rig.num(DOCK, "good_count");
  let before = sent();
  let windowTotal = 0;
  let offWindowShipments = 0;
  const perTrailer: number[] = [];
  const trailerCenters: number[] = [];
  const door = new Map<number, { presence: number; docked: number; open: unknown }>();
  const cutter: { lot: string; cleaning: boolean }[] = [];
  const packs = { cartons: 0, cases: 0, formats: new Set<number>(), misweighed: [] as string[] };
  let lastCarton = "";
  let lastCase = "";
  let atTwoHours: Run["atTwoHours"] | undefined;
  let staged = rig.num(DOCK, "units_staged");
  let stagingGap = 0;
  for (let t = STEP; t <= 16 * HOUR; t += STEP) {
    rig.tick();
    const good = rig.num(DOCK, "good_count");
    const phase = t % CYCLE;
    const outside = phase === 0 || phase > DOCKED - DOOR + STEP || phase <= DOOR;
    if (outside && good !== previous) offWindowShipments++;
    windowTotal += good - previous;
    previous = good;
    if (phase === 0) {
      const now = sent();
      const deltas = now.map((n, i) => n - (before[i] ?? 0));
      trailerCenters.push(deltas.filter((d) => d > 0).length);
      expect(deltas.reduce((a, b) => a + b, 0)).toBe(windowTotal);
      perTrailer.push(windowTotal);
      windowTotal = 0;
      before = now;
    }
    if ([600, 3600, 3720].includes(t))
      door.set(t, {
        presence: rig.num(DOCK, "trailer_presence"),
        docked: rig.num(DOCK, "trailer_docked"),
        open: rig.value(DOCK, "door_open"),
      });
    if (t <= 3 * HOUR)
      cutter.push({
        lot: String(rig.value(CUTTER, "lot_id")),
        cleaning:
          rig.value(CUTTER, "state_label") === "down_planned" &&
          rig.value(CUTTER, "stop_reason") === "sanitation",
      });
    if (t === 2 * HOUR)
      atTwoHours = {
        shipped: good,
        qa: rig.value(DOCK, "qa_status"),
        packed: rig.num("case-packer-01", "good_count"),
        released: rig.num(DOCK, "lots_released"),
      };
    // a model reads the previous substep: judge a pack once its product and count held for a tick
    if (rig.value("cartoner-01", "state_label") === "running") {
      const code = String(rig.value("cartoner-01", "product_code"));
      const n = rig.num("cartoner-01", "pouches_in_carton");
      const now = `${code}/${n}`;
      if (n > 0 && now === lastCarton) {
        packs.cartons++;
        packs.formats.add(areaOf(code));
        const expected = rig.num("cartoner-01", "expected_carton_weight_g");
        if (Math.abs(expected - cartonG(n, areaOf(code))) > 1e-3) packs.misweighed.push(now);
        if (rig.value("cartoner-01", "partial_pack") !== n < 12)
          packs.misweighed.push(`flag ${now}`);
      }
      lastCarton = now;
    }
    if (rig.value("case-packer-01", "state_label") === "running") {
      const code = String(rig.value("case-packer-01", "product_code"));
      const n = rig.num("case-packer-01", "cartons_in_case");
      const now = `${code}/${n}`;
      if (n > 0 && now === lastCase) {
        packs.cases++;
        const kg = rig.num("case-packer-01", "expected_case_weight_kg");
        if (Math.abs(kg - caseKg(n, areaOf(code))) > 1e-3) packs.misweighed.push(`case ${now}`);
        const full = rig.num("case-packer-01", "packed_carton_weight_g");
        if (Math.abs(full - cartonG(12, areaOf(code))) > 1e-3)
          packs.misweighed.push(`carton ${now}`);
      }
      lastCase = now;
    }
    const staging = rig.num(DOCK, "staging_cases");
    const queue = rig.num(DOCK, "units_staged");
    stagingGap = Math.max(
      stagingGap,
      Math.min(Math.abs(staging - queue), Math.abs(staging - staged)),
    );
    staged = queue;
  }
  if (!atTwoHours) throw new Error("The run never reached two hours.");
  run = {
    rig,
    offWindowShipments,
    perTrailer,
    trailerCenters,
    door,
    cutter,
    packs,
    atTwoHours,
    stagingGap,
  };
  console.log(
    `kestrel-dispatch: 16 h at ${STEP} s in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
});

afterAll(async () => {
  await activeRig?.close();
});

describe("Kestrel dispatch over 16 simulated hours", () => {
  test("ships only while a trailer is docked and its door is open, to one weighted center per trailer", () => {
    const { rig, offWindowShipments, perTrailer, trailerCenters } = run;
    expect(offWindowShipments).toBe(0);
    expect(perTrailer).toHaveLength(8);
    expect(trailerCenters).toEqual(Array(8).fill(1));
    for (const cases of perTrailer) {
      expect(cases).toBeGreaterThanOrEqual(300);
      expect(cases).toBeLessThanOrEqual(310);
    }
    const centers = CENTERS.map((c) => rig.num(DOCK, c));
    expect(centers.reduce((a, b) => a + b, 0)).toBe(rig.num(DOCK, "good_count"));
    expect(String(rig.value(DOCK, "last_destination"))).toMatch(/^DC-(0[1-9]|1[0-4])$/);
    expect(rig.num(DOCK, "shipment_seq")).toBe(9);
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
  });

  test("the dock door follows the trailer cycle", () => {
    expect(run.door.get(600)).toMatchObject({ presence: 1, open: true });
    expect(run.door.get(3600)).toMatchObject({ presence: 0, docked: 0 });
    expect(run.door.get(3720)?.open).toBe(false);
  });

  test("the dock ships its released stock while the lots made since boot wait for QA", () => {
    const at = run.atTwoHours;
    expect(at.shipped).toBeGreaterThan(0);
    expect(at.qa).toBe("released");
    expect(at.packed).toBeGreaterThan(0);
    expect(at.released).toBe(0);
  });

  test("the dock counter's staging is the dock station's queue", () => {
    // read a substep behind: at most the case on the loader apart; the old estimate drifted by lots
    expect(run.stagingGap).toBeLessThanOrEqual(1);
  });
});

describe("Kestrel campaign changeover", () => {
  test("the cutter cleans 15 minutes between its two seeded rolls, the last msal10-l and the first msal10-s", () => {
    const lots = run.rig.engine.runtime.lines.flowLots("patch");
    const [before, after] = [DOCK_STOCK_LOTS + 1, DOCK_STOCK_LOTS + 2].map((seq) =>
      lots.find((l) => l.seq === seq),
    );
    expect(before?.product).toBe("msal10-l");
    expect(after?.product).toBe("msal10-s");
    const rows = run.cutter;
    const lastBefore = rows.findLastIndex((r) => r.lot === before?.lot);
    const firstAfter = rows.findIndex((r) => r.lot === after?.lot);
    expect(rows[0]?.lot).toBe(before?.lot);
    expect(firstAfter).toBeGreaterThan(lastBefore);
    const between = rows.slice(lastBefore + 1, firstAfter);
    expect(between.length).toBeGreaterThanOrEqual((15 * 60) / STEP);
    expect(between.length).toBeLessThanOrEqual((15 * 60) / STEP + 1);
    expect(between.every((r) => r.cleaning)).toBe(true);
  });
});

describe("Kestrel packing weights", () => {
  test("each lot's cartons and cases weigh its format's target, and the short last packs are flagged", () => {
    const { rig, packs } = run;
    expect(packs.misweighed).toEqual([]);
    expect(packs.cartons).toBeGreaterThan(100);
    expect(packs.cases).toBeGreaterThan(100);
    expect(packs.formats.size).toBeGreaterThan(1);
    expect(rig.num("cartoner-01", "partial_packs_total")).toBeGreaterThanOrEqual(1);
    expect(rig.num("case-packer-01", "partial_packs_total")).toBeGreaterThanOrEqual(1);
  });
});

test("the first trailer respects both door edges and the short packs weigh their actual contents", async () => {
  const rig = await bootKestrel({ multiplier: 1 });
  try {
    let shortCarton = false;
    let shortCase = false;
    let shipped = 0;
    for (let t = 1; t <= 2 * HOUR; t++) {
      rig.tick();
      const count = rig.num(DOCK, "good_count");
      if (count !== shipped) {
        expect(t).toBeGreaterThan(DOOR);
        expect(t).toBeLessThanOrEqual(DOCKED - DOOR);
        shipped = count;
      }
      const cartoner = "cartoner-01";
      const packer = "case-packer-01";
      const pouches = rig.num(cartoner, "pouches_in_carton");
      const cartons = rig.num(packer, "cartons_in_case");
      if (pouches > 0 && pouches < 12) {
        const area = areaOf(String(rig.value(cartoner, "product_code")));
        expect(rig.value(cartoner, "partial_pack")).toBe(true);
        expect(rig.num(cartoner, "expected_carton_weight_g")).toBeCloseTo(
          cartonG(pouches, area),
          3,
        );
        shortCarton = true;
      }
      if (cartons > 0 && cartons < 10) {
        const area = areaOf(String(rig.value(packer, "product_code")));
        const missing = rig.num(packer, "missing_pouches");
        const grams = cartonG(1, area) - cartonG(0, area);
        expect(rig.value(packer, "partial_pack")).toBe(true);
        expect(rig.num(packer, "expected_case_weight_kg")).toBeCloseTo(
          caseKg(cartons, area) - (missing * grams) / 1000,
          5,
        );
        shortCase = true;
      }
    }
    expect(shipped).toBeGreaterThan(0);
    expect(shortCarton).toBe(true);
    expect(shortCase).toBe(true);
  } finally {
    await rig.close();
  }
});
