import type { AssetGraphSnapshot, MemberScalar } from "@miravo/shared";
import type { IPublishPacket } from "mqtt";
import { commandValue, decodePayload, type SparkplugPayload } from "./payload.ts";

function readCommand(bytes: Buffer, packet: IPublishPacket): SparkplugPayload | undefined {
  if (packet.retain || bytes.length > 1_048_576) return;
  let payload: SparkplugPayload;
  try {
    payload = decodePayload(bytes);
  } catch {
    return;
  }
  if (
    payload.seq !== undefined ||
    (payload.timestamp !== undefined &&
      (!Number.isSafeInteger(payload.timestamp) || payload.timestamp < 0))
  )
    return;
  return payload;
}

export function isRebirth(bytes: Buffer, packet: IPublishPacket): boolean {
  return (
    readCommand(bytes, packet)?.metrics?.some(
      (metric) =>
        metric.name === "Node Control/Rebirth" && commandValue(metric, "Boolean") === true,
    ) === true
  );
}

interface CommandContext {
  readonly topic: string;
  readonly nodeTopic: string;
  readonly devicePrefix: string;
  readonly bytes: Buffer;
  readonly packet: IPublishPacket;
  readonly snapshot: AssetGraphSnapshot;
  readonly devices: ReadonlyMap<string, unknown>;
  readonly write: (asset: string, name: string, value: MemberScalar) => { success: boolean };
  readonly reject: () => void;
  readonly rebirth: () => Promise<void>;
  readonly sync: () => Promise<void>;
}

export async function processCommand(context: CommandContext): Promise<void> {
  const payload = readCommand(context.bytes, context.packet);
  if (!payload) {
    context.reject();
    return;
  }
  if (context.topic === context.nodeTopic) {
    for (const metric of payload.metrics ?? []) {
      if (metric.name === "Node Control/Rebirth" && commandValue(metric, "Boolean") === true)
        await context.rebirth();
      else context.reject();
    }
    return;
  }
  if (!context.topic.startsWith(context.devicePrefix)) return;
  const id = context.topic.slice(context.devicePrefix.length);
  const asset = context.snapshot.assets.get(id);
  if (!asset || !context.devices.has(id)) {
    context.reject();
    return;
  }
  for (const metric of payload.metrics ?? []) {
    const name = metric.name;
    const definition = name === undefined ? undefined : asset.memberDefs.get(name);
    const value = definition === undefined ? undefined : commandValue(metric, definition.dataType);
    if (name === undefined || !definition || definition.access === "read" || value === undefined) {
      context.reject();
      continue;
    }
    if (!context.write(id, name, value).success) context.reject();
  }
  await context.sync();
}
