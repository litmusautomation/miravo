import { expect } from "./expect";
import { test } from "./fixtures";

// factory-lifecycle uses water-treatment on the same server; keep templates distinct.

const TEMPLATE_ID = "district-heating";

test.use({ gateway: true });

test.describe("factory Litmus Edge deployments", () => {
  test.beforeEach(async ({ request }) => {
    await request.post("/api/commands", {
      data: { type: "unloadTemplate", templateId: TEMPLATE_ID },
    });
  });

  test("a deployment row's Apply opens one dialog with the dry-run plan inline", async ({
    page,
    gateway,
  }) => {
    const label = `e2e-deploy-${Date.now()}`;
    const created = await page.request.post("/api/integrations/le/targets", {
      data: {
        label,
        hostname: "edge.invalid",
        apiToken: "e2e-test-token",
        sourceHostname: "miravo.invalid",
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { id: targetId } = (await created.json()) as { id: string };

    try {
      const loaded = await page.request.post("/api/commands", {
        data: { type: "loadTemplate", templatePath: TEMPLATE_ID },
      });
      expect(loaded.ok(), await loaded.text()).toBe(true);

      await page.goto("/?tab=integrations");
      const deployments = page.getByRole("region", { name: "Deployments" });
      await expect(deployments.getByText(label, { exact: true })).toBeVisible();

      const planRequests = () =>
        gateway.requests.filter((r) => r.path.endsWith("/integrations/le/plan"));
      await deployments.getByRole("button", { name: `Apply District Heating on ${label}` }).click();
      const dialog = page.getByRole("dialog", { name: new RegExp(`^Apply .* to ${label}`) });
      await expect(dialog).toBeVisible();
      await expect.poll(() => planRequests().length).toBeGreaterThan(0);
      expect(JSON.parse(planRequests()[0]?.body ?? "null")).toMatchObject({
        templateId: TEMPLATE_ID,
        targetId,
      });
      await expect(
        dialog.getByText(/Expected changes|Nothing to change|Dry run failed/).first(),
      ).toBeVisible();
      await expect(dialog.getByRole("button", { name: /^(Apply|Re-apply)/ })).toBeEnabled();
    } finally {
      await page.request.post("/api/commands", {
        data: { type: "unloadTemplate", templateId: TEMPLATE_ID },
      });
      await page.request.delete(`/api/integrations/le/targets/${targetId}`);
    }
  });
});
