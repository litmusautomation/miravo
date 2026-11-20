import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { withEnvVar } from "../commands/cli-test-setup.ts";
import {
  assertNoLiveFactory,
  removeDetachedRuntimeIfMatches,
  resolveRuntimeAdminUrl,
} from "./detached-runtime.ts";
import { acquireDetachedRuntimeLock } from "./startup-lock.ts";

test("cancelling a readiness body cannot expire a pointer whose PID is absent locally or bypass startup protection", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-pointer-cancellation-"));
  let stalled = true;
  let bodyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    bodyStarted = resolve;
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      if (!stalled) return Response.json({ processId: "still-live", status: "ok" });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"processId":'));
            bodyStarted();
          },
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  });
  const pointerPath = join(home, "detached.json");
  const pointer = JSON.stringify({
    pid: 1_073_741_824,
    processId: "still-live",
    hostname: hostname(),
    adminHost: "127.0.0.1",
    adminPort: server.port,
    startedAt: new Date().toISOString(),
  });
  try {
    await Bun.write(pointerPath, pointer);
    await withEnvVar("MIRAVO_HOME", home, () =>
      withEnvVar("MIRAVO_ADMIN_URL", "", async () => {
        const controller = new AbortController();
        const reason = new Error("Caller cancelled discovery");
        const resolving = resolveRuntimeAdminUrl(undefined, controller.signal);
        await started;
        controller.abort(reason);
        await expect(resolving).rejects.toBe(reason);
        expect(await Bun.file(pointerPath).text()).toBe(pointer);

        stalled = false;
        expect(await resolveRuntimeAdminUrl()).toBe(`http://127.0.0.1:${server.port}`);
        await expect(assertNoLiveFactory()).rejects.toThrow("already running");
        expect(await Bun.file(pointerPath).text()).toBe(pointer);
      }),
    );
  } finally {
    server.stop(true);
    await rm(home, { recursive: true, force: true });
  }
});

test("cancellation after held-lock verification preserves the pointer and the caller's lock", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-cleanup-cancellation-"));
  try {
    await withEnvVar("MIRAVO_HOME", home, async () => {
      const pointerPath = join(home, "detached.json");
      const identity = { pid: process.pid, processId: "cancel-before-delete" };
      const pointer = JSON.stringify({
        ...identity,
        hostname: hostname(),
        adminHost: "127.0.0.1",
        adminPort: 8080,
        startedAt: new Date().toISOString(),
      });
      await Bun.write(pointerPath, pointer);
      const lock = await acquireDetachedRuntimeLock();
      const controller = new AbortController();
      const reason = new Error("Caller cancelled cleanup");
      try {
        const removing = removeDetachedRuntimeIfMatches(
          identity,
          {
            async assertHeld() {
              await lock.assertHeld();
              controller.abort(reason);
            },
            release: () => lock.release(),
          },
          controller.signal,
        );
        await expect(removing).rejects.toBe(reason);
        expect(await Bun.file(pointerPath).text()).toBe(pointer);
        await lock.assertHeld();
      } finally {
        await lock.release();
      }
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
