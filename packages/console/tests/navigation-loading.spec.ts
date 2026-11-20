import { expect, test } from "@playwright/test";

test.describe("navigation loading continuity", () => {
  test("keeps previous page visible while lazy route module resolves", async ({ page }) => {
    let delayedRequestSeen = false;

    await page.route(/\/src\/pages\/asset-detail\.tsx(\?.*)?$/, async (route) => {
      delayedRequestSeen = true;
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      await route.continue();
    });

    await page.goto("/?tab=assets");
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();

    await page
      .getByRole("tabpanel", { name: /Assets/ })
      .locator("table tbody tr")
      .first()
      .click();

    await page.waitForTimeout(350);
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();

    await expect(page).toHaveURL(/\/asset\//);
    await expect(page.getByRole("heading", { name: "Process" })).toBeVisible();
    expect(delayedRequestSeen).toBe(true);
  });

  test("does not show empty-state copy before initial events fetch resolves", async ({ page }) => {
    await page.route(/\/events\?/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    });

    await page.goto("/events");
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();

    await page.waitForTimeout(250);
    await expect(page.getByText("No events")).not.toBeVisible();
    await expect(page.getByText("Listening for events…")).not.toBeVisible();
    await expect(page.locator("table tbody tr")).toHaveCount(0);

    await expect(
      page.locator("table tbody tr").first().or(page.getByText("No events")),
    ).toBeVisible();
  });

  test("shows warmup copy when first live fetch is empty", async ({ page }) => {
    await page.route(/\/events\?/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          events: [],
          nextCursor: null,
          hasMore: false,
        }),
      });
    });

    await page.goto("/events");
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();
    await expect(page.getByText("Listening for events…")).toBeVisible();
    await expect(page.getByText("No events")).not.toBeVisible();
  });

  test("resolves first lazy page load to asset shell", async ({ page }) => {
    await page.route(/\/src\/pages\/asset-detail\.tsx(\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await route.continue();
    });

    const freshPage = await page.context().newPage();
    await freshPage.goto("/asset/smart-factory-pump-001");
    await expect(freshPage.getByRole("heading", { name: "Process" })).toBeVisible();
    await freshPage.close();
  });
});
