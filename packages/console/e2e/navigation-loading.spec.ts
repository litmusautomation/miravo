import { expect } from "./expect";
import { test } from "./fixtures";

test.use({ gateway: true });

test.describe("navigation loading continuity", () => {
  test("keeps previous page visible while lazy route module resolves", async ({
    page,
    gateway,
  }) => {
    let delayedRequestSeen = false;

    gateway.http = async (request, forward) => {
      if (!/\/src\/pages\/asset-detail\.tsx(\?.*)?$/.test(request.url)) return undefined;
      delayedRequestSeen = true;
      await Bun.sleep(1_200);
      return forward();
    };

    await page.goto("/?tab=assets");
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();

    await page
      .getByRole("tabpanel", { name: /Assets/ })
      .locator("table tbody tr")
      .first()
      .click();

    await page.waitForTimeout(350);
    await expect(page.getByRole("tab", { name: /Assets/, selected: true })).toBeVisible();

    await expect(page).toHaveURL(/\/asset\//);
    await expect(page.getByRole("heading", { name: "Process" })).toBeVisible();
    expect(delayedRequestSeen).toBe(true);
  });

  test("does not show empty-state copy before initial events fetch resolves", async ({
    page,
    gateway,
  }) => {
    gateway.http = async (request, forward) => {
      if (!/\/events\?/.test(request.url)) return undefined;
      await Bun.sleep(1_000);
      return forward();
    };

    await page.goto("/events");
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();

    await page.waitForTimeout(250);
    await expect(page.getByText("No events")).not.toBeVisible();
    await expect(page.getByText("Listening for events…")).not.toBeVisible();
    await expect(page.locator("table tbody tr")).toHaveCount(0);

    await expect(
      page.locator("table tbody tr").first().or(page.getByText("No events")),
    ).toBeVisible();
  });

  test("shows warmup copy when first live fetch is empty", async ({ page, gateway }) => {
    gateway.http = (request) =>
      /\/events\?/.test(request.url)
        ? Response.json({ events: [], nextCursor: null, hasMore: false })
        : undefined;

    await page.goto("/events");
    await expect(page.getByRole("heading", { name: "Event Log" })).toBeVisible();
    await expect(page.getByText("Listening for events…")).toBeVisible();
    await expect(page.getByText("No events")).not.toBeVisible();
  });

  test("resolves first lazy page load to asset shell", async ({ context, gateway }) => {
    gateway.http = async (request, forward) => {
      if (!/\/src\/pages\/asset-detail\.tsx(\?.*)?$/.test(request.url)) return undefined;
      await Bun.sleep(1_000);
      return forward();
    };

    const freshPage = context.newPage();
    await freshPage.goto("/asset/smart-factory-pump-001");
    await expect(freshPage.getByRole("heading", { name: "Process" })).toBeVisible();
  });
});
