import { expect } from "./expect";
import { installClock } from "./fake-clock";
import { test } from "./fixtures";
import { event, FAKE, openPlant, tick } from "./plant-kit-fixture";

test("numeric readouts keep the latest sample once a second, states and trends stay instant", async ({
  page,
}) => {
  const clock = await installClock(page, new Date("2026-01-01T00:00:01Z"));
  const plant = await openPlant(page, FAKE, {
    kpis: [{ kind: "member", asset: "pump-a", member: "flow_rate" }, { kind: "faults" }],
  });
  const pump = page.locator("g.mp-node[data-id='pump-a']");
  await pump.click();
  const reading = pump.locator(".mp-value");
  const kpi = page.locator(".mp-kpi-value").first();
  const inspector = page.locator(".mp-trend-head .mp-num").first();
  await expect(reading).toHaveText("12.0 m³/h");
  for (const value of [20, 25, 30]) {
    await clock.runFor(300);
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
  await clock.runFor(100);
  await expect(reading).toHaveText("30.0 m³/h");
  await expect(kpi).toHaveText("30.0m³/h");
  await expect(inspector).toHaveText("30.0 m³/h");
  await expect(page.locator(".mp-inspector dd").first()).toHaveText("30.0 %");
  plant.send(tick([{ assetId: "pump-a", memberName: "flow_rate", value: 40 }]));
  await clock.runFor(999);
  await expect(reading).toHaveText("30.0 m³/h");
  await clock.runFor(1);
  await expect(reading).toHaveText("40.0 m³/h");
});
