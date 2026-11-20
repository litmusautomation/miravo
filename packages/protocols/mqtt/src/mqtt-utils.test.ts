import { describe, expect, test } from "bun:test";
import { brokerEndpointOptions } from "./mqtt-utils.ts";

describe("brokerEndpointOptions", () => {
  test("splits a tcp broker URL into host and numeric port", () => {
    expect(brokerEndpointOptions("mqtt://127.0.0.1:1884")).toEqual({
      protocol: "mqtt",
      host: "127.0.0.1",
      port: 1884,
    });
  });

  test("unwraps IPv6 hosts", () => {
    expect(brokerEndpointOptions("mqtt://[::1]:1883").host).toBe("::1");
  });

  test("keeps the path and forces native WebSocket for ws URLs", () => {
    expect(brokerEndpointOptions("wss://broker.example.com/mqtt?x=1")).toEqual({
      protocol: "wss",
      host: "broker.example.com",
      path: "/mqtt?x=1",
      forceNativeWebSocket: true,
    });
  });

  test("decodes credentials embedded in the URL", () => {
    expect(brokerEndpointOptions("mqtts://user%40a:p%3Aw@host:8883")).toMatchObject({
      username: "user@a",
      password: "p:w",
    });
    const userOnly = brokerEndpointOptions("mqtt://reader@host");
    expect(userOnly).toMatchObject({ username: "reader" });
    expect(userOnly).not.toHaveProperty("password");
  });
});
