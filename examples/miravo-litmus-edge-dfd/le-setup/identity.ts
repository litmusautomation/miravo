const exportId = "b61f2973-e31d-4ee3-bdbd-eddef372177b";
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
  analytics2: { Positions: { GroupName: string }[]; Workspaces: { Name: string }[] };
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

function assetMarker(id: string, name: string) {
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
  const saved = Bun.file(`${bootstrap}/detroit-owner`);
  if (
    !project ||
    (await Bun.file(`${home}/detroit-owner`).text()).trim() !== owner ||
    ((await saved.exists())
      ? (await saved.text()).trim() !== owner
      : await Bun.file(`${bootstrap}/.env`).exists())
  ) {
    throw new Error(
      "Detroit plant and bootstrap ownership mismatch. Use a fresh Compose project (-p NAME).",
    );
  }
  if (!(await saved.exists())) await Bun.write(saved, `${owner}\n`);
  return id;
}
