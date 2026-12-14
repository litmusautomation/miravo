import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EmbeddedBroker } from "@miravo/mqtt";
import { DetroitPresenterStateSchema, EngineMetricsSnapshotSchema } from "@miravo/shared";
import { parseDocument } from "yaml";
import { PresenterAudit } from "../../lib/detroit-presenter/audit.ts";

const source = resolve(
  import.meta.dir,
  "../../../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit",
);
const password = crypto.randomUUID();
const basic = { authorization: `Basic ${btoa(`admin:${password}`)}` };
const presenter = "/api/detroit/presenter";
const disabled = {
  enabled: false,
  runId: null,
  session: null,
  mqtt: false,
  ownsSession: false,
  serverTime: expect.any(Number),
};
const start = (runId: string | null) => ({
  runId,
  requestId: crypto.randomUUID(),
  action: "start",
  mode: "free",
  drill: "mqtt",
});
let home: string;
let template: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "miravo-detroit-cli-"));
  template = join(home, "acme-detroit.miravo.yaml");
  const model = "standby-generator.asset.yaml";
  await copyFile(join(source, model), join(home, model));
  const doc = parseDocument(await Bun.file(join(source, "acme-detroit.miravo.yaml")).text());
  doc.set("protocols", { mqtt: { embedded: true, host: "127.0.0.1", payload: "plain" } });
  await Bun.write(template, doc.toString());
});
afterEach(async () => rm(home, { recursive: true, force: true }));

async function boot(
  env: Record<string, string>,
  run: (url: string) => Promise<void>,
  path = template,
  args: string[] = [],
) {
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      resolve(import.meta.dir, "../../index.ts"),
      "start",
      "-t",
      path,
      "--name",
      "presenter",
      "--no-ui",
      "--auto-ports",
      "--tick",
      "100",
      ...args,
    ],
    env: {
      MIRAVO_HOME: home,
      MIRAVO_ADMIN_PASSWORD: password,
      MIRAVO_SERIAL_JOURNAL: join(home, "journal", "serial.sqlite"),
      MIRAVO_DETROIT_PRESENTER: "true",
      ...env,
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  const errors = new Response(child.stderr).text();
  try {
    const record = join(home, "detached.json");
    const deadline = performance.now() + 10_000;
    while (!(await Bun.file(record).exists())) {
      if (child.exitCode !== null) throw new Error(await errors);
      if (performance.now() >= deadline) throw new Error("CLI did not start");
      await Bun.sleep(25);
    }
    const { adminPort } = await Bun.file(record).json();
    await run(`http://127.0.0.1:${adminPort}`);
  } finally {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await child.exited;
    clearTimeout(timer);
  }
  expect(child.exitCode, await errors).toBe(0);
}

function post(url: string, data: object, headers: Record<string, string>) {
  return fetch(url, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(data),
  });
}

async function login(url: string) {
  const res = await post(`${url}/api/auth/login`, { username: "admin", password }, {});
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error(`Login failed: ${await res.text()}`);
  return { cookie };
}

async function state(api: string, headers: Record<string, string> = basic) {
  const sent = Date.now();
  const result = DetroitPresenterStateSchema.parse(await (await fetch(api, { headers })).json());
  expect(result.serverTime).toBeGreaterThanOrEqual(sent);
  expect(result.serverTime).toBeLessThanOrEqual(Date.now());
  return result;
}

async function metrics(url: string, headers: Record<string, string>) {
  const res = await fetch(`${url}/api/metrics`, { headers });
  const { core, adapters } = EngineMetricsSnapshotSchema.parse(await res.json());
  const mqtt = adapters.find((item) => item.name === "mqtt");
  if (!mqtt) throw new Error("Expected MQTT metrics");
  return { ticks: core.tickCount, ...mqtt.metrics };
}

