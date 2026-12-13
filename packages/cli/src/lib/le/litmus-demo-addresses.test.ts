import { afterAll, describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { parse as parseYAML } from "yaml";
import { LE_DRIVER_IDS } from "./le-drivers.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

/**
 * `le-template.json` in the Litmus Edge demo hard-codes every Modbus register and S7 DB address,
 * while the adapters assign them at runtime. When a model gains or reorders a member the committed
 * addresses silently drift and LE reads the wrong registers. This pins the file to the addresses
 * and controller hosts `miravo le apply` would create today.
 */

type AddressedProtocol = "modbus" | "s7";

const DEMO_DIR = resolve(import.meta.dir, "../../../../../examples/miravo-litmus-edge-dfd");
const LE_TEMPLATE_PATH = join(DEMO_DIR, "le-setup/le-template.json");
const TEMPLATE_ID = "acme-detroit";

/** LE 4.3 exports store some objects as JSON strings, older ones as objects. */
type JsonObject = Record<string, unknown>;

interface CommittedDevice {
  readonly Dev: {
    readonly id: string;
    readonly driverId: string;
    readonly meta_tags: string | JsonObject;
    readonly settings: string | JsonObject;
  };
  readonly Registers: readonly {
    readonly name: string;
    readonly id: string;
    readonly deviceId: string;
    readonly tag_name: string;
    readonly value_type: string;
    readonly settings: string | JsonObject;
  }[];
}

/** Modbus tags differ only by address; S7 tags also by register kind, DB and value type. */
function addressKey(
  protocol: AddressedProtocol,
  name: string,
  valueType: string,
  settings: ReadonlyMap<string, string>,
): string {
  const address = String(settings.get("address"));
  return protocol === "modbus"
    ? `${name} @${address} ${valueType}`
    : `${name} DB${settings.get("DB")} @${address} ${valueType}`;
}

function asObject(value: string | JsonObject): JsonObject {
  return typeof value === "string" ? (JSON.parse(value) as JsonObject) : value;
}

const scratchRoot = await mkdtemp(join(tmpdir(), "miravo-litmus-demo-"));
afterAll(() => rm(scratchRoot, { recursive: true, force: true }));

async function planSite(site: string, sourceHostname: string, protocol?: AddressedProtocol) {
  const bundleDir = join(scratchRoot, site);
  await mkdir(bundleDir, { recursive: true });
  const templatePath = join(bundleDir, `${site}.miravo.yaml`);
  await copyFile(join(DEMO_DIR, "miravo", site, `${site}.miravo.yaml`), templatePath);

  const { desired } = await buildDesiredStateFromTemplate({
    templatePath,
    templateId: site,
    catalog: new ContentCatalog({ cwd: scratchRoot, miravoHome: join(scratchRoot, ".home") }),
    sourceHostname,
    protocol,
  });
  return desired;
}

async function committedDevices(): Promise<readonly CommittedDevice[]> {
  const template = (await Bun.file(LE_TEMPLATE_PATH).json()) as {
    devicehub: { Devs: readonly CommittedDevice[] };
  };
  return template.devicehub.Devs;
}

function markerOf(device: CommittedDevice): {
  templateId: string | undefined;
  assetId: string | undefined;
} {
  const [, templateId, assetId] = String(asObject(device.Dev.meta_tags)["miravo"] ?? "").split(":");
  return { templateId, assetId };
}

async function plannedAddresses(
  site: string,
  protocol: AddressedProtocol,
): Promise<Map<string, string>> {
  const desired = await planSite(site, "localhost", protocol);

  const addresses = new Map<string, string>();
  for (const device of desired.devices) {
    for (const tag of device.tags) {
      const settings = new Map(tag.properties.map(({ Key, Value }) => [Key, Value]));
      addresses.set(
        `${device.assetId}/${tag.tagName}`,
        addressKey(protocol, tag.name, tag.valueType, settings),
      );
    }
  }
  return addresses;
}

async function committedAddresses(
  site: string,
  protocol: AddressedProtocol,
): Promise<Map<string, string>> {
  const addresses = new Map<string, string>();
  const occupied = new Set<string>();
  const widths = new Map(
    Object.entries(
      protocol === "modbus"
        ? { word: 1, float32: 2, uint32: 2 }
        : { bool: 1, uint: 2, udint: 4, lreal: 8, string: 256 },
    ),
  );
  for (const device of await committedDevices()) {
    const { Dev, Registers } = device;
    const { templateId, assetId } = markerOf(device);
    // Exports lowercase driver ids
    const matches = Dev.driverId.toUpperCase() === LE_DRIVER_IDS[protocol].toUpperCase();
    if (!matches || templateId !== site) continue;
    for (const register of Registers) {
      const settings = new Map(
        Object.entries(asObject(register.settings)).map(([key, value]) => [key, String(value)]),
      );
      const key = `${assetId}/${register.tag_name}`;
      expect(addresses.has(key)).toBe(false);
      const width = widths.get(register.value_type);
      if (!width) throw new Error(`Check the ${protocol} width of ${key}: ${register.value_type}`);
      const db = protocol === "s7" ? Number(settings.get("DB")) : 1;
      expect(Number.isInteger(db) && db >= 1 && db <= 65535).toBe(true);
      const offset = Number(settings.get("address")) / (register.name === "DB(bit)" ? 10 : 1);
      expect(Number.isInteger(offset) && offset >= 0 && offset + width <= 65536).toBe(true);
      for (let i = offset; i < offset + width; i++) {
        const slot = `${db}:${i}`;
        expect(occupied.has(slot), `${key} overlaps ${slot}`).toBe(false);
        occupied.add(slot);
      }
      addresses.set(key, addressKey(protocol, register.name, register.value_type, settings));
    }
  }
  return addresses;
}

describe("Litmus demo le-template.json addresses", () => {
  test.each([
    ["modbus", ["acme-detroit-compressor-001", "acme-detroit-genset-001", "acme-detroit-vfd-001"]],
    ["s7", ["acme-detroit-chiller-001", "acme-detroit-press-op40"]],
  ] as const)(
    "committed %s registers match the planner's address map",
    async (protocol, devices) => {
      const planned = await plannedAddresses(TEMPLATE_ID, protocol);
      const committed = await committedAddresses(TEMPLATE_ID, protocol);

      const assets = new Set([...planned.keys()].map((key) => key.split("/")[0]));
      expect([...assets].sort()).toEqual([...devices]);
      // Refresh with bun examples/miravo-litmus-edge-dfd/scripts/refresh-registers.ts.
      expect(Object.fromEntries([...committed].sort())).toEqual(
        Object.fromEntries([...planned].sort()),
      );
    },
  );

  test("every device has the planned tags and dials its controller through a Miravo alias", async () => {
    const compose = parseYAML(await Bun.file(join(DEMO_DIR, "docker-compose.yml")).text()) as {
      services: {
        miravo: {
          environment: Record<string, string>;
          networks: Record<string, { aliases: string[] }>;
        };
      };
    };
    const { environment, networks } = compose.services.miravo;
    const desired = await planSite(TEMPLATE_ID, environment["LE_SOURCE_HOSTNAME"] ?? "");
    const planned = new Map(desired.devices.map((d) => [d.assetId, d]));
    const ids = new Set<string>();

    const dialed = new Set<string>();
    for (const device of await committedDevices()) {
      const { assetId = "" } = markerOf(device);
      const settings = asObject(device.Dev.settings);
      const match = planned.get(assetId);
      if (!match) throw new Error(`Unexpected or duplicate device: ${assetId}`);
      const properties = match.properties;
      expect(device.Registers.map((r) => [r.tag_name, r.name, r.value_type]).sort()).toEqual(
        match.tags.map((t) => [t.tagName, t.name, t.valueType]).sort(),
      );
      for (const register of device.Registers) {
        expect(register.deviceId).toBe(device.Dev.id);
        expect(ids.has(register.id)).toBe(false);
        ids.add(register.id);
      }
      planned.delete(assetId);
      expect(properties.length).toBeGreaterThan(0);
      for (const { Key, Value } of properties)
        expect([assetId, Key, settings[Key]]).toEqual([assetId, Key, Value]);
      for (const { Key, Value } of properties)
        if (Key === "ServerURL") dialed.add(new URL(Value).hostname);
        else if (Key === "networkAddress" || Key === "Address") dialed.add(Value);
    }
    expect(planned.size).toBe(0);
    expect([...dialed].sort()).toEqual([...(networks["plant"]?.aliases ?? [])].sort());
  });
});
