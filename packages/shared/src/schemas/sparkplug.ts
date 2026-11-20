import { z } from "zod";

/** Sparkplug topic identifiers cannot contain MQTT separators or wildcards. */
const SparkplugIdentifierSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !/[\uD800-\uDFFF]/u.test(value) &&
      !["/", "+", "#", String.fromCharCode(0)].some((invalid) => value.includes(invalid)) &&
      new TextEncoder().encode(value).length <= 65535,
    "Use a non-empty UTF-8 identifier without /, +, #, or NUL, shorter than 65536 bytes.",
  );

/** Dedicated real MQTT session; embedded broker uses a separate port from JSON MQTT. */
const SparkplugProtocolFieldsSchema = z
  .object({
    groupId: SparkplugIdentifierSchema.default("Miravo"),
    edgeNodeId: SparkplugIdentifierSchema.default("factory"),
    primaryHostId: SparkplugIdentifierSchema.optional(),
    embedded: z.boolean().default(true),
    host: z.string().min(1).default("127.0.0.1"),
    port: z.number().int().min(0).max(65535).default(1884),
    external: z
      .string()
      .url()
      .refine(
        (url) =>
          URL.canParse(url) && ["mqtt:", "mqtts:", "ws:", "wss:"].includes(new URL(url).protocol),
        "Use an mqtt://, mqtts://, ws:// or wss:// broker URL.",
      )
      .optional(),
    username: z.string().optional(),
    password: z.string().optional(),
  })
  .strict();

function validateSparkplug(
  config:
    | z.infer<typeof SparkplugProtocolFieldsSchema>
    | (Omit<z.infer<typeof SparkplugProtocolFieldsSchema>, "edgeNodeId"> & {
        edgeNodeId?: string | undefined;
      }),
  ctx: z.RefinementCtx,
): void {
  if (
    new TextEncoder().encode(`spBv1.0/${config.groupId}/NBIRTH/${config.edgeNodeId}`).length > 65535
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Sparkplug topic exceeds MQTT's 65535-byte limit. Shorten groupId or edgeNodeId.",
    });
  if (
    config.primaryHostId !== undefined &&
    new TextEncoder().encode(`spBv1.0/STATE/${config.primaryHostId}`).length > 65535
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["primaryHostId"],
      message: "Sparkplug STATE topic exceeds MQTT's 65535-byte limit. Shorten primaryHostId.",
    });
  if (
    config.embedded &&
    (config.external !== undefined ||
      config.username !== undefined ||
      config.password !== undefined)
  )
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "Embedded Sparkplug mode cannot use external URL or credentials. Set embedded: false for an external broker.",
    });
  if (!config.embedded && !config.external)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["external"],
      message: "External Sparkplug mode needs a broker URL. Set external: mqtt://broker:1883.",
    });
  if (config.password !== undefined && !config.username)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["username"],
      message: "Sparkplug password needs a username. Set username alongside password.",
    });
}

export const SparkplugProtocolConfigSchema =
  SparkplugProtocolFieldsSchema.superRefine(validateSparkplug);
/** Templates leave node identity unresolved so the CLI can use the actual factory name. */
export const SparkplugTemplateProtocolConfigSchema = SparkplugProtocolFieldsSchema.extend({
  edgeNodeId: SparkplugIdentifierSchema.optional(),
}).superRefine(validateSparkplug);
