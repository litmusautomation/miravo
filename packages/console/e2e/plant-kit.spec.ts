import { expect } from "./expect";
import { test } from "./fixtures";
import type { Page } from "./page";
import { event, FAKE, flowMember, openPlant, snapshot, tick } from "./plant-kit-fixture";
import { expectCenteredPlant } from "./plant-kit-layout-cases";

interface DOMRectJSON {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const flowShown = (page: Page, pipe: number) =>
  page
    .locator("path.mp-flow")
    .nth(pipe)
    .evaluate((el) => getComputedStyle(el).visibility === "visible");

test("draws every asset and connection without overlapping equipment", async ({ page }) => {
  await openPlant(page, FAKE);

  await expect(page.locator("g.mp-node[data-id='spare']")).toBeVisible();
  const pipes = page.locator("path.mp-pipe");
  await expect(pipes).toHaveCount(3);
  expect(
    await pipes.evaluateAll((all) =>
      all.map((p) => `${p.getAttribute("data-medium")}/${p.getAttribute("data-kind")}`),
    ),
  ).toEqual(["water/bound", "water/bound", "water/declared"]);

  const boxes = await page
    .locator("g.mp-node rect.mp-ring")
    .evaluateAll((rings) => rings.map((r) => r.getBoundingClientRect().toJSON()));
  expect(boxes).toHaveLength(5);
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1))
      expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).toBe(
        false,
      );
});

test("flow animates only where a meter reads above zero", async ({ page }) => {
  const plant = await openPlant(page, FAKE);

  await expect.poll(() => flowShown(page, 0)).toBe(true);
  expect(await flowShown(page, 1)).toBe(false);
  expect(await flowShown(page, 2)).toBe(false);

  plant.send(
    tick([
      { assetId: "pump-a", memberName: "flow_rate", value: 0 },
      { assetId: "pump-b", memberName: "flow_rate", value: 8 },
    ]),
  );
  await expect.poll(() => flowShown(page, 1)).toBe(true);
  expect(await flowShown(page, 0)).toBe(false);
  expect(await flowShown(page, 2)).toBe(false);

  plant.send(event({ kind: "engine:state", from: "running", to: "paused" }));
  await expect(page.getByRole("status").filter({ hasText: "Paused" })).toBeVisible();
  for (const pipe of [0, 1, 2]) expect(await flowShown(page, pipe)).toBe(false);
});

test("opposing water bindings animate only in the metered direction", async ({ page }) => {
  const plant = await openPlant(page, FAKE);
  const next = snapshot();
  next.snapshot.templates[0]?.connections.push({
    from: "tank-1",
    to: "pump-a",
    medium: "water",
    kind: "bound",
  });
  plant.send({
    ...next,
    snapshot: {
      ...next.snapshot,
      assetDetails: next.snapshot.assetDetails.map((d) =>
        d.id === "pump-a"
          ? {
              ...d,
              inputs: [
                {
                  port: "return",
                  asset: "tank-1",
                  member: "flow_rate",
                  flow: "in",
                  medium: "water",
                },
              ],
            }
          : d.id === "tank-1"
            ? { ...d, members: [flowMember(0)] }
            : d,
      ),
    },
  });
  await expect(page.locator("path.mp-pipe")).toHaveCount(4);
  expect(await flowShown(page, 0)).toBe(true);
  expect(await flowShown(page, 3)).toBe(false);

  plant.send(
    tick([
      { assetId: "pump-a", memberName: "flow_rate", value: 0 },
      { assetId: "tank-1", memberName: "flow_rate", value: 8 },
    ]),
  );
  await expect.poll(() => flowShown(page, 3)).toBe(true);
  expect(await flowShown(page, 0)).toBe(false);
});

test("a fault marks its equipment and the alarm list, until it clears", async ({ page }) => {
  const plant = await openPlant(page, FAKE);
  const pump = page.locator("g.mp-node[data-id='pump-a']");
  await expect(pump).toHaveAttribute("data-state", "running");

  plant.send(
    event({ kind: "fault:triggered", assetId: "pump-a", fault: "seal_leak", effects: {} }),
  );
  await expect(pump).toHaveAttribute("data-state", "fault");
  const alarm = page.locator(".mp-alarm");
  await expect(alarm).toHaveCount(1);
  await expect(alarm).toHaveText(/Pump A · seal leak/);
  await expect(alarm).toHaveAttribute("data-active", "true");

  plant.send(event({ kind: "fault:cleared", assetId: "pump-a", fault: "seal_leak" }));
  await expect(pump).toHaveAttribute("data-state", "running");
  await expect(alarm).toHaveText(/Pump A · seal leak \(cleared\)/);
  await expect(alarm).toHaveAttribute("data-active", "false");
});

