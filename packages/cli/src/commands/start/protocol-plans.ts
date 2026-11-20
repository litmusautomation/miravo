import type { Engine } from "@miravo/core";
import type { MiravoTemplate } from "@miravo/shared";
import { DEFAULT_MODBUS_PORT, MiravoError } from "@miravo/shared";
import type { Command } from "commander";
import { colors } from "consola/utils";
import { adapterLogger, modbusLog, mqttLog, opcuaLog } from "../../logger.ts";
import {
  buildModbusDefaultConfig,
  buildMQTTDefaultConfig,
  buildOPCUADefaultConfig,
} from "./adapter-config.ts";
import type {
  MqttRunOverrides,
  ProtocolBootPlan,
  ProtocolOptionSource,
  StartOptions,
} from "./types.ts";

interface ResolvedDetachAdapterConfigs {
  readonly mqtt: {
    readonly port: number | undefined;
    readonly host: string | undefined;
    readonly embedded: boolean;
  };
  readonly opcua: {
    readonly port: number | undefined;
    readonly host: string | undefined;
  };
  readonly modbus: {
    readonly port: number | undefined;
    readonly host: string | undefined;
  };
}

export function getCommandOptionSource(
  command: Command | undefined,
  optionName: ProtocolOptionSource,
): string | undefined {
  const maybeGetOptionValueSource = (
    command as Command & { getOptionValueSource?: (key: string) => string | undefined }
  )?.getOptionValueSource;
  return maybeGetOptionValueSource?.call(command, optionName);
}

export function resolveProtocolBootPlans(input: {
  readonly options: StartOptions & { readonly command?: Command | undefined };
  readonly optionSources: Partial<Record<ProtocolOptionSource, string | undefined>>;
  readonly restoredFromPersistence: boolean;
  readonly persistedDisabledAdapters?: ReadonlySet<string> | undefined;
  readonly failedAdapterRestores?: ReadonlySet<string> | undefined;
  readonly templateProtocols?: MiravoTemplate["protocols"] | undefined;
}): readonly ProtocolBootPlan[] {
  const mqttConfigExplicit = ["mqttPort", "mqttHost", "mqttMode", "mqttUrl", "mqttUsername"].some(
    (option) => input.optionSources[option as ProtocolOptionSource] === "cli",
  );

  const opcuaEnabledAtBoot =
    input.options.opcua === true ||
    (input.options.opcua === undefined && input.templateProtocols?.opcua !== undefined);
  const opcuaConfigExplicit =
    opcuaEnabledAtBoot &&
    ["opcuaPort", "opcuaHost"].some(
      (option) => input.optionSources[option as ProtocolOptionSource] === "cli",
    );

  const modbusEnabledAtBoot =
    input.options.modbus === true ||
    (input.options.modbus === undefined && input.templateProtocols?.modbus !== undefined);
  const modbusConfigExplicit =
    modbusEnabledAtBoot &&
    ["modbusPort", "modbusHost"].some(
      (option) => input.optionSources[option as ProtocolOptionSource] === "cli",
    );

  const sparkplugEnabledAtBoot =
    input.options.sparkplug === true ||
    (input.options.sparkplug === undefined && input.templateProtocols?.sparkplug !== undefined);
  const sparkplugOverrideRestore =
    !input.restoredFromPersistence ||
    [
      "sparkplug",
      "sparkplugPort",
      "sparkplugHost",
      "sparkplugUrl",
      "sparkplugUsername",
      "sparkplugGroup",
      "sparkplugNode",
      "sparkplugPrimaryHost",
    ].some((option) => input.optionSources[option as ProtocolOptionSource] === "cli");
  const mqttOverrideRestore =
    !input.restoredFromPersistence || input.optionSources["mqtt"] === "cli" || mqttConfigExplicit;
  const opcuaOverrideRestore =
    !input.restoredFromPersistence || input.optionSources["opcua"] === "cli" || opcuaConfigExplicit;
  const modbusOverrideRestore =
    !input.restoredFromPersistence ||
    input.optionSources["modbus"] === "cli" ||
    modbusConfigExplicit;

  const persistedDisabled = input.persistedDisabledAdapters ?? new Set<string>();
  const restoreFailed = input.failedAdapterRestores ?? new Set<string>();
  const stayOff = (name: string, overrideRestore: boolean): boolean =>
    !overrideRestore && (persistedDisabled.has(name) || restoreFailed.has(name));

  const s7EnabledAtBoot =
    input.options.s7 === true ||
    (input.options.s7 === undefined && input.templateProtocols?.s7 !== undefined);
  const s7OverrideRestore =
    !input.restoredFromPersistence ||
    input.optionSources.s7 === "cli" ||
    (s7EnabledAtBoot &&
      ["s7Port", "s7Host"].some(
        (option) => input.optionSources[option as ProtocolOptionSource] === "cli",
      ));
  return [
    {
      name: "s7",
      shouldEnable: s7EnabledAtBoot && !stayOff("s7", s7OverrideRestore),
      overrideRestore: s7OverrideRestore,
    },
    {
      name: "sparkplug",
      shouldEnable: sparkplugEnabledAtBoot && !stayOff("sparkplug", sparkplugOverrideRestore),
      overrideRestore: sparkplugOverrideRestore,
    },
    {
      name: "mqtt",
      shouldEnable: input.options.mqtt !== false && !stayOff("mqtt", mqttOverrideRestore),
      overrideRestore: mqttOverrideRestore,
    },
    {
      name: "opcua",
      shouldEnable: opcuaEnabledAtBoot && !stayOff("opcua", opcuaOverrideRestore),
      overrideRestore: opcuaOverrideRestore,
    },
    {
      name: "modbus",
      shouldEnable: modbusEnabledAtBoot && !stayOff("modbus", modbusOverrideRestore),
      overrideRestore: modbusOverrideRestore,
    },
  ];
}

