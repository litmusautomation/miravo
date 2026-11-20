import { expect, type Page, test } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

async function flagDefaultPassword(page: Page) {
  await page.route("**/api/auth/login", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...body, changePassword: true } });
  });
}

test.describe("login page", () => {
  test("redirects unauthenticated users to /login", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL("/login");
    await expect(page.getByRole("heading", { name: /log in/i })).toBeVisible();
  });

  test("shows error on wrong credentials", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("wrongpassword");
    await page.getByRole("button", { name: /log in/i }).click();

    await expect(page.getByText("Invalid credentials.")).toBeVisible();
    await expect(page).toHaveURL("/login");
  });

  test("login with default credentials shows change-password prompt", async ({ page }) => {
    await flagDefaultPassword(page);
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();

    await expect(page.getByRole("heading", { name: "Update password" })).toBeVisible();
    await expect(page.getByText("Default password detected.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Set password" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Skip for now" })).toBeVisible();
  });

  test("skip change-password navigates to dashboard", async ({ page }) => {
    await flagDefaultPassword(page);
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();

    await page.getByRole("button", { name: "Skip for now" }).click();

    await expect(page).toHaveURL("/");
    await expect(page.getByRole("link", { name: "Factory" })).toBeVisible();
  });

  test("password mismatch shows validation error", async ({ page }) => {
    await flagDefaultPassword(page);
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();

    await page.getByLabel("New password").fill("newpass123");
    await page.getByLabel("Confirm password").fill("different");
    await page.getByRole("button", { name: "Set password" }).click();

    await expect(page.getByText("Passwords do not match")).toBeVisible();
  });
});
