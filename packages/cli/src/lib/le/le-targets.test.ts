import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MiravoError } from "@miravo/shared";
import { resolveSourceEndpoint } from "./le-auth.ts";
import {
  addTarget,
  getDefaultTarget,
  integrationsDirPath,
  loadTargets,
  operationsFilePath,
  targetsFilePath,
  touchTarget,
  updateTarget,
} from "./le-targets.ts";

let testHome = "";
let prevMiravoHome: string | undefined;
let prevSourceHostname: string | undefined;

beforeEach(async () => {
  prevMiravoHome = Bun.env["MIRAVO_HOME"];
  prevSourceHostname = Bun.env["MIRAVO_SOURCE_HOSTNAME"];
  delete Bun.env["MIRAVO_SOURCE_HOSTNAME"];
  testHome = await mkdtemp(join(tmpdir(), "miravo-integrations-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
});

afterEach(async () => {
  if (prevMiravoHome === undefined) {
    delete Bun.env["MIRAVO_HOME"];
  } else {
    Bun.env["MIRAVO_HOME"] = prevMiravoHome;
  }
  if (prevSourceHostname !== undefined) Bun.env["MIRAVO_SOURCE_HOSTNAME"] = prevSourceHostname;
  await rm(testHome, { recursive: true, force: true });
});

describe("le-targets storage layout", () => {
  test("writes targets under ~/.miravo/integrations/targets.json", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Production LE",
      hostname: "10.1.2.3",
      apiToken: "token-1",
      sourceHostname: "host.docker.internal",
    });

    const targets = await loadTargets();
    expect(targets).toHaveLength(1);
    expect(targets[0]?.label).toBe("Production LE");

    const targetFileExists = await Bun.file(targetsFilePath()).exists();
    expect(integrationsDirPath()).toBe(`${testHome}/integrations`);
    expect(targetFileExists).toBe(true);
  });

  test("default target is first entry in targets file", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "First",
      hostname: "10.0.0.1",
      apiToken: "first-token",
      sourceHostname: "host.docker.internal",
    });
    await addTarget({
      integrationId: "litmus-edge",
      label: "Second",
      hostname: "10.0.0.2",
      apiToken: "second-token",
      sourceHostname: "host.docker.internal",
    });

    const defaultTarget = await getDefaultTarget();
    expect(defaultTarget?.label).toBe("First");
    expect(operationsFilePath()).toBe(`${testHome}/integrations/operations.jsonl`);
  });

  test("serializes concurrent target writes", async () => {
    const first = await addTarget({
      integrationId: "litmus-edge",
      label: "First",
      hostname: "10.0.0.1",
      apiToken: "first-token",
      sourceHostname: "host.docker.internal",
    });
    const second = await addTarget({
      integrationId: "litmus-edge",
      label: "Second",
      hostname: "10.0.0.2",
      apiToken: "second-token",
      sourceHostname: "host.docker.internal",
    });

    await Promise.all([
      updateTarget(first.id, { label: "First updated" }),
      touchTarget(second.id),
      updateTarget(second.id, { hostname: "10.0.0.22" }),
    ]);

    const targets = await loadTargets();
    expect(targets.map((target) => target.id).sort()).toEqual([first.id, second.id].sort());
    expect(targets.find((target) => target.id === first.id)?.label).toBe("First updated");
    expect(targets.find((target) => target.id === second.id)?.hostname).toBe("10.0.0.22");
    expect(typeof targets.find((target) => target.id === second.id)?.lastUsedAt).toBe("number");
  });

  test("rejects duplicate labels in storage", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Production LE",
      hostname: "10.0.0.1",
      apiToken: "first-token",
      sourceHostname: "host.docker.internal",
    });

    await expect(
      addTarget({
        integrationId: "litmus-edge",
        label: " production le ",
        hostname: "10.0.0.2",
        apiToken: "second-token",
        sourceHostname: "host.docker.internal",
      }),
    ).rejects.toThrow(MiravoError);
  });

  test("rejects duplicate labels on update", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Production LE",
      hostname: "10.0.0.1",
      apiToken: "first-token",
      sourceHostname: "host.docker.internal",
    });
    const staging = await addTarget({
      integrationId: "litmus-edge",
      label: "Staging LE",
      hostname: "10.0.0.2",
      apiToken: "second-token",
      sourceHostname: "host.docker.internal",
    });

    await expect(updateTarget(staging.id, { label: " production le " })).rejects.toThrow(
      MiravoError,
    );
  });
});

describe("le-targets exposed ports", () => {
  test("touchTarget remembers exposed ports and later touches keep them", async () => {
    const target = await addTarget({
      integrationId: "litmus-edge",
      label: "LE",
      hostname: "10.1.2.3",
      apiToken: "token-1",
      sourceHostname: "host.docker.internal",
    });

    await touchTarget(target.id, { modbus: 5502 });
    await touchTarget(target.id);

    const [saved] = await loadTargets();
    expect(saved?.exposedPorts).toEqual({ modbus: 5502 });
  });

  test("empty exposed ports clear a saved override", async () => {
    const target = await addTarget({
      integrationId: "litmus-edge",
      label: "LE",
      hostname: "10.1.2.3",
      apiToken: "token-1",
      sourceHostname: "host.docker.internal",
      exposedPorts: { modbus: 5502 },
    });

    await touchTarget(target.id, {});

    const [saved] = await loadTargets();
    expect(saved?.exposedPorts).toEqual({});
  });

  test("saved ports follow the target that supplies the source hostname", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "remote-le",
      hostname: "10.1.2.3",
      apiToken: "token-1",
      sourceHostname: "192.168.1.100",
      exposedPorts: { modbus: 5502 },
    });

    expect(await resolveSourceEndpoint({ target: "remote-le" })).toEqual({
      sourceHostname: "192.168.1.100",
      exposedPorts: { modbus: 5502 },
    });
    expect(
      await resolveSourceEndpoint({ target: "remote-le", exposedPorts: { modbus: 6502 } }),
    ).toEqual({ sourceHostname: "192.168.1.100", exposedPorts: { modbus: 6502 } });
    expect(await resolveSourceEndpoint({ sourceHostname: "miravo-site" })).toEqual({
      sourceHostname: "miravo-site",
      exposedPorts: undefined,
    });
  });
});
