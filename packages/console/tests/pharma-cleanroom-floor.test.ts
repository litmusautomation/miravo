import { expect, test } from "bun:test";
import { chilledWater, pharmaStatus } from "../src/floor/layouts/pharma-cleanroom/readings";
import { FakeFeed } from "./floor-fakes";

test("a reversed cascade alarms only after the engine confirms the excursion", () => {
  const feed = new FakeFeed();
  feed.texts.set("grade-b/availability_state", "running");
  feed.members.set("grade-b/differential_pressure", 35);
  feed.members.set("grade-b/boundary_dp_pa", -5);
  expect(pharmaStatus(feed, "grade-b")).toEqual(["running", "g"]);
  feed.members.set("grade-b/excursion_active", 1);
  expect(pharmaStatus(feed, "grade-b")).toEqual(["excursion", "r"]);
  feed.members.set("grade-b/boundary_dp_pa", 10);
  feed.members.set("grade-b/excursion_active", 0);
  expect(pharmaStatus(feed, "grade-b")).toEqual(["running", "g"]);
});

test("chiller glints transfer on flow proof, not residual sensor readings", () => {
  const feed = new FakeFeed();
  const water = chilledWater(
    feed,
    { pumpA: "duty", pumpB: "standby" },
    (id) => feed.num(id, "flow_rate") / 60,
  );
  feed.members.set("duty/running", 1);
  feed.members.set("duty/flow_rate", 30);
  feed.members.set("standby/flow_rate", 0.3);
  feed.members.set("a/flow_proven", 1);
  feed.members.set("a/coolant_flow_rate", 500);
  feed.members.set("b/coolant_flow_rate", 0.67);
  expect(water.through("b")).toBe(0);
  expect(water.through("a")).toBe(0.5);
  feed.members.set("a/flow_proven", 0);
  feed.members.set("b/flow_proven", 1);
  expect(water.through("a")).toBe(0);
  expect(water.through("b")).toBe(0.5);
  feed.members.set("duty/running", 0);
  expect(water.plant()).toBe(0);
  expect(water.through("b")).toBe(0);
});
