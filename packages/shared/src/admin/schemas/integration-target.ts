import { z } from "zod";
import { PortNumberSchema } from "../../schemas/protocol.ts";
import { ProtocolNameSchema } from "../../schemas/template.ts";
import type {
  IntegrationConnectionTestRequest,
  IntegrationConnectionTestResult,
  IntegrationTarget,
  IntegrationTargetCreateRequest,
  IntegrationTargetDeployments,
  IntegrationTargetListResponse,
  IntegrationTargetUpdateRequest,
} from "../../types.ts";

const DEFAULT_INTEGRATION_ID = "litmus-edge";

const IntegrationExposedPortsSchema = z.partialRecord(ProtocolNameSchema, PortNumberSchema);

type IntegrationTargetCreateRequestInput = Omit<IntegrationTargetCreateRequest, "integrationId"> & {
  readonly integrationId?: string | undefined;
};

const IntegrationTargetSchema: z.ZodType<IntegrationTarget> = z
  .object({
    id: z.string().min(1),
    integrationId: z.string().min(1),
    label: z.string().min(1),
    hostname: z.string().min(1),
    apiTokenSet: z.boolean(),
    sourceHostname: z.string().min(1),
    exposedPorts: IntegrationExposedPortsSchema.optional(),
    lastUsedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

const IntegrationTargetListResponseSchema: z.ZodType<IntegrationTargetListResponse> = z
  .object({
    targets: z.array(IntegrationTargetSchema),
  })
  .strict();

const IntegrationTargetCreateRequestSchema: z.ZodType<
  IntegrationTargetCreateRequest,
  IntegrationTargetCreateRequestInput
> = z.object({
  integrationId: z.string().min(1).default(DEFAULT_INTEGRATION_ID),
  label: z.string().min(1),
  hostname: z.string().min(1),
  apiToken: z.string().min(1),
  sourceHostname: z.string().min(1),
});

const IntegrationTargetUpdateRequestSchema: z.ZodType<IntegrationTargetUpdateRequest> = z.object({
  integrationId: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  hostname: z.string().min(1).optional(),
  apiToken: z.string().min(1).optional(),
  sourceHostname: z.string().min(1).optional(),
});

const IntegrationConnectionTestRequestSchema: z.ZodType<IntegrationConnectionTestRequest> = z
  .object({
    targetId: z.string().min(1).optional(),
    hostname: z.string().min(1),
    apiToken: z.string().min(1).optional(),
    sourceHostname: z.string().min(1),
  })
  .superRefine((data, ctx) => {
    if (!data.targetId && !data.apiToken) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "apiToken is required when targetId is omitted.",
        path: ["apiToken"],
      });
    }
  });

const IntegrationConnectionTestResponseSchema: z.ZodType<IntegrationConnectionTestResult> =
  z.discriminatedUnion("connected", [
    z.object({
      connected: z.literal(true),
      hostname: z.string().min(1),
      sourceHostname: z.string().min(1),
      litmusEdgeVersion: z.string().min(1).optional(),
      warning: z.string().min(1).optional(),
    }),
    z.object({
      connected: z.literal(false),
      error: z.string().min(1),
    }),
  ]);

const IntegrationTargetDeploymentsSchema: z.ZodType<IntegrationTargetDeployments> = z.object({
  targetId: z.string().min(1),
  templateIds: z.array(z.string().min(1)),
  assetIds: z.array(z.string().min(1)),
});

export {
  IntegrationConnectionTestRequestSchema,
  IntegrationConnectionTestResponseSchema,
  IntegrationExposedPortsSchema,
  IntegrationTargetCreateRequestSchema,
  IntegrationTargetDeploymentsSchema,
  IntegrationTargetListResponseSchema,
  IntegrationTargetSchema,
  IntegrationTargetUpdateRequestSchema,
};
