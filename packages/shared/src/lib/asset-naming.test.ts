import { describe, expect, test } from "bun:test";
import { MAX_ASSET_ID_INPUT_LENGTH } from "../constants.ts";
import { validateOptionalAssetField } from "./asset-naming.ts";

describe("validateOptionalInstanceField", () => {
  test("allows empty and whitespace-only", () => {
    expect(validateOptionalAssetField("")).toBeNull();
    expect(validateOptionalAssetField("   ")).toBeNull();
  });

  test("rejects over max length", () => {
    const tooLong = "a".repeat(MAX_ASSET_ID_INPUT_LENGTH + 1);
    expect(validateOptionalAssetField(tooLong)).toBe(
      `Use at most ${MAX_ASSET_ID_INPUT_LENGTH} characters.`,
    );
  });

  test("delegates to asset rules when in range", () => {
    expect(validateOptionalAssetField("pump-001")).toBeNull();
    expect(validateOptionalAssetField("bad--id")).toBe(
      "Use hyphen-delimited segments without empty parts.",
    );
  });
});
