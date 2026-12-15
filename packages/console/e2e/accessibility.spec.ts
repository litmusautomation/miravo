import { expect } from "./expect";
import { test } from "./fixtures";

const ROUTES = [
  ["/", "heading", { level: 1 }],
  ["/catalog", "heading", { name: "Template Catalog", level: 1 }],
  ["/models", "heading", { name: "Asset Model Library", level: 1 }],
  ["/events", "heading", { name: "Event Log", level: 1 }],
  ["/control", "heading", { name: "Mission Control", level: 1 }],
  ["/tags", "heading", { name: "Tag Explorer", level: 1 }],
  ["/integrations", "heading", { name: "Integrations", level: 1 }],
  ["/asset/smart-factory-pump-001", "heading", { name: "Process" }],
] as const;

interface Violation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: readonly { readonly html: string }[];
}

test.describe("accessibility", () => {
  for (const [route, role, ready] of ROUTES) {
    test(`${route} page has no accessibility violations`, async ({ page }) => {
      await page.goto(route);
      await page.getByRole(role, ready).waitFor({ timeout: 30_000 });
      await page.session.run(["wait", "--load", "networkidle"], 30_000);
      await expect(page).toHaveURL(route, { timeout: 15_000 });

      const results = await page.session.run(["a11y", "--json"], 60_000);
      expect(new URL(await page.url()).pathname).toBe(route);
      await expect(page.getByRole(role, ready)).toBeVisible();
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
