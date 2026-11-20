import { describe, expect, test } from "bun:test";
import type { LEClient } from "./le-client.ts";
import { checkLeConnectivity } from "./le-connection-test.ts";
import type { LEDeviceHub } from "./le-devicehub.ts";

function createProbes(failing: "dt" | "dh" | "none" = "none") {
  const calls: string[] = [];
  const client = {
    async checkAuth() {
      calls.push("dt");
      if (failing === "dt") throw new Error("dt down");
    },
  } as unknown as LEClient;
  const hub = {
    async listDriverGroups() {
      calls.push("dh");
      if (failing === "dh") throw new Error("dh down");
      return [];
    },
  } as unknown as LEDeviceHub;
  return { calls, client, hub };
}

describe("checkLeConnectivity", () => {
  test("probes only Digital Twins for models and assets scopes", async () => {
    const { calls, client, hub } = createProbes("dh");
    await checkLeConnectivity(client, hub, ["models", "assets"]);
    expect(calls).toEqual(["dt"]);
  });

  test("probes only DeviceHub for the devices scope", async () => {
    const { calls, client, hub } = createProbes("dt");
    await checkLeConnectivity(client, hub, ["devices"]);
    expect(calls).toEqual(["dh"]);
  });

  test("probes both services for a full scope and surfaces failures", async () => {
    const ok = createProbes();
    await checkLeConnectivity(ok.client, ok.hub, ["devices", "models", "assets"]);
    expect(ok.calls).toEqual(["dt", "dh"]);

    const down = createProbes("dh");
    await expect(checkLeConnectivity(down.client, down.hub, ["devices", "models"])).rejects.toThrow(
      "dh down",
    );
  });
});
