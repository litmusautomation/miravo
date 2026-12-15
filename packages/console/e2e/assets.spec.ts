import { expect } from "./expect";
import { test } from "./fixtures";

test.describe("factory assets section", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/assets");
    await expect(page).toHaveURL("/?tab=assets");
    await expect(page.getByText("Health", { exact: true })).toBeVisible();
  });

  test("metrics strip shows health, faults, and tags", async ({ page }) => {
    const main = page.getByRole("main");
    await expect(main.getByText("Health", { exact: true })).toBeVisible();
    await expect(main.getByText("Faults", { exact: true }).first()).toBeVisible();
    await expect(main.getByText("Tags", { exact: true }).first()).toBeVisible();
  });

  test("health strip shows health percentage", async ({ page }) => {
    await expect(page.getByText("Health", { exact: true })).toBeVisible();
    await expect(page.getByText(/\d+%/).first()).toBeVisible();
  });

  test("asset table renders with sortable column headers", async ({ page }) => {
    const tableHeader = page.getByRole("tabpanel", { name: /Assets/ }).locator("table thead");
    await expect(tableHeader.getByRole("button", { name: /^Asset/ })).toBeVisible();
    await expect(tableHeader.getByRole("button", { name: /Lifecycle/ })).toBeVisible();
    await expect(tableHeader.getByRole("button", { name: /^Faults/ })).toBeVisible();
    await expect(tableHeader.getByRole("button", { name: /^Status/ })).toBeVisible();
  });

  test("asset table renders all smart-factory assets", async ({ page }) => {
    const rows = page.getByRole("tabpanel", { name: /Assets/ }).locator("table tbody tr");
    await expect(rows).toHaveCount(11);
    const firstCell = rows.first().locator("td").first();
    await expect(firstCell.locator("span")).toHaveText(/\S+/);
  });

  test("clicking an asset row navigates to asset detail", async ({ page }) => {
    const firstRow = page
      .getByRole("tabpanel", { name: /Assets/ })
      .locator("table tbody tr")
      .first();
    await firstRow.click();
    await expect(page).toHaveURL(/\/asset\//);
  });

  test("filter input narrows the asset table", async ({ page }) => {
    const rows = page.getByRole("tabpanel", { name: /Assets/ }).locator("table tbody tr");

    await page.getByPlaceholder("Search...").fill("belt-conveyor");
    await expect(rows).toHaveCount(1);
    await expect(rows.getByTitle("smart-factory-wash-001")).toBeVisible();
  });

  test("filter with no matches shows empty state", async ({ page }) => {
    await page.getByPlaceholder("Search...").fill("zzz-nonexistent-model-xyz");
    await expect(page.getByText("No matches")).toBeVisible();
  });

  test("clicking a column header toggles sort", async ({ page }) => {
    const idHeader = page
      .getByRole("tabpanel", { name: /Assets/ })
      .locator("table thead")
      .getByRole("button", { name: /^Asset/ });
    await idHeader.click();

    const firstId = await page
      .locator("table tbody tr")
      .first()
      .locator("td")
      .first()
      .textContent();

    await idHeader.click();
    const firstIdReversed = await page
      .locator("table tbody tr")
      .first()
      .locator("td")
      .first()
      .textContent();

    const rowCount = await page
      .getByRole("tabpanel", { name: /Assets/ })
      .locator("table tbody tr")
      .count();
    if (rowCount > 1) {
      expect(firstId).not.toEqual(firstIdReversed);
    }
  });
});
