import type { AssetControls, AssetParameters, MethodDefinition } from "@miravo/shared";
import type { AssetNode } from "./asset-graph.ts";
import { activeReadOnlyGuard } from "./asset-runtime-writers.ts";
import type { CompiledModel } from "./model-compiler.ts";

/** Read authoritative runtime values and model contracts together for every discovery response. */
export function buildAssetControls(
  node: AssetNode,
  model: CompiledModel | undefined,
): {
  controls: AssetControls;
  parameters: AssetParameters;
} {
  const parameters: AssetParameters = {};
  for (const [name, definition] of Object.entries(model?.parameters ?? {})) {
    const value = node.parameters[name];
    if (value === undefined) continue;
    const numeric = definition.type === "float" || definition.type === "int";
    parameters[name] = {
      value,
      type: definition.type,
      settable: numeric,
      ...(definition.unit !== undefined ? { unit: definition.unit } : {}),
      ...(numeric && definition.min !== undefined ? { min: definition.min } : {}),
      ...(numeric && definition.max !== undefined ? { max: definition.max } : {}),
    };
  }
  function isWritable(name: string) {
    const member = node.memberDefs.get(name);
    return (
      member?.kind === "variable" &&
      !member.binding &&
      (member.access === "readwrite" || member.access === "write") &&
      !activeReadOnlyGuard(node, model?.membersByName.get(name))
    );
  }

  return {
    parameters,
    controls: {
      members: [...node.memberDefs]
        .filter(([name]) => isWritable(name))
        .map<AssetControls["members"][number]>(([name, member]) => ({
          name,
          dataType: member.dataType,
          ...(member.unit !== undefined ? { unit: member.unit } : {}),
          ...(member.euRange !== undefined
            ? { range: [member.euRange[0], member.euRange[1]] }
            : {}),
          ...(member.enumValues !== undefined ? { enum: [...member.enumValues] } : {}),
        })),
      methods: [...node.methodDefs].flatMap(([name, method]) =>
        method.runtime &&
        (method.runtime.type !== "set-members" ||
          method.runtime.writes.every(({ member }) => isWritable(member)))
          ? [
              {
                name,
                arguments: Object.fromEntries(method.inputArguments),
                runtime: method.runtime,
              },
            ]
          : [],
      ),
      faults: (model?.faults ?? []).map((fault) => ({
        name: fault.name,
        effects: fault.effects,
        ...(fault.production_effect !== undefined
          ? { productionEffect: fault.production_effect }
          : {}),
      })),
    },
  };
}

/** Preserve the legacy method metadata shape alongside executable control discovery. */
export function serializeMethodDef(def: MethodDefinition): {
  description: string | null;
  inputArguments: ReadonlyArray<{ name: string; dataType: string; description: string | null }>;
  outputArguments: ReadonlyArray<{ name: string; dataType: string; description: string | null }>;
} {
  return {
    description: def.description ?? null,
    inputArguments: [...def.inputArguments].map(([name, arg]) => ({
      name,
      dataType: arg.data_type,
      description: arg.description ?? null,
    })),
    outputArguments: [...def.outputArguments].map(([name, arg]) => ({
      name,
      dataType: arg.data_type,
      description: arg.description ?? null,
    })),
  };
}
