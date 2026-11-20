import type { ProtocolName } from "../types.ts";

/** Host-mapped ports LE dials instead of Miravo's internal protocol ports. */
export type IntegrationExposedPorts = Partial<Record<ProtocolName, number>>;

/** Saved integration target returned by /integrations/le/targets*. */
export interface IntegrationTarget {
  readonly id: string;
  readonly integrationId: string;
  readonly label: string;
  readonly hostname: string;
  readonly apiTokenSet: boolean;
  readonly sourceHostname: string;
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
  readonly lastUsedAt?: number | undefined;
}

export interface IntegrationTargetListResponse {
  readonly targets: readonly IntegrationTarget[];
}

export interface IntegrationTargetCreateRequest {
  readonly integrationId: string;
  readonly label: string;
  readonly hostname: string;
  readonly apiToken: string;
  readonly sourceHostname: string;
}

export interface IntegrationTargetUpdateRequest {
  readonly integrationId?: string | undefined;
  readonly label?: string | undefined;
  readonly hostname?: string | undefined;
  readonly apiToken?: string | undefined;
  readonly sourceHostname?: string | undefined;
}

/** What this Miravo instance has on one LE target, read from the markers on its devices. */
export interface IntegrationTargetDeployments {
  readonly targetId: string;
  /** Templates with at least one device on the target. */
  readonly templateIds: readonly string[];
  /** Standalone assets (applied outside a template) with a device on the target. */
  readonly assetIds: readonly string[];
}

export interface IntegrationConnectionTestRequest {
  readonly targetId?: string | undefined;
  readonly hostname: string;
  readonly apiToken?: string | undefined;
  readonly sourceHostname: string;
}

export type IntegrationConnectionTestResult =
  | {
      readonly connected: true;
      readonly hostname: string;
      readonly sourceHostname: string;
      readonly litmusEdgeVersion?: string | undefined;
      readonly warning?: string | undefined;
    }
  | {
      readonly connected: false;
      readonly error: string;
    };

export type IntegrationApplyScope = "devices" | "models" | "assets";
export type IntegrationPlanAction = "create" | "update" | "replace" | "delete" | "noop" | "blocked";

export interface IntegrationPlanEntry {
  readonly action: IntegrationPlanAction;
  readonly resourceType: "device" | "model" | "asset" | "param-sync";
  readonly name: string;
  readonly resourceId?: string | undefined;
  readonly protocol?: ProtocolName | undefined;
  readonly endpoint?: string | undefined;
  readonly detail?: string | undefined;
  readonly blockReason?: string | undefined;
}

export interface IntegrationPlan {
  readonly sourceMode: "static" | "managed";
  readonly targetHost: string;
  readonly sourceHostname?: string | undefined;
  readonly scope: readonly IntegrationApplyScope[];
  readonly filters: {
    readonly area?: string | undefined;
    readonly line?: string | undefined;
    readonly asset?: string | undefined;
  };
  readonly entries: readonly IntegrationPlanEntry[];
}

export interface IntegrationPlanResult {
  readonly plan: IntegrationPlan;
}

/** Applies a running template or a running standalone asset; exactly one of `templateId`/`assetId`. */
export interface IntegrationApplyRequest {
  readonly targetId: string;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
  readonly protocol?: ProtocolName | undefined;
  readonly scope?: readonly IntegrationApplyScope[] | undefined;
  readonly ifUnmanaged?: "fail" | "skip" | undefined;
  /** Overrides, and is remembered on, the target's saved exposed ports. */
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
}

export interface IntegrationApplyResult {
  readonly plan: IntegrationPlan;
  readonly applied: number;
  readonly failed: number;
  readonly error?: string | undefined;
}

/** Removes what a template or a standalone asset applied; exactly one of `templateId`/`assetId`. */
export interface IntegrationCleanupRequest {
  readonly targetId: string;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
  readonly scope?: readonly IntegrationApplyScope[] | undefined;
  readonly instances?: IntegrationCleanupInstances | undefined;
}

/** Whose resources a cleanup removes: this Miravo instance's, or every Miravo instance's. */
export type IntegrationCleanupInstances = "this" | "all";

export interface IntegrationCleanupResult {
  readonly plan: IntegrationPlan;
  readonly deleted: number;
  readonly failed: number;
  readonly error?: string | undefined;
}

