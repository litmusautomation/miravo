import { expect } from "./expect";
import { test } from "./fixtures";

test.describe("catalog page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/catalog");
    await expect(page.getByText("Template Catalog")).toBeVisible();
  });

  test("hero section describes templates", async ({ page }) => {
    await expect(
      page.getByText(/pre-configured asset models with realistic physics/),
    ).toBeVisible();
  });

  test("built-in filter shows template count", async ({ page }) => {
    await expect(page.getByRole("radio", { name: /built-in \d+/i })).toBeVisible();
  });

  test("launch opens confirmation dialog before loading", async ({ page }) => {
    const cards = page.locator("[class*='card']").filter({ hasText: "Launch" });
    await cards.first().getByRole("button", { name: "Launch" }).click();
    await expect(page.getByRole("dialog", { name: "Launch template?" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog", { name: "Launch template?" })).toBeHidden();
  });

  test("a loaded template shows Loaded and Open instead of Launch", async ({ page }) => {
    const card = page
      .getByText("smart-factory", { exact: true })
      .locator("xpath=ancestor::div[.//a[normalize-space()='Open']][1]");
    await expect(card.getByText("Loaded", { exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: "Open" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Launch" })).toHaveCount(0);
  });

  test("template cards show model tags", async ({ page }) => {
    const cards = page.locator("[class*='card']").filter({ hasText: "Launch" });
    const modelBadges = cards.first().locator("[class*='badge'][class*='font-mono']");
    await expect(modelBadges.first()).toBeVisible();
  });

  test("template cards show asset count stats", async ({ page }) => {
    const cards = page.locator("[class*='card']").filter({ hasText: "Launch" });
    await expect(cards.first().getByText(/\d+ assets/)).toBeVisible();
  });

  test("community templates teaser shows title and coming soon", async ({ page }) => {
    const teaser = page.locator(".community-teaser");
    await expect(teaser.getByRole("heading", { name: "Community Templates" })).toBeVisible();
    await expect(teaser.getByText("Coming Soon")).toBeVisible();
  });

  test("catalog is accessible from sidebar", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Templates" }).click();
    await expect(page).toHaveURL("/catalog");
    await expect(page.getByText("Template Catalog")).toBeVisible();
  });
});
