import { isIP } from "node:net";
import { isScalarCompatibleWithDataType, MemberDataTypeSchema } from "@miravo/shared";
import { z } from "zod";
import {
  abortable,
  deadlineOutcome,
  errorOutcome,
  failure,
  ProbeError,
  pendingResult,
  remainingMs,
  sampleDelay,
  VERIFIED,
} from "./result.ts";
import type { MemberProbeResult, ProbeClient } from "./types.ts";

const addressSchema = z.object({
  dbNumber: z.number().int().min(1).max(65535),
  byteOffset: z.number().int().min(0).max(65535),
  byteLength: z.number().int().positive(),
  address: z.string(),
  dataType: MemberDataTypeSchema,
  access: z.enum(["read", "readwrite"]),
});

const layout = {
  Boolean: { type: "X", length: 1, suffix: ".0" },
  Int32: { type: "DINT", length: 4, suffix: "" },
  UInt16: { type: "WORD", length: 2, suffix: "" },
  UInt32: { type: "DWORD", length: 4, suffix: "" },
  Float: { type: "REAL", length: 4, suffix: "" },
  Double: { type: "LREAL", length: 8, suffix: "" },
  String: { type: "STRING", length: 256, suffix: ".254" },
} as const;

export const probeS7: ProbeClient = async (context) => {
  if (context.protocol !== "s7") throw new Error("S7 client requires s7 context");
  const results = context.selections.map(pendingResult);
  const host = context.host.toLowerCase();
  const url = URL.canParse(context.endpoint) ? new URL(context.endpoint) : undefined;
  if (
    !(host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."))) ||
    !url ||
    url.protocol !== "s7:" ||
    url.hostname.replace(/^\[|\]$/g, "").toLowerCase() !== host ||
    !Number.isInteger(context.port) ||
    context.port < 1 ||
    context.port > 65535 ||
    Number(url.port) !== context.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    context.config.rack !== 0 ||
    context.config.slot !== 2
  ) {
    for (const result of results)
      result.outcome = failure(
        "UNSUPPORTED_PROBE_TARGET",
        1,
        "Only managed loopback classic S7 listeners using rack 0/slot 2 can be probed.",
        "Verify other targets using an S7 application client; this probe collected no evidence.",
      );
    return results;
  }
  const reads: { result: MemberProbeResult; address: string; dataType: keyof typeof layout }[] = [];
  for (const [index, selection] of context.selections.entries()) {
    const result = results[index];
    if (!result) continue;
    const map = addressSchema.safeParse(selection.address);
    const encoding = map.success ? layout[map.data.dataType] : undefined;
    if (
      !map.success ||
      !encoding ||
      map.data.dataType !== selection.tag.dataType ||
      map.data.byteLength !== encoding.length ||
      map.data.byteOffset + encoding.length > 65536 ||
      map.data.address !==
        `DB${map.data.dbNumber},${encoding.type}${map.data.byteOffset}${encoding.suffix}`
    ) {
      result.outcome = failure(
        "INVALID_COVERAGE",
        3,
        "Member has no compatible classic S7 scalar mapping.",
        "Inspect the current manifest; use the declared DB, byte offset, scalar type and complete scalar length.",
      );
    } else reads.push({ result, address: map.data.address, dataType: map.data.dataType });
  }
  if (!reads.length) return results;
  let ownedClient: import("nodes7").default | undefined;
  let closed = false;
  const close = () => {
    const client = ownedClient;
    if (!client || closed) return;
    closed = true;
    // nodes7 dropConnection leaves a 2.5s close fallback and its close handler
    // installs a 3.5s reset timer. Stop reconnects, then clear read/reset timers
    // and destroy only this client's socket using its cleanup API.
    client.dropConnection(() => {});
    if (client.isoclient) client.resetNow();
    client.connectionCleanup();
    clearTimeout(client.dropConnectionTimer);
  };
  const onAbort = () => {
    close();
  };
  context.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const { default: Nodes7 } = await abortable(import("nodes7"), context.signal);
    const client = new Nodes7({ silent: true });
    ownedClient = client;
    await abortable(
      new Promise<void>((resolve, reject) => {
        if (context.signal.aborted) {
          reject(new ProbeError(deadlineOutcome()));
          return;
        }
        client.initiateConnection(
          {
            host: context.host,
            port: context.port,
            rack: context.config.rack,
            slot: context.config.slot,
            timeout: remainingMs(context.deadline),
          },
          (error) =>
            error
              ? reject(
                  new ProbeError(
                    failure(
                      "CONNECTION_FAILED",
                      2,
                      "Could not connect to the classic S7 listener.",
                      "Check the actual listener port and rack 0/slot 2 with an S7 application client.",
                    ),
                  ),
                )
              : resolve(),
        );
      }),
      context.signal,
    );
    client.addItems(reads.map((read) => read.address));
    for (let sample = 0; sample < context.samples; sample++) {
      if (!reads.some(({ result }) => result.outcome.code === "INSUFFICIENT_OBSERVATIONS")) break;
      if (sample > 0) await sampleDelay(context);
      remainingMs(context.deadline);
      if (context.signal.aborted) throw new ProbeError(deadlineOutcome());
      const values = await abortable(
        new Promise<Record<string, unknown>>((resolve) => {
          client.readAllItems((_bad, values) => resolve(values));
        }),
        context.signal,
      );
      const receivedAt = new Date().toISOString();
      for (const { result, address, dataType } of reads) {
        if (result.outcome.code !== "INSUFFICIENT_OBSERVATIONS") continue;
        // A bad nodes7 item is returned as a string (also legal STRING data).
        // Consult per-item quality rather than the batch flag or value text.
        const quality = client.findItem(address)?.quality;
        const value = values[address];
        if (
          quality !== "OK" ||
          (typeof value !== "number" && typeof value !== "boolean" && typeof value !== "string") ||
          !isScalarCompatibleWithDataType(value, dataType) ||
          (dataType === "String" &&
            (String(value).length > 254 || [...String(value)].some((c) => c.charCodeAt(0) > 255)))
        ) {
          result.outcome = failure(
            "INVALID_PROTOCOL_RESPONSE",
            2,
            `S7 item ${address} returned quality ${typeof quality === "string" ? quality : "missing"} or an incompatible scalar.`,
            "Check the DB mapping and item quality with an S7 application client.",
          );
          continue;
        }
        result.observations.push({ value, receivedAt, sourceKind: "read", quality });
        if (result.observations.length === context.samples) result.outcome = VERIFIED;
      }
    }
  } catch (error) {
    const outcome = errorOutcome(error);
    for (const { result } of reads)
      if (result.outcome.code === "INSUFFICIENT_OBSERVATIONS") result.outcome = outcome;
  } finally {
    context.signal.removeEventListener("abort", onAbort);
    close();
  }
  return results;
};
