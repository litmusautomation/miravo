import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine } from "@miravo/core";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { withEnvVar } from "../../commands/cli-test-setup.ts";
import type { DetachedRuntimeRecord } from "../detached-runtime.ts";
import { acquireDetachedRuntimeLock } from "../startup-lock.ts";
import { discoverProbe } from "./discovery.ts";
import { ProbeError } from "./result.ts";

test.each(["readyz", "state", "manifest", "cleanup-lock"])(
  "CLI bounds %s discovery without removing or stopping its pointer target",
  async (delayedPath) => {
    const home = await mkdtemp(join(tmpdir(), "miravo-probe-deadline-"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const heldLockCase = delayedPath === "cleanup-lock";
    const engine = createEngine({
      factoryName: "probe-deadline",
      tickIntervalMs: 20,
      persistence: { enabled: false },
    });
    if (heldLockCase) await engine.start();
    const ticksBefore = engine.getMetrics().core.tickCount;
    let delayedRequestedAt: number | undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (
          path === `${ADMIN_API_PREFIX}/${delayedPath}` ||
          (heldLockCase && path === `${ADMIN_API_PREFIX}/readyz`)
        ) {
          delayedRequestedAt = Date.now();
          if (!heldLockCase) await gate;
        }
        if (path === `${ADMIN_API_PREFIX}/state`) return Response.json(engine.getState());
        if (path === `${ADMIN_API_PREFIX}/manifest`) return Response.json(engine.getManifest());
        return Response.json({ processId: "delayed-factory", status: "ok" });
      },
    });
    const pointer: DetachedRuntimeRecord = {
      pid: process.pid,
      processId: heldLockCase ? "stale-factory" : "delayed-factory",
      hostname: hostname(),
      adminHost: "127.0.0.1",
      adminPort: server.port ?? 0,
      startedAt: new Date().toISOString(),
    };
    const pointerPath = join(home, "detached.json");
    const savedPointer = JSON.stringify(pointer);
    await Bun.write(pointerPath, savedPointer);
    const lock = heldLockCase
      ? await withEnvVar("MIRAVO_HOME", home, () => acquireDetachedRuntimeLock())
      : undefined;
    const lockFiles = (await readdir(home)).filter((name) => name.startsWith("detached.lock."));
    const lockContents = await Promise.all(
      lockFiles.map((name) => Bun.file(join(home, name)).text()),
    );
    const env: NodeJS.ProcessEnv = { ...Bun.env, CI: "1", MIRAVO_HOME: home };
    delete env["MIRAVO_ADMIN_URL"];
    const started = Date.now();
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL("../../index.ts", import.meta.url)),
        "probe",
        "modbus",
        "--asset",
        "pump-001",
        "--member",
        "pressure",
        "--timeout-ms",
        "250",
        "--json",
      ],
      { stdout: "pipe", stderr: "pipe", env },
    );
    const watchdog = setTimeout(() => child.kill(), 6000);
    try {
      const stdout = new Response(child.stdout).text();
      const stderr = new Response(child.stderr).text();
      expect(await child.exited).toBe(2);
      const exitedAt = Date.now();
      expect(JSON.parse(await stdout)).toMatchObject({
        schemaVersion: 1,
        results: [],
        outcome: { code: "DEADLINE_EXCEEDED", exitCode: 2 },
      });
      expect(await stderr).toBe("");
      expect(await Bun.file(pointerPath).text()).toBe(savedPointer);
      process.kill(pointer.pid, 0);
      const response = await fetch(`http://127.0.0.1:${server.port}/health`, {
        signal: AbortSignal.timeout(500),
      });
      expect(await response.json()).toMatchObject({ processId: "delayed-factory", status: "ok" });
      if (lock) {
        expect((await readdir(home)).filter((name) => name.startsWith("detached.lock."))).toEqual(
          lockFiles,
        );
        expect(
          await Promise.all(lockFiles.map((name) => Bun.file(join(home, name)).text())),
        ).toEqual(lockContents);
        await withEnvVar("MIRAVO_HOME", home, () => lock.assertHeld());
        expect(engine.getMetrics().core.tickCount).toBeGreaterThan(ticksBefore);
      }
      expect(delayedRequestedAt).toBeDefined();
      expect(exitedAt - (delayedRequestedAt ?? started)).toBeLessThan(1250);
      expect(exitedAt - started).toBeLessThan(1750);
    } finally {
      clearTimeout(watchdog);
      child.kill();
      await child.exited;
      release();
      server.stop(true);
      if (lock) await withEnvVar("MIRAVO_HOME", home, () => lock.release());
      if (heldLockCase) await engine.stop();
      await rm(home, { recursive: true, force: true });
    }
  },
  10000,
);

test("an admin request that times out at the probe deadline reports DEADLINE_EXCEEDED before the probe signal aborts", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Promise<Response>(() => {}),
  });
  try {
    const rejection = await discoverProbe(
      {
        protocol: "modbus",
        asset: "pump-001",
        members: ["pressure"],
        adminUrl: `http://127.0.0.1:${server.port}`,
      },
      "modbus",
      Date.now() + 40,
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(ProbeError);
    expect((rejection as ProbeError).outcome).toMatchObject({
      code: "DEADLINE_EXCEEDED",
      exitCode: 2,
    });
  } finally {
    server.stop(true);
  }
});
