import { expect } from "./expect";
import { test } from "./fixtures";
import type { Page } from "./page";

async function openOperateTab(page: Page) {
  await page.getByRole("tab", { name: "Operate" }).click();
}

test.describe("control page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/control");
    await expect(page.getByText("Mission Control")).toBeVisible();
  });

  test("monitor and operate tabs are present", async ({ page }) => {
    await expect(page.getByRole("tab", { name: "Monitor" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Operate" })).toBeVisible();
  });

  test("page title shows Miravo version badge", async ({ page }) => {
    await expect(page.getByText(/^v\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/)).toBeVisible();
  });

  test("engine vitals card shows current state", async ({ page }) => {
    await expect(page.getByText("Engine vitals")).toBeVisible();
    await expect(page.getByText(/running|paused|stopped|idle/i).first()).toBeVisible();
  });

  test("pause/resume button is visible", async ({ page }) => {
    const btn = page.getByRole("button", { name: /Pause|Resume/ }).first();
    await expect(btn).toBeVisible();
  });

  test("speed multiplier controls are present", async ({ page }) => {
    await expect(page.getByRole("button", { name: "Set", exact: true })).toBeVisible();
    await expect(page.getByLabel("Speed multiplier")).toBeVisible();
  });

  test("protocol gateway roadmap strip is visible", async ({ page }) => {
    await expect(page.getByText("Protocol Gateway")).toBeVisible();
    const roadmap = page.getByRole("status", { name: "Upcoming protocol adapters" });
    await expect(roadmap).toContainText("Roadmap");
    await expect(roadmap).toContainText("More protocols to come");
  });

  test.describe("operate tab", () => {
    test.beforeEach(async ({ page }) => {
      await openOperateTab(page);
    });

    test("fault lab has trigger and clear buttons", async ({ page }) => {
      await expect(page.getByText("Fault Lab")).toBeVisible();
      await expect(page.getByRole("button", { name: "Trigger", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Clear", exact: true })).toBeVisible();
    });

    test("danger zone card is visible with reset button", async ({ page }) => {
      await expect(page.getByText("Danger Zone")).toBeVisible();
      await expect(page.getByText("Reset factory")).toBeVisible();
    });

    test("reset button opens confirmation dialog", async ({ page }) => {
      await page.getByRole("button", { name: "Reset" }).first().click();

      await expect(page.getByRole("heading", { name: "Reset Factory" })).toBeVisible();
      await expect(
        page.getByText(
          "Unloads every template and removes every asset, including standalone ones. With persistence on, the empty factory is saved and stays empty after a restart.",
        ),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm Reset" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    });

    test("reset dialog cancel closes dialog", async ({ page }) => {
      await page.getByRole("button", { name: "Reset" }).first().click();
      await expect(page.getByRole("button", { name: "Confirm Reset" })).toBeVisible();

      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("button", { name: "Confirm Reset" })).not.toBeVisible();
    });

    test("fault asset combobox lists running assets", async ({ page }) => {
      const assetInput = page.getByLabel("Fault asset");
      await expect(assetInput).toBeVisible();
      await assetInput.click();
      await expect(page.getByRole("option").first()).toBeVisible();
    });
  });
});
