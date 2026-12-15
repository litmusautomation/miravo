import { expect } from "./expect";
import { test } from "./fixtures";

test.use({ gateway: true });

test.describe("refresh continuity (query persistence)", () => {
  test("refreshing /events does not flash blank or premature empty-state", async ({ page }) => {
    await page.goto("/events");
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();

    await expect(page.locator("table tbody tr").first()).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();

    await page.waitForTimeout(200);
    await expect(page.getByText("No events")).not.toBeVisible();
  });

  test("refreshing /tags does not flash blank or premature empty-state", async ({ page }) => {
    await page.goto("/tags");
    await expect(page.getByRole("heading", { name: "Tag Explorer" })).toBeVisible();

    await expect(
      page.locator("table tbody tr").first().or(page.getByText("No tags available")),
    ).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Tag Explorer" })).toBeVisible();
    await page.waitForTimeout(200);
    await expect(page.getByRole("heading", { name: "Tag Explorer" })).toBeVisible();
  });

  test("refreshing /integrations does not flash blank page", async ({ page }) => {
    await page.goto("/integrations");
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
  });

  test("refreshing /control does not flash blank page", async ({ page }) => {
    await page.goto("/control");
    await expect(page.getByRole("heading", { name: "Mission Control" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Mission Control" })).toBeVisible();
  });

  test("stale data remains visible during transient refetch error on /events", async ({
    page,
    gateway,
  }) => {
    await page.goto("/events");
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();

    await expect(page.locator("table tbody tr").first()).toBeVisible();

    gateway.http = (request) =>
      /\/events\?/.test(request.url)
        ? Response.json({ message: "Simulated error" }, { status: 500 })
        : undefined;

    await page.getByRole("button", { name: "LIVE", exact: true }).click();
    await expect(page.getByRole("button", { name: "Paused", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Paused", exact: true }).click();
    await expect(page.getByRole("button", { name: "LIVE", exact: true })).toBeVisible();

    await page.waitForTimeout(3_000);

    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();
    await expect(page.locator("table tbody tr").first()).toBeVisible();
  });
});
