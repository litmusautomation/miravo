import { describe, expect, test } from "bun:test";
import { resolveWebSocketUrl } from "../src/hooks/use-websocket";

describe("resolveWebSocketUrl", () => {
  test("uses the relative API base on the current origin", () => {
    expect(resolveWebSocketUrl("/api", "http://localhost:5173")).toBe("ws://localhost:5173/api/ws");
    expect(resolveWebSocketUrl("  ", "http://localhost:5173")).toBe("ws://localhost:5173/api/ws");
  });

  test("uses an absolute API base override", () => {
    expect(resolveWebSocketUrl("http://127.0.0.1:8080/api", "http://localhost:5173")).toBe(
      "ws://127.0.0.1:8080/api/ws",
    );
    expect(resolveWebSocketUrl("https://example.com/api/", "http://localhost:5173")).toBe(
      "wss://example.com/api/ws",
    );
  });
});
