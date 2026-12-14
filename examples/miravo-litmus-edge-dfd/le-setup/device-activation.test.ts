import { expect, test } from "bun:test";
import { ensureDevicesRunning } from "./device-activation.js";
import { DeviceHub, inventory } from "./devicehub.fixture.js";
import source from "./le-template.json";

const devices = inventory(source);
const token = "offline-token";

test("an empty initial OPC UA sample is polled without restarting a running driver", async () => {
  const edge = new DeviceHub();
  edge.samples.push([]);
  expect(await ensureDevicesRunning(edge, token, devices)).toBe(11);
  expect(edge.starts).toHaveLength(11);
  expect(edge.stops).toHaveLength(0);
});

test("unknown device health is neither a successful start nor permission to restart", async () => {
  const edge = new DeviceHub();
  edge.invalidLog = true;
  await expect(ensureDevicesRunning(edge, token, devices)).rejects.toThrow("Cannot verify");
  expect(edge.starts).toHaveLength(0);
});

for (const reply of ["partial", "duplicate"]) {
  test(`${reply} OPC UA failure cannot authorize a restart on the final check`, async () => {
    const edge = new DeviceHub();
    const [opc] = devices.filter((d) => d.Properties.some((p) => p.Name === "ServerURL"));
    edge.starts.push(opc.ID);
    const failed = edge.registers
      .filter((r) => r.DeviceID === opc.ID)
      .slice(0, 3)
      .map(({ ID }) => ({ ID, State: "Failed" }));
    edge.samples.push(
      ...Array(5).fill(failed),
      reply === "partial" ? failed.slice(0, 1) : [failed[0], failed[1], failed[0]],
    );
    await expect(ensureDevicesRunning(edge, token, [opc])).rejects.toThrow("OPC UA");
    expect(edge.stops).toHaveLength(0);
    expect(edge.starts).toEqual([opc.ID]);
  }, 16000);
}