test("Detroit admin routes authenticate and bind strict commands to the initiating login and run", async () => {
  const env = { MIRAVO_ORDER_RELEASE: join(home, "orders", "current.json") };
  let previousRun: string | null = null;
  await boot(env, async (url) => {
    const api = url + presenter;
    expect((await fetch(api)).status).toBe(401);
    const initial = await state(api);
    expect(initial).toEqual({
      enabled: true,
      runId: expect.any(String),
      session: null,
      mqtt: true,
      ownsSession: false,
      serverTime: expect.any(Number),
    });
    using journal = new Database(join(home, "journal", "serial.sqlite"), { readonly: true });
    expect(journal.query("SELECT runId FROM order_requests WHERE flow='detroit'").all()).toEqual([
      { runId: initial.runId },
    ]);
    previousRun = initial.runId;
    const request = start(initial.runId);
    expect((await post(api, request, {})).status).toBe(401);
    expect((await post(api, request, basic)).status).toBe(401);
    const first = await login(url);
    expect((await post(api, { ...request, operator: "admin" }, first)).status).toBe(400);
    const sent = Date.now();
    const result = DetroitPresenterStateSchema.parse(
      await (await post(api, request, first)).json(),
    );
    expect(result.serverTime).toBeGreaterThanOrEqual(sent);
    expect(result.serverTime).toBeLessThanOrEqual(Date.now());
    expect(result).toMatchObject({
      enabled: true,
      runId: initial.runId,
      ownsSession: true,
      session: { phase: "normal", drill: "mqtt" },
    });
    expect(JSON.stringify(result)).not.toContain(first.cookie.split("=")[1] ?? "");
    const trigger = {
      action: "trigger",
      sessionId: result.session?.sessionId,
      runId: initial.runId,
      requestId: crypto.randomUUID(),
    };
    const other = await login(url);
    expect((await state(api, first)).ownsSession).toBe(true);
    expect((await state(api, other)).ownsSession).toBe(false);
    expect((await state(api)).ownsSession).toBe(false);
    expect((await post(api, trigger, other)).status).toBe(409);
    const command = { ...trigger, requestId: crypto.randomUUID() };
    expect(await (await post(api, command, first)).json()).toMatchObject({
      session: { phase: "active" },
    });
    expect((await post(api, command, first)).status).toBe(409);
  });
  {
    using db = new Database(join(home, "detroit-presenter.sqlite"), { readonly: true });
    expect(
      db.query("SELECT event FROM presenter_audit ORDER BY sequence DESC LIMIT 1").get(),
    ).toEqual({ event: "interrupted" });
  }
  await boot(env, async (url) => {
    const next = await state(url + presenter);
    expect(next).toMatchObject({ enabled: true, session: null, mqtt: true });
    expect(next.runId).not.toBe(previousRun);
    expect((await post(url + presenter, start(previousRun), await login(url))).status).toBe(409);
  });
}, 30_000);

test.each(["corrupt audit", "same path", "journal sidecar", "order path"])(
  "%s disables only the presenter and leaves serial requests and admin routes available",
  async (problem) => {
    const audit = join(home, "detroit-presenter.sqlite");
    const journal =
      problem === "same path"
        ? audit
        : problem === "journal sidecar"
          ? `${audit}-wal`
          : join(home, "serial.sqlite");
    const release = problem === "order path" ? audit : join(home, "current.json");
    if (problem === "corrupt audit") await Bun.write(audit, "not a database");
    await boot({ MIRAVO_SERIAL_JOURNAL: journal, MIRAVO_ORDER_RELEASE: release }, async (url) => {
      expect(await state(url + presenter)).toEqual(disabled);
      expect((await metrics(url, basic)).connected).toBe(true);
      using db = new Database(journal, { readonly: true });
      expect(db.query("SELECT flow FROM order_requests").all()).toEqual([{ flow: "detroit" }]);
    });
  },
  20_000,
);

test("Detroit booted at 2× allows a new session after returning to 1×", async () => {
  await boot(
    {},
    async (url) => {
      const api = url + presenter;
      const headers = await login(url);
      expect(await state(api)).toEqual(disabled);
      const resume = await post(
        `${url}/api/commands`,
        { type: "setSpeed", multiplier: 1 },
        headers,
      );
      expect(await resume.json()).toMatchObject({ success: true });
      const current = await state(api);
      expect(current.enabled).toBe(true);
      expect(await (await post(api, start(current.runId), headers)).json()).toMatchObject({
        ownsSession: true,
        session: { phase: "normal" },
      });
    },
    template,
    ["--speed", "2"],
  );
}, 20_000);

