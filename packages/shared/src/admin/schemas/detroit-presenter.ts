import "../zod-openapi.ts";
import { z } from "zod";

const identity = { runId: z.uuid(), requestId: z.uuid() };
const bound = { ...identity, sessionId: z.uuid() };
const mode = z.enum(["guided", "free", "unattended"]);
const drill = z.enum(["air", "mqtt", "cooling"]);

export const DetroitPresenterCommandSchema = z
  .discriminatedUnion("action", [
    z.strictObject({ ...identity, action: z.literal("start"), mode, drill }),
    z.strictObject({ ...bound, action: z.enum(["trigger", "cancel", "restore"]) }),
    z.strictObject({
      ...bound,
      action: z.literal("approve"),
      proposalId: z.uuid(),
      asset: z.literal("compressor-001"),
    }),
  ])
  .openapi("DetroitPresenterCommand");

const timestamp = z.int().nonnegative();
const session = z.strictObject({
  runId: z.uuid(),
  sessionId: z.uuid(),
  operator: z.string().min(1).max(128),
  mode,
  drill,
  phase: z.enum([
    "normal",
    "active",
    "recovering",
    "complete",
    "cancelled",
    "expired",
    "interrupted",
  ]),
  startedAt: timestamp,
  expiresAt: timestamp,
  triggeredAt: timestamp.nullable(),
  restoredAt: timestamp.nullable(),
  proposalId: z.uuid().nullable(),
  approvalExpiresAt: timestamp.nullable(),
  service: z.enum(["proposed", "acknowledged", "verified", "cancelled"]).nullable(),
  pressureBar: z.number().nullable(),
  baselineBar: z.number().nullable(),
  reason: z.string(),
});

export const DetroitPresenterStateSchema = z
  .strictObject({
    enabled: z.boolean(),
    runId: z.uuid().nullable(),
    session: session.nullable(),
    mqtt: z.boolean(),
    ownsSession: z
      .boolean()
      .describe("Whether the requesting operator owns this presenter session."),
    serverTime: timestamp.describe("Server time at response in milliseconds since the Unix epoch."),
  })
  .openapi("DetroitPresenterState");

export type DetroitPresenterCommand = z.infer<typeof DetroitPresenterCommandSchema>;
export type DetroitPresenterState = z.infer<typeof DetroitPresenterStateSchema>;
