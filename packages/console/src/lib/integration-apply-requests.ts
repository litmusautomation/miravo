import type {
  IntegrationApplyRequest,
  IntegrationCleanupRequest,
  ProtocolName,
} from "@miravo/shared";
import type { ApplyConfirmResult } from "@/components/apply-confirm-options";

type IntegrationSubject =
  | { readonly kind: "template"; readonly templateId: string }
  | {
      readonly kind: "asset";
      readonly assetId: string;
      readonly protocol: ProtocolName;
    };

interface BuildApplyRequestInput {
  readonly targetId: string;
  readonly subject: IntegrationSubject;
  readonly result: ApplyConfirmResult;
}

interface BuildCleanupRequestInput {
  readonly targetId: string;
  readonly subject: IntegrationSubject;
  readonly result: ApplyConfirmResult;
}

function buildApplyRequest({
  targetId,
  subject,
  result,
}: BuildApplyRequestInput): IntegrationApplyRequest {
  return {
    targetId,
    ...(subject.kind === "template"
      ? { templateId: subject.templateId }
      : { assetId: subject.assetId, protocol: subject.protocol }),
    scope: result.scope,
    ifUnmanaged: result.ifUnmanaged,
    exposedPorts: result.exposedPorts,
  };
}

function buildCleanupRequest({
  targetId,
  subject,
  result,
}: BuildCleanupRequestInput): IntegrationCleanupRequest {
  return {
    targetId,
    ...(subject.kind === "template"
      ? { templateId: subject.templateId }
      : { assetId: subject.assetId }),
    scope: result.scope,
    instances: result.instances,
  };
}

export type { IntegrationSubject };
export { buildApplyRequest, buildCleanupRequest };
