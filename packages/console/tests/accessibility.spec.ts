import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const ROUTES = [
  "/",
  "/catalog",
  "/models",
  "/events",
  "/control",
  "/tags",
  "/integrations",
  "/asset/smart-factory-pump-001",
];

test.describe("accessibility", () => {
  for (const route of ROUTES) {
    test(`${route} page has no accessibility violations`, async ({ page }) => {
      const isAssetRoute = route.startsWith("/asset/");
      if (isAssetRoute) test.setTimeout(60_000);
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      if (isAssetRoute) {
        await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 30_000 });
      }

      const results = await new AxeBuilder({ page }).analyze();

      const allViolations = results.violations;

      if (allViolations.length > 0) {
        console.log(`\n=== ${route} ===`);
        for (const v of allViolations) {
          console.log(`[${v.impact}] ${v.id}: ${v.description}`);
          for (const node of v.nodes.slice(0, 3)) {
            console.log(`  -> ${node.html.slice(0, 120)}`);
          }
          if (v.nodes.length > 3) {
            console.log(`  -> ... and ${v.nodes.length - 3} more`);
          }
        }
      }

      expect(allViolations).toHaveLength(0);
    });
  }
});
