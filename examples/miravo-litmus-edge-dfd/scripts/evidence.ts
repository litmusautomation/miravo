import { z } from "zod";

const id = z.string().min(1);
const instant = z.iso.datetime();
const key = { asset: id, signal: id };

export const signalSchema = z.strictObject({
  ...key,
  displayTag: id,
  equipment: id,
  path: id,
  unit: id.nullable(),
  protocol: z.enum(["opcua", "s7", "modbus", "mqtt"]),
  route: id,
  update: z.enum(["periodic", "on-change"]),
  heartbeatMs: z.int().positive().nullable(),
});

const header = {
  version: z.literal(1),
  origin: z.literal("miravo:acme-detroit"),
  runId: z.uuid(),
  startedAt: instant,
  clock: z.enum(["live", "accelerated", "fixture"]),
};

export const catalogSchema = z
  .strictObject({
    ...header,
    signals: z.array(signalSchema).min(1),
  })
  .refine(
    ({ signals }) =>
      new Set(signals.map(({ asset, signal }) => JSON.stringify([asset, signal]))).size ===
      signals.length,
    "Duplicate asset and signal. Publish one route per Detroit signal.",
  );

const sample = {
  ...key,
  sourceAt: instant.nullable(),
  observedAt: instant,
  ingestedAt: instant,
  provenance: z.enum(["miravo", "protocol", "edge"]),
};

export const observationSchema = z.discriminatedUnion("quality", [
  z.strictObject({
    ...sample,
    quality: z.literal("good"),
    value: z.union([z.number(), z.boolean(), z.string()]),
  }),
  z.strictObject({
    ...sample,
    quality: z.enum(["warming", "missing", "bad", "stale"]),
    value: z.null(),
  }),
]);

export const transitionSchema = z.strictObject({
  eventId: id,
  transitionId: id,
  asset: id,
  state: id,
  phase: z.enum(["open", "close"]),
  occurredAt: instant,
  ingestedAt: instant,
});

export const recordingSchema = z
  .strictObject({
    catalog: catalogSchema,
    observations: z.array(observationSchema),
    transitions: z.array(transitionSchema),
  })
  .superRefine(({ catalog, observations, transitions }, ctx) => {
    const assets = new Set(catalog.signals.map(({ asset }) => asset));
    for (const [index, transition] of transitions.entries()) {
      if (!assets.has(transition.asset)) {
        ctx.addIssue({
          code: "custom",
          path: ["transitions", index, "asset"],
          message: "Add the transition asset to this run's catalog.",
        });
      }
    }
    const signals = new Map(
      catalog.signals.map((entry) => [JSON.stringify([entry.asset, entry.signal]), entry]),
    );
    for (const [index, reading] of observations.entries()) {
      const signal = signals.get(JSON.stringify([reading.asset, reading.signal]));
      const path = ["observations", index];
      if (!signal) {
        ctx.addIssue({
          code: "custom",
          path,
          message: "Add the observed signal to this run's catalog.",
        });
      } else if (
        signal.protocol !== "opcua" &&
        reading.provenance !== "miravo" &&
        reading.sourceAt !== null
      ) {
        ctx.addIssue({
          code: "custom",
          path,
          message: "Plain MQTT and register values have no source clock. Use observedAt.",
        });
      }
    }
  });

export type Recording = z.infer<typeof recordingSchema>;
export type Observation = z.infer<typeof observationSchema>;
export type Signal = z.infer<typeof signalSchema>;
