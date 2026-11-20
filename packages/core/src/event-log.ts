import type {
  EventLogQuery,
  EventLogResult,
  LoggedEvent,
  LoggedEventPayload,
} from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { EventBus, MiravoEvents } from "./event-bus.ts";
import { subscribeToDomainEvents } from "./event-bus.ts";

interface EventLogOptions {
  readonly capacity?: number;
}

const DEFAULT_CAPACITY = 10_000;

/**
 * Bounded ring buffer of factory events (faults, lifecycle, assets, state changes).
 * Subscribes to the engine event bus and stores events with monotonic IDs.
 * Provides cursor-based pagination for the REST API.
 */
class EventLog {
  readonly #capacity: number;
  readonly #buffer: Array<LoggedEvent | undefined>;
  readonly #bus: EventBus;
  readonly #tickHandler: (evt: MiravoEvents["tick:complete"]) => void;
  readonly #unsubscribe: () => void;
  #head = 0;
  #size = 0;
  #nextId = 1;
  #currentTick = 0;
  #currentSimulationTime = 0;

  constructor(bus: EventBus, options?: EventLogOptions) {
    this.#bus = bus;
    this.#capacity = options?.capacity ?? DEFAULT_CAPACITY;
    this.#buffer = new Array<LoggedEvent | undefined>(this.#capacity);

    this.#tickHandler = (evt) => {
      this.#currentTick = evt.tick;
      this.#currentSimulationTime = evt.simulationTime;
    };
    bus.on("tick:complete", this.#tickHandler);

    this.#unsubscribe = subscribeToDomainEvents(bus, {
      "fault:triggered": (evt) => {
        this.#push({
          type: "fault:triggered",
          assetId: evt.assetId,
          fault: evt.fault,
          effects: evt.effects,
        });
      },
      "fault:cleared": (evt) => {
        this.#push({
          type: "fault:cleared",
          assetId: evt.assetId,
          fault: evt.fault,
        });
      },
      "lifecycle:changed": (evt) => {
        this.#push({
          type: "lifecycle:changed",
          assetId: evt.assetId,
          from: evt.from,
          to: evt.to,
          operatingHours: evt.operatingHours,
        });
      },
      "asset:maintenance": (evt) => {
        this.#push({
          type: "asset:maintenance",
          assetId: evt.assetId,
          from: evt.from,
          to: evt.to,
          operatingHours: evt.operatingHours,
          reason: evt.reason,
        });
      },
      "asset:created": (evt) => {
        this.#push({
          type: "asset:created",
          assetId: evt.id,
          assetType: evt.assetType,
          browsePath: evt.browsePath,
        });
      },
      "asset:removed": (evt) => {
        this.#push({
          type: "asset:removed",
          assetId: evt.id,
        });
      },
      "template:loaded": (evt) => {
        this.#push({
          type: "template:loaded",
          templateId: evt.templateId,
          assetCount: evt.assetIds.length,
        });
      },
      "template:unloaded": (evt) => {
        this.#push({
          type: "template:unloaded",
          templateId: evt.templateId,
          assetCount: evt.assetCount,
        });
      },
      "engine:state-changed": (evt) => {
        this.#push({
          type: "engine:state-changed",
          from: evt.from,
          to: evt.to,
        });
      },
      "engine:error": (evt) => {
        this.#push({
          type: "engine:error",
          context: evt.context,
          message: evt.error.message,
          ...(evt.error instanceof MiravoError && evt.error.fix ? { fix: evt.error.fix } : {}),
        });
      },
    });
  }

  #push(payload: LoggedEventPayload): void {
    // Safe cast: payload is a LoggedEventPayload (LoggedEvent minus id/tick/simulationTime/timestamp),
    // and we add exactly those fields. TS can't narrow spread-of-union to a valid union member.
    const event: LoggedEvent = {
      ...payload,
      id: this.#nextId++,
      tick: this.#currentTick,
      simulationTime: this.#currentSimulationTime,
      timestamp: Date.now(),
    } as LoggedEvent;

    const writeIndex = (this.#head + this.#size) % this.#capacity;
    this.#buffer[writeIndex] = event;
    if (this.#size < this.#capacity) {
      this.#size++;
    } else {
      this.#head = (this.#head + 1) % this.#capacity;
    }
  }

  /** Push an event from external code (e.g., integration operations). */
  pushExternal(payload: LoggedEventPayload): void {
    this.#push(payload);
  }

  /** Query events with optional filters and cursor-based pagination. Short-circuits once page is full and hasMore is confirmed. */
  getEvents(query?: EventLogQuery): EventLogResult {
    const limit = Math.min(Math.max(query?.limit ?? 100, 1), 1000);
    const cursor = query?.cursor;
    const filterType = query?.type;
    const filterAssetId = query?.assetId;

    const page: LoggedEvent[] = [];
    let hasMore = false;

    for (let i = this.#size - 1; i >= 0; i--) {
      const idx = (this.#head + i) % this.#capacity;
      const e = this.#buffer[idx];
      if (!e) continue;

      if (cursor !== undefined && e.id >= cursor) continue;
      if (filterType && e.type !== filterType) continue;
      if (filterAssetId && (!("assetId" in e) || e.assetId !== filterAssetId)) continue;

      if (page.length < limit) {
        page.push(e);
      } else {
        hasMore = true;
        break;
      }
    }

    const lastEvent = page[page.length - 1];
    const nextCursor = hasMore && lastEvent ? lastEvent.id : null;

    return { events: page, nextCursor, hasMore };
  }

  /** Total number of events currently stored. */
  get size(): number {
    return this.#size;
  }

  /** Unsubscribe from bus events. */
  close(): void {
    this.#bus.off("tick:complete", this.#tickHandler);
    this.#unsubscribe();
  }
}

export type {
  EventLogQuery,
  EventLogResult,
  LoggedEvent,
  LoggedEventPayload,
} from "@miravo/shared";
export { EventLog };
