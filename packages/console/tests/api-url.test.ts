import { describe, expect, test } from "bun:test";
import { resolveApiUrl } from "../src/lib/api";

describe("resolveApiUrl", () => {
  test("joins the default relative API base", () => {
    expect(resolveApiUrl("/api", "/bootstrap")).toBe("/api/bootstrap");
    expect(resolveApiUrl("/api/", "/auth/login")).toBe("/api/auth/login");
    expect(resolveApiUrl("  ", "/state")).toBe("/api/state");
  });

  test("joins an absolute API base override", () => {
    expect(resolveApiUrl("http://127.0.0.1:8080/api", "/bootstrap")).toBe(
      "http://127.0.0.1:8080/api/bootstrap",
    );
    expect(resolveApiUrl("http://127.0.0.1:8080/api/", "integrations/le/targets")).toBe(
      "http://127.0.0.1:8080/api/integrations/le/targets",
    );
  });
});
