import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { displayPath } from "./display-path.ts";

test("keeps paths inside cwd relative", () => {
  expect(displayPath(resolve(process.cwd(), "a/b.yaml"))).toBe("a/b.yaml");
});

test("returns the absolute path instead of a ../ chain when outside cwd", () => {
  const outside = resolve(process.cwd(), "../../elsewhere/x.yaml");
  expect(displayPath(outside)).toBe(outside);
});
