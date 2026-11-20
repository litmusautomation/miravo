import { expect, test } from "@playwright/test";

async function resetAlerts(page: Parameters<(typeof test)["beforeEach"]>[0]["page"]) {
  await page.evaluate(async () => {
    const { useAlertsStore } = await import(
      new URL("/src/stores/alerts-store.ts", location.origin).href
    );
    useAlertsStore.getState().reset();
  });
}

async function injectCriticalAlert(page: Parameters<(typeof test)["beforeEach"]>[0]["page"]) {
  await page.evaluate(async () => {
    const { useAlertsStore } = await import(
      new URL("/src/stores/alerts-store.ts", location.origin).href
    );
    useAlertsStore.getState().activateAlert(
      {
        dedupeKey: "engine-stalled",
        kind: "engine-stalled",
        severity: "critical",
        title: "Engine stalled",
        summary: "No tick received for 3.0s while factory is running.",
        sourceLabel: "Engine",
        thresholdLabel: "> 2.0s without tick",
        metricLabel: "3.0s since last tick",
        href: "/control",
      },
      1_000,
    );
  });
}

async function injectRecentAlert(page: Parameters<(typeof test)["beforeEach"]>[0]["page"]) {
  await page.evaluate(async () => {
    const { useAlertsStore } = await import(
      new URL("/src/stores/alerts-store.ts", location.origin).href
    );
    const store = useAlertsStore.getState();
    store.activateAlert(
      {
        dedupeKey: "fault-burst",
        kind: "fault-burst",
        severity: "warning",
        title: "Fault burst detected",
        summary: "Fault trigger rate exceeded threshold.",
        sourceLabel: "Assets",
        thresholdLabel: ">= 5 faults / min",
        metricLabel: "6 faults / min",
        href: "/events",
        eventHref: "/events?kind=fault-triggered",
      },
      Date.now() - 1_000,
    );
    store.clearAlert("fault-burst", Date.now());
  });
}

async function injectDismissibleAlert(page: Parameters<(typeof test)["beforeEach"]>[0]["page"]) {
  await page.evaluate(async () => {
    const { useAlertsStore } = await import(
      new URL("/src/stores/alerts-store.ts", location.origin).href
    );
    const store = useAlertsStore.getState();
    store.activateAlert(
      {
        dedupeKey: "manual-test-alert",
        kind: "engine-error-burst",
        severity: "warning",
        title: "Manual test alert",
        summary: "Injected alert for direct-clear coverage.",
        sourceLabel: "Test",
        thresholdLabel: "manual",
        metricLabel: "manual",
        href: "/control",
      },
      1_000,
    );
  });
}

test.describe("site header", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { useEngineStore } = await import(
            new URL("/src/stores/engine-store.ts", location.origin).href
          );
          return useEngineStore.getState().factoryName;
        }),
      )
      .not.toBe("");
    await resetAlerts(page);
  });

  test("critical alerts surface in bell", async ({ page }) => {
    await injectCriticalAlert(page);

    await expect(
      page.getByRole("banner").getByRole("button", { name: /Open alerts/ }),
    ).toBeVisible();

    await page
      .getByRole("banner")
      .getByRole("button", { name: /Open alerts/ })
      .click();
    await expect(page.getByRole("menu")).toContainText("Engine stalled");
  });

  test("recent alerts can be cleared from bell history", async ({ page }) => {
    await injectRecentAlert(page);

    await page
      .getByRole("banner")
      .getByRole("button", { name: /Open alerts/ })
      .click();

    const recentAlertsRegion = page.getByRole("region", { name: "Recent alerts" });
    await expect(recentAlertsRegion).toContainText("Fault burst detected");
    await recentAlertsRegion.getByRole("button", { name: "Clear recent alerts" }).click();
    await expect(page.getByRole("region", { name: "Recent alerts" })).toHaveCount(0);
  });

  test("manual clear hides active alerts without sending them to recent", async ({ page }) => {
    await injectDismissibleAlert(page);

    await page
      .getByRole("banner")
      .getByRole("button", { name: /Open alerts/ })
      .click();

    const activeAlertsRegion = page.getByRole("region", { name: "Active alerts" });
    await expect(activeAlertsRegion.getByRole("button", { name: "Dismiss" })).toBeVisible();

    await expect(activeAlertsRegion).toContainText("Manual test alert");

    await activeAlertsRegion.getByRole("button", { name: "Dismiss" }).click();
    await expect(activeAlertsRegion).not.toContainText("Manual test alert");

    const isInRecent = await page.evaluate(async () => {
      const { useAlertsStore } = await import(
        new URL("/src/stores/alerts-store.ts", location.origin).href
      );
      return useAlertsStore
        .getState()
        .alerts.some(
          (alert) => alert.dedupeKey === "manual-test-alert" && alert.status === "cleared",
        );
    });
    expect(isInRecent).toBe(false);
  });

  test("header links to documentation (help)", async ({ page }) => {
    const banner = page.getByRole("banner");
    const docs = banner.getByRole("link", { name: /Help/ });
    await expect(docs).toBeVisible();
    await expect(docs).toHaveAttribute("href", "https://miravo.litmus.dev/docs");
    await expect(docs).toHaveAttribute("target", "_blank");
  });

  test("header shows Miravo logo and title", async ({ page }) => {
    const banner = page.getByRole("banner");
    const home = banner.locator('a[href="/"]');
    await expect(home.locator('img[src="/miravo-logo.webp"]')).toBeVisible();
    await expect(home.getByText("Miravo", { exact: true })).toBeVisible();
  });

  test("sidebar expand or collapse control is in the sidebar footer", async ({ page }) => {
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(
      sidebar.getByRole("button", { name: /expand sidebar|collapse sidebar/i }),
    ).toBeVisible();
  });
});