export interface IntegrationOperationActionCounts {
  readonly create: number;
  readonly update: number;
  readonly replace: number;
  readonly delete: number;
  readonly noop: number;
  readonly failed: number;
  readonly total: number;
}

export interface IntegrationOperationResourceCounts {
  readonly device: IntegrationOperationActionCounts;
  readonly model: IntegrationOperationActionCounts;
  readonly asset: IntegrationOperationActionCounts;
  readonly "param-sync": IntegrationOperationActionCounts;
}

export interface IntegrationOperationRecord {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly operationType: "apply" | "cleanup";
  readonly status: "success" | "partial" | "blocked" | "noop" | "failed";
  readonly factoryName: string;
  /** Set for a template operation; exactly one of `templateId`/`assetId` is present. */
  readonly templateId?: string | undefined;
  /** Set for a standalone-asset operation. */
  readonly assetId?: string | undefined;
  readonly targetId: string;
  readonly targetLabel: string;
  readonly hostname: string;
  readonly scope: readonly string[];
  /** Cleanup only: whose resources it removed. */
  readonly instances?: IntegrationCleanupInstances | undefined;
  readonly successCount: number;
  readonly failedCount: number;
  readonly blockedCount: number;
  readonly startedAt: number;
  readonly completedAt: number;
  readonly durationMs: number;
  readonly resourceCounts: IntegrationOperationResourceCounts;
  readonly error?: string | undefined;
}

export interface IntegrationOperationsPage {
  readonly operations: readonly IntegrationOperationRecord[];
  readonly total: number;
  readonly hasMore: boolean;
}

export interface IntegrationCancelOperationResponse {
  readonly cancelled: true;
}

export interface IntegrationStreamStartedEvent {
  readonly operationId: string;
  readonly type: "apply" | "cleanup";
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
  readonly targetLabel: string;
  readonly totalPlanned: number;
  readonly attempt?: number | undefined;
  readonly maxAttempts?: number | undefined;
}

export interface IntegrationStreamAcceptedEvent {
  readonly operationId: string;
  readonly type: "apply" | "cleanup";
  readonly targetId?: string | undefined;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
}

export interface IntegrationStreamPhaseEvent {
  readonly operationId: string;
  readonly phase: IntegrationPlanEntry["resourceType"];
  readonly total: number;
}

export interface IntegrationStreamResourceEvent {
  readonly operationId: string;
  readonly phase: IntegrationPlanEntry["resourceType"];
  readonly name: string;
  readonly action: IntegrationPlanAction;
  readonly status: "success" | "failed";
  readonly error?: string | undefined;
  readonly index: number;
  readonly of: number;
}

export interface IntegrationStreamTerminalEvent {
  readonly operationId: string;
  readonly applied?: number | undefined;
  readonly deleted?: number | undefined;
  readonly failed: number;
  readonly duration: number;
  readonly plan: IntegrationPlan;
}

export type IntegrationStreamCompleteEvent = IntegrationStreamTerminalEvent;
export type IntegrationStreamCancelledEvent = IntegrationStreamTerminalEvent;

export interface IntegrationStreamRetryingEvent {
  readonly operationId: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly error: string;
}

export interface IntegrationStreamErrorEvent {
  readonly message: string;
}

export interface IntegrationStreamLogEvent {
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly protocol?: ProtocolName | undefined;
  readonly port?: number | undefined;
  readonly templatePort?: number | undefined;
}

export type IntegrationStreamEvent =
  | {
      readonly event: "log";
      readonly data: IntegrationStreamLogEvent;
    }
  | {
      readonly event: "started";
      readonly data: IntegrationStreamStartedEvent;
    }
  | {
      readonly event: "accepted";
      readonly data: IntegrationStreamAcceptedEvent;
    }
  | {
      readonly event: "phase";
      readonly data: IntegrationStreamPhaseEvent;
    }
  | {
      readonly event: "resource";
      readonly data: IntegrationStreamResourceEvent;
    }
  | {
      readonly event: "complete";
      readonly data: IntegrationStreamCompleteEvent;
    }
  | {
      readonly event: "cancelled";
      readonly data: IntegrationStreamCancelledEvent;
    }
  | {
      readonly event: "retrying";
      readonly data: IntegrationStreamRetryingEvent;
    }
  | {
      readonly event: "error";
      readonly data: IntegrationStreamErrorEvent;
    };
