import { expect } from "./expect";
import { test } from "./fixtures";

test.describe("factory home", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("the loaded template card describes it and counts its parts", async ({ page }) => {
    const card = page.getByRole("region", { name: "Smart Factory" });
    await expect(card.getByText(/machining line/i)).toBeVisible();
    await expect(card.getByText(/\b11\s+assets/)).toBeVisible();
  });

  test("Open floor draws the line, and a selected station opens its asset", async ({ page }) => {
    const card = page.getByRole("region", { name: "Smart Factory" });
    await card.getByRole("link", { name: "Open floor" }).click();
    await expect(page).toHaveURL("/floor/smart-factory");
    await expect(page.getByRole("img", { name: /Smart Factory/ })).toBeVisible();
    await page
      .getByRole("complementary")
      .getByRole("button", { name: /^CNC machining centre/ })
      .click();
    await expect(page).toHaveURL("/floor/smart-factory?asset=smart-factory-cnc-001");
    await expect(
      page.getByRole("heading", { name: "CNC machining centre", level: 2 }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Open asset page" }).click();
    await expect(page).toHaveURL(/\/asset\/smart-factory-cnc-001$/);
  });

  test("the keyboard reaches the floor's machines, and Enter selects one", async ({ page }) => {
    await page.goto("/floor/smart-factory");
    await page.getByRole("region", { name: "Factory floor" }).focus();
    await page.keyboard.press("Tab");
    const machines = page.getByRole("toolbar", { name: "Machines" });
    await expect(machines.getByRole("button", { name: /^CNC machining centre,/ })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    const robot = machines.getByRole("button", { name: /^Unload robot,/ });
    await expect(robot).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/floor/smart-factory?asset=smart-factory-robot-001");
    await expect(page.getByRole("heading", { name: "Unload robot", level: 2 })).toBeVisible();
    await expect(robot).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL("/floor/smart-factory");
  });

  test("mobile Live keyboard navigation lands at the machine identity and return control", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const card = page.getByRole("region", { name: "Smart Factory" });
    await card.getByRole("button", { name: "Inspect" }).click();
    const live = page.getByRole("dialog").getByRole("tabpanel", { name: "Live" });
    await live.getByRole("button", { name: /cnc/i }).press("Enter");
    const inspector = page.getByRole("complementary");
    await expect(inspector.getByRole("tab", { name: "Inspector" })).toBeFocused();
    await expect(inspector.getByRole("heading", { name: "CNC machining centre" })).toBeInViewport({
      ratio: 1,
    });
    const back = inspector.getByRole("button", { name: "Line", exact: true });
    await expect(back).toBeInViewport({ ratio: 1 });
    await back.press("Enter");
    await expect(page).toHaveURL("/floor/smart-factory");
  });

  test("View assets in the Inspect sheet filters the Assets section to the template", async ({
    page,
  }) => {
    const card = page.getByRole("region", { name: "Smart Factory" });
    await card.getByRole("button", { name: "Inspect" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("tab", { name: "Overview" }).click();
    await sheet.getByRole("link", { name: "View assets" }).click();
    await expect(page).toHaveURL("/?tab=assets&template=smart-factory");
    await expect(
      page.getByRole("tabpanel", { name: /Assets/ }).locator("table tbody tr"),
    ).toHaveCount(11);
  });

  test("Connect lists a protocol endpoint with a copy button", async ({ page }) => {
    const connect = page.getByRole("region", { name: "Connect" });
    await expect(connect.locator("code").first()).toContainText("://");
    await expect(connect.getByRole("button", { name: /^Copy .* endpoint$/ }).first()).toBeVisible();
  });

  test("the Integrations summary opens the Litmus Edge integration", async ({ page }) => {
    const summary = page.getByRole("region", { name: "Integrations" });
    await summary.getByRole("link", { name: /^Litmus Edge/ }).click();
    await expect(page).toHaveURL("/?tab=integrations&integration=litmus-edge");
    await expect(page.getByRole("heading", { name: "Litmus Edge", level: 2 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add target" })).toHaveAttribute(
      "href",
      "/integrations",
    );
  });

  test("Load template opens the catalog", async ({ page }) => {
    await page.getByRole("link", { name: "Load template" }).click();
    await expect(page).toHaveURL("/catalog");
  });
});
