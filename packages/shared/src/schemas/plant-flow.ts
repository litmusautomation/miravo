import { z } from "zod";
import { IDENTIFIER_REGEX } from "../constants.ts";

const IDENTIFIER_MESSAGE =
  "Must be 1-64 chars and contain only letters, numbers, underscores, or hyphens.";
const Identifier = z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE);

/** A product a flow makes. Lots latch their product when the source stage creates them. */
const PlantProductSchema = z
  .object({
    code: Identifier,
    /** Numeric product id, published as `product_id` for protocols without strings (Modbus). */
    id: z.number().int().min(1).max(65535),
    name: z.string().trim().min(1).max(80),
    /** Lot id prefix: lot ids read `<lot_prefix>-<lot_seq, 6 digits>`. */
    lot_prefix: z.string().regex(/^[A-Z0-9]{1,8}$/, "Use 1-8 capital letters or digits."),
  })
  .strict();

/** One entry of the source's product rotation; the rotation repeats from the top. */
const ScheduleEntrySchema = z
  .object({
    product: Identifier,
    lots: z
      .number()
      .int()
      .positive()
      .max(10_000, "A campaign is at most 10000 lots. Fix: lower lots; the schedule repeats."),
    /** Sanitation owed after this run: a station cleans this long before it starts a lot of another product than its last. */
    clean_min: z.number().positive().optional(),
  })
  .strict();

/** Lots placed in a stage's input buffer or hold at boot and on reset. */
const SeedSchema = z
  .object({
    lots: z
      .number()
      .int()
      .positive()
      .max(10_000, "A seed is at most 10000 lots. Fix: lower lots or raise units_per_lot."),
    units_per_lot: z.number().positive(),
  })
  .strict();

const BufferSchema = z
  .object({
    /** Capacity in this stage's input units. On a stage with `release` it is the planned size only: that buffer always admits finished output. */
    capacity: z.number().positive(),
    seed: SeedSchema.optional(),
    /** A lot waiting here longer than this is scrapped (pot life). */
    expiry_s: z.number().positive().optional(),
  })
  .strict();

/** Lab tests and QA release a stage waits for before it may consume a lot. */
const ReleaseSchema = z
  .object({
    /** Stage whose completion of a lot starts its tests. */
    after_stage: Identifier,
    tests: z.number().int().min(1).max(32),
    /** Chance that one test fails; one failure rejects the lot. */
    fail_rate: z.number().min(0).max(1),
    /** Time from `after_stage` completing the lot to its release decision. */
    review_s: z.number().positive(),
  })
  .strict();

const StageBase = {
  id: Identifier,
  /** Explicit asset ids (count: 1). Several batch stations form a parallel pool on one input buffer; a rate stage runs one. */
  stations: z.array(z.string().min(1)).min(1),
  /** Upstream stage ids. Empty or absent: this stage is the source and creates lots. */
  from: z.array(Identifier).optional(),
  /** Only lots of these products are routed here; absent: every product. */
  products: z.array(Identifier).optional(),
  /** This stage's input buffer; required unless it is the source. */
  buffer: BufferSchema.optional(),
  /** Input units one cycle consumes from one lot, and output units it emits. Ratio = emit / take. */
  take: z.number().positive().default(1),
  emit: z.number().positive().default(1),
  /** Output unit name, e.g. kg, roll, patch, pouch, carton, case. */
  unit: z.string().trim().min(1).max(16),
  scrap_rate: z.number().min(0).max(1).default(0),
  release: ReleaseSchema.optional(),
};

/**
 * The station's speed command drives the stage's pace: output rate (or cycle time) scales by
 * `member` / `nominal`, so a machine commanded to half its nominal speed makes product at half the
 * rate. A reading near zero stops the station with `stop_reason: zero_speed`. Name the command (a
 * setpoint), not a measured speed gated by `run_command`: the engine clears `run_command` while the
 * station is stopped, so a measured speed would hold it stopped.
 */
const SpeedSchema = z.object({ member: Identifier, nominal: z.number().positive() }).strict();

/** Poisson stops per processing hour, with exponentially distributed durations in seconds. */
export const MinorStopsSchema = z
  .object({ rate_per_hour: z.number().positive(), mean_s: z.number().positive() })
  .strict();

