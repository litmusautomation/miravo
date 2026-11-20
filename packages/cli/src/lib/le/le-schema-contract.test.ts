import { describe, expect, test } from "bun:test";
import { buildSchema, parse, validate } from "graphql";
import { DH_OPERATIONS } from "./le-devicehub.ts";
import { DT_OPERATIONS } from "./le-digital-twins.ts";
import { DH_SCHEMA, DT_SCHEMA_4_0, DT_SCHEMA_4_3 } from "./le-schema-contract.fixtures.ts";

function validationErrors(sdl: string, document: string): readonly string[] {
  return validate(buildSchema(sdl), parse(document)).map((e) => e.message);
}

const targets = [
  { name: "Digital Twins 4.0.x", sdl: DT_SCHEMA_4_0, operations: DT_OPERATIONS },
  { name: "Digital Twins 4.3.x", sdl: DT_SCHEMA_4_3, operations: DT_OPERATIONS },
  { name: "DeviceHub 4.0.x/4.3.x", sdl: DH_SCHEMA, operations: DH_OPERATIONS },
];

describe("Litmus Edge GraphQL contract", () => {
  for (const { name, sdl, operations } of targets) {
    test(`every ${name} operation validates against the schema`, () => {
      const failures = operations.flatMap((document) =>
        validationErrors(sdl, document).map(
          (message) => `${message} in: ${document.split("\n")[0]}`,
        ),
      );
      expect(failures).toEqual([]);
    });
  }
});
