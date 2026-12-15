import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

export const exportId = "b61f2973-e31d-4ee3-bdbd-eddef372177b";
const site = "acme-detroit";

interface Twin {
  id: string;
  name: string;
  dynamicAttributes: { unit: string }[];
  staticAttributes: { key: string; value: string }[];
}

export interface DetroitExport {
  devicehub: {
    Devs: {
      Registers: {
        id: string;
        deviceId: string;
        name: string;
        tag_name: string;
        value_type: string;
        settings?: Partial<Record<string, string>>;
      }[];
      Dev: {
        id: string;
        name: string;
        meta_tags: { miravo: string } | string;
        driverId: string;
        stopped: boolean;
        settings: Partial<Record<string, string>>;
      };
    }[];
  };
  dtwin: { instances: (Twin & { modelId: string; topic: string })[]; models: Twin[] };
  analytics2: {
    Positions: { ID: string; WorkspaceID: string; GroupName: string }[];
    Workspaces: { ID: string; Name: string }[];
    Processors: {
      ID: string;
      FunctionName: string;
      InputEvents: string[];
      IsActive: boolean;
      Config: { settings: { topic?: string } };
    }[];
  };
  cc: { instances: ExportedConnector[] };
}

export interface ExportedConnector {
  id: string;
  config: string;
  enabled: boolean;
  providerId: string;
  topics: {
    id: string;
    enabled: boolean;
    isLocalToRemote: boolean;
    localName: string;
    remoteName: string;
  }[];
}

function requireExport(value: unknown): asserts value {
  if (!value)
    throw new Error(
      "Detroit ownership mismatch. Restore the original le-setup/le-template.json before importing.",
    );
}

export function validateRuntimeId(id: string) {
  if (
    id === exportId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
  ) {
    throw new Error(
      "Invalid Detroit runtime identity. Read /data/miravo/miravo-id from the active Miravo container.",
    );
  }
}

const nameplates = new Map<string, readonly [string, string]>([
  ["cnc_op10", ["Huron Ridge Machine Tool", "SP9-18472"]],
  ["cnc_op20", ["Huron Ridge Machine Tool", "SP9-21106"]],
  ["robot_transfer", ["Keelstone Robotics", "IR15-19-0374"]],
  ["robot_pack", ["Keelstone Robotics", "IR15-21-0821"]],
  ["press_op40", ["Rivermark Press Works", "HP150-16642"]],
  ["conveyor_inspect", ["Birch Run Handling", "BC-200841"]],
  ["compressor_001", ["Northford Air Systems", "R100-17-4849"]],
  ["chiller_001", ["Westmere Process Cooling", "CH350-20239"]],
  ["pump_coolant", ["Westmere Process Cooling", "CP15-22758"]],
  ["vfd_001", ["Lakemont Drives", "75D-22A-0918"]],
  ["genset_001", ["Ironwood Standby Power", "DG5-160823"]],
]);

export function fitDetroitNameplates(instances: Pick<Twin, "name" | "staticAttributes">[]) {
  for (const twin of instances) {
    const plate = nameplates.get(twin.name.replace(/^acme_detroit_/, ""));
    requireExport(plate && Array.isArray(twin.staticAttributes));
    const manufacturer = twin.staticAttributes.find((attr) => attr.key === "manufacturer");
    const serial = twin.staticAttributes.find((attr) => attr.key === "serial_number");
    requireExport(manufacturer && serial);
    if (manufacturer.value === "Miravo Industrial") manufacturer.value = plate[0];
    if (serial.value === "SN-0000") serial.value = plate[1];
  }
}

export function assetMarker(id: string, name: string) {
  requireExport(/^acme_detroit_[a-z0-9_]+$/.test(name));
  return `${id}:${site}:${name.replaceAll("_", "-")}`;
}

