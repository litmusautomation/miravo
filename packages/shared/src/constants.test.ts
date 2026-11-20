import { describe, expect, test } from "bun:test";
import { controlTopicMetrics, controlTopicState } from "./constants.ts";

describe("control topic factories", () => {
  test("rejects names containing MQTT wildcards or slashes", () => {
    expect(() => controlTopicMetrics("north/plant")).toThrow();
    expect(() => controlTopicMetrics("north+plant")).toThrow();
    expect(() => controlTopicMetrics("north#plant")).toThrow();
    expect(() => controlTopicState("a/b")).toThrow();
  });
});
