import type { AssetNodeSnapshot, MemberDataType, MemberScalar } from "@miravo/shared";
import protobuf from "protobufjs";
import { SPARKPLUG_PROTO } from "./proto.ts";

const payloadType = protobuf
  .parse(SPARKPLUG_PROTO)
  .root.lookupType("org.eclipse.tahu.protobuf.Payload");
const TYPES: Record<MemberDataType, number> = {
  Int32: 3,
  UInt16: 6,
  UInt32: 7,
  Float: 9,
  Double: 10,
  Boolean: 11,
  String: 12,
};

export interface SparkplugMetric {
  name?: string;
  timestamp?: number;
  datatype?: number;
  alias?: number;
  isNull?: boolean;
  intValue?: number;
  longValue?: number;
  floatValue?: number;
  doubleValue?: number;
  booleanValue?: boolean;
  stringValue?: string;
  properties?: { keys: string[]; values: { type: number; intValue: number }[] };
}
export interface SparkplugPayload {
  timestamp?: number;
  seq?: number;
  metrics?: SparkplugMetric[];
}

export function encodePayload(payload: SparkplugPayload): Buffer {
  const error = payloadType.verify(payload);
  if (error) throw new Error(`Invalid Sparkplug payload: ${error}. Fix the metric mapping.`);
  return Buffer.from(payloadType.encode(payloadType.create(payload)).finish());
}
export function decodePayload(bytes: Uint8Array): SparkplugPayload {
  return payloadType.toObject(payloadType.decode(bytes), { longs: Number }) as SparkplugPayload;
}
export function bdSeqMetric(value: number): SparkplugMetric {
  return { name: "bdSeq", datatype: 4, longValue: value, timestamp: Date.now() };
}

export function deviceMetrics(asset: AssetNodeSnapshot, birth: boolean): SparkplugMetric[] {
  const timestamp = Date.now();
  const metrics: SparkplugMetric[] = [];
  for (const [name, definition] of asset.memberDefs) {
    const member = asset.members.get(name);
    if (!member)
      throw new Error(
        `Missing Sparkplug value ${asset.id}/${name}. Initialize this member before exposing the asset.`,
      );
    const metric: SparkplugMetric = { name, timestamp };
    if (birth) metric.datatype = TYPES[definition.dataType];
    metric.properties = {
      keys: ["Quality"],
      values: [{ type: 3, intValue: member.quality === "good" ? 192 : 0 }],
    };
    assignValue(metric, definition.dataType, member.value);
    metrics.push(metric);
  }
  return metrics;
}

function assignValue(metric: SparkplugMetric, type: MemberDataType, value: MemberScalar): void {
  switch (type) {
    case "Boolean":
      if (typeof value !== "boolean") break;
      metric.booleanValue = value;
      return;
    case "String":
      if (typeof value !== "string" || !value.isWellFormed())
        throw new Error(
          `Invalid UTF-8 String value for Sparkplug metric ${metric.name}. Supply a string with no unpaired Unicode surrogates.`,
        );
      metric.stringValue = value;
      return;
    case "Int32":
    case "UInt16":
    case "UInt32": {
      const min = type === "Int32" ? -2_147_483_648 : 0;
      const max = type === "Int32" ? 2_147_483_647 : type === "UInt16" ? 65_535 : 4_294_967_295;
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
        break;
      metric.intValue = value >>> 0;
      return;
    }
    case "Float":
    case "Double":
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (type === "Float" && !Number.isFinite(Math.fround(value)))
      )
        break;
      if (type === "Float") metric.floatValue = value;
      else metric.doubleValue = value;
      return;
    default: {
      const exhaustive: never = type;
      throw new Error(`Unsupported Sparkplug type ${exhaustive}. Use a scalar member type.`);
    }
  }
  throw new Error(
    `Invalid ${type} value for Sparkplug metric ${metric.name}. Supply a finite value in the declared type's range.`,
  );
}

export function commandValue(
  metric: SparkplugMetric,
  type: MemberDataType,
): MemberScalar | undefined {
  if (
    metric.isNull ||
    metric.alias !== undefined ||
    (metric.datatype !== undefined && metric.datatype !== TYPES[type])
  )
    return;
  const fields = [
    "intValue",
    "longValue",
    "floatValue",
    "doubleValue",
    "booleanValue",
    "stringValue",
  ] as const;
  if (fields.filter((field) => metric[field] !== undefined).length !== 1) return;
  switch (type) {
    case "Int32":
      return metric.intValue === undefined ? undefined : metric.intValue | 0;
    case "UInt16":
    case "UInt32":
      return metric.intValue;
    case "Float":
      return metric.floatValue;
    case "Double":
      return metric.doubleValue;
    case "Boolean":
      return metric.booleanValue;
    case "String":
      return metric.stringValue;
    default: {
      const exhaustive: never = type;
      return exhaustive;
    }
  }
}

export function metricFingerprint(metric: SparkplugMetric): string {
  const { timestamp: _timestamp, datatype: _datatype, ...value } = metric;
  return JSON.stringify(value);
}
