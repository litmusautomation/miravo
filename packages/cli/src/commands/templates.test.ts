import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadTemplate } from "@miravo/core";
import { stripAnsi } from "consola/utils";
import { configureLogger } from "../logger.ts";
import { runCliCommand } from "./cli-test-setup.ts";
import { formatTemplateInspect } from "./templates.ts";

configureLogger({ quiet: true });

const templatesDir = resolve(
  import.meta.dir,
  "..",
  "..",
  "..",
  "content",
  "templates",
  "smart-factory",
);

beforeEach(() => {
  process.exitCode = 0;
});

afterEach(() => {
  process.exitCode = 0;
});

describe("formatTemplateInspect", () => {
  test("includes topology summary and source details", async () => {
    const templatePath = resolve(templatesDir, "smart-factory.miravo.yaml");
    const template = await loadTemplate(templatePath);

    const raw = formatTemplateInspect(template, templatePath, "built-in");
    const output = stripAnsi(raw);

    expect(output).toContain("Smart Factory");
    expect(output).toContain("built-in");
    expect(output).toContain("Template ID:");
    expect(output).toContain("smart-factory");
    expect(output).toContain("Namespace:");
    expect(output).toContain("Asset assignments:");
    expect(output).toContain("Areas:");
    expect(output).toContain("production");
  });
});

describe("miravo templates", () => {
  test("templates inspect nonexistent template sets exit code 1", async () => {
    await runCliCommand(["templates", "inspect", "nonexistent-template"]);
    expect(process.exitCode).toBe(1);
  });

  test("templates inspect supports template ID", async () => {
    await runCliCommand(["templates", "inspect", "smart-factory"]);
    expect(process.exitCode).toBe(0);
  });
});
