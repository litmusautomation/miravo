import type { ManifestTag, MemberScalar } from "@miravo/shared";

export const PROBE_PROTOCOLS = ["mqtt", "modbus", "opcua", "s7", "sparkplug"] as const;
export type ProbeProtocol = (typeof PROBE_PROTOCOLS)[number];
export type ProbeExitCode = 0 | 1 | 2 | 3 | 4;
export type ProbeCode =
  | "VERIFIED"
  | "USAGE"
  | "UNSUPPORTED_PROBE_TARGET"
  | "ADAPTER_UNAVAILABLE"
  | "MEMBER_NOT_FOUND"
  | "MEMBER_NOT_PUBLISHED"
  | "INVALID_COVERAGE"
  | "CONNECTION_FAILED"
  | "DEADLINE_EXCEEDED"
  | "INSUFFICIENT_OBSERVATIONS"
  | "BIRTH_NOT_OBSERVED"
  | "INVALID_PROTOCOL_RESPONSE"
  | "INTERNAL_ERROR";

export interface ProbeOutcome {
  readonly code: ProbeCode;
  readonly exitCode: ProbeExitCode;
  readonly message: string;
  readonly fix?: string;
}

export interface ProbeObservation {
  readonly value: MemberScalar;
  readonly receivedAt: string;
  readonly sourceKind: "read" | "birth" | "data" | "retained";
  readonly protocolTimestamp?: number | string;
  /** OPC UA server timestamp, retained separately from its source timestamp. */
  readonly serverTimestamp?: string;
  readonly quality?: string | number;
}

export interface MemberProbeResult {
  readonly asset: string;
  readonly member: string;
  readonly address: Readonly<Record<string, unknown>>;
  readonly observations: ProbeObservation[];
  outcome: ProbeOutcome;
}

export interface ProbeSelection {
  readonly tag: ManifestTag;
  readonly address: Readonly<Record<string, unknown>>;
}

interface ProbeContextBase {
  readonly endpoint: string;
  readonly host: string;
  readonly port: number;
  readonly selections: readonly ProbeSelection[];
  readonly samples: number;
  readonly intervalMs: number;
  readonly deadline: number;
  readonly signal: AbortSignal;
}

/** Concrete per-protocol config; clients never need engine snapshot member values. */
export type ProbeContext = ProbeContextBase & ProbeConnection;
export type ProbeConnection =
  | {
      readonly protocol: "mqtt";
      readonly config: { readonly embedded: true; readonly payload: "envelope" | "plain" };
    }
  | { readonly protocol: "modbus"; readonly config: { readonly unitId: 1 } }
  | { readonly protocol: "opcua"; readonly config: { readonly security: "none" } }
  | { readonly protocol: "s7"; readonly config: { readonly rack: 0; readonly slot: 2 } }
  | {
      readonly protocol: "sparkplug";
      readonly config: {
        readonly embedded: true;
        readonly groupId: string;
        readonly edgeNodeId: string;
      };
    };

/** Concrete clients finish their own cleanup before returning. */
export type ProbeClient = (context: ProbeContext) => Promise<MemberProbeResult[]>;

export interface ProbeRequest {
  readonly protocol: string;
  readonly asset: string;
  readonly members: readonly string[];
  readonly samples?: number;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly adminUrl?: string;
}

export interface ProbeResult {
  readonly schemaVersion: 1;
  readonly protocol: string;
  readonly endpoint?: string;
  readonly results: readonly MemberProbeResult[];
  readonly outcome: ProbeOutcome;
}
