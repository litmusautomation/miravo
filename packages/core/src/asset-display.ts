import type {
  AssetDisplay,
  InputBinding,
  InputBindings,
  InputPortDefinition,
  ResolvedInputBinding,
} from "@miravo/shared";
import { bindingList, MiravoError } from "@miravo/shared";

interface ModelDisplay {
  readonly headline?: readonly string[] | undefined;
}

/** The asset's display: the model's headline members. */
export function resolveDisplay(model: ModelDisplay | undefined): AssetDisplay {
  return { headline: [...(model?.headline ?? [])] };
}

interface BindingIssue {
  readonly message: string;
  readonly fix: string;
}

/**
 * The medium rules that need both the model input and the binding. Shared by template
 * validation and the runtime spawn path so both reject the same bindings with the same fix.
 */
export function bindingMediumIssue(
  port: string,
  modelName: string,
  definition: InputPortDefinition | undefined,
  binding: InputBinding,
  target: string = port,
): BindingIssue | undefined {
  if (binding.pipe === false && binding.medium !== undefined) {
    return {
      message: `binding sets both pipe: false and medium "${binding.medium}".`,
      fix: "A data-only binding draws no pipe; remove `pipe: false` or remove `medium`.",
    };
  }
  if (binding.pipe !== false && definition?.flow !== undefined) {
    if (binding.medium === undefined && definition.medium === undefined) {
      return {
        message: `physical input "${port}" (flow: ${definition.flow}) has no medium.`,
        fix: `Set inputs.${target}.medium in the template binding, or set medium on input "${port}" in model "${modelName}".`,
      };
    }
  }
  return undefined;
}

/**
 * Attach each binding's physical direction and medium. The medium of a binding beats the medium
 * of the model input it fills. A binding with `pipe: false` is data only: no flow, no medium.
 * Every port resolves to a list (a single binding is a list of one). Ports the model does not
 * declare are left as written. A physical port with no medium, or `pipe: false` with a medium,
 * throws: the snapshot never reports a flow without a medium.
 */
export function resolveBindings(
  modelName: string,
  ports: Readonly<Record<string, InputPortDefinition>> | undefined,
  bindings: Readonly<Record<string, InputBindings>> | undefined,
): Readonly<Record<string, readonly ResolvedInputBinding[]>> | undefined {
  if (bindings === undefined) return undefined;
  const resolved: Record<string, readonly ResolvedInputBinding[]> = {};
  for (const [port, written] of Object.entries(bindings)) {
    const definition = ports?.[port];
    resolved[port] = bindingList(written).map((binding, index) => {
      const target = Array.isArray(written) ? `${port}[${index}]` : port;
      const issue = bindingMediumIssue(port, modelName, definition, binding, target);
      if (issue !== undefined) {
        throw new MiravoError(
          `Input "${port}" of model "${modelName}": ${issue.message}`,
          issue.fix,
          `resolveBindings("${modelName}")`,
        );
      }
      if (binding.pipe === false) return { asset: binding.asset, member: binding.member };
      const medium = binding.medium ?? definition?.medium;
      return {
        asset: binding.asset,
        member: binding.member,
        ...(definition?.flow !== undefined ? { flow: definition.flow } : {}),
        ...(medium !== undefined ? { medium } : {}),
      };
    });
  }
  return resolved;
}
