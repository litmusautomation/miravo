import { expect } from "./expect";
import { test } from "./fixtures";
import type { Gateway, SocketRoute } from "./gateway";
import type { Locator, Page } from "./page";

test.use({ gateway: true });

async function runtimeLink(page: Page, gateway: Gateway, path: string) {
  let socket: SocketRoute | undefined;
  let holdConnection = false;
  let snapshots = 0;
  gateway.onSocket = (ws) => {
    socket = ws;
    if (!holdConnection) {
      ws.connectToServer().onMessage((message) => {
        if (JSON.parse(String(message)).type === "runtime:snapshot") snapshots++;
        ws.send(message);
      });
    }
  };
  await page.goto(path);
  await expect.poll(() => snapshots).toBeGreaterThan(0);
  return {
    drop: async () => {
      holdConnection = true;
      await socket?.close();
      await expect(page.locator("footer").getByText("reconnecting", { exact: true })).toBeVisible();
    },
    recover: async () => {
      const previous = snapshots;
      holdConnection = false;
      await socket?.close();
      await expect.poll(() => snapshots).toBeGreaterThan(previous);
    },
  };
}

test("launch waits for link recovery and a fresh confirmation", async ({ page, gateway }) => {
  const postedCommands = () =>
    gateway.requests.filter(
      (r) => r.method === "POST" && new URL(r.path, "http://x").pathname.endsWith("/commands"),
    );
  const link = await runtimeLink(page, gateway, "/catalog");
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Launch template?" });
  const launch = dialog.getByRole("button", { name: "Launch", exact: true });
  await link.drop();
  await expect(launch).toBeDisabled();
  await expect(dialog).toContainText(/reconnecting/i);
  expect(postedCommands().length).toBe(0);
  await link.recover();
  await expect(launch).toBeEnabled();
  expect(postedCommands().length).toBe(0);
  await launch.click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/highlight=/);
  expect(postedCommands().length).toBe(1);
  await expect(page.getByText("Command not sent", { exact: true })).toHaveCount(0);
});

test("cached and HTTP data do not enable launch before a live socket snapshot", async ({
  page,
  gateway,
}) => {
  let socket: SocketRoute | undefined;
  gateway.onSocket = (ws) => {
    socket = ws;
  };
  await page.goto("/catalog");
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  const launch = page.getByRole("dialog").getByRole("button", { name: "Launch", exact: true });
  await expect.poll(() => socket !== undefined).toBe(true);
  await expect(launch).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText(/still starting/i);
  socket?.connectToServer();
  await expect(launch).toBeEnabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const previousSocket = socket;
  await page.reload();
  await expect.poll(() => socket !== undefined && socket !== previousSocket).toBe(true);
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  await expect(launch).toBeDisabled();
  await socket?.close();
  await expect(page.locator("footer").getByText("reconnecting", { exact: true })).toBeVisible();
  await expect(launch).toBeDisabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  const failedSocket = socket;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => socket !== failedSocket).toBe(true);
  socket?.connectToServer();
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  await expect(launch).toBeEnabled();
});

test("incremental frames cannot replace a rejected initial snapshot", async ({ page, gateway }) => {
  let snapshot: string | Buffer | undefined;
  let receivedTick: number | undefined;
  let socket: SocketRoute | undefined;
  gateway.onSocket = (ws) => {
    socket = ws;
    ws.connectToServer().onMessage((message) => {
      const frame = JSON.parse(String(message));
      const type = frame.type;
      if (type === "runtime:snapshot") {
        snapshot = message;
        ws.send(JSON.stringify({ type: "runtime:snapshot", snapshot: {} }));
      } else {
        if (type === "runtime:tick") {
          if (receivedTick !== undefined) return;
          receivedTick = 987654321;
          ws.send(JSON.stringify({ ...frame, tick: receivedTick }));
          return;
        }
        ws.send(message);
      }
    });
  };
  await page.goto("/catalog");
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  const launch = page.getByRole("dialog").getByRole("button", { name: "Launch", exact: true });
  await expect.poll(() => receivedTick).toBeDefined();
  await expect(page.locator("footer").getByText("987,654,321", { exact: true })).toBeVisible();
  await expect(launch).toBeDisabled();
  expect(snapshot).toBeDefined();
  if (snapshot !== undefined) socket?.send(snapshot);
  await expect(launch).toBeEnabled();
});

