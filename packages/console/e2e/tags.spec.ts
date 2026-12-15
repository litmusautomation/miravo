import { expect } from "./expect";
import { test } from "./fixtures";

test.describe("tags page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/tags");
    await expect(page.getByText("Tag Explorer")).toBeVisible();
    await expect(page.getByText(/\d+ assets · \d+ protocols/)).toBeVisible();
    await page.locator("table tbody tr td .font-mono").first().waitFor();
  });

  test("tag table renders with asset and member columns", async ({ page }) => {
    await expect(page.locator("th").filter({ hasText: "Asset" })).toBeVisible();
    await expect(page.locator("th").filter({ hasText: "Member" })).toBeVisible();
  });

  test("tag table has at least one row", async ({ page }) => {
    const rows = page.locator("table tbody tr");
    await expect(rows.first()).toBeVisible();
    const assetCell = rows.first().locator("td").nth(1);
    await expect(assetCell.locator(".font-mono")).toBeVisible();
  });

  test("protocol filter dropdown is present", async ({ page }) => {
    await expect(page.getByRole("combobox").filter({ hasText: "All protocols" })).toBeVisible();
  });

  test("clear button appears when filters are active", async ({ page }) => {
    const clearBtn = page.getByRole("button", { name: "Clear" });

    await page.getByPlaceholder("Search member…").fill("test");
    await expect(clearBtn).toBeVisible();

    await clearBtn.click();
    await expect(page.getByPlaceholder("Search member…")).toHaveValue("");
  });

  test("pagination shows range and page controls", async ({ page }) => {
    await expect(page.getByText(/of \d+ tags/)).toBeVisible();

    const navButtons = page.locator("nav[aria-label='Table pages'] button");
    await expect(navButtons.first()).toBeVisible();
  });

  test("page size persists to URL", async ({ page }) => {
    await page.locator("[aria-label='Rows per page']").click();
    await page.getByRole("option", { name: "25" }).click();
    await expect(page).toHaveURL(/perPage=25/);
  });

  test("export dropdown has CSV and Integration options", async ({ page }) => {
    await page.getByText("Export").click();
    await expect(page.getByRole("menuitem", { name: "Download CSV" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Export for Integration…" })).toBeVisible();
  });

  test("export for integration opens dialog", async ({ page }) => {
    await page.getByText("Export").click();
    await page.getByRole("menuitem", { name: "Export for Integration…" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("table header stays visible when scrolling", async ({ page }) => {
    await page.locator("[aria-label='Rows per page']").click();
    await page.getByRole("option", { name: "100" }).click();

    const tableHeader = page.locator("table thead");
    const viewport = page.locator("div.overflow-auto").filter({ has: tableHeader }).first();
    await expect(viewport).toBeVisible();
    await viewport.evaluate((el) => el.scrollTo({ top: 300, behavior: "auto" }));

    await expect(tableHeader.getByRole("button", { name: /^Asset/ })).toBeVisible();
  });

  test("clicking column header sorts the table", async ({ page }) => {
    const assetHeader = page.locator("th").filter({ hasText: "Asset" });
    await assetHeader.locator("button").click();

    await expect(assetHeader.locator("svg")).toBeVisible();

    await assetHeader.locator("button").click();

    const rows = page.locator("table tbody tr");
    await expect(rows.first()).toBeVisible();
  });

  test("pressing / focuses the member search input", async ({ page }) => {
    await page.getByText("Tag Explorer").click();
    await page.keyboard.press("/");

    const searchInput = page.getByPlaceholder("Search member…");
    await expect(searchInput).toBeFocused();
  });

  test("/ hint badge is visible in search input", async ({ page }) => {
    await expect(page.locator("kbd").filter({ hasText: "/" })).toBeVisible();
  });

  test("asset filter shows tag counts", async ({ page }) => {
    await page.getByPlaceholder("All assets").click();
    await expect(
      page
        .locator("[role=option]")
        .filter({ hasText: /\(\d+\)/ })
        .first(),
    ).toBeVisible();
  });

  test("model filter shows tag counts", async ({ page }) => {
    await page.getByPlaceholder("All models").click();
    await expect(
      page
        .locator("[role=option]")
        .filter({ hasText: /\(\d+\)/ })
        .first(),
    ).toBeVisible();
  });

  test("filtered indicator appears when filters are active", async ({ page }) => {
    await page.getByPlaceholder("Search member…").fill("temperature");
    await expect(page.getByText(/Showing \d+ of \d+ tags/)).toBeVisible();
  });

  test("copying expanded tag paths writes to clipboard", async ({ page }) => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            (window as Window & { __miravoCopiedText?: string }).__miravoCopiedText = value;
          },
        },
      });
    });

    const firstRow = page.locator("table tbody tr").first();
    await firstRow.getByRole("button", { name: "Expand row" }).click();
    await page.getByRole("button", { name: "Copy Topic / UNS" }).press("Enter");

    await expect
      .poll(() =>
        page.evaluate(
          () => (window as Window & { __miravoCopiedText?: string }).__miravoCopiedText,
        ),
      )
      .toContain("/");
    await expect(page.getByText("Copied to clipboard")).toBeVisible();
  });

  test("clicking expanded row collapses it", async ({ page }) => {
    const firstRow = page.locator("table tbody tr").first();
    await firstRow.getByRole("button", { name: "Expand row" }).click();
    await expect(page.getByText("Topic / UNS")).toBeVisible();
    await expect(page.getByText("View asset")).toBeVisible();

    await firstRow.getByRole("button", { name: "Collapse row" }).click();
    await expect(page.getByText("Topic / UNS")).not.toBeVisible();
  });

  test("no matching tags shows guidance text", async ({ page }) => {
    await page.getByPlaceholder("Search member…").fill("zzz_nonexistent_member_xyz");
    await expect(page.getByText("No matching tags.")).toBeVisible();
    await expect(page.getByText("Try adjusting your filters.")).toBeVisible();
  });
});
