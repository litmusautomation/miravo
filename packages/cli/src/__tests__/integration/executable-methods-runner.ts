import { dirname } from "node:path";
import {
  createControlPlane,
  createEngine,
  loadAssetModel,
  loadTemplate,
  resolveModelPath,
} from "@miravo/core";
import { MQTTAdapter } from "@miravo/mqtt";
import { OPCUAAdapter } from "@miravo/opcua";
import { type AssetModel, type MiravoTemplate, resolveTemplateLimits } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { startAdminServer } from "../../lib/admin-server.ts";
import { createSessionStore } from "../../lib/session-store.ts";
import { buildUNSBasePath, forEachAssetAssignment } from "../../lib/template-utils.ts";

interface RunnerArgs {
  readonly template: string;
  readonly readyFile: string;
  readonly rbeEnabled: boolean;
  readonly rbeDeadband: number;
}

interface ReadyHealthPayload {
  readonly status?: unknown;
}

function parseArgs(argv: readonly string[]): RunnerArgs {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw new Error(
        "Invalid smoke runner arguments. Expected --template <path> --ready-file <path>.",
      );
    }
    values.set(key.slice(2), value);
  }

  const template = values.get("template");
  const readyFile = values.get("ready-file");
  if (!template || !readyFile) {
    throw new Error("Missing smoke runner arguments. Provide --template and --ready-file.");
  }

  const rbeEnabled = values.get("rbe-enabled") === "true";
  const rbeDeadband = Number.parseFloat(values.get("rbe-deadband") ?? "0");

  return { template, readyFile, rbeEnabled, rbeDeadband };
}

function resolveFactoryName(template: MiravoTemplate): string {
  const namespace = template.namespace;
  if (!namespace) {
    throw new Error("Smoke template is missing namespace metadata.");
  }
  if ("enterprise" in namespace) {
    return `${namespace.enterprise}-${namespace.site}`.toLowerCase();
  }
  return namespace.prefix.toLowerCase();
}

async function loadModels(
  template: MiravoTemplate,
  templatePath: string,
): Promise<Map<string, AssetModel>> {
  const models = new Map<string, AssetModel>();
  const bundleRoot = dirname(templatePath);

  const referencedModelNames = new Set<string>();
  forEachAssetAssignment(template, (_area, _line, assignment) => {
    referencedModelNames.add(assignment.model);
  });

  for (const modelName of referencedModelNames) {
    const modelPath = await resolveModelPath(modelName, [bundleRoot]);
    const model = await loadAssetModel(modelPath, {
      maxMembersPerModel: resolveTemplateLimits(template).maxMembersPerModel,
    });
    models.set(modelName, model);
  }

  return models;
}

async function waitForAdminReady(adminUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(new URL(`${ADMIN_API_PREFIX}/readyz`, `${adminUrl}/`));
      if (response.status === 200) {
        const payload = (await response.json()) as ReadyHealthPayload;
        if (payload.status === "ok") {
          return;
        }
      }
    } catch {}
    await Bun.sleep(25);
  }

  throw new Error(`Smoke runtime did not report ready within ${timeoutMs}ms.`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const template = await loadTemplate(args.template);
  const models = await loadModels(template, args.template);
  const factoryName = resolveFactoryName(template);
  const tickIntervalMs = template.settings?.tick_interval_ms ?? 100;
  const timeMultiplier = template.settings?.time_multiplier ?? 1;
  const seed = template.settings?.seed ?? 42;

  const engine = createEngine({
    factoryName: factoryName,
    seed,
    tickIntervalMs,
    timeMultiplier,
    templateMetadata: {
      name: template.name,
      path: args.template,
    },
  });

  for (const [, model] of models) {
    engine.runtime.registerModel(model);
  }

  forEachAssetAssignment(template, (area, line, assignment) => {
    engine.runtime.spawn(assignment.model, assignment.count, {
      variation: assignment.variation,
      unsBasePath: buildUNSBasePath(template, area.name, line.name),
      ...(assignment.parameters !== undefined ? { parameterOverrides: assignment.parameters } : {}),
      ...(assignment.starting_hours !== undefined
        ? { startingHours: assignment.starting_hours }
        : {}),
    });
  });

  const mqttAdapter = new MQTTAdapter(engine.bus);
  await mqttAdapter.start({
    name: "mqtt",
    enabled: true,
    embedded: true,
    host: "127.0.0.1",
    port: 0,
    retain: false,
    factoryName: factoryName,
    ...(args.rbeEnabled ? { rbe: { enabled: true, deadband: args.rbeDeadband } } : {}),
  });
  engine.registerAdapter(mqttAdapter);

  const opcuaAdapter = new OPCUAAdapter(engine.bus, engine);
  await opcuaAdapter.start({
    name: "opcua",
    enabled: true,
    host: "127.0.0.1",
    port: 0,
    security: "none",
    factoryName: factoryName,
  });
  engine.registerAdapter(opcuaAdapter);

  const transport = mqttAdapter.getControlTransport();
  if (!transport) {
    throw new Error("Smoke runtime failed to resolve MQTT control transport.");
  }

  const controlPlane = createControlPlane({
    factoryName: factoryName,
    engine,
    transport,
    bus: engine.bus,
  });
  controlPlane.start();

  let lastTickProgressAt = performance.now();
  const onTickProgress = () => {
    lastTickProgressAt = performance.now();
  };
  engine.bus.on("tick:complete", onTickProgress);

  const adminServer = startAdminServer({
    engine,
    network: { host: "127.0.0.1", port: 0, tickIntervalMs },
    protocols: {
      getLastTickProgressAt: () => lastTickProgressAt,
    },
    ws: {
      bus: engine.bus,
    },
    auth: {
      verifyPassword: async () => true,
      isDefaultPassword: false,
      sessionStore: createSessionStore(),
      changePassword: async () => {},
    },
  });

  await engine.start();
  await waitForAdminReady(adminServer.endpoint, Math.max(5_000, tickIntervalMs * 20));

  const [assetId, asset] = [...engine.runtime.getAssets()][0] ?? [];
  if (!assetId || !asset) {
    throw new Error("Smoke runtime did not spawn any assets from the template.");
  }
  if (!mqttAdapter.brokerUrl) {
    throw new Error("Smoke runtime did not expose an MQTT broker URL.");
  }
  if (!opcuaAdapter.endpointUrl) {
    throw new Error("Smoke runtime did not expose an OPC UA endpoint URL.");
  }
  if ((opcuaAdapter.port ?? 0) <= 0) {
    throw new Error("Smoke runtime did not expose an OPC UA port.");
  }

  await Bun.write(
    args.readyFile,
    JSON.stringify({
      factoryName: factoryName,
      adminUrl: adminServer.endpoint,
      mqttBrokerUrl: mqttAdapter.brokerUrl,
      opcuaEndpointUrl: opcuaAdapter.endpointUrl,
      assetId: assetId,
      instancePath: asset.browsePath.join("/"),
    }),
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    await adminServer.stop();
    engine.bus.off("tick:complete", onTickProgress);
    controlPlane.stop();
    await engine.stop("smoke runner shutdown");
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void shutdown();
  });
  process.once("SIGTERM", () => {
    void shutdown();
  });

  await new Promise(() => {});
}

void main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
