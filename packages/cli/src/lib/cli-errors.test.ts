import { afterEach, describe, expect, test } from "bun:test";
import {
  ConfigValidationError,
  MiravoError,
  ModelNotFoundError,
  type SchemaDiagnostic,
} from "@miravo/shared";
import { ApiError } from "@miravo/shared/admin";
import {
  handleCommandError,
  handleCommandResult,
  handleFatalCliError,
  TransportError,
  UsageError,
} from "./cli-errors.ts";

afterEach(() => {
  process.exitCode = 0;
});

async function captureStderr(fn: () => void): Promise<string> {
  const original = process.stderr.write.bind(process.stderr);
  let captured = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    fn();
  } finally {
    process.stderr.write = original;
  }
  return captured;
}

function withApiCause(error: MiravoError, cause: ApiError): MiravoError {
  return Object.assign(error, { cause });
}

const diagnostic: SchemaDiagnostic = {
  path: "areas.0.name",
  message: "Required",
  line: 3,
  hint: "Add a name",
};

interface ClassifyCase {
  readonly name: string;
  readonly error: MiravoError;
  readonly exitCode: number;
  readonly code: string;
}

const classifyCases: readonly ClassifyCase[] = [
  {
    name: "usage error",
    error: new UsageError("bad flag", "fix it"),
    exitCode: 1,
    code: "USAGE",
  },
  {
    name: "unclassified MiravoError defaults to usage",
    error: new MiravoError("nope", "retry"),
    exitCode: 1,
    code: "USAGE",
  },
  {
    name: "transport error",
    error: new TransportError("cannot reach Miravo", "start one"),
    exitCode: 2,
    code: "TRANSPORT_ERROR",
  },
  {
    name: "timeout keeps its own code",
    error: new TransportError("no answer", "raise --timeout", "TIMEOUT"),
    exitCode: 2,
    code: "TIMEOUT",
  },
  {
    name: "timeout reported by a plain MiravoError",
    error: new MiravoError("LE /x timed out after 30000ms", "check the network"),
    exitCode: 2,
    code: "TRANSPORT_ERROR",
  },
  {
    name: "admin 404 is a domain error and passes the API code through",
    error: withApiCause(
      new MiravoError("Asset not found.", "Check the asset ID."),
      new ApiError({ code: "NOT_FOUND", message: "Asset not found.", status: 404 }),
    ),
    exitCode: 3,
    code: "NOT_FOUND",
  },
  {
    name: "admin 500 is a transport error",
    error: withApiCause(
      new MiravoError("boom", "retry"),
      new ApiError({ code: "INTERNAL_ERROR", message: "boom", status: 500 }),
    ),
    exitCode: 2,
    code: "INTERNAL_ERROR",
  },
  {
    name: "template with schema errors is a validation error",
    error: new ConfigValidationError({
      message: "Invalid template",
      fix: "fix the schema",
      filePath: "/tmp/plant.miravo.yaml",
      diagnostics: [diagnostic],
    }),
    exitCode: 3,
    code: "VALIDATION_ERROR",
  },
  {
    name: "bad env or flag value without a file is a usage error",
    error: new ConfigValidationError({
      message: "Invalid MIRAVO_MQTT_PORT",
      fix: "Set a valid port",
    }),
    exitCode: 1,
    code: "USAGE",
  },
  {
    name: "unknown model is not found",
    error: new ModelNotFoundError("pumpp", ["/models"], ["pump"]),
    exitCode: 1,
    code: "NOT_FOUND",
  },
];

describe("handleCommandError", () => {
  for (const { name, error, exitCode, code } of classifyCases) {
    test(`${name} -> exit ${exitCode} ${code}`, async () => {
      const stderr = await captureStderr(() => handleCommandError(error, true));

      expect(process.exitCode).toBe(exitCode);
      const envelope = JSON.parse(stderr) as { error: Record<string, unknown> };
      expect(envelope.error["code"]).toBe(code);
      expect(envelope.error["exitCode"]).toBe(exitCode);
      expect(envelope.error["message"]).toBe(error.message);
    });
  }

  test("JSON envelope carries the hint and validation diagnostics on one line", async () => {
    const error = new ConfigValidationError({
      message: "Invalid template",
      fix: "fix the schema",
      filePath: "/tmp/plant.miravo.yaml",
      diagnostics: [diagnostic],
    });

    const stderr = await captureStderr(() => handleCommandError(error, true));

    expect(stderr.trimEnd().includes("\n")).toBe(false);
    expect(JSON.parse(stderr)).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid template",
        hint: "fix the schema",
        exitCode: 3,
        diagnostics: [{ file: "plant.miravo.yaml", ...diagnostic }],
      },
    });
  });

  test("human output is `error:` plus `fix:` with no level or component prefix", async () => {
    const stderr = await captureStderr(() =>
      handleCommandError(new MiravoError("Template is broken.", "Run `miravo validate`.")),
    );

    expect(stderr).toBe("error: template is broken\nfix: run 'miravo validate'\n");
  });

  test("an error that is not a MiravoError is re-thrown for the fatal handler", () => {
    expect(() => handleCommandError(new TypeError("bug"))).toThrow(TypeError);
  });
});

describe("handleCommandResult", () => {
  test("a rejected command is a domain error reported like any other error", async () => {
    const stderr = await captureStderr(() =>
      handleCommandResult({ success: false, message: "Unknown fault.", error: "Pick one." }, true),
    );

    expect(process.exitCode).toBe(3);
    expect(JSON.parse(stderr)).toEqual({
      error: { code: "REJECTED", message: "Unknown fault.", hint: "Pick one.", exitCode: 3 },
    });
  });
});

describe("handleFatalCliError", () => {
  test("a plain Error is an internal error with exit code 4 and a report hint", async () => {
    const stderr = await captureStderr(() => handleFatalCliError(new Error("boom")));

    expect(process.exitCode).toBe(4);
    expect(stderr).toContain("error: internal error: boom");
    expect(stderr).toContain("fix: re-run with --debug");
    expect(stderr).toContain("github.com/litmusautomation/miravo/issues");
  });
});
