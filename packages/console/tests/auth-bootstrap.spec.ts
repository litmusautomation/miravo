import { expect, test } from "@playwright/test";

test.describe("unauthenticated bootstrap", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const route of ["/integrations", "/control", "/tags"]) {
    test(`deep-link to ${route} redirects to /login`, async ({ page }) => {
      await page.goto(route);
      await expect(page).toHaveURL("/login");
      await expect(page.getByLabel("Username")).toBeVisible({ timeout: 15_000 });
    });
  }

  test("stale sessionStorage does not bypass auth", async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem(
        "miravo:runtime-snapshot",
        JSON.stringify({
          state: {
            factoryName: "fake",
            config: { timeMultiplier: 1 },
            assets: [],
            models: [],
            availableAdapters: [],
          },
          metrics: {
            core: {
              state: "running",
              tickCount: 1,
              actualTicksPerSecond: 1,
              simulationTimeSeconds: 1,
              assetCount: 0,
              memberValueCount: 0,
              uptimeMs: 1000,
            },
            adapters: [],
          },
          templates: [],
          revision: 1,
        }),
      );
    });
    await page.goto("/integrations");
    await expect(page).toHaveURL("/login");
    await expect(page.getByLabel("Username")).toBeVisible({ timeout: 15_000 });
  });
});

test.describe("authenticated bootstrap", () => {
  test("loads shell and hydrates runtime on /", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const sidebar = page.getByLabel("Navigate", { exact: true });
    await expect(sidebar.getByRole("link", { name: "Integrations" })).toBeVisible();
  });

  test("navigates to /integrations after auth", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const sidebar = page.getByLabel("Navigate", { exact: true });
    await sidebar.getByRole("link", { name: "Integrations" }).click();
    await expect(page).toHaveURL("/integrations");
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
  });

  test("direct navigation to /integrations loads page", async ({ page }) => {
    await page.goto("/integrations");
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /targets/i })).toBeVisible();
  });

  test("stale runtime cache is replaced on first authenticated load", async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem(
        "miravo:runtime-snapshot",
        JSON.stringify({
          state: {
            factoryName: "stale-cache",
            config: { seed: 999, tickIntervalMs: 1_000, timeMultiplier: 1 },
            assets: [],
            models: [],
            availableAdapters: [],
          },
          metrics: {
            factoryName: "stale-cache",
            core: {
              state: "running",
              tickCount: 9_999,
              actualTicksPerSecond: 1,
              simulationTimeSeconds: 9_999,
              assetCount: 0,
              memberValueCount: 0,
              quarantinedAssetCount: 0,
              engineErrorsCount: 0,
              tickOverrunsCount: 0,
              circuitBreakerTripsCount: 0,
              uptimeMs: 9_999_000,
            },
            adapters: [],
          },
          templates: [],
          revision: 9_999,
        }),
      );
    });

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForFunction(() => {
      const raw = sessionStorage.getItem("miravo:runtime-snapshot");
      if (!raw) return false;
      try {
        return JSON.parse(raw).revision !== 9_999;
      } catch {
        return false;
      }
    });
  });

  test("expired session with warm cache stays on /login", async ({ page, context }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await context.clearCookies();
    await page.goto("/login");

    const loginHeading = page.getByRole("heading", { name: /log in/i });
    await expect(page).toHaveURL("/login");
    await expect(loginHeading).toBeVisible({ timeout: 15_000 });

    await page.waitForTimeout(500);
    await expect(page).toHaveURL("/login");
    await expect(loginHeading).toBeVisible({ timeout: 15_000 });
  });
});
