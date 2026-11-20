import { describe, expect, mock, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import type { LETarget } from "../src/lib/integration-api";
import { createTargetAndRefresh, upsertTargetList } from "../src/lib/target-create-flow.ts";

function createTarget(id: string): LETarget {
  return {
    id,
    integrationId: "litmus-edge",
    label: `Target ${id}`,
    hostname: `${id}.example.com`,
    apiTokenSet: true,
    sourceHostname: "miravo.local",
  };
}

describe("upsertTargetList", () => {
  test("prepends the created target and replaces any stale duplicate", () => {
    const current = [createTarget("existing"), createTarget("new-env")];
    const created = { ...createTarget("new-env"), label: "Fresh label" };

    expect(upsertTargetList(current, created)).toEqual([created, current[0]]);
  });
});

describe("createTargetAndRefresh", () => {
  test("keeps create success even when refresh fails", async () => {
    const created = createTarget("new-env");
    const onCreated = mock(() => {});
    const refresh = mock(async () => {
      throw new Error("refresh offline");
    });
    const onRefreshFailed = mock(() => {});

    await expect(
      createTargetAndRefresh({
        create: async () => created,
        onCreated,
        refresh,
        onRefreshFailed,
      }),
    ).resolves.toBeUndefined();

    expect(onCreated).toHaveBeenCalledWith(created);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onRefreshFailed).toHaveBeenCalledWith(expect.any(Error));
  });

  test("propagates create failures and skips refresh handling", async () => {
    const refresh = mock(async () => {});
    const onRefreshFailed = mock(() => {});

    let thrown: unknown;
    try {
      await createTargetAndRefresh({
        create: async () => {
          throw new MiravoError(
            "create failed",
            "Check the target fields and retry target creation.",
          );
        },
        onCreated: mock(() => {}),
        refresh,
        onRefreshFailed,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MiravoError);
    expect((thrown as MiravoError).fix.includes("retry target creation")).toBe(true);

    expect(refresh).not.toHaveBeenCalled();
    expect(onRefreshFailed).not.toHaveBeenCalled();
  });
});
