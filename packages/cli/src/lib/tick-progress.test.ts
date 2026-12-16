import { afterEach, expect, test } from "bun:test";
import { createEngine } from "@miravo/core";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { startAdminServer } from "./admin-server.ts";
import { createSessionStore } from "./session-store.ts";
import { trackTickProgress } from "./tick-progress.ts";

const TICK_MS = 100;
const STALL_MS = 3 * TICK_MS;
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function runtime() {
  const engine = createEngine({ factoryName: "ready-after-resume", tickIntervalMs: TICK_MS });
  const clock = trackTickProgress(engine.bus);
  const server = startAdminServer({
    engine,
    network: { host: "127.0.0.1", port: 0, tickIntervalMs: TICK_MS },
    protocols: { getLastTickProgressAt: clock.lastProgressAt },
    auth: {
      verifyPassword: async () => true,
      isDefaultPassword: false,
      sessionStore: createSessionStore(),
      changePassword: async () => {},
    },
  });
  cleanup.push(async () => {
    await server.stop();
    clock.dispose();
    await engine.stop();
  });
  await engine.start();
  const ready = async () => {
    const response = await fetch(new URL(`${ADMIN_API_PREFIX}/readyz`, server.endpoint), {
      headers: { authorization: `Basic ${btoa("admin:x")}` },
    });
    return { status: response.status, body: (await response.json()) as { reason?: string } };
  };
  return { engine, ready };
}

test("/readyz is ready as soon as resume returns, however long the engine was paused", async () => {
  const { engine, ready } = await runtime();
  expect((await engine.execute({ type: "pause" })).success).toBe(true);
  await Bun.sleep(STALL_MS + 200);
  expect(await ready()).toMatchObject({
    status: 503,
    body: { reason: 'engine state is "paused"' },
  });

  expect((await engine.execute({ type: "resume" })).success).toBe(true);
  engine.scheduler.pause();
  expect((await ready()).status).toBe(200);
});

test("/readyz still reports a tick loop that stops after resume", async () => {
  const { engine, ready } = await runtime();
  await engine.execute({ type: "pause" });
  await engine.execute({ type: "resume" });
  engine.scheduler.pause();
  await Bun.sleep(STALL_MS + 200);
  expect(await ready()).toMatchObject({ status: 503, body: { reason: "tick loop stalled" } });
});
