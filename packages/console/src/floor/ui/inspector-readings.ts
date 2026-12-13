import type { MemberScalar, ModelSchema } from "@miravo/shared";
import { type HeadlineReading, headlineReadings } from "@/lib/headline-readings";

const GAS = ["flow_m3h", "totalized_m3", "gas_pressure_mbar", "gas_temperature_degc"];
const ELECTRIC = [
  "power_kw",
  "energy_kwh",
  "demand_kw",
  "mean_voltage_v",
  "frequency_hz",
  "power_factor",
];
const LIMIT = 6;

export interface InspectorReading extends Pick<HeadlineReading, "member" | "unit"> {
  readonly range: readonly [number, number] | null;
}

export function inspectorReadings(
  schema: ModelSchema | undefined,
  headline: readonly string[],
  mediumGas?: MemberScalar,
): InspectorReading[] {
  if (!schema) return [];
  let names: readonly string[];
  if (schema.name === "utility-meter") {
    if (mediumGas === undefined) return [];
    names = mediumGas === 1 ? GAS : ELECTRIC;
  } else if (schema.name === "storage-tank") {
    names = [...headline, "net_flow", "leak_lps", "spill_lps"];
  } else {
    names = [...headline, ...headlineReadings(schema, LIMIT).map((r) => r.member)];
  }
  const readings: InspectorReading[] = [];
  for (const member of new Set(names)) {
    const def = schema.members[member];
    if (!def || def.dataType === "Boolean" || def.dataType === "String") continue;
    readings.push({ member, unit: def.unit ?? "", range: def.euRange });
    if (readings.length === LIMIT) break;
  }
  return readings;
}
