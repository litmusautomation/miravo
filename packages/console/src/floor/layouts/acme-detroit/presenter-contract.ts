import { z } from "zod";

const mode = z.enum(["guided", "free", "unattended"]);
const drill = z.enum(["air", "mqtt", "cooling"]);
const identity = { runId: z.uuid(), requestId: z.uuid() };
const bound = { ...identity, sessionId: z.uuid() };
const command = z.discriminatedUnion("action", [
  z.strictObject({ ...identity, action: z.literal("start"), mode, drill }),
  z.strictObject({ ...bound, action: z.enum(["trigger", "cancel", "restore"]) }),
  z.strictObject({
    ...bound,
    action: z.literal("approve"),
    proposalId: z.uuid(),
    asset: z.literal("compressor-001"),
  }),
]);
const time = z.int().nonnegative();
const state = z.strictObject({
  enabled: z.boolean(),
  ownsSession: z.boolean(),
  serverTime: time,
  runId: z.uuid().nullable(),
  mqtt: z.boolean(),
  session: z
    .strictObject({
      runId: z.uuid(),
      sessionId: z.uuid(),
      operator: z.string(),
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
      startedAt: time,
      expiresAt: time,
      triggeredAt: time.nullable(),
      restoredAt: time.nullable(),
      proposalId: z.uuid().nullable(),
      approvalExpiresAt: time.nullable(),
      service: z.enum(["proposed", "acknowledged", "verified", "cancelled"]).nullable(),
      pressureBar: z.number().nullable(),
      baselineBar: z.number().nullable(),
      reason: z.string(),
    })
    .nullable(),
});
const shared = {
  path: "/api/detroit/presenter",
  auth: "required",
  description: "Detroit drills",
  response: { kind: "json", schema: state },
} as const;
export const AdminRoutes = {
  detroitPresenter: { ...shared, method: "GET", operationId: "detroitPresenter" },
  detroitPresenterCommand: {
    ...shared,
    method: "POST",
    operationId: "detroitPresenterCommand",
    body: command,
  },
} as const;
export type DetroitPresenterState = z.infer<typeof state>;
export type DetroitPresenterCommand = z.infer<typeof command>;
