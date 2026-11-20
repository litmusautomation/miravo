import type { Command } from "commander";

export interface StartOptions {
  readonly json?: boolean;
  readonly autoPorts?: boolean;
  readonly name?: string;
  readonly template?: string;
  readonly speed?: number;
  readonly runFor?: number;
  readonly seed?: number;
  readonly tick?: number;
  readonly mqttPort?: number;
  readonly mqttHost?: string;
  readonly mqttMode?: string;
  readonly mqttUrl?: string;
  readonly mqttUsername?: string;
  readonly mqtt?: boolean;
  readonly sparkplug?: boolean;
  readonly sparkplugPort?: number;
  readonly sparkplugHost?: string;
  readonly sparkplugUrl?: string;
  readonly sparkplugUsername?: string;
  readonly sparkplugGroup?: string;
  readonly sparkplugNode?: string;
  readonly sparkplugPrimaryHost?: string;
  readonly opcuaPort?: number;
  readonly opcuaHost?: string;
  readonly opcua?: boolean;
  readonly s7?: boolean;
  readonly s7Port?: number;
  readonly s7Host?: string;
  readonly modbusPort?: number;
  readonly modbusHost?: string;
  readonly modbus?: boolean;
  readonly adminHost?: string;
  readonly adminPort?: number;
  readonly dryRun?: boolean;
  readonly input?: boolean;
  readonly summaryInterval?: number;
  readonly ui?: boolean;
  readonly auth?: boolean;
  readonly fresh?: boolean;
  readonly detach?: boolean;
  readonly command?: Command;
}

export interface RestoreSummary {
  readonly assetCount: number;
  readonly templateCount: number;
  readonly adapterCount: number;
  readonly stateFilePath: string;
}

export interface ProtocolBootPlan {
  readonly name: "mqtt" | "opcua" | "modbus" | "sparkplug" | "s7";
  readonly shouldEnable: boolean;
  readonly overrideRestore: boolean;
}

export type ProtocolOptionSource =
  | "s7"
  | "s7Port"
  | "s7Host"
  | "sparkplug"
  | "sparkplugPort"
  | "sparkplugHost"
  | "sparkplugUrl"
  | "sparkplugUsername"
  | "sparkplugGroup"
  | "sparkplugNode"
  | "sparkplugPrimaryHost"
  | "mqtt"
  | "opcua"
  | "modbus"
  | "mqttPort"
  | "mqttHost"
  | "mqttMode"
  | "mqttUrl"
  | "mqttUsername"
  | "opcuaPort"
  | "opcuaHost"
  | "modbusPort"
  | "modbusHost";

export type MqttMode = "embedded" | "external";

export interface MqttRunOverrides {
  readonly mode?: MqttMode;
  readonly host?: string;
  readonly url?: string;
  readonly username?: string;
  readonly password?: string;
  readonly drainBudget?: number;
  readonly batchSize?: number;
  readonly brokerConcurrency?: number;
}