export function resolveDetachAdapterConfigs(input: {
  readonly template?: MiravoTemplate | undefined;
  readonly factoryName: string;
  readonly mqtt: {
    readonly enabled: boolean;
    readonly portOverride: number | undefined;
    readonly overrides: MqttRunOverrides;
  };
  readonly opcua: {
    readonly enabled: boolean;
    readonly portOverride: number | undefined;
    readonly hostOverride: string | undefined;
    readonly writeBudgetOverride: number | undefined;
  };
  readonly modbus: {
    readonly enabled: boolean;
    readonly portOverride: number | undefined;
    readonly hostOverride: string | undefined;
  };
}): ResolvedDetachAdapterConfigs {
  const mqttConfig = input.mqtt.enabled
    ? buildMQTTDefaultConfig(
        input.template,
        input.mqtt.portOverride,
        input.mqtt.overrides,
        input.factoryName,
      )
    : null;
  const opcuaConfig = input.opcua.enabled
    ? buildOPCUADefaultConfig(
        input.template,
        input.opcua.portOverride,
        input.opcua.hostOverride,
        input.factoryName,
        input.opcua.writeBudgetOverride,
      )
    : null;
  const modbusConfig = input.modbus.enabled
    ? buildModbusDefaultConfig(input.template, input.modbus.portOverride, input.modbus.hostOverride)
    : null;

  return {
    mqtt: {
      port: mqttConfig ? ((mqttConfig as { port?: number }).port ?? 1883) : undefined,
      host: mqttConfig ? ((mqttConfig as { host?: string }).host ?? "127.0.0.1") : undefined,
      embedded: mqttConfig ? ((mqttConfig as { embedded?: boolean }).embedded ?? true) : false,
    },
    opcua: {
      port: opcuaConfig ? ((opcuaConfig as { port?: number }).port ?? 4840) : undefined,
      host: opcuaConfig ? ((opcuaConfig as { host?: string }).host ?? "127.0.0.1") : undefined,
    },
    modbus: {
      port: modbusConfig
        ? ((modbusConfig as { port?: number }).port ?? DEFAULT_MODBUS_PORT)
        : undefined,
      host: modbusConfig ? ((modbusConfig as { host?: string }).host ?? "127.0.0.1") : undefined,
    },
  };
}

async function reconcileProtocolBootPlan(engine: Engine, plan: ProtocolBootPlan): Promise<void> {
  const adapter = engine.getAvailableAdapters().find((candidate) => candidate.name === plan.name);
  const isEnabled = adapter?.enabled === true;

  if (!plan.shouldEnable) {
    if (!plan.overrideRestore) return;
    if (!isEnabled) {
      if (adapter) await engine.disableAdapter(plan.name);
      return;
    }

    const result = await engine.disableAdapter(plan.name);
    if (!result.success) {
      throw new MiravoError(
        result.message,
        result.error ?? `Disable adapter "${plan.name}" manually and retry startup.`,
      );
    }
    return;
  }

  if (plan.overrideRestore && isEnabled) {
    const disableResult = await engine.disableAdapter(plan.name);
    if (!disableResult.success) {
      throw new MiravoError(
        disableResult.message,
        disableResult.error ?? `Disable adapter "${plan.name}" manually and retry startup.`,
      );
    }
    if ((disableResult.data as { stopWarning?: boolean } | undefined)?.stopWarning === true) {
      throw new MiravoError(
        `Failed to safely reconfigure adapter "${plan.name}" during startup.`,
        `The previous ${plan.name.toUpperCase()} adapter asset did not stop cleanly. Free the port or clear the persisted adapter state before retrying.`,
      );
    }
  } else if (isEnabled) {
    return;
  }

  const result = await engine.enableAdapter(plan.name, plan.overrideRestore ? null : undefined);
  if (!result.success) {
    throw new MiravoError(
      result.message,
      result.error ?? `Check ${plan.name.toUpperCase()} configuration.`,
    );
  }

  if (plan.name === "mqtt" || plan.name === "sparkplug") {
    mqttLog.ready(
      `connected · broker: ${colors.cyan(String((result.data as Record<string, unknown>)?.["endpoint"] ?? ""))}`,
    );
    return;
  }

  if (plan.name === "s7") {
    adapterLogger("s7").ready(
      `server ready · endpoint: ${colors.cyan(String((result.data as Record<string, unknown>)?.["endpoint"] ?? ""))}`,
    );
    return;
  }

  if (plan.name === "modbus") {
    modbusLog.ready(
      `server ready · endpoint: ${colors.cyan(String((result.data as Record<string, unknown>)?.["endpoint"] ?? ""))}`,
    );
    return;
  }

  opcuaLog.ready(
    `server ready · endpoint: ${colors.cyan(String((result.data as Record<string, unknown>)?.["endpoint"] ?? ""))}`,
  );
}

export async function reconcileProtocolBootPlans(
  engine: Engine,
  plans: readonly ProtocolBootPlan[],
): Promise<void> {
  const results = await Promise.allSettled(
    plans.map((plan) => reconcileProtocolBootPlan(engine, plan)),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") {
    throw failed.reason;
  }
}
