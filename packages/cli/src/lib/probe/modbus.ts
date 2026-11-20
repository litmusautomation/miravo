import { createConnection, type Socket } from "node:net";
import { dataTypeToModbus, type RegisterTypeInfo, readFromBuffer } from "@miravo/modbus";
import { MemberDataTypeSchema } from "@miravo/shared";
import { z } from "zod";
import {
  abortable,
  deadlineOutcome,
  failure,
  ProbeError,
  pendingResult,
  sampleDelay,
  VERIFIED,
} from "./result.ts";
import type { MemberProbeResult, ProbeClient } from "./types.ts";

const addressSchema = z.object({
  address: z.number().int().min(0).max(65535),
  count: z.number().int().min(1).max(2),
  registerType: z.enum(["float32", "int32", "uint32", "uint16", "boolean"]),
  access: z.enum(["ro", "rw"]),
});

function invalidResponse(): ProbeError {
  return new ProbeError(
    failure(
      "INVALID_PROTOCOL_RESPONSE",
      2,
      "Invalid Modbus TCP response (MBAP, function, exception or byte count).",
      "Check the live register map and listener with a Modbus application client.",
    ),
  );
}

async function readRegisters(
  socket: Socket,
  transaction: number,
  unitId: number,
  address: number,
  type: RegisterTypeInfo,
  signal: AbortSignal,
): Promise<number | boolean> {
  const request = Buffer.alloc(12);
  request.writeUInt16BE(transaction, 0);
  request.writeUInt16BE(6, 4);
  request[6] = unitId;
  request[7] = 3;
  request.writeUInt16BE(address, 8);
  request.writeUInt16BE(type.registerCount, 10);
  const frame = await new Promise<Buffer>((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      signal.removeEventListener("abort", onAbort);
    };
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onError = () =>
      fail(
        new ProbeError(
          failure(
            "CONNECTION_FAILED",
            2,
            "Modbus connection failed during a read.",
            "Check listener readiness and retry.",
          ),
        ),
      );
    const onClose = () => onError();
    const onAbort = () => fail(new ProbeError(deadlineOutcome()));
    const onData = (data: Buffer) => {
      buffered = Buffer.concat([buffered, data]);
      if (buffered.length < 6) return;
      const length = buffered.readUInt16BE(4);
      if (length < 3 || length > 254) {
        fail(invalidResponse());
        return;
      }
      if (buffered.length < length + 6) return;
      if (buffered.length !== length + 6) {
        fail(invalidResponse());
        return;
      }
      cleanup();
      resolve(buffered);
    };
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    else if (socket.destroyed) onClose();
    else socket.write(request);
  });
  if (frame.readUInt16BE(0) !== transaction || frame.readUInt16BE(2) !== 0 || frame[6] !== unitId)
    throw invalidResponse();
  if (frame[7] === 0x83) throw invalidResponse();
  if (
    frame[7] !== 3 ||
    frame[8] !== type.registerCount * 2 ||
    frame.length !== 9 + type.registerCount * 2
  )
    throw invalidResponse();
  const value = readFromBuffer(frame, 9, type.encoding);
  if (typeof value === "number" && !Number.isFinite(value)) throw invalidResponse();
  return value;
}

export const probeModbus: ProbeClient = async (context) => {
  if (context.protocol !== "modbus") throw new Error("Modbus client requires modbus context");
  const results = context.selections.map(pendingResult);
  const reads: { result: MemberProbeResult; address: number; type: RegisterTypeInfo }[] = [];
  for (const [index, selection] of context.selections.entries()) {
    const result = results[index];
    if (!result) continue;
    const map = addressSchema.safeParse(selection.address);
    const declared = MemberDataTypeSchema.safeParse(selection.tag.dataType);
    const type = declared.success ? dataTypeToModbus(declared.data) : null;
    if (
      !map.success ||
      !type ||
      type.encoding !== map.data.registerType ||
      type.registerCount !== map.data.count ||
      map.data.address + map.data.count > 65536
    ) {
      result.outcome = failure(
        "INVALID_COVERAGE",
        3,
        "Member has no compatible Modbus holding-register mapping.",
        "Use a mapped non-String member and inspect the current manifest.",
      );
    } else reads.push({ result, address: map.data.address, type });
  }
  if (reads.length === 0) return results;
  const socket = createConnection({ host: context.host, port: context.port });
  socket.on("error", () => {});
  const destroy = () => socket.destroy();
  context.signal.addEventListener("abort", destroy, { once: true });
  try {
    await abortable(
      new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", () =>
          reject(
            new ProbeError(
              failure(
                "CONNECTION_FAILED",
                2,
                "Could not connect to the Modbus listener.",
                "Check the actual bound port and listener readiness, then retry.",
              ),
            ),
          ),
        );
      }),
      context.signal,
    );
    let transaction = 0;
    for (let sample = 0; sample < context.samples; sample++) {
      if (sample > 0) await sampleDelay(context);
      for (const read of reads) {
        if (read.result.outcome.code === "VERIFIED") continue;
        try {
          const value = await readRegisters(
            socket,
            transaction++ % 65536,
            context.config.unitId,
            read.address,
            read.type,
            context.signal,
          );
          read.result.observations.push({
            value,
            receivedAt: new Date().toISOString(),
            sourceKind: "read",
          });
          if (read.result.observations.length === context.samples) read.result.outcome = VERIFIED;
        } catch (error) {
          if (!(error instanceof ProbeError)) throw error;
          read.result.outcome = error.outcome;
          socket.destroy();
          throw error;
        }
      }
    }
  } catch (error) {
    if (!(error instanceof ProbeError)) throw error;
    const outcome = error.outcome;
    for (const { result } of reads)
      if (result.observations.length < context.samples) result.outcome = outcome;
  } finally {
    context.signal.removeEventListener("abort", destroy);
    socket.destroy();
  }
  return results;
};
