import { describe, expect, test } from "bun:test";
import { type ApplyPlan, renderPlanHuman } from "./le-plan.ts";

function createPlan(sourceMode: ApplyPlan["sourceMode"]): ApplyPlan {
  return {
    sourceMode,
    targetHost: "le.example.local",
    sourceHostname: undefined,
    scope: ["devices"],
    filters: {},
    entries: [],
  };
}

describe("renderPlanHuman source rendering", () => {
  test("omits source line for managed cleanup plans", () => {
    const output = renderPlanHuman(createPlan("managed"));
    expect(output).not.toContain("Source:");
    expect(output).toContain("Target LE: le.example.local");
  });

  test("renders source line for static apply plans", () => {
    const output = renderPlanHuman(createPlan("static"));
    expect(output).toContain("Source: static template");
  });
});
