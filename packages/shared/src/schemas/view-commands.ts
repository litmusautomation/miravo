import { z } from "zod";
import {
  ClearFaultCommandSchema,
  InvokeMethodCommandSchema,
  SetMemberCommandSchema,
  SetParameterCommandSchema,
  TriggerFaultCommandSchema,
} from "./commands.ts";

/**
 * Commands an external view may execute with the control token: member,
 * parameter, method and fault operations only. Structural, admin, integration
 * and shutdown commands are never reachable.
 */
const ViewCommandSchema = z.discriminatedUnion("type", [
  SetParameterCommandSchema,
  SetMemberCommandSchema,
  InvokeMethodCommandSchema,
  TriggerFaultCommandSchema,
  ClearFaultCommandSchema,
]);

type ViewCommand = z.infer<typeof ViewCommandSchema>;

export type { ViewCommand };
export { ViewCommandSchema };
