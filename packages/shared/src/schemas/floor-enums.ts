import { z } from "zod";
import { MEDIA, PORT_FLOWS } from "../media.ts";

function listed<const T extends readonly [string, ...string[]]>(values: T, field: string) {
  return z.enum(values, {
    error: (issue) =>
      `Unknown ${field} '${String(issue.input)}'. Use one of: ${values.join(", ")}.`,
  });
}

/** A pipe medium: one of the shared media list. */
export const MediumSchema = listed(MEDIA, "medium");

/** Direction of a physical input port. */
export const PortFlowSchema = listed(PORT_FLOWS, "flow");
