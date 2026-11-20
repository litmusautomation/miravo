import { isIP } from "node:net";
import { MemberDataTypeSchema } from "@miravo/shared";
import { z } from "zod";
import type { MemberProbeResult, ProbeObservation, ProbeOutcome } from "./types.ts";

export const OPCUA_WORKER_ARG = "--_miravo-opcua-probe-worker";

export function supportedOpcuaTarget(target: {
  endpoint: string;
  host: string;
  port: number;
  security: string;
}): boolean {
  const host = target.host.toLowerCase();
  const url = URL.canParse(target.endpoint) ? new URL(target.endpoint) : undefined;
  return (
    (host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."))) &&
    url !== undefined &&
    url.protocol === "opc.tcp:" &&
    url.hostname.replace(/^\[|\]$/g, "").toLowerCase() === host &&
    Number.isInteger(target.port) &&
    target.port > 0 &&
    target.port <= 65535 &&
    Number(url.port) === target.port &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    target.security === "none"
  );
}

export const OpcuaMemberSchema = z
  .object({
    asset: z.string().min(1),
    member: z.string().min(1),
    dataType: MemberDataTypeSchema,
    nodeId: z
      .string()
      .regex(/^ns=\d+;s=.+$/)
      .refine(
        (value) => !value.includes("\0") && Number(value.slice(3, value.indexOf(";"))) <= 65535,
      ),
  })
  .strict();

// Only this sanitized target and declared node selections cross the IPC boundary.
export const OpcuaRequestSchema = z
  .object({
    endpoint: z.string(),
    host: z.string(),
    port: z.number().int().min(1).max(65535),
    security: z.literal("none"),
    samples: z.number().int().positive().safe(),
    intervalMs: z.number().int().min(0).max(2147483647),
    deadline: z.number(),
    directory: z.string().min(1),
    members: z.array(OpcuaMemberSchema).min(1),
  })
  .strict()
  .refine(supportedOpcuaTarget);
export type OpcuaRequest = z.infer<typeof OpcuaRequestSchema>;

const observation = z
  .object({
    value: z.union([z.number(), z.string(), z.boolean()]),
    receivedAt: z.string().datetime(),
    sourceKind: z.literal("read"),
    protocolTimestamp: z.string().datetime().optional(),
    serverTimestamp: z.string().datetime().optional(),
    quality: z.string(),
  })
  .strict()
  .transform(
    ({ protocolTimestamp, serverTimestamp, ...base }): ProbeObservation => ({
      ...base,
      ...(protocolTimestamp === undefined ? {} : { protocolTimestamp }),
      ...(serverTimestamp === undefined ? {} : { serverTimestamp }),
    }),
  );
const outcome = z
  .object({
    code: z.enum([
      "VERIFIED",
      "INSUFFICIENT_OBSERVATIONS",
      "DEADLINE_EXCEEDED",
      "CONNECTION_FAILED",
      "INVALID_PROTOCOL_RESPONSE",
      "INTERNAL_ERROR",
    ]),
    exitCode: z.union([z.literal(0), z.literal(2), z.literal(4)]),
    message: z.string(),
    fix: z.string().optional(),
  })
  .strict()
  .transform(
    ({ fix, ...base }): ProbeOutcome => ({ ...base, ...(fix === undefined ? {} : { fix }) }),
  );
const result = z
  .object({
    asset: z.string(),
    member: z.string(),
    address: z.object({ nodeId: z.string() }).strict(),
    observations: z.array(observation),
    outcome,
  })
  .strict();

export const OpcuaEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready") }).strict(),
  z
    .object({
      kind: z.literal("member"),
      index: z.number().int().min(0),
      observation: observation.optional(),
      outcome,
    })
    .strict(),
  z.object({ kind: z.literal("final"), results: z.array(result) }).strict(),
]);
export type OpcuaWorkerEvent =
  | { kind: "ready" }
  | { kind: "member"; index: number; observation?: ProbeObservation; outcome: ProbeOutcome }
  | { kind: "final"; results: MemberProbeResult[] };
