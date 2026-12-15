import { expect } from "./expect";
import { test } from "./fixtures";
import type { Gateway } from "./gateway";

test.use({ authenticated: false, gateway: true });

function flagDefaultPassword(gateway: Gateway) {
  gateway.http = async (request, forward) => {
    if (!new URL(request.url).pathname.endsWith("/api/auth/login")) return undefined;
    const response = await forward();
    const body = (await response.json()) as Record<string, unknown>;
    return new Response(JSON.stringify({ ...body, changePassword: true }), {
      status: response.status,
      headers: response.headers,
    });
  };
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

  test("login with default credentials shows change-password prompt", async ({ page, gateway }) => {
    flagDefaultPassword(gateway);
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();

    await expect(page.getByRole("heading", { name: "Update password" })).toBeVisible();
    await expect(page.getByText("Default password detected.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Set password" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Skip for now" })).toBeVisible();
  });

  test("skip change-password navigates to dashboard", async ({ page, gateway }) => {
    flagDefaultPassword(gateway);
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();

    await page.getByRole("button", { name: "Skip for now" }).click();

    await expect(page).toHaveURL("/");
    await expect(page.getByRole("link", { name: "Factory" })).toBeVisible();
  });

  test("password mismatch shows validation error", async ({ page, gateway }) => {
    flagDefaultPassword(gateway);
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
