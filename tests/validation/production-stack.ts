import type { AssetRuntime } from "../../packages/core/src/asset-runtime.ts";
import { MiravoTemplateSchema } from "../../packages/shared/src/index.ts";

/** Intentional counter contract change: production now belongs to station flow. */
export function configureStation(
  runtime: AssetRuntime,
  model: string,
  id: string,
  cycle: number,
): void {
  runtime.lines.configure(
    MiravoTemplateSchema.parse({
      kind: "MiravoTemplate",
      version: "1",
      name: "physical-station",
      areas: [
        {
          name: "area",
          lines: [
            {
              name: "line",
              assets: [{ model, id }],
              flow: {
                source: "unlimited",
                stations: [{ asset: id, ideal_cycle_s: cycle, cycle_cv: 0 }],
              },
            },
          ],
        },
      ],
    }),
  );
}
