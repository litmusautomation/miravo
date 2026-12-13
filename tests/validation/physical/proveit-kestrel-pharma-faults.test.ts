import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bootKestrel, type KestrelRig } from "../kestrel-rig.ts";

let rig: KestrelRig;

beforeAll(async () => {
  rig = await bootKestrel({ multiplier: 1 });
  rig.tick(30);
});

afterAll(async () => {
  await rig.close();
});

function activeFaults(assetId: string): readonly string[] {
  return [...(rig.engine.runtime.getAsset(assetId)?.activeFaults ?? [])];
}

async function command(type: "triggerFault" | "clearFault", assetId: string, fault: string) {
  return rig.engine.execute({ type, assetId, fault });
}

describe("Kestrel faults: a manual trigger always shows as active", () => {
  test("a header leak re-triggered inside its own recovery is active and clearable", async () => {
    const id = rig.id("air-system-01");
    expect((await command("triggerFault", id, "header_leak")).success).toBe(true);
    rig.tick(10);
    expect((await command("clearFault", id, "header_leak")).success).toBe(true);
    expect(activeFaults(id)).toEqual([]);

    expect((await command("triggerFault", id, "header_leak")).success).toBe(true);
    expect(activeFaults(id)).toEqual(["header_leak"]);
    rig.tick(40);
    expect(activeFaults(id)).toEqual(["header_leak"]);
    expect(rig.value("air-system-01", "fault_active")).toBe(true);
    expect(rig.num("air-system-01", "leak_flow")).toBeGreaterThan(25);
    expect((await command("clearFault", id, "header_leak")).success).toBe(true);
  });

  test("every fault of every Kestrel asset re-triggers after a clear", async () => {
    const problems: string[] = [];
    let checked = 0;
    for (const [assetId, asset] of rig.engine.runtime.getAssets()) {
      const faults = rig.engine.runtime.getModel(asset.assetType)?.faults ?? [];
      for (const fault of faults) {
        checked++;
        await command("triggerFault", assetId, fault.name);
        await command("clearFault", assetId, fault.name);
        await command("triggerFault", assetId, fault.name);
        if (!activeFaults(assetId).includes(fault.name))
          problems.push(`${assetId} ${fault.name}: not active after re-trigger`);
        await command("clearFault", assetId, fault.name);
      }
    }
    expect(checked).toBeGreaterThan(40);
    expect(problems).toEqual([]);
  });
});