/** Discrete cycles: each station takes `take` units of one lot and emits `emit` after `cycle_s`. */
const BatchStageSchema = z
  .object({
    ...StageBase,
    mode: z.literal("batch"),
    cycle_s: z.number().positive(),
    speed: SpeedSchema.optional(),
    minor_stops: MinorStopsSchema.optional(),
    machining: z
      .strictObject({
        wear_pct_member: Identifier,
        drift_mm_per_pct: z.number(),
        process_sigma_mm: z.number().nonnegative(),
        recipes: z
          .array(
            z.strictObject({
              product: Identifier,
              nominal_mm: z.number().positive(),
              tolerance_mm: z.number().positive(),
            }),
          )
          .min(1),
      })
      .optional(),
    inspection: z
      .strictObject({
        gauge_sigma_mm: z.number().nonnegative(),
        recheck_mm: z.number().nonnegative(),
      })
      .optional(),
    /** Start with one lot of blanks. Transfer another lot this many seconds after the last reservation. */
    stock: z
      .object({ transfer_s: z.number().positive().max(86400) })
      .strict()
      .optional(),
    cycle_cv: z.number().min(0).max(0.5).default(0.02),
  })
  .strict();

/** A destination a trailer ships to; its share of shipments follows `weight`. */
const DestinationSchema = z
  .object({
    id: Identifier,
    weight: z.number().positive(),
  })
  .strict();

/**
 * Trailer cycle of a loading dock: a trailer is docked for `dock_s`, then the dock waits `swap_s`
 * for the next one, repeating from the flow's start. The stage consumes only while the door is open:
 * from `door_s` after docking until `door_s` before the trailer leaves. Each trailer is one shipment
 * to one destination, drawn by weight from the seeded RNG.
 */
const TrailerSchema = z
  .object({
    dock_s: z.number().positive(),
    swap_s: z.number().positive(),
    door_s: z.number().min(0).default(45),
    destinations: z.array(DestinationSchema).min(1).max(64).optional(),
  })
  .strict()
  .superRefine((trailer, ctx) => {
    if (trailer.door_s * 2 >= trailer.dock_s)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["door_s"],
        message: "The door travel leaves no loading time. Fix: lower door_s below dock_s / 2.",
      });
    const ids = (trailer.destinations ?? []).map((d) =>
      d.id.toLowerCase().replace(/[^a-z0-9]/g, "_"),
    );
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["destinations"],
        message: "Destination ids repeat. Fix: give each destination a unique id.",
      });
  });

/** Continuous: each station emits `rate_per_min` output units a minute while running. */
const RateStageSchema = z
  .object({
    ...StageBase,
    mode: z.literal("rate"),
    rate_per_min: z.number().positive(),
    speed: SpeedSchema.optional(),
    /** A loading dock: the stage consumes only while a trailer is docked and its door is open. */
    trailer: TrailerSchema.optional(),
  })
  .strict();

/**
 * Cure control of a hold room: a lot accrues qualifying dwell only while the room runs, none of
 * `faults` is active on its asset and its `member` (an alarm that reads true or above 0.5 while the
 * room is outside its band) is off. A lot that sees an uninterrupted excursion longer than
 * `max_excursion_s` is flagged and QA rejects it at release.
 */
const CureControlSchema = z
  .object({
    /** Faults that break control outright, such as a seized fan. */
    faults: z.array(Identifier).default([]),
    /** Alarm member of the room's asset that is on while the room is out of control. */
    member: Identifier.optional(),
    max_excursion_s: z.number().positive().default(1800),
  })
  .strict()
  .refine((control) => control.faults.length > 0 || control.member !== undefined, {
    message: "Cure control watches nothing. Fix: list faults or name an alarm member.",
  });

/** A timed hold (curing room, fermentation, proofer): lots leave FIFO once `dwell_s` has passed. */
const HoldStageSchema = z
  .object({
    ...StageBase,
    mode: z.literal("hold"),
    dwell_s: z.number().positive(),
    /** Lots held at once are capped by `capacity` input units. */
    capacity: z.number().positive(),
    /** Lots in the hold at boot, ages spread evenly over [0, dwell_s). */
    seed: SeedSchema.optional(),
    /** Absent: the dwell is wall-clock time and nothing can spoil the lot. */
    control: CureControlSchema.optional(),
  })
  .strict();

const PlantStageSchema = z.discriminatedUnion("mode", [
  BatchStageSchema,
  RateStageSchema,
  HoldStageSchema,
]);

