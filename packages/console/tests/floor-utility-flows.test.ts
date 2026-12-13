import { expect, test } from "bun:test";
import { boilerFlowPu } from "../src/floor/layouts/district-heating/composition";
import { utilitySpeed } from "../src/floor/layouts/smart-factory/composition";
import { aerationPu } from "../src/floor/layouts/water-treatment/composition";
import { FakeFeed, IDS } from "./floor-fakes";

test("coolant keeps circulating during a CNC trip and stops with the pump", () => {
  const feed = new FakeFeed();
  feed.set(IDS.cnc, { state: "down_unplanned" });
  feed.members.set(`${IDS.pump}/running`, 1);
  feed.members.set(`${IDS.pump}/flow_rate`, 4.8);
  for (const pipe of ["supply", "return", "discharge"]) {
    expect(utilitySpeed(feed, IDS, pipe)).toBeCloseTo(20);
  }
  feed.set(IDS.cnc, { state: "running" });
  feed.members.set(`${IDS.pump}/running`, 0);
  feed.members.set(`${IDS.pump}/flow_rate`, 0.1);
  expect(utilitySpeed(feed, IDS, "supply")).toBe(0);
});

test("charging the receiver and drawing from it move different air lines", () => {
  const feed = new FakeFeed();
  feed.params.set(`${IDS.receiver}/rated_flow_cfm`, 20);
  feed.members.set(`${IDS.receiver}/supply_flow`, 20);
  expect(utilitySpeed(feed, IDS, "air-charge")).toBeGreaterThan(0);
  expect(utilitySpeed(feed, IDS, "air")).toBe(0);
  feed.members.set(`${IDS.receiver}/supply_flow`, 0);
  feed.members.set(`${IDS.receiver}/machine_demand_cfm`, 8);
  expect(utilitySpeed(feed, IDS, "air-charge")).toBe(0);
  expect(utilitySpeed(feed, IDS, "air")).toBeGreaterThan(0);
});

test("diffusers consume stored air while the blower is idle, not while it refills alone", () => {
  const feed = new FakeFeed();
  feed.params.set("blower/rated_cfm", 200);
  feed.members.set("skid/air_draw_cfm", 50);
  expect(aerationPu(feed, "skid", "blower")).toBe(0.25);
  feed.members.set("skid/air_draw_cfm", 0);
  feed.members.set("blower/discharge_flow", 200);
  expect(aerationPu(feed, "skid", "blower")).toBe(0);
});

test("an idle boiler passes primary flow; firing cannot create flow", () => {
  const feed = new FakeFeed();
  feed.params.set("pump/rated_flow", 150);
  feed.members.set("lag/primary_flow_lpm", 500);
  expect(boilerFlowPu(feed, "lag", "pump")).toBeCloseTo(0.2);
  feed.members.set("lag/primary_flow_lpm", 0);
  feed.members.set("lag/circulation_pump_running", 1);
  expect(boilerFlowPu(feed, "lag", "pump")).toBe(0);
});
