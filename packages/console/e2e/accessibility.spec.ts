import { expect } from "./expect";
import { test } from "./fixtures";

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

interface Violation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: readonly { readonly html: string }[];
}

test.describe("accessibility", () => {
  for (const route of ROUTES) {
    test(`${route} page has no accessibility violations`, async ({ page }) => {
      await page.goto(route);
      await expect(page).toHaveURL(route, { timeout: 15_000 });
      await page.session.run(["wait", "--load", "networkidle"], 30_000);
      if (route.startsWith("/asset/")) {
        await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 30_000 });
      }

      const results = await page.session.run(["a11y", "--json"], 60_000);
      expect(Array.isArray(results.violations)).toBe(true);
      const allViolations = results.violations as Violation[];

      if (allViolations.length > 0) {
        console.log(`\n=== ${route} ===`);
        for (const v of allViolations) {
          console.log(`[${v.impact}] ${v.id}: ${v.help}`);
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
