import type { MiravoCommand } from "../../lib/cli-help.ts";
import { registerLeApplyCommand } from "./apply.ts";
import { registerLeCleanupCommand } from "./cleanup.ts";
import { registerLeExportCommand } from "./export.ts";
import { registerLeTargetCommand } from "./target.ts";

/**
 * `miravo le`: everything that talks to or produces files for Litmus Edge.
 * Tokens are never accepted as flag values: use LITMUS_EDGE_API_TOKEN, a saved
 * target, or `le target add --api-token-stdin`.
 */
export function registerLeCommand(program: MiravoCommand): void {
  const le = program
    .command("le")
    .description("Integrate with Litmus Edge")
    .examples([
      ["miravo le target add --label demo --hostname le.local --source-hostname 10.0.0.5"],
      ["miravo le apply --target demo -t smart-factory --dry-run"],
      ["miravo le export template -t smart-factory --source-hostname 10.0.0.5"],
    ]);

  registerLeExportCommand(le);
  registerLeApplyCommand(le);
  registerLeCleanupCommand(le);
  registerLeTargetCommand(le);
}
