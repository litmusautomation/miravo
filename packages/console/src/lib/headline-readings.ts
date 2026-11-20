import type { ModelSchema } from "@miravo/shared";

interface HeadlineReading {
  readonly member: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
}

const NON_NUMERIC = new Set(["Boolean", "String"]);
const COMMAND_SUFFIX = /_(command|reference|setpoint|sp|target)$/;

const PER_UNIT = "pu";

function headlineReadings(schema: ModelSchema | undefined, count = 2): HeadlineReading[] {
  if (!schema) return [];
  const candidates: HeadlineReading[] = [];
  for (const [member, def] of Object.entries(schema.members)) {
    if (def.kind !== "variable" || def.access !== "read") continue;
    if (NON_NUMERIC.has(def.dataType) || COMMAND_SUFFIX.test(member)) continue;
    if (!def.unit || !def.euRange || def.euRange[1] <= def.euRange[0]) continue;
    candidates.push({ member, unit: def.unit, min: def.euRange[0], max: def.euRange[1] });
  }
  return [
    ...candidates.filter((r) => r.unit !== PER_UNIT),
    ...candidates.filter((r) => r.unit === PER_UNIT),
  ].slice(0, count);
}

export type { HeadlineReading };
export { headlineReadings };
