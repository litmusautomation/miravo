import type { HealthResponseBody } from "../admin-responses.ts";
import {
  buildHealthBody,
  jsonResponse,
  livenessStatus,
  readinessStatus,
} from "../admin-responses.ts";
import type { AdminRouteContext } from "../admin-router.ts";

function buildAdapterHealth(ctx: AdminRouteContext) {
  const metrics = ctx.engine.getMetrics();
  const now = performance.now();
  const stallThresholdMs = Math.max(100, ctx.tickIntervalMs * 3);
  const lastTickProgressAt = ctx.getLastTickProgressAt();
  const stalled =
    metrics.core.state === "running" &&
    Number.isFinite(lastTickProgressAt) &&
    now - lastTickProgressAt > stallThresholdMs;

  const availableAdapters = ctx.engine.getAvailableAdapters();
  const sparkplugEnabled = availableAdapters.some(
    (adapter) => adapter.name === "sparkplug" && adapter.enabled,
  );
  const sparkplugConnected =
    sparkplugEnabled &&
    (metrics.adapters.find((adapter) => adapter.name === "sparkplug")?.metrics.connected ?? false);
  const mqttEnabled = availableAdapters.some(
    (adapter) => adapter.name === "mqtt" && adapter.enabled,
  );
  const opcuaEnabled = availableAdapters.some(
    (adapter) => adapter.name === "opcua" && adapter.enabled,
  );
  const s7Enabled = availableAdapters.some((adapter) => adapter.name === "s7" && adapter.enabled);
  const s7Connected =
    s7Enabled &&
    (metrics.adapters.find((adapter) => adapter.name === "s7")?.metrics.connected ?? false);
  const modbusEnabled = availableAdapters.some(
    (adapter) => adapter.name === "modbus" && adapter.enabled,
  );

  const mqttConnected = mqttEnabled
    ? (metrics.adapters.find((adapter) => adapter.name === "mqtt")?.metrics.connected ?? false)
    : false;
  const opcuaConnected = opcuaEnabled
    ? (metrics.adapters.find((adapter) => adapter.name === "opcua")?.metrics.connected ?? false)
    : false;
  const modbusConnected = modbusEnabled
    ? (metrics.adapters.find((adapter) => adapter.name === "modbus")?.metrics.connected ?? false)
    : false;

  return {
    metrics,
    stalled,
    sparkplugEnabled,
    sparkplugConnected,
    mqttEnabled,
    mqttConnected,
    opcuaEnabled,
    opcuaConnected,
    s7Enabled,
    s7Connected,
    modbusEnabled,
    modbusConnected,
  };
}

function handleHealth(_input: unknown, ctx: AdminRouteContext): Response {
  const statusInput = buildAdapterHealth(ctx);
  const status = livenessStatus({ core: statusInput.metrics.core, stalled: statusInput.stalled });

  return jsonResponse(
    {
      status: status.status,
      ...buildHealthBody(statusInput),
      ...(status.reason ? { reason: status.reason } : {}),
    } satisfies HealthResponseBody,
    status.status === "ok" ? 200 : 503,
  );
}

function handleReady(_input: unknown, ctx: AdminRouteContext): Response {
  const statusInput = buildAdapterHealth(ctx);
  const status = readinessStatus({
    core: statusInput.metrics.core,
    stalled: statusInput.stalled,
    sparkplugEnabled: statusInput.sparkplugEnabled,
    sparkplugConnected: statusInput.sparkplugConnected,
    mqttEnabled: statusInput.mqttEnabled,
    mqttConnected: statusInput.mqttConnected,
    opcuaEnabled: statusInput.opcuaEnabled,
    opcuaConnected: statusInput.opcuaConnected,
    s7Enabled: statusInput.s7Enabled,
    s7Connected: statusInput.s7Connected,
    modbusEnabled: statusInput.modbusEnabled,
    modbusConnected: statusInput.modbusConnected,
  });

  return jsonResponse(
    {
      status: status.status,
      ...buildHealthBody(statusInput),
      ...(status.reason ? { reason: status.reason } : {}),
      ...(ctx.factoryName ? { factoryName: ctx.factoryName } : {}),
      ...(ctx.processId ? { processId: ctx.processId } : {}),
    } satisfies HealthResponseBody,
    status.status === "ok" ? 200 : 503,
  );
}

export { handleHealth, handleReady };
