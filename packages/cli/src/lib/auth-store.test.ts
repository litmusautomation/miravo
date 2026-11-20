import { describe, expect, test } from "bun:test";
import { lazyPasswordHash } from "./auth-store.ts";

describe("lazyPasswordHash", () => {
  test("hashes once with a 19 MiB Argon2id cost and verifies the password", async () => {
    const hash = lazyPasswordHash("s3cret");

    const first = await hash();
    const second = await hash();

    expect(first).toStartWith("$argon2id$v=19$m=19456,t=2,p=1$");
    expect(second).toBe(first);
    expect(await Bun.password.verify("s3cret", first)).toBe(true);
    expect(await Bun.password.verify("wrong", first)).toBe(false);
  });
});
