import { expect } from "./expect";
import { test } from "./fixtures";

const KNOWN_ASSET_ID = "smart-factory-pump-001";

test.describe("asset detail page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`/asset/${KNOWN_ASSET_ID}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("tab", { name: "Operate" })).toBeVisible();
  });

  test("header shows asset type in breadcrumb", async ({ page }) => {
    const assetHeader = page.locator("main header").filter({ has: page.locator("h1") });
    await expect(assetHeader.getByRole("button", { name: "Assets" })).toBeVisible();
    await expect(assetHeader.locator("span.truncate").first()).toBeVisible();
    const assetType = await assetHeader.locator("span.truncate").first().textContent();
    expect((assetType ?? "").trim().length).toBeGreaterThan(0);
  });

  test("header shows browse path", async ({ page }) => {
    const assetHeader = page.locator("main header").filter({ has: page.locator("h1") });
    await expect(assetHeader.locator("p.font-mono").first()).toBeVisible();
  });

  test("operating age is displayed in status strip", async ({ page }) => {
    const status = page.getByRole("group", { name: "Asset status" });
    await expect(status.getByText(/Operating age|Op\. age/).first()).toBeVisible();
  });

  test("back button returns to the assets section", async ({ page }) => {
    await page.getByRole("button", { name: "Assets", exact: true }).click();
    await expect(page).toHaveURL("/?tab=assets");
  });

  test("process panel shows live subtitle and value readout", async ({ page }) => {
    await expect(page.getByRole("heading", { name: "Process" })).toBeVisible();
    await expect(page.getByText(/Live tag readings/)).toBeVisible();
    const processSection = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Process" }) });
    await expect(processSection.locator(".blueprint-stat").first()).toBeVisible();
  });

  test("hmi and operate tabs are present", async ({ page }) => {
    await expect(page.getByRole("tab", { name: "HMI" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Operate" })).toBeVisible();
  });

  test.describe("operate tab", () => {
    test.beforeEach(async ({ page }) => {
      await page.getByRole("tab", { name: "Operate" }).click();
    });

    test("data panels are visible with operations", async ({ page }) => {
      await expect(page.getByRole("heading", { name: "Tags" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Counters" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Nameplate & configuration" })).toBeVisible();
    });

    test("commands card is visible with invoke controls", async ({ page }) => {
      await expect(page.getByText("Executable methods on this asset")).toBeVisible();
      const commands = page
        .locator("section")
        .filter({ has: page.getByRole("heading", { name: "Commands" }) });
      await expect(
        commands
          .getByRole("button")
          .filter({ has: page.locator("svg") })
          .first(),
      ).toBeVisible();
    });

    test("alarms card is visible", async ({ page }) => {
      await expect(page.getByRole("heading", { name: "Alarms" })).toBeVisible();
      await expect(
        page.getByText("Active faults and injectable failure modes (factory)"),
      ).toBeVisible();
    });

    test("alarms card shows either active faults or no-faults message", async ({ page }) => {
      const noFaults = page.getByText("All clear — no active faults");
      const clearBtn = page.getByRole("button", { name: "Clear" });
      await expect(noFaults.or(clearBtn.first())).toBeVisible();
    });
  });
});

test.describe("asset detail — edge cases", () => {
  test("non-existent asset shows not found state", async ({ page }) => {
    await page.goto("/asset/zzz-nonexistent-asset-999");
    await expect(page.getByText(/not found/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "Back to Assets" })).toBeVisible();
  });

  test("back to assets button works on not found page", async ({ page }) => {
    await page.goto("/asset/zzz-nonexistent-asset-999");
    await page.getByRole("button", { name: "Back to Assets" }).click();
    await expect(page).toHaveURL("/?tab=assets");
  });

  test("can navigate to asset via direct URL", async ({ page }) => {
    await page.goto(`/asset/${KNOWN_ASSET_ID}`);
    await expect(page).toHaveURL(`/asset/${KNOWN_ASSET_ID}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Live tag readings/)).toBeVisible();
  });
});