test("a stalled initial connection offers recovery", async ({ page, gateway }) => {
  let socket: SocketRoute | undefined;
  gateway.onSocket = (ws) => {
    socket = ws;
  };
  await page.goto("/catalog");
  await expect.poll(() => socket !== undefined).toBe(true);
  const stalledSocket = socket;
  await expect(page.getByText("Waiting for Miravo connection")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => socket !== stalledSocket).toBe(true);
  socket?.connectToServer();
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Launch", exact: true }),
  ).toBeEnabled();
});

test("structural resync stays blocked until a fresh socket snapshot arrives", async ({
  page,
  gateway,
}) => {
  let holdSnapshots = false;
  let snapshots = 0;
  let ticks = 0;
  let releaseSocket: (() => void) | undefined;
  gateway.onSocket = (ws) => {
    const pending: (string | Buffer)[] = [];
    ws.connectToServer().onMessage((message) => {
      const type = JSON.parse(String(message)).type;
      if (type === "runtime:tick") ticks++;
      if (type === "runtime:snapshot") {
        snapshots++;
        if (holdSnapshots) {
          pending.push(message);
          releaseSocket = () => {
            for (const frame of pending.splice(0)) ws.send(frame);
          };
          return;
        }
      }
      if (pending.length) pending.push(message);
      else ws.send(message);
    });
  };
  await page.goto("/catalog");
  await expect.poll(() => snapshots).toBe(1);
  await page.getByRole("button", { name: "Launch", exact: true }).first().click();
  const launch = page.getByRole("dialog").getByRole("button", { name: "Launch", exact: true });
  holdSnapshots = true;
  const before = ticks;
  try {
    const response = await page.request.post("/api/commands", {
      data: { type: "spawn", model: "centrifugal-pump", assetPrefix: "resync-probe", count: 1 },
    });
    expect(((await response.json()) as { success: boolean }).success).toBe(true);
    await expect.poll(() => ticks).toBeGreaterThan(before + 1);
    await expect(launch).toBeDisabled();
    releaseSocket?.();
    await expect(launch).toBeEnabled();
  } finally {
    releaseSocket?.();
  }
});

test("spawn keeps the draft and waits to preview IDs until the link recovers", async ({
  page,
  gateway,
}) => {
  const previewCount = () =>
    gateway.requests.filter(
      (r) =>
        r.method === "POST" &&
        new URL(r.path, "http://x").pathname.endsWith("/commands") &&
        JSON.parse(r.body).dryRun,
    ).length;
  const link = await runtimeLink(page, gateway, "/models");
  await page.getByRole("button", { name: "Spawn", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Spawn assets?" });
  const spawn = dialog.getByRole("button", { name: "Spawn", exact: true });
  await expect(spawn).toBeEnabled();
  const target = page.getByLabel("ID or prefix");
  await target.fill("smart-factory-pump-001");
  await expect(dialog.locator("#spawn-asset-target-preview")).toContainText(/already exists/i);
  await link.drop();
  await expect(dialog.locator("#spawn-asset-target-preview")).toContainText(/reconnecting/i);
  const before = previewCount();
  await target.fill("reconnect-draft");
  await expect(page.getByText(/Reconnecting — link dropped/)).toBeVisible();
  expect(previewCount()).toBe(before);
  await expect(spawn).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
  await link.recover();
  await expect(target).toHaveValue("reconnect-draft");
  await expect(dialog.getByText(/Will likely create/)).toContainText("reconnect-draft");
  await expect(spawn).toBeEnabled();
});

interface ActionCase {
  readonly name: string;
  readonly path: string;
  readonly prepare: (page: Page) => Promise<Locator>;
}

const cases: ActionCase[] = [
  {
    name: "factory reset",
    path: "/control?tab=operate",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Reset", exact: true }).click();
      return page.getByRole("button", { name: "Confirm Reset", exact: true });
    },
  },
  {
    name: "template unload",
    path: "/",
    prepare: async (page) => {
      await page
        .locator("#template-smart-factory")
        .getByRole("button", { name: "Unload", exact: true })
        .click();
      return page.getByRole("dialog").getByRole("button", { name: "Unload", exact: true });
    },
  },
  {
    name: "asset removal",
    path: "/asset/smart-factory-pump-001?tab=operate",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      return page.getByRole("dialog").getByRole("button", { name: "Remove asset", exact: true });
    },
  },
  {
    name: "asset methods",
    path: "/asset/smart-factory-pump-001?tab=operate",
    prepare: async (page) => page.locator("#commands button"),
  },
  {
    name: "asset fault injection",
    path: "/asset/smart-factory-pump-001?tab=operate",
    prepare: async (page) => {
      await page.locator("#faults button").filter({ hasNotText: "Clear" }).first().click();
      return page.getByRole("dialog").getByRole("button", { name: "Inject fault", exact: true });
    },
  },
  ...["MQTT", "OPC UA"].map(
    (protocol): ActionCase => ({
      name: `${protocol} settings`,
      path: "/control",
      prepare: async (page) => {
        await page
          .getByRole("button", { name: new RegExp(protocol) })
          .first()
          .click();
        const section = page.getByRole("region", {
          name: `${protocol === "MQTT" ? "mqtt" : "opcua"} configuration`,
        });
        await section.getByRole("button", { name: "Edit settings", exact: true }).click();
        return section.getByRole("button", { name: "Apply & restart", exact: true });
      },
    }),
  ),
  {
    name: "adapter disable",
    path: "/control",
    prepare: async (page) => {
      await page
        .getByRole("button", { name: /OPC UA/ })
        .first()
        .click();
      return page.getByRole("button", { name: "Disable OPC UA", exact: true });
    },
  },
  {
    name: "fault lab",
    path: "/control?tab=operate",
    prepare: async (page) => {
      await page.getByLabel("Fault asset").fill("smart-factory-pump-001");
      await page.getByRole("option").first().click();
      await page.getByLabel("Fault type").click();
      await page.getByRole("option").first().click();
      return page.getByRole("button", { name: /^(Trigger|Clear)$/ });
    },
  },
  {
    name: "floor run controls",
    path: "/floor/smart-factory",
    prepare: async (page) =>
      page
        .getByRole("button", { name: "Pause", exact: true })
        .or(page.getByRole("group", { name: "Simulation speed", exact: true }).getByRole("button")),
  },
];

