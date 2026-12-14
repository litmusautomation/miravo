import { observeWire } from "../le-setup/wire.ts";
import { wireRoutes } from "../le-setup/wire-routes.ts";
import { commissioningExport, exportPath } from "./appliance-template.ts";

export { templatePath } from "./appliance-template.ts";

export async function commissioningRoutes(
  env: Readonly<Record<string, string | undefined>>,
  source: Blob = Bun.file(exportPath),
) {
  if (!env.DETROIT_HOST)
    throw new Error(
      "Set DETROIT_HOST to the approved Miravo simulation host. No discovery is performed.",
    );
  return wireRoutes(commissioningExport(await source.text()), env);
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await observeWire(await commissioningRoutes(Bun.env)), null, 2));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Check the Detroit simulation and published ports.",
    );
    process.exitCode = 1;
  }
}
