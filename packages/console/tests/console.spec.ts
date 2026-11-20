import { expect, test } from "@playwright/test";

test.describe("console (authenticated)", () => {
  test("factory overview loads", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("booted with")).toBeVisible();
  });

  test("assets section loads with asset data", async ({ page }) => {
    await page.goto("/assets");
    await expect(page).toHaveURL("/?tab=assets");
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Asset status" })).toBeVisible();
    await expect(
      page
        .getByRole("tabpanel", { name: /Assets/ })
        .locator("table thead")
        .getByRole("button", { name: /^Asset/ }),
    ).toBeVisible();
  });

  test("refreshing assets keeps the app usable", async ({ page }) => {
    await page.goto("/?tab=assets");
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL("/?tab=assets");
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();
    await expect(
      page
        .getByRole("tabpanel", { name: /Assets/ })
        .locator("table thead")
        .getByRole("button", { name: /^Asset/ }),
    ).toBeVisible();
  });

  test("unknown in-app routes render a 404 page", async ({ page }) => {
    await page.goto("/does-not-exist");
    await expect(page).toHaveURL("/does-not-exist");
    await expect(
      page.getByRole("heading", { name: /route not found in the control surface/i }),
    ).toBeVisible();
    await expect(page.getByText("/does-not-exist")).toBeVisible();
  });

  test("authenticated users visiting /login are redirected to the factory overview", async ({
    page,
  }) => {
    await page.goto("/login");
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});

test.describe("logout", () => {
  test.describe.configure({ timeout: 60_000 });
  test.use({ storageState: { cookies: [], origins: [] } });

  test("logout redirects to login page", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();
    await page
      .getByRole("button", { name: /skip for now/i })
      .click({ timeout: 2_000 })
      .catch(() => undefined);
    await expect(page).toHaveURL("/");

    await page.getByRole("banner").getByRole("button", { name: /admin/i }).click();
    await page.getByRole("menuitem", { name: "Log out" }).click();

    await expect(page).toHaveURL("/login");
    const loginUsername = page.locator("#username");
    await expect(loginUsername).toBeVisible({ timeout: 20_000 });

    await page.reload();
    await expect(page).toHaveURL("/login");
    await expect(loginUsername).toBeVisible({ timeout: 20_000 });
  });
});
