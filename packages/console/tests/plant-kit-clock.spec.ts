import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import { event, snapshot, tick } from "../e2e/plant-kit-data.ts";

const kitDir = new URL("../../../skills/miravo/kit/", import.meta.url).pathname;

const dirs: string[] = [];

test.afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function openPlant(page: Page, config: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "plant-kit-"));
  dirs.push(dir);
  for (const file of ["plant-kit.js", "plant-kit.css"])
    copyFileSync(join(kitDir, file), join(dir, file));
  writeFileSync(
    join(dir, "view.html"),
    `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="plant-kit.css"><style>body{margin:0}</style></head>
<body><div id="plant"></div><script src="plant-kit.js"></script>
<script>MiravoPlant.mount(document.getElementById("plant"), ${JSON.stringify({ template: "demo", labels: {}, ...config })});</script>
</body></html>`,
  );
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/api/ws*", (ws) => {
    socket = ws;
    ws.send(JSON.stringify(snapshot()));
  });
  await page.goto(`file://${join(dir, "view.html")}`);
  await expect(page.locator("g.mp-node")).toHaveCount(5);
  return { send: (message: unknown) => socket?.send(JSON.stringify(message)) };
}

test("numeric readouts keep the latest sample once a second, states and trends stay instant", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  const plant = await openPlant(page, {
    port: 19431,
    kpis: [{ kind: "member", asset: "pump-a", member: "flow_rate" }, { kind: "faults" }],
  });
  const pump = page.locator("g.mp-node[data-id='pump-a']");
  await pump.click();
  const reading = pump.locator(".mp-value");
  const kpi = page.locator(".mp-kpi-value").first();
  const inspector = page.locator(".mp-trend-head .mp-num").first();
  await expect(reading).toHaveText("12.0 m³/h");
  for (const value of [20, 25, 30]) {
    await page.clock.runFor(300);
    plant.send(
      tick([
        { assetId: "pump-a", memberName: "flow_rate", value },
        { assetId: "pump-a", memberName: "speed_command", value },
        { assetId: "pump-a", memberName: "running", value: false },
      ]),
    );
    await expect(pump).toHaveAttribute("data-state", "stopped");
    await expect(reading).toHaveText("12.0 m³/h");
    await expect(kpi).toContainText("12");
    await expect(inspector).toHaveText("12.0 m³/h");
    await expect(page.locator(".mp-inspector dd").first()).toHaveText("50.0 %");
  }
  plant.send({
    ...tick([]),
    lines: [{ line: "Intake/feed", stations: [{ id: "pump-a", state: "blocked" }], buffers: [] }],
  });
  await expect(pump).toHaveAttribute("data-state", "waiting");
  await expect(pump.locator(".mp-state")).toHaveText("blocked");
  plant.send(
    event({ kind: "fault:triggered", assetId: "pump-a", fault: "seal_leak", effects: {} }),
  );
  await expect(pump).toHaveAttribute("data-state", "fault");
  await expect(pump.locator(".mp-state")).toHaveText("seal leak");
  await expect(page.locator(".mp-alarm")).toContainText("seal leak");
  await expect(page.locator(".mp-kpi").last()).toHaveAttribute("data-tone", "bad");
  expect(await page.locator(".mp-spark path").getAttribute("d")).toMatch(/^M[^M]*L[^M]*L/);
  await page.clock.runFor(100);
  await expect(reading).toHaveText("30.0 m³/h");
  await expect(kpi).toHaveText("30.0m³/h");
  await expect(inspector).toHaveText("30.0 m³/h");
  await expect(page.locator(".mp-inspector dd").first()).toHaveText("30.0 %");
  plant.send(tick([{ assetId: "pump-a", memberName: "flow_rate", value: 40 }]));
  await page.clock.runFor(999);
  await expect(reading).toHaveText("30.0 m³/h");
  await page.clock.runFor(1);
  await expect(reading).toHaveText("40.0 m³/h");
});
