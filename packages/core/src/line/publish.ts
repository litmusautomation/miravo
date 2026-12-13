import type { MemberChanged, MemberScalar } from "@miravo/shared";
import type { AssetNode } from "../asset-graph.ts";
import { writeMemberValue } from "../scheduler-helpers.ts";

/** Write a station's member values through the delta path; mirrors the run command state. */
export function publishMembers(
  node: AssetNode,
  values: Map<string, MemberScalar>,
  running: boolean,
  time: number,
  delta: MemberChanged[],
): void {
  const command = node.memberDefs.get("run_command");
  if (
    command?.dataType === "Boolean" &&
    (command.access === "readwrite" || command.access === "write")
  )
    values.set("run_command", running);
  const hasProcessHistory = node.previousProcessValues.size > 0;
  for (const [name, value] of values) {
    writeMemberValue(node, name, value, time, "good", delta);
    node.previousMembers.set(name, value);
    if (hasProcessHistory) node.previousProcessValues.set(name, value);
  }
}