/** A material flow across areas and lines: stages joined by `from`, lots moving FIFO. */
const PlantFlowSchema = z
  .object({
    name: Identifier,
    /** Stop every station while this feeder signal is off or unavailable. */
    power_available: z.object({ asset: Identifier, member: Identifier }).strict().optional(),
    /** Track each 1:1 batch piece. The source rotates lots after this many starts, including scrap. */
    serials: z
      .object({ pieces_per_lot: z.number().int().min(1).max(10000) })
      .strict()
      .optional(),
    products: z.array(PlantProductSchema).min(1),
    schedule: z.array(ScheduleEntrySchema).min(1),
    stages: z.array(PlantStageSchema).min(2),
  })
  .strict()
  .superRefine((flow, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    const products = new Set(flow.products.map((p) => p.code));
    const stageIds = new Set<string>();
    flow.stages.forEach((stage, i) => {
      if (stageIds.has(stage.id))
        issue(
          ["stages", i, "id"],
          `Stage id '${stage.id}' repeats. Fix: give each stage a unique id.`,
        );
      stageIds.add(stage.id);
    });
    if (new Set(flow.products.map((p) => p.id)).size !== flow.products.length)
      issue(["products"], "Product ids repeat. Fix: give each product a unique numeric id.");
    if (products.size !== flow.products.length)
      issue(["products"], "Product codes repeat. Fix: give each product a unique code.");
    flow.schedule.forEach((entry, i) => {
      if (!products.has(entry.product))
        issue(
          ["schedule", i, "product"],
          `Unknown product '${entry.product}'. Fix: use a code from products.`,
        );
    });
    const sources = flow.stages.filter((s) => !s.from?.length);
    if (sources.length !== 1)
      issue(
        ["stages"],
        `A flow has exactly one source stage (no 'from'); found ${sources.length}.`,
      );
    flow.stages.forEach((stage, i) => {
      if (stage.mode === "batch" && stage.stock && (!flow.serials || stage.from?.length))
        issue(
          ["stages", i, "stock"],
          "Stock requires a serial source. Fix: enable serials and put stock only on the stage without 'from'.",
        );
      if (!stage.from?.length && stage.buffer)
        issue(
          ["stages", i, "buffer"],
          `Source stage '${stage.id}' has no input buffer to hold stock. Fix: remove buffer, or seed a stage after the source.`,
        );
      if (!stage.from?.length && stage.products)
        issue(
          ["stages", i, "products"],
          `Source stage '${stage.id}' makes every scheduled product. Fix: remove products, or filter the stages after the source.`,
        );
      if (stage.mode === "hold" && stage.scrap_rate > 0)
        issue(
          ["stages", i, "scrap_rate"],
          `Hold '${stage.id}' scraps nothing, so scrap_rate has no effect. Fix: remove scrap_rate, or put the loss on a batch or rate stage.`,
        );
      for (const from of stage.from ?? [])
        if (!stageIds.has(from) || from === stage.id)
          issue(
            ["stages", i, "from"],
            `Unknown upstream stage '${from}'. Fix: use another stage's id.`,
          );
      for (const code of stage.products ?? [])
        if (!products.has(code))
          issue(
            ["stages", i, "products"],
            `Unknown product '${code}'. Fix: use a code from products.`,
          );
      if (stage.from?.length && !stage.buffer)
        issue(
          ["stages", i, "buffer"],
          `Stage '${stage.id}' needs buffer. Fix: add buffer: { capacity: <units> }.`,
        );
      if (stage.release && !stageIds.has(stage.release.after_stage))
        issue(
          ["stages", i, "release", "after_stage"],
          `Unknown stage '${stage.release.after_stage}'.`,
        );
      if (stage.mode === "rate" && stage.trailer && !stage.from?.length)
        issue(
          ["stages", i, "trailer"],
          "A trailer dock consumes material and cannot be the source.",
        );
      if (
        stage.mode === "rate" &&
        stage.trailer &&
        flow.stages.some((other) => other.from?.includes(stage.id))
      )
        issue(
          ["stages", i, "trailer"],
          `Stage '${stage.id}' has a trailer but feeds other stages. Fix: a trailer dock is the end of the flow; remove it or the stages after it.`,
        );
      if (stage.mode === "rate" && stage.stations.length !== 1)
        issue(
          ["stages", i, "stations"],
          `Rate stage '${stage.id}' lists ${stage.stations.length} stations. A rate stage runs one station; model parallel lines as sibling stages with the same 'from'.`,
        );
      if (stage.mode === "hold" && stage.stations.length !== 1)
        issue(
          ["stages", i, "stations"],
          "A hold stage is one room. Fix: list exactly one station.",
        );
    });
    const next = new Map(flow.stages.map((s) => [s.id, [] as string[]]));
    for (const s of flow.stages) for (const f of s.from ?? []) next.get(f)?.push(s.id);
    const cuts = flow.stages.filter((s) => s.mode === "batch" && s.machining);
    const gauges = flow.stages.filter((s) => s.mode === "batch" && s.inspection);
    if (cuts.length || gauges.length) {
      const cut = cuts[0];
      const gauge = gauges[0];
      if (!flow.serials || cuts.length !== 1 || gauges.length !== 1 || cut === gauge)
        issue(
          ["stages"],
          "Dimensional inspection requires serials. Fix: enable serials and configure exactly one machining stage and one separate inspection stage.",
        );
      if (cut?.mode === "batch" && cut.machining) {
        const codes = cut.machining.recipes.map((r) => r.product);
        if (
          codes.length !== products.size ||
          new Set(codes).size !== products.size ||
          codes.some((code) => !products.has(code))
        )
          issue(["stages"], "Invalid machining recipes. Fix: provide one recipe per product.");
        const seen = new Set<string>();
        let id = next.get(cut.id)?.[0];
        while (id && !seen.has(id)) {
          seen.add(id);
          id = next.get(id)?.[0];
        }
        if (gauge && !seen.has(gauge.id))
          issue(
            ["stages"],
            "Inspection needs a machined piece. Fix: route machining upstream of inspection.",
          );
      }
    }
    if (flow.serials) {
      const stations = new Set<string>();
      flow.stages.forEach((stage, i) => {
        const [station] = stage.stations;
        const path = ["stages", i];
        if (stage.mode !== "batch" || stage.take !== 1 || stage.emit !== 1)
          issue(
            path,
            "Serial tracking requires batch cycles. Fix: use mode: batch, take: 1 and emit: 1.",
          );
        if (!station || stage.stations.length !== 1 || stations.has(station))
          issue(
            [...path, "stations"],
            "Serial tracking requires one distinct station per stage. Fix: list one unused asset id.",
          );
        if (station) stations.add(station);
        if (
          (stage.from?.length ?? 0) > 1 ||
          (next.get(stage.id)?.length ?? 0) > 1 ||
          stage.products
        )
          issue(
            path,
            "Serial tracking requires one linear path. Fix: remove splits, merges and product filters.",
          );
        if (stage.release || stage.buffer?.seed || stage.buffer?.expiry_s)
          issue(
            path,
            "Serial tracking requires empty FIFO buffers. Fix: remove release, seed and expiry_s.",
          );
        if (stage.buffer && !Number.isSafeInteger(stage.buffer.capacity))
          issue(
            [...path, "buffer", "capacity"],
            "Serial buffers hold whole pieces. Fix: use a positive integer capacity.",
          );
      });
    }
    const state = new Map<string, "open" | "done">();
    const cyclic = (id: string): boolean => {
      if (state.get(id) === "open") return true;
      if (state.get(id) === "done") return false;
      state.set(id, "open");
      const found = (next.get(id) ?? []).some(cyclic);
      state.set(id, "done");
      return found;
    };
    if (flow.stages.some((s) => cyclic(s.id)))
      issue(["stages"], "Stages form a cycle. Fix: material must flow one way from the source.");
  });