test("an HTTP audit failure releases the hold and disables only the presenter", async () => {
  const path = join(home, "detroit-presenter.sqlite");
  new PresenterAudit(path).close();
  {
    using db = new Database(path);
    db.exec(`CREATE TRIGGER fail_cancel BEFORE INSERT ON presenter_audit
      WHEN NEW.event='cancelled' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
  }
  await boot({}, async (url) => {
    const api = url + presenter;
    const headers = await login(url);
    const { runId } = await state(api);
    const { session } = DetroitPresenterStateSchema.parse(
      await (await post(api, start(runId), headers)).json(),
    );
    const act = (action: string) =>
      post(
        api,
        { runId, action, sessionId: session?.sessionId, requestId: crypto.randomUUID() },
        headers,
      );
    expect((await act("trigger")).status).toBe(200);
    expect((await metrics(url, headers)).publishing).toBe(false);
    const result = await act("cancel");
    expect(result.status).toBe(500);
    expect(await result.text()).toContain("audit storage");
    expect((await metrics(url, headers)).publishing).toBe(true);
    expect(await state(api)).toEqual(disabled);
  });
}, 20_000);

test("a paused Detroit run refuses unattended MQTT drills", async () => {
  await boot({}, async (url) => {
    const api = url + presenter;
    const { runId } = await state(api);
    const headers = await login(url);
    const pause = await post(`${url}/api/commands`, { type: "pause" }, headers);
    expect(await pause.json()).toMatchObject({ success: true });
    const request = { ...start(runId), mode: "unattended" };
    expect(await (await post(api, request, headers)).json()).toEqual(disabled);
    const resume = await post(`${url}/api/commands`, { type: "resume" }, headers);
    expect(await resume.json()).toMatchObject({ success: true });
    expect(await state(api)).toMatchObject({ enabled: true, runId, session: null });
  });
}, 20_000);

test.each(["setSpeed", "pause"])(
  "a publication hold keeps MQTT connected and releases on %s without presenter polling",
  async (type) => {
    const broker = new EmbeddedBroker();
    await broker.start(0);
    const env = {
      MIRAVO_MQTT_MODE: "external",
      MIRAVO_MQTT_URL: `mqtt://127.0.0.1:${broker.port}`,
    };
    try {
      await boot(env, async (url) => {
        const api = url + presenter;
        const headers = await login(url);
        const { runId } = await state(api);
        const result = DetroitPresenterStateSchema.parse(
          await (await post(api, start(runId), headers)).json(),
        );
        const trigger = {
          action: "trigger",
          runId,
          requestId: crypto.randomUUID(),
          sessionId: result.session?.sessionId,
        };
        expect((await post(api, trigger, headers)).status).toBe(200);
        const held = await metrics(url, headers);
        expect(held).toMatchObject({ connected: true, publishing: false });
        const tickDeadline = performance.now() + 3000;
        let later = held;
        while (later.ticks < held.ticks + 2 && performance.now() < tickDeadline) {
          await Bun.sleep(100);
          later = await metrics(url, headers);
        }
        expect(later.ticks).toBeGreaterThanOrEqual(held.ticks + 2);
        expect(later.messagesAttempted).toBe(held.messagesAttempted);
        const change = type === "pause" ? { type } : { type, multiplier: 2 };
        const command = await post(`${url}/api/commands`, change, headers);
        expect(await command.json()).toMatchObject({ success: true });
        if (type === "pause") {
          expect(await metrics(url, headers)).toMatchObject({ connected: true, publishing: true });
          expect(await state(api)).toEqual(disabled);
          const resume = await post(`${url}/api/commands`, { type: "resume" }, headers);
          expect(await resume.json()).toMatchObject({ success: true });
        }
        const deadline = performance.now() + 3000;
        let restored = later;
        while (
          restored.messagesPublished <= held.messagesAttempted &&
          performance.now() < deadline
        ) {
          await Bun.sleep(100);
          restored = await metrics(url, headers);
        }
        expect(restored).toMatchObject({ connected: true, publishing: true });
        expect(restored.messagesPublished).toBeGreaterThan(held.messagesAttempted);
        if (type === "pause") {
          expect(await state(api)).toMatchObject({
            enabled: true,
            session: { phase: "interrupted" },
          });
        } else expect(await state(api)).toEqual(disabled);
      });
    } finally {
      await broker.stop();
    }
  },
  20_000,
);

test.each([
  ["explicit opt-in", { MIRAVO_DETROIT_PRESENTER: "1" }],
  ["a serial journal", { MIRAVO_SERIAL_JOURNAL: "" }],
  ["authentication", { MIRAVO_ANONYMOUS_LOGIN: "true" }],
  ["the assigned template", {}],
] as const)(
  "the CLI cannot run presenter drills without %s",
  async (missing, env) => {
    const path = missing === "the assigned template" ? join(home, "other.miravo.yaml") : template;
    if (path !== template) await copyFile(template, path);
    await boot(
      env,
      async (url) => {
        expect(await state(url + presenter)).toEqual(disabled);
        const headers = missing === "authentication" ? basic : await login(url);
        const response = await post(url + presenter, start(crypto.randomUUID()), headers);
        if (missing === "authentication") expect(response.status).toBe(401);
        else expect(await response.json()).toEqual(disabled);
        expect(await Bun.file(join(home, "detroit-presenter.sqlite")).exists()).toBe(false);
      },
      path,
    );
  },
  20_000,
);