test("the details drawer starts closed, counts active alarms and opens on select", async ({
  page,
}) => {
  const plant = await openPlant(page, FAKE);
  const rail = page.locator(".mp-rail");
  const details = page.getByRole("button", { name: /^Details/ });
  const badge = details.locator(".mp-badge");
  await expect(rail).toBeHidden();
  await expect(badge).toBeHidden();

  plant.send(
    event({ kind: "fault:triggered", assetId: "pump-a", fault: "seal_leak", effects: {} }),
  );
  await expect(badge).toHaveText("1");
  await expect(rail).toBeHidden();

  await page.locator("g.mp-node[data-id='pump-a']").click();
  await expect(rail).toBeVisible();
  await expect(details).toHaveAttribute("aria-expanded", "true");

  await details.click();
  await expect(rail).toBeHidden();
  await details.click();
  await page.reload();
  await expect(page.locator(".mp-rail")).toBeVisible();
});

test("a resync keeps the zoom and a control draft being typed", async ({ page }) => {
  const plant = await openPlant(page, FAKE, {}, { reconnectSimTime: 5 });
  await page.locator("g.mp-node[data-id='pump-a']").click();
  const draft = page.getByLabel("Value");
  await draft.fill("77");
  const viewBox = () => page.locator("svg.mp-schematic").getAttribute("viewBox");
  const opened = await viewBox();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const zoomed = await viewBox();
  expect(zoomed).not.toBe(opened);

  plant.send({ type: "runtime:resync-required", revision: 1, reason: "test" });
  await expect(page.locator(".mp-sub")).toContainText("sim 00:00:05");

  expect(await viewBox()).toBe(zoomed);
  await expect(draft).toHaveValue("77");
});

test("a snapshot updates pipe medium even when geometry is unchanged", async ({ page }) => {
  const plant = await openPlant(page, FAKE);
  const next = snapshot();
  const connection = { from: "pump-a", to: "tank-1", medium: "water", kind: "bound" };
  next.snapshot.templates = next.snapshot.templates.map((tpl) => ({
    ...tpl,
    connections: [connection],
  }));
  plant.send(next);
  const pipe = page.locator("path.mp-pipe");
  await expect(pipe).toHaveCount(1);
  await expect(pipe).toHaveAttribute("data-medium", "water");
  const geometry = await pipe.getAttribute("d");

  connection.medium = "air";
  plant.send(next);
  await expect(pipe).toHaveAttribute("data-medium", "air");
  await expect(pipe).toHaveAttribute("d", geometry ?? "");
});

