import { expect } from "./expect";
import { type Context, test } from "./fixtures";
import type { Page } from "./page";

const ASSET_ID = "smart-factory-pump-001";
const ASSET_URL = `/asset/${ASSET_ID}?tab=operate`;

function ratedFlowCell(page: Page) {
  return page.getByText("Rated Flow", { exact: true }).locator("..");
}

async function postCommand(page: Page, command: Record<string, unknown>) {
  const response = await page.request.post("/api/commands", { data: command });
  expect(response.ok()).toBe(true);
  return (await response.json()) as { success: boolean };
}

test("paused external writes refresh rendered configuration on both views; rejections leave it unchanged", async ({
  context,
}) => {
  const openView = async (ctx: Context): Promise<Page> => {
    const view = ctx.newPage();
    await view.goto(ASSET_URL);
    await expect(view.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 10_000 });
    await expect(view.getByRole("heading", { name: "Nameplate & configuration" })).toBeVisible();
    return view;
  };

  const viewA = await openView(context);
  const initial = ((await ratedFlowCell(viewA).textContent()) ?? "").trim();
  expect(initial).toContain("10");
  const viewB = await openView(context);
  await expect(ratedFlowCell(viewB)).toContainText("10");

  const current = await viewA.request.get(`/api/assets/${ASSET_ID}`);
  expect(current.ok()).toBe(true);
  const detail = (await current.json()) as {
    parameters: Record<string, { value: number }>;
  };
  const original = detail.parameters["rated_flow"]?.value;
  expect(typeof original).toBe("number");

  try {
    await postCommand(viewA, { type: "pause" });

    const applied = await postCommand(viewA, {
      type: "setParameter",
      assetId: ASSET_ID,
      parameter: "rated_flow",
      value: 12,
    });
    expect(applied.success).toBe(true);
    const afterApply = await viewA.request.get(`/api/assets/${ASSET_ID}`);
    expect(
      ((await afterApply.json()) as { parameters: Record<string, { value: number }> }).parameters[
        "rated_flow"
      ]?.value,
    ).toBe(12);

    await expect(ratedFlowCell(viewA)).toContainText("12");
    await expect(ratedFlowCell(viewB)).toContainText("12");

    const rejected = await postCommand(viewA, {
      type: "setParameter",
      assetId: ASSET_ID,
      parameter: "rated_flow",
      value: 201,
    });
    expect(rejected.success).toBe(false);
    await viewA.waitForTimeout(500);
    await expect(ratedFlowCell(viewA)).toContainText("12");
    await expect(ratedFlowCell(viewB)).toContainText("12");

    const second = await postCommand(viewA, {
      type: "setParameter",
      assetId: ASSET_ID,
      parameter: "rated_flow",
      value: 14,
    });
    expect(second.success).toBe(true);
    await expect(ratedFlowCell(viewA)).toContainText("14");
    await expect(ratedFlowCell(viewB)).toContainText("14");
  } finally {
    if (typeof original === "number") {
      await postCommand(viewA, {
        type: "setParameter",
        assetId: ASSET_ID,
        parameter: "rated_flow",
        value: original,
      }).catch(() => undefined);
    }
    await postCommand(viewA, { type: "resume" }).catch(() => undefined);
    await viewB.close().catch(() => undefined);
  }
});
