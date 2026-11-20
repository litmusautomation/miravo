import type { Area, AssetAssignment, Line, MiravoTemplate, ProtocolName } from "./types.ts";

export interface ProtocolScopeContext {
  readonly template: MiravoTemplate;
  readonly area: Area;
  readonly line: Line;
  readonly asset: AssetAssignment;
}

/**
 * Resolves the effective protocol scope for an asset assignment.
 * Nearest-scope-wins: asset → line → area → global (template.protocols).
 *
 * Returns the list of protocols in scope. Undefined means no explicit template
 * scope applies, so adapters should preserve their default exposure behavior.
 */
export function resolveProtocolScope(
  ctx: ProtocolScopeContext,
): readonly ProtocolName[] | undefined {
  if (ctx.asset.protocol_scope) return ctx.asset.protocol_scope;

  if (ctx.line.protocol_scope) return ctx.line.protocol_scope;

  if (ctx.area.protocol_scope) return ctx.area.protocol_scope;

  return deriveGlobalScope(ctx.template);
}

/**
 * Derives global protocol scope from template.protocols config.
 * A protocol is in scope if its config key exists (even with defaults).
 */
export function deriveGlobalScope(template: MiravoTemplate): readonly ProtocolName[] | undefined {
  const protocols = template.protocols;
  if (!protocols) return undefined;

  const scope: ProtocolName[] = [];
  if (protocols.mqtt !== undefined) scope.push("mqtt");
  if (protocols.sparkplug !== undefined) scope.push("sparkplug");
  if (protocols.opcua !== undefined) scope.push("opcua");
  if (protocols.s7 !== undefined) scope.push("s7");
  if (protocols.modbus !== undefined) scope.push("modbus");
  return scope.length > 0 ? scope : undefined;
}