/**
 * Flow stations must be explicit single assets, belong to one stage of one flow, and never also
 * be a line-flow station. `ids` are the template's explicit count-1 ids; `lineStations` its line
 * flow stations.
 */
function checkPlantFlowStations(
  template: { readonly flows?: readonly PlantFlow[] | undefined },
  ids: ReadonlySet<string>,
  lineStations: ReadonlySet<string>,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  const names = new Set<string>();
  for (const [fi, flow] of (template.flows ?? []).entries()) {
    if (names.has(flow.name))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["flows", fi, "name"],
        message: `Flow name '${flow.name}' repeats. Fix: give each flow a unique name.`,
      });
    names.add(flow.name);
    if (flow.power_available && !ids.has(flow.power_available.asset))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["flows", fi, "power_available", "asset"],
        message: `Unknown feeder '${flow.power_available.asset}'. Fix: use an explicit asset id with count: 1.`,
      });
    for (const [si, stage] of flow.stages.entries())
      for (const [i, id] of stage.stations.entries()) {
        if (!ids.has(id) || lineStations.has(id) || seen.has(id))
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["flows", fi, "stages", si, "stations", i],
            message: `Invalid flow station '${id}'. Fix: reference an explicit asset id with count: 1 that no line flow and no other stage uses.`,
          });
        seen.add(id);
      }
  }
}

/** Every station id a set of flows names, for uniqueness checks against line flows. */
function plantFlowStationIds(flows: readonly PlantFlow[] | undefined): string[] {
  return (flows ?? []).flatMap((f) => f.stages.flatMap((s) => s.stations));
}

type PlantFlow = z.infer<typeof PlantFlowSchema>;
type PlantStage = z.infer<typeof PlantStageSchema>;
type PlantProduct = z.infer<typeof PlantProductSchema>;

export type { PlantFlow, PlantProduct, PlantStage };
export { checkPlantFlowStations, PlantFlowSchema, PlantStageSchema, plantFlowStationIds };
