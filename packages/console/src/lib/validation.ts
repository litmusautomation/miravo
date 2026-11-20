import {
  MAX_ASSET_ID_INPUT_LENGTH,
  ProtocolScopeSchema,
  validateAssetNameInput,
} from "@miravo/shared";
import { toast } from "sonner";
import { z } from "zod";

function spawnOptionalNamingField() {
  return z
    .string()
    .trim()
    .optional()
    .refine(
      (value) => value === undefined || value === "" || value.length <= MAX_ASSET_ID_INPUT_LENGTH,
      {
        message: `Use at most ${MAX_ASSET_ID_INPUT_LENGTH} characters.`,
      },
    )
    .refine(
      (value) => value === undefined || value === "" || validateAssetNameInput(value) === null,
      {
        message: "Use letters, numbers, underscores, and hyphens only.",
      },
    );
}

const SetSpeedSchema = z.object({
  multiplier: z
    .number({ message: "Speed multiplier must be a number." })
    .positive("Speed multiplier must be positive.")
    .max(1000, "Speed multiplier cannot exceed 1000."),
});

const SpawnSchema = z.object({
  model: z.string().min(1, "Model is required."),
  count: z
    .number({ message: "Count must be a number." })
    .int("Count must be a whole number.")
    .positive("Count must be at least 1.")
    .max(100, "Count cannot exceed 100."),
  assetName: spawnOptionalNamingField(),
  assetPrefix: spawnOptionalNamingField(),
  protocolScope: ProtocolScopeSchema.optional(),
  dryRun: z.boolean().optional(),
});

const FaultSchema = z.object({
  assetId: z.string().min(1, "Asset is required."),
  fault: z.string().min(1, "Fault name is required."),
});

function validateMethodArg(
  name: string,
  rawValue: string,
  dataType: string,
): { value: unknown } | null {
  if (!rawValue.trim()) {
    toast.error(`Argument "${name}" is required.`);
    return null;
  }

  switch (dataType) {
    case "Double":
    case "Float": {
      const n = Number(rawValue);
      if (!Number.isFinite(n)) {
        toast.error(`"${name}" must be a valid number.`);
        return null;
      }
      return { value: n };
    }
    case "Int32":
    case "UInt16":
    case "UInt32": {
      const n = Number(rawValue);
      if (!Number.isFinite(n) || !Number.isSafeInteger(n)) {
        toast.error(`"${name}" must be a valid integer.`);
        return null;
      }
      if ((dataType === "UInt16" || dataType === "UInt32") && n < 0) {
        toast.error(`"${name}" must be non-negative.`);
        return null;
      }
      return { value: n };
    }
    case "Boolean": {
      if (rawValue !== "true" && rawValue !== "false") {
        toast.error(`"${name}" must be "true" or "false".`);
        return null;
      }
      return { value: rawValue === "true" };
    }
    case "String":
      return { value: rawValue };
    default:
      return { value: rawValue };
  }
}

function validate<T>(schema: z.ZodType<T>, data: unknown): T | null {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  toast.error(result.error.issues[0]?.message ?? "Validation error.");
  return null;
}

export { FaultSchema, SetSpeedSchema, SpawnSchema, validate, validateMethodArg };
