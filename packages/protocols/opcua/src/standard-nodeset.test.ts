import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProtocolAdapterError } from "@miravo/shared";
import { resolveBundledStandardNodesetPath } from "./standard-nodeset.ts";

const COMPILED_ENTRY = "/$bunfs/root/index";
let dir = "";

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe("resolveBundledStandardNodesetPath", () => {
  test("compiled binary without nodesets/ fails fast with reinstall guidance", () => {
    dir = mkdtempSync(join(tmpdir(), "miravo-nodeset-"));
    const exe = join(dir, "miravo");
    const expected = join(dir, "nodesets", "Opc.Ua.NodeSet2.xml");

    let caught: unknown;
    try {
      resolveBundledStandardNodesetPath(exe, COMPILED_ENTRY);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProtocolAdapterError);
    const err = caught as ProtocolAdapterError;
    expect(err.message).toContain(`OPC UA standard nodeset not found at ${expected}.`);
    expect(err.fix).toContain("Reinstall Miravo");
    expect(err.fix).toContain("template that declares OPC UA needs the nodesets");
  });

  test("compiled binary with nodesets/ returns the bundled path", () => {
    dir = mkdtempSync(join(tmpdir(), "miravo-nodeset-"));
    mkdirSync(join(dir, "nodesets"));
    const file = join(dir, "nodesets", "Opc.Ua.NodeSet2.xml");
    writeFileSync(file, "<UANodeSet/>");

    expect(resolveBundledStandardNodesetPath(join(dir, "miravo"), COMPILED_ENTRY)).toBe(file);
  });

  test("dev mode without nodesets/ defers to node-opcua's node_modules lookup", () => {
    dir = mkdtempSync(join(tmpdir(), "miravo-nodeset-"));

    expect(
      resolveBundledStandardNodesetPath(join(dir, "bun"), "/repo/packages/cli/src/index.ts"),
    ).toBeUndefined();
  });
});