test.describe("controls report the server's answer", () => {
  async function setup(page: Page, controlTokenRequired = true) {
    const plant = await openPlant(page, FAKE, {}, { controlTokenRequired });
    return {
      requests: plant.fake.requests,
      plant,
      answer: (next: { status: number; body: unknown }) => plant.fake.answer(next),
    };
  }

  const select = (page: Page) => page.locator("g.mp-node[data-id='pump-a']").click();
  const result = (page: Page) => page.locator(".mp-result");
  const set = (page: Page, value: string) =>
    page
      .getByLabel("Value")
      .fill(value)
      .then(() => page.getByRole("button", { name: "Set", exact: true }).click());

  test("anonymous controls work immediately without a token or Connection step", async ({
    page,
  }) => {
    const { requests } = await setup(page, false);
    await select(page);
    await expect(page.locator(".mp-controls").getByText(/read-only|unlock controls/i)).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Set", exact: true })).toBeEnabled();
    await set(page, "75");
    await expect(result(page)).toHaveText("Speed set to 75.");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.authorization).toBeUndefined();
    expect(requests[0]?.body).toEqual({
      assetId: "pump-a",
      type: "setMember",
      member: "speed_command",
      value: 75,
    });
  });

  test("auth-on controls show one unlock line above disabled controls", async ({ page }) => {
    const { requests, plant } = await setup(page);
    const next = snapshot();
    const pump = next.snapshot.assetDetails.find((d) => d.id === "pump-a");
    if (!pump) throw new Error("Missing pump fixture");
    pump.controls.members.push({
      name: "flow_rate",
      dataType: "Double",
      unit: "m3/h",
      range: [0, 100],
    });
    plant.send(next);
    await select(page);
    const unlock = page.getByText("Paste Connection JSON to unlock controls", { exact: true });
    await expect(unlock).toHaveCount(1);
    await expect(page.locator(".mp-controls > h2 + p")).toHaveText(
      "Paste Connection JSON to unlock controls",
    );
    await expect(page.locator(".mp-controls button")).toHaveCount(2);
    for (const button of await page.locator(".mp-controls button").all())
      await expect(button).toBeDisabled();
    await expect(result(page).filter({ hasText: /.+/ })).toHaveCount(0);
    expect(requests).toHaveLength(0);
  });

  test("with a control token it posts the command and shows each answer", async ({ page }) => {
    const { requests, answer, plant } = await setup(page);
    const port = plant.port;
    await page.getByRole("button", { name: "Connection", exact: true }).click();
    await page
      .locator(".mp-connect input")
      .fill(JSON.stringify({ adminUrl: `http://127.0.0.1:${port}`, controlToken: "control-1" }));
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.locator(".mp-hint")).toContainText("control token set");
    await expect(page.locator("g.mp-node")).toHaveCount(5);
    await select(page);

    await set(page, "75");
    await expect(result(page)).toHaveText("Speed set to 75.");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({
      assetId: "pump-a",
      type: "setMember",
      member: "speed_command",
      value: 75,
    });
    expect(requests[0]?.headers.authorization).toBe("Bearer control-1");

    answer({
      status: 200,
      body: { success: false, message: "Value out of range.", error: "max 100" },
    });
    await set(page, "500");
    await expect(result(page)).toHaveText("Value out of range. max 100");

    answer({
      status: 401,
      body: { code: "VIEW_TOKEN_INVALID", message: "Invalid control token." },
    });
    await set(page, "75");
    await expect(result(page)).toHaveText("Invalid control token.");
    expect(requests).toHaveLength(3);

    answer({ status: 401, body: {} });
    await set(page, "75");
    await expect(result(page)).toContainText("Control token rejected");

    answer({ status: 200, body: { success: true, message: "Remembered control applied." } });
    await page
      .locator(".mp-connect input")
      .fill(JSON.stringify({ controlToken: "control-1", viewToken: "view-1" }));
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.reload();
    await expect(page.locator("g.mp-node")).toHaveCount(5);
    await select(page);
    await set(page, "60");
    await expect(result(page)).toHaveText("Remembered control applied.");
    expect(requests.at(-1)?.headers.authorization).toBe("Bearer control-1");
    expect((await plant.requestedSockets()).at(-1)).toBe(
      `ws://127.0.0.1:${port}/api/ws?token=view-1`,
    );
    const url = await page.url();
    await page.goto(url.replace(`port=${port}`, `port=${plant.fake.listen()}`));
    await expect(page.locator("g.mp-node")).toHaveCount(5);
    await select(page);
    await expect(page.getByRole("button", { name: "Set", exact: true })).toBeDisabled();
    await expect(
      page.getByText("Paste Connection JSON to unlock controls", { exact: true }),
    ).toBeVisible();
    await page.goto(url);
    await expect(page.locator("g.mp-node")).toHaveCount(5);
    await page.getByRole("button", { name: "Connection", exact: true }).click();
    await expect(page.locator(".mp-hint")).toContainText("view token set");
    await page.getByRole("button", { name: "Forget tokens", exact: true }).click();
    await page.reload();
    await expect(page.locator("g.mp-node")).toHaveCount(5);
    await select(page);
    const sent = requests.length;
    await expect(page.getByRole("button", { name: "Set", exact: true })).toBeDisabled();
    await expect(
      page.getByText("Paste Connection JSON to unlock controls", { exact: true }),
    ).toHaveCount(1);
    expect(requests).toHaveLength(sent);
  });

  test("an active alarm clears from the drawer whatever the inspector lists", async ({ page }) => {
    const { requests, plant, answer } = await setup(page, false);
    plant.send(
      event({ kind: "fault:triggered", assetId: "pump-a", fault: "seal_leak", effects: {} }),
    );
    await page.getByRole("button", { name: /^Details/ }).click();
    const clear = page.getByRole("button", { name: "Clear seal leak on Pump A" });

    answer({ status: 409, body: { success: false, message: "Fault is not active." } });
    await clear.click();
    await expect(page.locator(".mp-alarm .mp-result")).toHaveText("Fault is not active.");
    expect(requests.at(-1)?.body).toEqual({
      type: "clearFault",
      assetId: "pump-a",
      fault: "seal_leak",
    });

    answer({ status: 200, body: { success: true, message: "Cleared." } });
    await clear.click();
    await expect(page.locator(".mp-alarm .mp-result")).toHaveCount(0);
    plant.send(event({ kind: "fault:cleared", assetId: "pump-a", fault: "seal_leak" }));
    await expect(page.locator(".mp-alarm")).toHaveText(/seal leak \(cleared\)/);
    await expect(clear).toHaveCount(0);
  });
});

