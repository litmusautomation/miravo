import { expect, test } from "bun:test";
import { heatingFlow } from "../src/floor/layouts/commercial-building/readings";
import { FakeFeed } from "./floor-fakes";

test("heating leaves idle storeys dark and stops on loss of circulation", () => {
  const feed = new FakeFeed();
  const heat = heatingFlow(feed, ["lower", "middle", "upper"], "pump", () => 0.6);
  feed.members.set("pump/running", 1);
  feed.members.set("lower/heating_delivered_kw", 12);
  feed.members.set("upper/heating_delivered_kw", 6);
  expect(heat("hw-s0")).toBeCloseTo(0.4);
  expect(heat("hw-rt1-0")).toBe(0);
  expect(heat("hw-r2")).toBeCloseTo(0.2);
  feed.members.set("pump/running", 0);
  expect(heat("hw-s0")).toBe(0);
  expect(heat("hw-feed-r")).toBe(0);
});
