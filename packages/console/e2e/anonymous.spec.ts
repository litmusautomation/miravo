import { expect } from "./expect";
import { test } from "./fixtures";

test.describe("anonymous mode", () => {
  test("navigating to / does not redirect to /login", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page).toHaveURL("/");
  });

  test("user menu shows Anonymous without Log out or Change password", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByRole("banner").getByRole("button", { name: "Account" }).click();

    const menu = page.getByRole("menu");
    await expect(menu.getByText("Anonymous", { exact: true })).toBeVisible();
    await expect(menu.getByText("Administrator")).not.toBeVisible();
    await expect(menu.getByText("Log out")).not.toBeVisible();
    await expect(menu.getByText("Change password")).not.toBeVisible();
  });

  test("a floor opened again from the persisted query cache still draws", async ({ page }) => {
    await page.goto("/floor/smart-factory");
    const floor = page.getByRole("img", { name: /Smart Factory/ });
    await expect(floor).toBeVisible();
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Factory" })
      .click();
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("miravo:query-cache:v2") ?? ""))
      .toContain('"floor"');
    await page.goto("/floor/smart-factory");
    await expect(floor).toBeVisible();
  });

  test("deep-link to /login redirects back to /", async ({ page }) => {
    await page.goto("/login");
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
