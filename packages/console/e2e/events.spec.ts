import { expect } from "./expect";
import { test } from "./fixtures";

test.describe("events page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/events");
    await expect(page.getByText("Event Log")).toBeVisible({ timeout: 10_000 });
  });

  test("event table renders with correct column headers", async ({ page }) => {
    await expect(page.getByRole("columnheader", { name: "Type" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Context" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Details" })).toBeVisible();
  });

  test("subtitle is displayed", async ({ page }) => {
    await expect(page.getByText("Real-time event stream from the engine.")).toBeVisible();
  });

  test("live indicator is shown by default", async ({ page }) => {
    await expect(page.getByRole("button", { name: "LIVE", exact: true })).toBeVisible();
  });

  test("clicking paused toggle switches back to live", async ({ page }) => {
    await page.getByRole("button", { name: "LIVE", exact: true }).click();
    await expect(page.getByRole("button", { name: "Paused", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Paused", exact: true }).click();
    await expect(page.getByRole("button", { name: "LIVE", exact: true })).toBeVisible();
  });

  test("type filter dropdown shows all event types", async ({ page }) => {
    const typeSelect = page.getByRole("combobox").filter({ hasText: /all/i });
    await typeSelect.click();
    await expect(page.getByRole("option", { name: "Fault Triggered" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Fault Cleared" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Lifecycle Changed" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Asset Created" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Asset Removed" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Engine State" })).toBeVisible();
  });

  test("selecting a type filter filters the event list", async ({ page }) => {
    const typeSelect = page.getByRole("combobox").filter({ hasText: /all/i });
    await typeSelect.click();
    await page.getByRole("option", { name: "Asset Created" }).click();

    const badges = page.locator("table tbody td").getByText("asset:created");
    const noEvents = page.getByText("No events");
    await expect(badges.first().or(noEvents)).toBeVisible();
  });

  test("asset filter is present", async ({ page }) => {
    await expect(page.getByPlaceholder("All assets")).toBeVisible();
  });

  test("event rows display type badges", async ({ page }) => {
    const rows = page.locator("table tbody tr");
    const firstRow = rows.first();
    const badge = firstRow.locator("td").nth(1).locator("[data-slot='badge']");
    const noEvents = page.getByText("No events");
    await expect(badge.first().or(noEvents)).toBeVisible();
  });

  test("same-route alert links update the type filter from search params", async ({ page }) => {
    await page.evaluate(async () => {
      const { useAlertsStore } = await import(
        new URL("/src/stores/alerts-store.ts", location.origin).href
      );
      const store = useAlertsStore.getState();
      store.reset();
      store.activateAlert(
        {
          dedupeKey: "manual-events-link-alert",
          kind: "fault-burst",
          severity: "warning",
          title: "Manual events filter link",
          summary: "Injected alert for same-route Events filter coverage.",
          sourceLabel: "Test",
          thresholdLabel: "manual",
          metricLabel: "manual",
          href: "/control",
          eventHref: "/events?type=fault%3Atriggered",
        },
        1_000,
      );
    });

    await page
      .getByRole("banner")
      .getByRole("button", { name: /Open alerts/ })
      .click();
    const activeAlertsRegion = page.getByRole("region", { name: "Active alerts" });
    const manualAlert = activeAlertsRegion.getByText("Manual events filter link");
    await expect(manualAlert).toBeVisible();
    await manualAlert
      .locator("xpath=ancestor::article[1]")
      .getByRole("link", { name: "View events" })
      .click();

    await expect(page).toHaveURL(/\/events\?type=fault%3Atriggered/);
    await expect(page.getByRole("combobox", { name: "Event type filter" })).toContainText(
      "Fault Triggered",
    );
  });
});
