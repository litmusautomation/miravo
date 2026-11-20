import { expect, test as setup } from "@playwright/test";

const AUTH_FILE = "playwright/.auth/admin.json";

setup("authenticate as admin", async ({ page }) => {
  await page.goto("/login");

  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password").fill("admin");
  await page.getByRole("button", { name: /log in/i }).click();

  await page
    .getByRole("button", { name: /skip for now/i })
    .click({ timeout: 2_000 })
    .catch(() => undefined);

  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({
    timeout: 15_000,
  });

  await page.context().storageState({ path: AUTH_FILE });
});