/** Validate the shipped ownership graph, then bind a private copy to the running plant. */
export function bindDetroitIdentity<T>(source: T, miravoId: string): T {
  validateRuntimeId(miravoId);
  const copy = structuredClone(source);
  const template = copy as DetroitExport;
  const devices = template?.devicehub?.Devs;
  const instances = template?.dtwin?.instances;
  const models = template?.dtwin?.models;
  requireExport(
    Array.isArray(devices) &&
      devices.length === 11 &&
      Array.isArray(instances) &&
      instances.length === 11 &&
      Array.isArray(models) &&
      models.length === 9,
  );
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const { Dev } of devices) {
    requireExport(Dev?.id && !ids.has(Dev.id) && !names.has(Dev.name));
    names.add(Dev.name);
    ids.add(Dev.id);
    const encoded = typeof Dev.meta_tags === "string";
    const tags = typeof Dev.meta_tags === "string" ? JSON.parse(Dev.meta_tags) : Dev.meta_tags;
    requireExport(tags?.miravo === assetMarker(exportId, Dev.name));
    tags.miravo = assetMarker(miravoId, Dev.name);
    if (encoded) Dev.meta_tags = JSON.stringify(tags);
  }
  for (const group of [instances, models]) {
    for (const twin of group) {
      requireExport(twin?.id && !ids.has(twin.id) && Array.isArray(twin.staticAttributes));
      ids.add(twin.id);
      const isInstance = group === instances;
      if (isInstance) requireExport(names.delete(twin.name));
      requireExport(Array.isArray(twin.dynamicAttributes));
      // Edge validates twin units separately from the original DeviceHub engineering units.
      for (const attr of twin.dynamicAttributes) {
        requireExport(typeof attr.unit === "string");
        attr.unit = attr.unit.replaceAll("%", "pct").replaceAll("/", "Per");
      }
      const markers = twin.staticAttributes.filter((attr) => attr.key === "miravo");
      const expected = isInstance ? assetMarker(exportId, twin.name) : `${exportId}:${site}`;
      requireExport(markers.length === 1 && markers[0]?.value === expected);
      markers[0].value = expected.replace(exportId, miravoId);
    }
  }
  return copy;
}

export async function loadPlantIdentity(project: string, home = "/plant", bootstrap = "/data") {
  const id = (await Bun.file(`${home}/miravo-id`).text()).trim();
  validateRuntimeId(id);
  const owner = `${project}:bundled:${id}`;
  const saved = `${bootstrap}/detroit-owner`;
  if (!project || (await Bun.file(`${home}/detroit-owner`).text()).trim() !== owner)
    throw mismatch();
  if (!existsSync(saved)) {
    if (
      [".env", "detroit-template-v1", "detroit-key"].some((name) =>
        existsSync(`${bootstrap}/${name}`),
      )
    )
      throw mismatch();
    try {
      saveExclusive(saved, owner);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  if (readFileSync(saved, "utf8").trim() !== owner) throw mismatch();
  // Miravo reads the validated volume identity as UID 10001, not the setup UID.
  chmodSync(saved, 0o644);
  return id;
}

function mismatch() {
  return new Error(
    "Detroit volume ownership mismatch. Restore matching volumes or use a fresh Compose project (-p NAME).",
  );
}

function saveExclusive(path: string, value: string) {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, `${value}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function bundledTarget(host: string, port: string) {
  if (host !== "litmus-edge" || port !== "443")
    throw new Error(
      "Bundled setup requires LE_HOST=litmus-edge and LE_PORT=443. Use the appliance workflow for external Edge.",
    );
  return "https://litmus-edge:443";
}

export async function bundledToken(
  project: string,
  id: string,
  bootstrap: () => Promise<string>,
  home = "/data",
  edge = "/edge",
) {
  const marker = `${edge}/.detroit-owner`;
  const key = `${home}/detroit-key`;
  const initialized = existsSync(`${home}/.env`);
  const receipt = existsSync(`${home}/detroit-template-v1`);
  if (existsSync(marker)) {
    if (readFileSync(marker, "utf8").trim() !== `${project}:bundled:${id}`) throw mismatch();
  } else if (!initialized || !receipt) throw mismatch();
  if (initialized) {
    const token = /^EDGE_API_TOKEN=([^\s]+)$/.exec(
      readFileSync(`${home}/.env`, "utf8").trim(),
    )?.[1];
    if (!receipt || !token) throw mismatch();
    return token;
  }
  if (existsSync(key)) {
    const token = readFileSync(key, "utf8").trim();
    if (!token) throw mismatch();
    return token;
  }
  if (receipt) throw mismatch();
  const token = await bootstrap();
  saveExclusive(key, token);
  return token;
}

export async function withSetupLock<T>(run: () => Promise<T>, bootstrap = "/data") {
  const fd = openSync(bootstrap, "r");
  try {
    // flock on inherited stdin stays held by our directory descriptor until close or process exit.
    if (Bun.spawnSync(["flock", "-n", "0"], { stdin: fd }).exitCode !== 0)
      throw new Error("Detroit setup already running. Wait for it to finish before retrying.");
    return await run();
  } finally {
    closeSync(fd);
  }
}
