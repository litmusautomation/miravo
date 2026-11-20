import { expect, test } from "@playwright/test";

const TEMPLATE_ID = "water-treatment";

test.describe("factory lifecycle", () => {
  test.beforeEach(async ({ request }) => {
    await request.post("/api/commands", {
      data: { type: "unloadTemplate", templateId: TEMPLATE_ID },
    });
  });

  test("launched template appears on the factory overview and unloads", async ({ page }) => {
    await page.goto("/catalog");
    await expect(page.getByText("Template Catalog")).toBeVisible();

    const card = page
      .getByText(TEMPLATE_ID, { exact: true })
      .locator("xpath=ancestor::div[.//button[normalize-space()='Inspect']][1]");
    await card.getByRole("button", { name: "Launch", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "Launch template?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Launch", exact: true }).click();
    await expect(dialog).toBeHidden();

    await expect(page).toHaveURL(/\/\?highlight=water-treatment/);
    await expect(page.getByText("Next: connect a client")).toBeVisible();

    const factoryCard = page.getByRole("region", { name: /Water Treatment/ });
    await expect(factoryCard).toBeVisible();
    await expect(factoryCard.getByRole("button", { name: "Inspect" })).toBeVisible();

    await expect(page).not.toHaveURL(/highlight=/);
    await factoryCard.getByRole("button", { name: "Unload", exact: true }).click();
    const confirm = page.getByRole("dialog");
    await expect(confirm.getByText(/^Unload /).first()).toBeVisible();
    await confirm.getByRole("button", { name: "Unload", exact: true }).click();

    await expect(factoryCard).toBeHidden();
  });
});
