import { expect } from "./expect";
import { test } from "./fixtures";
import type { Page } from "./page";
import { FAKE, openPlant, snapshot } from "./plant-kit-fixture";

for (const [name, query, config, expected] of [
  ["bare file uses config", undefined, { port: 19431 }, 19431],
  ["query overrides config", 19432, { port: 19431 }, 19432],
  ["neither uses fallback", undefined, {}, 8080],
] as const) {
  test(`admin port: ${name}`, async ({ page }) => {
    const plant = await openPlant(page, query, config);
    expect((await plant.requestedSockets())[0]).toBe(`ws://127.0.0.1:${expected}/api/ws`);
    await expect(page.getByRole("status").filter({ hasText: "Live" })).toBeVisible();
  });
}

test("fits a phone in the light theme without sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPlant(page, FAKE, { theme: "light" });

  await expect(page.locator(".mp")).toHaveAttribute("data-theme", "light");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const template of [undefined, "demo"]) {
  test(`runtime template load and unload ${template ? "preserve the configured filter" : "update the whole plant"}`, async ({
    page,
  }) => {
    const plant = await openPlant(page, undefined, { template });
    const next = snapshot();
    const source = next.snapshot.state.assets[0];
    const detail = next.snapshot.assetDetails[0];
    if (!source || !detail) throw new Error("Missing pump fixture");
    next.snapshot.state.assets.push({
      ...source,
      id: "new-pump",
      browsePath: ["Utilities", "supply", "new-pump"],
    });
    next.snapshot.assetDetails.push({ ...detail, id: "new-pump", name: "New utility pump" });
    next.snapshot.templates.push({
      templateId: "utility",
      templateName: "Utility plant",
      assetIds: ["new-pump"],
      areas: [{ name: "Utilities", lines: ["supply"] }],
      pipes: [],
      connections: [],
    });
    plant.resync(next);
    await expect.poll(() => plant.connections()).toBe(2);
    await expect(page.locator("g.mp-node")).toHaveCount(template ? 5 : 6);
    await expect(page.locator(".mp-area text")).toHaveText(
      template ? ["Intake", "Distribution"] : ["Intake", "Distribution", "Utilities"],
    );
    if (!template)
      await expect(page.locator("g.mp-node[data-id='new-pump']")).toContainText("New utility pump");
    plant.resync(snapshot());
    await expect.poll(() => plant.connections()).toBe(3);
    await expect(page.locator("g.mp-node")).toHaveCount(5);
    await expect(page.locator(".mp-area text")).toHaveText(["Intake", "Distribution"]);
  });
}

export async function expectCenteredPlant(page: Page, minFill: number) {
  await expect
    .poll(async () => {
      const canvas = await page.locator(".mp-viewport").boundingBox();
      const drawing = await page.locator("svg.mp-schematic > g").boundingBox();
      if (!canvas || !drawing) throw new Error("Plant drawing or viewport is missing");
      return Math.max(
        Math.abs(drawing.x + drawing.width / 2 - canvas.x - canvas.width / 2),
        Math.abs(drawing.y + drawing.height / 2 - canvas.y - canvas.height / 2),
      );
    })
    .toBeLessThan(2);
  const canvas = await page.locator(".mp-viewport").boundingBox();
  const drawing = await page.locator("svg.mp-schematic > g").boundingBox();
  if (!canvas || !drawing) throw new Error("Plant drawing or viewport is missing");
  expect((drawing.width * drawing.height) / (canvas.width * canvas.height)).toBeGreaterThan(
    minFill,
  );
}

for (const width of [1280, 390]) {
  test(`a multi-area plant uses the canvas and stays centered at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const plant = await openPlant(page, FAKE);
    const next = snapshot();
    const areas = ["Intake", "Processing", "Packaging", "Utilities"];
    const source = next.snapshot.state.assets[0];
    const detail = next.snapshot.assetDetails[0];
    const template = next.snapshot.templates[0];
    if (!source || !detail || !template) throw new Error("Missing plant fixture");
    next.snapshot.state.assets = areas.flatMap((area) =>
      ["a", "b"].map((suffix) => ({
        ...source,
        id: `${area}-${suffix}`,
        browsePath: [area, "line", `${area}-${suffix}`],
      })),
    );
    next.snapshot.assetDetails = next.snapshot.state.assets.map((asset) => ({
      ...detail,
      id: asset.id,
      name: asset.id,
    }));
    next.snapshot.templates = [
      {
        ...template,
        assetIds: next.snapshot.state.assets.map((asset) => asset.id),
        areas: areas.map((name) => ({ name, lines: ["line"] })),
        pipes: [],
        connections: areas.map((area) => ({
          from: `${area}-a`,
          to: `${area}-b`,
          medium: "water",
          kind: "bound",
        })),
      },
    ];
    plant.send(next);
    await expect(page.locator("g.mp-node")).toHaveCount(8);
    await expectCenteredPlant(page, width === 1280 ? 0.4 : 0.3);
    const headings = await page
      .locator(".mp-area text")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    if (width === 1280)
      expect(
        Math.max(...headings.map((box) => box.left)) - Math.min(...headings.map((box) => box.left)),
      ).toBeGreaterThan(200);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Fit plant" }).click();
    await expectCenteredPlant(page, width === 1280 ? 0.4 : 0.3);
    await page.setViewportSize({ width: width === 1280 ? 390 : 1280, height: 844 });
    await expectCenteredPlant(page, width === 1280 ? 0.3 : 0.4);
  });

  test(`a two-node plant fills the canvas without oversized equipment at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const plant = await openPlant(page, FAKE);
    const next = snapshot();
    const ids = new Set(["pump-a", "tank-1"]);
    next.snapshot.state.assets = next.snapshot.state.assets.filter((a) => ids.has(a.id));
    next.snapshot.assetDetails = next.snapshot.assetDetails.filter((a) => ids.has(a.id));
    next.snapshot.templates = next.snapshot.templates.map((tpl) => ({
      ...tpl,
      assetIds: [...ids],
      areas: [{ name: "Intake", lines: [] }],
      pipes: [],
      connections: tpl.connections.filter((c) => ids.has(c.from) && ids.has(c.to)),
    }));
    plant.send(next);
    await expect(page.locator("g.mp-node")).toHaveCount(2);
    const share = width === 390 ? 0.24 : 0.18;
    await expectCenteredPlant(page, share);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await page.getByRole("button", { name: "Fit plant" }).click();
    const canvas = await page.locator(".mp-viewport").boundingBox();
    if (!canvas) throw new Error("Plant viewport is missing");
    const boxes = await page
      .locator("g.mp-node .mp-ring")
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()));
    const span = Math.max(...boxes.map((b) => b.right)) - Math.min(...boxes.map((b) => b.left));
    expect(span / canvas.width).toBeGreaterThan(width === 390 ? 0.5 : 0.3);
    const scale = await page.locator("svg.mp-schematic").evaluate((el) => {
      if (!(el instanceof SVGSVGElement)) throw new Error("Plant SVG is missing");
      return el.getScreenCTM()?.a;
    });
    expect(scale).toBeLessThanOrEqual(1.75);
    await expectCenteredPlant(page, share);
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(canvas.x);
      expect(box.right).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(box.top).toBeGreaterThanOrEqual(canvas.y);
      expect(box.bottom).toBeLessThanOrEqual(canvas.y + canvas.height);
    }
  });
}