for (const scenario of cases) {
  test(`${scenario.name} follows runtime readiness`, async ({ page, gateway }) => {
    const link = await runtimeLink(page, gateway, scenario.path);
    const actions = await scenario.prepare(page);
    await expect(actions.first()).toBeVisible();
    const count = await actions.count();
    expect(count).toBeGreaterThan(0);
    for (const action of await actions.all()) await expect(action).toBeEnabled();
    await link.drop();
    if (await page.getByRole("dialog").count()) {
      await expect(
        page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }),
      ).toBeEnabled();
    }
    for (const action of await actions.all()) await expect(action).toBeDisabled();
    await link.recover();
    await expect(actions).toHaveCount(count);
    for (const action of await actions.all()) await expect(action).toBeEnabled();
    await expect(page.getByText("Command not sent", { exact: true })).toHaveCount(0);
  });
}

test.describe("runtime session lifecycle", () => {
  test.use({ authenticated: false });
  test("signing back in waits for a new socket snapshot", async ({ page, gateway }) => {
    let hold = false;
    let snapshots = 0;
    let socket: SocketRoute | undefined;
    gateway.onSocket = (ws) => {
      socket = ws;
      if (!hold)
        ws.connectToServer().onMessage((message) => {
          if (JSON.parse(String(message)).type === "runtime:snapshot") snapshots++;
          ws.send(message);
        });
    };
    const login = async () => {
      await page.getByLabel("Username").fill("admin");
      await page.getByLabel("Password").fill("admin");
      await page.getByRole("button", { name: /log in/i }).click();
      await expect(page.getByRole("link", { name: "Templates", exact: true })).toBeVisible();
    };
    await page.goto("/login");
    await login();
    await expect.poll(() => snapshots).toBe(1);
    await page.getByRole("banner").getByRole("button", { name: "admin", exact: true }).click();
    await page.getByRole("menuitem", { name: /log out/i }).click();
    await expect(page.getByLabel("Username")).toBeVisible();
    const previous = socket;
    hold = true;
    await login();
    await expect.poll(() => socket !== undefined && socket !== previous).toBe(true);
    await page.getByRole("link", { name: "Templates", exact: true }).click();
    await page.getByRole("button", { name: "Launch", exact: true }).first().click();
    const launch = page.getByRole("dialog").getByRole("button", { name: "Launch", exact: true });
    await expect(launch).toBeDisabled();
    socket?.connectToServer();
    await expect(launch).toBeEnabled();
  });
});
