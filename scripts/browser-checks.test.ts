import { expect, test } from "bun:test";
import { freeze } from "../.agents/skills/factory-visuals/scripts/probe.mjs";
import { expect as browserExpect } from "../packages/console/e2e/expect";

test("a misspelled poll assertion fails instead of silently passing", async () => {
  const assertions = browserExpect.poll(() => false, { timeout: 50 });
  await expect(Reflect.get(assertions, "toBeTruue")()).rejects.toThrow("toBeTruue");
});

for (const initial of ["running", "paused"]) {
  test(`freeze restores a ${initial} engine after a page reload`, async () => {
    let state = initial;
    const page = {
      mouseMove() {},
      addStyle() {
        throw new Error("page reloaded");
      },
      evaluate(_: unknown, body?: { type: string }) {
        if (!body) return state;
        if (body.type === "pause") {
          state = "paused";
          throw new Error("page reloaded");
        }
        if (body.type === "resume") state = "running";
        return { status: 200, body: { success: true } };
      },
    };
    await expect(freeze(page, 1, {})).rejects.toThrow("page reloaded");
    expect(state).toBe(initial);
  });
}
