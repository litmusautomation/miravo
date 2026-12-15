interface Attribute {
  id: string;
  parentId: string;
  name: string;
  topicExpression: string;
  unit: string;
}

export interface Template {
  analytics2: { Variables: { DBValue?: string; Value?: string }[] };
  stats: { devices: { id: string }[] };
  dtwin: {
    models: { id: string; dynamicAttributes: Attribute[] }[];
    instances: {
      name: string;
      modelId: string;
      staticAttributes: { key: string; value: string }[];
      parameters: { name: string; value: string }[];
      dynamicAttributes: Attribute[];
    }[];
  };
  devicehub: {
    Devs: {
      Registers: {
        id: string;
        deviceId: string;
        tag_name: string;
        settings?: Record<string, string>;
        meta: string | object;
      }[];
      Dev: {
        id: string;
        name: string;
        settings: Record<string, string> | string;
        driverId: string;
        meta_tags: string | object;
        stopped: boolean;
      };
    }[];
  };
  cc: { instances: { config: string | Record<string, unknown>; providerId: string }[] };
}

const equipment: Record<string, readonly [string, string]> = {
  acme_detroit_chiller_001: ["Westmere Process Cooling", "CH350-20239"],
  acme_detroit_press_op40: ["Rivermark Press Works", "HP150-16642"],
  acme_detroit_compressor_001: ["Northford Air Systems", "R100-17-4849"],
  acme_detroit_conveyor_inspect: ["Birch Run Handling", "BC-200841"],
  acme_detroit_robot_transfer: ["Keelstone Robotics", "IR15-19-0374"],
  acme_detroit_cnc_op20: ["Huron Ridge Machine Tool", "SP9-21106"],
  acme_detroit_genset_001: ["Ironwood Standby Power", "DG5-160823"],
  acme_detroit_vfd_001: ["Lakemont Drives", "75D-22A-0918"],
  acme_detroit_cnc_op10: ["Huron Ridge Machine Tool", "SP9-18472"],
  acme_detroit_pump_coolant: ["Westmere Process Cooling", "CP15-22758"],
  acme_detroit_robot_pack: ["Keelstone Robotics", "IR15-21-0821"],
};

export function expectedAppliance(source: string, host: string, ports: number[]): Template {
  const [opcua, modbus, s7, mqtt, postgres] = ports;
  const template: Template = JSON.parse(source);
  for (const twin of template.dtwin.instances) {
    const plate = equipment[twin.name];
    if (!plate) throw new Error("Missing expected equipment for " + twin.name);
    for (const attr of twin.staticAttributes) {
      if (attr.key === "manufacturer") attr.value = plate[0];
      if (attr.key === "serial_number") attr.value = plate[1];
    }
  }
  for (const { Dev } of template.devicehub.Devs) {
    const settings = typeof Dev.settings === "string" ? JSON.parse(Dev.settings) : Dev.settings;
    if (settings["ServerURL"]) settings["ServerURL"] = `opc.tcp://${host}:${opcua}`;
    else if (settings["Address"])
      Object.assign(settings, { Address: host, BrokerAddress: host, Port: String(mqtt) });
    else
      Object.assign(settings, {
        networkAddress: host,
        networkPort: String(settings["networkPort"] === "502" ? modbus : s7),
      });
    if (typeof Dev.settings === "string") Dev.settings = JSON.stringify(settings);
  }
  for (const connector of template.cc.instances) {
    const config =
      typeof connector.config === "string" ? JSON.parse(connector.config) : connector.config;
    Object.assign(config, { hostname: host, port: postgres });
    if (typeof connector.config === "string") connector.config = JSON.stringify(config);
  }
  return template;
}
