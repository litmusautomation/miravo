import type { MemberDataType, MemberDefinition } from "@miravo/shared";

/** A read-only variable member of the given type, as the line layer injects them. */
export function definition(dataType: MemberDataType): MemberDefinition {
  return { kind: "variable", dataType, access: "read", unit: undefined, euRange: undefined };
}
