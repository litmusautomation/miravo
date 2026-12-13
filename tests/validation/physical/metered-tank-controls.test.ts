import { expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

for (const [site, tanks] of [
  ["water-treatment", ["tank-001", "tank-002", "tank-003"]],
  ["backup-power", ["tank-001", "tank-002"]],
  ["pharma-cleanroom", ["chw-buffer-001"]],
] as const) {
  test(`${site}: metered tanks reject local commands and settle only measured flows`, async () => {
    const { runtime, scheduler, graph, read, errors } = await bootTemplate(
      builtinTemplatePath(site),
      {
        seed: 42,
        timeMultiplier: 1,
      },
    );
    for (let i = 0; i < 10; i++) scheduler.tick();
    for (const id of tanks) {
      const before = read(id, "inventory_percent");
      const capacity = Number(graph.getNode(id)?.parameters.nameplate_volume_l);
      for (const [method, args] of [
        ["StartFill", {}],
        ["StopFill", {}],
        ["SetOutletValvePosition", { position_percent: 100 }],
      ] as const) {
        expect(invokeMethod(id, method, args, runtime)).toMatchObject({
          success: false,
          outputs: { accepted: false },
        });
      }
      for (const [member, value] of [
        ["fill_command", true],
        ["outlet_valve_position", 100],
      ] as const) {
        expect(runtime.writeMember(id, member, value)).toMatchObject({
          success: false,
          reason: "not-writable",
        });
      }
      scheduler.tick();
      expect(((read(id, "inventory_percent") - before) * capacity) / 100).toBeCloseTo(
        read(id, "inflow_rate") - read(id, "outflow_rate"),
        5,
      );
    }
    expect(errors).toEqual([]);
  });
}
