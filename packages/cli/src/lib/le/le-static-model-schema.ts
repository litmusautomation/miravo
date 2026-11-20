import type { AssetModel, ModelSchema } from "@miravo/shared";

export function toModelSchema(model: AssetModel): ModelSchema {
  const parameters: Record<
    string,
    { type: string; default: number | string | boolean; unit?: string }
  > = {};

  if (model.parameters) {
    for (const [name, def] of Object.entries(model.parameters)) {
      parameters[name] = {
        type: def.type,
        default: def.default,
        ...(def.unit ? { unit: def.unit } : {}),
      };
    }
  }

  const members: Record<string, ModelSchema["members"][string]> = {};
  for (const [name, def] of Object.entries(model.members)) {
    const rawDefault = def.default;

    members[name] = {
      kind: def.kind,
      dataType: def.data_type,
      access: def.access,
      unit: def.unit ?? null,
      euRange: "eu_range" in def ? (def.eu_range ?? null) : null,
      default:
        typeof rawDefault === "number" ||
        typeof rawDefault === "string" ||
        typeof rawDefault === "boolean"
          ? rawDefault
          : null,
    };
  }

  const methods: Record<string, ModelSchema["methods"][string]> = {};
  if (model.methods) {
    for (const [name, def] of Object.entries(model.methods)) {
      methods[name] = {
        description: def.description ?? null,
        inputArguments: def.input_arguments
          ? Object.entries(def.input_arguments).map(([argName, arg]) => ({
              name: argName,
              dataType: arg.data_type,
              description: arg.description ?? null,
            }))
          : [],
        outputArguments: def.output_arguments
          ? Object.entries(def.output_arguments).map(([argName, arg]) => ({
              name: argName,
              dataType: arg.data_type,
              description: arg.description ?? null,
            }))
          : [],
      };
    }
  }

  return {
    name: model.model.name,
    description: model.model.description ?? null,
    parameters,
    members,
    methods,
    faults: model.faults?.map((fault) => fault.name) ?? [],
    lifecycle: model.lifecycle
      ? {
          stages: model.lifecycle.stages.map((stage) => stage.name),
          totalHours: model.lifecycle.stages.reduce(
            (sum, stage) => sum + stage.duration_hours[1],
            0,
          ),
        }
      : null,
  };
}
