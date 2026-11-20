import { expect, test } from "@playwright/test";

test.describe("sidebar", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  function navSection(page: import("@playwright/test").Page) {
    return page.getByLabel("Navigate", { exact: true });
  }

  function sidebarAside(page: import("@playwright/test").Page) {
    return page.getByRole("complementary", { name: "Sidebar" });
  }

  function runningAssetsGroup(page: import("@playwright/test").Page) {
    return sidebarAside(page)
      .locator('[data-sidebar="group"]')
      .filter({ has: page.getByText(/^(Running|Paused)$/) });
  }

  test("sidebar has all navigation links", async ({ page }) => {
    const nav = navSection(page);
    await expect(nav.getByRole("link", { name: "Factory" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Events" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Tags" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Control" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Templates" })).toBeVisible();
  });

  test("running section shows model groups", async ({ page }) => {
    const sidebar = sidebarAside(page);
    await expect(sidebar.getByText(/^(Running|Paused)$/)).toBeVisible();
    await expect(
      runningAssetsGroup(page).locator('[data-sidebar="menu-badge"]').first(),
    ).toBeVisible();
  });

  test("user menu shows admin username", async ({ page }) => {
    await expect(page.getByRole("banner").getByRole("button", { name: "admin" })).toBeVisible();
  });

  test("templates link shows count badge", async ({ page }) => {
    const sidebar = sidebarAside(page);
    const catalogGroup = sidebar
      .locator('[data-sidebar="group"]')
      .filter({ has: page.getByText("Catalog", { exact: true }) });
    await expect(catalogGroup.getByRole("link", { name: "Templates" })).toBeVisible();
    await expect(catalogGroup.getByLabel(/Templates:/)).toBeVisible();
  });

  test("navigating between all pages preserves sidebar", async ({ page }) => {
    const routes = [
      { name: "Events", url: "/events", marker: "Event Log" },
      { name: "Tags", url: "/tags", marker: "Tag Explorer" },
      { name: "Control", url: "/control", marker: "Mission Control" },
      { name: "Factory", url: "/", marker: null },
    ];

    for (const route of routes) {
      await navSection(page).getByRole("link", { name: route.name }).click();
      await expect(page).toHaveURL(route.url);
      await expect(
        route.marker === null
          ? page.getByRole("heading", { level: 1 })
          : page.getByRole("heading", { name: route.marker }),
      ).toBeVisible();
      await expect(page.getByText(/^(Running|Paused)$/)).toBeVisible();
    }
  });
});
