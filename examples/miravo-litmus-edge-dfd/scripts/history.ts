import { historyConnectors, type PublisherExport } from "../le-setup/history.ts";
import { exportId, validateRuntimeId } from "../le-setup/identity.ts";

export function routeWriters(
  template: PublisherExport,
  target: { host: string; postgres: number },
  runtime: string | undefined,
  includeHistory: boolean,
) {
  if (runtime) validateRuntimeId(runtime);
  const history = historyConnectors(
    template,
    exportId,
    runtime ?? "00000000-0000-0000-0000-000000000000",
  );
  if (includeHistory) template.cc.instances.push(...history);
  for (const connector of template.cc.instances) {
    const { config } = connector;
    const routed = {
      ...(typeof config === "string" ? JSON.parse(config) : config),
      hostname: target.host,
      port: target.postgres,
    };
    connector.config = typeof config === "string" ? JSON.stringify(routed) : routed;
  }
}
