import { z } from "zod";
import { MAX_PORT, MIN_PORT } from "../constants.ts";

const PortNumberSchema = z.number().int().min(MIN_PORT).max(MAX_PORT);

/** Compact health snapshot derived by each adapter after its drain cycle. */
const AdapterHealthSnapshotSchema = z.object({
  state: z.enum(["healthy", "busy", "saturated"]),
  pendingWorkCount: z.number().int().nonnegative(),
  completedLastTick: z.number().int().nonnegative(),
});

/** Runtime metrics reported by protocol adapters (MQTT, HTTP, etc.). */
const AdapterClientsSchema = z.object({
  /** Clients connected now: OPC UA sessions, Modbus TCP connections, MQTT broker clients. */
  active: z.number().int().nonnegative(),
  /** OPC UA subscriptions or MQTT subscriptions held by connected clients. */
  subscriptions: z.number().int().nonnegative().optional(),
  /** Modbus read requests answered since start (excludes exceptions). */
  reads: z.number().int().nonnegative().optional(),
  /** Modbus write requests accepted since start. */
  writes: z.number().int().nonnegative().optional(),
});

const AdapterMetricsSchema = z.object({
  /** Server or broker is up. Says nothing about whether any client is reading; see `clients`. */
  connected: z.boolean(),
  brokerConnected: z.boolean().optional(),
  publishing: z.boolean().optional(),
  waitingPrimaryHost: z.boolean().optional(),
  messagesPublished: z.number().int().nonnegative(),
  messagesAttempted: z.number().int().nonnegative(),
  messagesFiltered: z.number().int().nonnegative(),
  errorsCount: z.number().int().nonnegative(),
  /** Client writes the adapter refused (out of range, read-only, unknown target). Not engine errors. */
  rejectedWrites: z.number().int().nonnegative().optional(),
  lastPublishMs: z.number().nonnegative(),
  health: AdapterHealthSnapshotSchema.optional(),
  /** Who is reading: client counts for embedded servers/brokers. Absent for external MQTT. */
  clients: AdapterClientsSchema.optional(),
});

/** Generic protocol adapter config. Uses passthrough() to allow adapter-specific fields. */
const ProtocolConfigSchema = z
  .object({
    name: z.string().min(1),
    enabled: z.boolean().default(true),
  })
  .passthrough();

/** Available adapter entry exposed via /api/state for UI rendering. */
const AvailableAdapterSchema = z.object({
  /** Opaque configuration generation for conditional edits, including hidden settings. */
  configRevision: z.string().min(1).optional(),
  name: z.string().min(1),
  enabled: z.boolean(),
  /** True while an enable/disable operation is in flight. */
  pending: z.boolean().optional(),
  endpoint: z.string().optional(),
  boundPort: PortNumberSchema.optional(),
  config: z.record(z.string(), z.unknown()),
});

/** Snapshot of engine metrics published to `$miravo/{name}/metrics`. */
const EngineMetricsSnapshotSchema = z.object({
  factoryName: z.string().min(1).optional(),
  core: z.object({
    state: z.enum(["idle", "running", "paused", "stopped"]),
    tickCount: z.number().int().nonnegative(),
    simulationTimeSeconds: z.number().nonnegative(),
    pauseAtSimulationSeconds: z.number().positive().optional(),
    assetCount: z.number().int().nonnegative(),
    memberValueCount: z.number().int().nonnegative(),
    quarantinedAssetCount: z.number().int().nonnegative(),
    engineErrorsCount: z.number().int().nonnegative(),
    lastEngineError: z.object({ context: z.string(), message: z.string() }).optional(),
    tickOverrunsCount: z.number().int().nonnegative(),
    circuitBreakerTripsCount: z.number().int().nonnegative(),
    uptimeMs: z.number().nonnegative(),
    actualTicksPerSecond: z.number().nonnegative(),
  }),
  fleet: z.object({
    modelBreakdown: z.array(
      z.object({
        model: z.string().min(1),
        count: z.number().int().nonnegative(),
      }),
    ),
    lifecycleBreakdown: z.record(z.string(), z.number().int().nonnegative()),
    activeFaultCount: z.number().int().nonnegative(),
    faultBreakdown: z.array(
      z.object({
        fault: z.string().min(1),
        count: z.number().int().nonnegative(),
      }),
    ),
  }),
  adapters: z.array(
    z.object({
      name: z.string().min(1),
      metrics: AdapterMetricsSchema,
    }),
  ),
});

/** Snapshot of structural engine state published to `$miravo/{name}/state`. */
const EngineStateSnapshotSchema = z.object({
  lines: z
    .array(
      z.object({
        line: z.string(),
        stations: z.array(
          z.object({
            id: z.string(),
            state: z.string(),
            good: z.number().int().nonnegative(),
            scrap: z.number().int().nonnegative(),
          }),
        ),
        buffers: z.array(
          z.object({
            after: z.string(),
            level: z.number().int().nonnegative(),
            capacity: z.number().int().positive(),
          }),
        ),
      }),
    )
    .optional(),
  factoryName: z.string().min(1).optional(),
  models: z.array(
    z.object({
      name: z.string().min(1),
      memberCount: z.number().int().nonnegative(),
      faultCount: z.number().int().nonnegative(),
      faultNames: z.array(z.string().min(1)),
      hasLifecycle: z.boolean(),
    }),
  ),
  assets: z.array(
    z.object({
      id: z.string().min(1),
      model: z.string().min(1),
      browsePath: z.array(z.string().min(1)),
      lifecycleStage: z.string().min(1),
      operatingHours: z.number().nonnegative(),
      activeFaults: z.array(z.string().min(1)),
      isQuarantined: z.boolean(),
      production: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
    }),
  ),
  config: z.object({
    seed: z.number().int().nonnegative(),
    tickIntervalMs: z.number().int().positive(),
    timeMultiplier: z.number().positive(),
    adapters: z.array(z.string().min(1)),
    template: z
      .object({
        name: z.string().min(1),
        path: z.string().min(1),
      })
      .optional(),
  }),
  availableAdapters: z.array(AvailableAdapterSchema).optional(),
});

export {
  AdapterHealthSnapshotSchema,
  AdapterMetricsSchema,
  AvailableAdapterSchema,
  EngineMetricsSnapshotSchema,
  EngineStateSnapshotSchema,
  PortNumberSchema,
  ProtocolConfigSchema,
};