test("losing the connection says Disconnected and marks the clock last known", async ({ page }) => {
  const plant = await openPlant(page, FAKE, {}, { simTime: 90 }, "ignore");
  await expect(page.locator(".mp-sub")).toHaveText(/^sim 00:01:30/);

  plant.drop();
  await expect(page.getByRole("status").filter({ hasText: "Disconnected" })).toBeVisible();
  await expect(page.locator(".mp-sub")).toHaveText(/^last known/);
});

for (const width of [1280, 390]) {
  test(`parallel lines join downstream in flow order and fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const longName = "Fermentation supply circulation pump with isolation valve";
    const plant = await openPlant(page, undefined, { port: FAKE, labels: { "pump-a": longName } });
    const next = snapshot();
    const groups = new Map([
      ["pump-a", "feed-a"],
      ["tank-1", "feed-a"],
      ["pump-b", "feed-b"],
      ["outlet", "feed-b"],
      ["spare", "packaging"],
    ]);
    next.snapshot.state.assets = next.snapshot.state.assets.map((a) => ({
      ...a,
      browsePath: ["Process", groups.get(a.id) ?? "", a.id],
    }));
    next.snapshot.templates = next.snapshot.templates.map((tpl) => ({
      ...tpl,
      areas: [{ name: "Process", lines: ["feed-a", "feed-b", "packaging"] }],
      pipes: [
        { from: "tank-1", to: "spare", medium: "product" },
        { from: "outlet", to: "spare", medium: "product" },
      ],
      connections: [
        { from: "tank-1", to: "spare", medium: "product", kind: "declared" },
        { from: "outlet", to: "spare", medium: "product", kind: "declared" },
      ],
    }));
    plant.send(next);
    await expect(page.locator(".mp-area text")).toHaveText("Process");
    await expect(page.locator(".mp-legend")).toContainText("declared, not simulated");
    const boxes = await page
      .locator("g.mp-node")
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((node) => [
            node.getAttribute("data-id"),
            node.getBoundingClientRect().toJSON(),
          ]),
        ),
      );
    const symbols = await page
      .locator("g.mp-node .mp-ring")
      .evaluateAll((rings) =>
        Object.fromEntries(
          rings.map((ring) => [
            ring.closest(".mp-node")?.getAttribute("data-id"),
            ring.getBoundingClientRect().toJSON(),
          ]),
        ),
      );
    const a = symbols["pump-a"];
    const b = symbols["pump-b"];
    const aEnd = symbols["tank-1"];
    const bEnd = symbols["outlet"];
    const shared = symbols["spare"];
    expect(a.left).toBeCloseTo(b.left, 0);
    expect(a.top).toBeCloseTo(aEnd.top, 0);
    expect(b.top).toBeCloseTo(bEnd.top, 0);
    expect(b.top).toBeGreaterThan(a.bottom);
    expect(aEnd.left).toBeGreaterThan(a.right);
    expect(bEnd.left).toBeGreaterThan(b.right);
    expect(shared.left).toBeGreaterThan(Math.max(aEnd.right, bEnd.right));
    const canvas = await page.locator(".mp-viewport").boundingBox();
    expect(canvas).not.toBeNull();
    if (!canvas) throw new Error("Plant viewport is missing");
    for (const box of Object.values(boxes) as DOMRectJSON[]) {
      expect(box.left).toBeGreaterThanOrEqual(canvas.x);
      expect(box.right).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(box.top).toBeGreaterThanOrEqual(canvas.y);
      expect(box.bottom).toBeLessThanOrEqual(canvas.y + canvas.height);
    }
    await expectCenteredPlant(page, width === 390 ? 0.2 : 0.25);
    const name = page.locator("g.mp-node[data-id='pump-a'] .mp-name");
    await expect(name).toHaveText(longName);
    await expect(page.locator("g.mp-node[data-id='pump-a'] title")).toHaveText(longName);
    expect(await name.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(
      aEnd.left - a.left,
    );
    await expect(page.getByRole("img", { name: "Miravo" })).toBeVisible();
    expect(
      await page.locator(".mp-logo").evaluate(async (el) => {
        const src = getComputedStyle(el).backgroundImage.slice(5, -2);
        const image = new Image();
        image.src = src;
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBe(48);
  });
}
