import {
  deriveAssetPrefix,
  deriveFallbackAssetPrefix,
  parseGeneratedAssetName,
  resolveAutoAssetPrefix,
} from "@miravo/shared";

interface Counter {
  readonly value: number;
  readonly templateId: string | undefined;
}

/**
 * Owns the generated asset id state: per-prefix counters and the auto-prefix reservations of
 * standalone spawns. Counters reset when their template unloads and all of them on factory reset.
 */
export class AssetIdCounters {
  readonly #counters = new Map<string, Counter>();
  readonly #autoPrefixOwners = new Map<string, string>();
  readonly #autoPrefixByModel = new Map<string, string>();

  /** Next counter value for a prefix. */
  next(prefix: string): number {
    return (this.#counters.get(prefix)?.value ?? 0) + 1;
  }

  /** Record the id a spawn just consumed. */
  consume(id: string, templateId: string | undefined): void {
    const parsed = parseGeneratedAssetName(id);
    if (parsed) this.#counters.set(parsed.prefix, { value: parsed.counter, templateId });
  }

  /** Record a restored id: counters never move backwards, and auto-prefix reservations follow. */
  restore(id: string, model: string, templateId: string | undefined): void {
    const parsed = parseGeneratedAssetName(id);
    if (!parsed) return;
    const current = this.#counters.get(parsed.prefix)?.value ?? 0;
    this.#counters.set(parsed.prefix, { value: Math.max(current, parsed.counter), templateId });
    const isAutoPrefix =
      parsed.prefix === deriveAssetPrefix(model) ||
      parsed.prefix === deriveFallbackAssetPrefix(model);
    if (!isAutoPrefix) return;
    const owner = this.#autoPrefixOwners.get(parsed.prefix);
    if (owner === undefined || owner === model) {
      this.#autoPrefixOwners.set(parsed.prefix, model);
      this.#autoPrefixByModel.set(model, parsed.prefix);
    }
  }

  /** Stable auto prefix for a standalone spawn of `modelName`. */
  autoPrefix(modelName: string): string {
    const reserved = this.#autoPrefixByModel.get(modelName);
    if (reserved !== undefined) return reserved;
    const prefix = resolveAutoAssetPrefix(modelName, this.#autoPrefixOwners);
    this.#autoPrefixByModel.set(modelName, prefix);
    return prefix;
  }

  /** Auto prefix a standalone spawn of `modelName` would get, without reserving it. */
  previewAutoPrefix(modelName: string): string {
    return (
      this.#autoPrefixByModel.get(modelName) ??
      resolveAutoAssetPrefix(modelName, new Map(this.#autoPrefixOwners))
    );
  }

  /**
   * Reset one template's counters, or everything when no template is given. A template's prefix
   * keeps the highest suffix still held by a live asset (standalone spawns can share it).
   */
  reset(templateId?: string, liveIds: Iterable<string> = []): void {
    if (templateId === undefined) {
      this.#counters.clear();
      this.#autoPrefixOwners.clear();
      this.#autoPrefixByModel.clear();
      return;
    }
    const live = new Map<string, number>();
    for (const id of liveIds) {
      const parsed = parseGeneratedAssetName(id);
      if (parsed) live.set(parsed.prefix, Math.max(live.get(parsed.prefix) ?? 0, parsed.counter));
    }
    for (const [prefix, counter] of this.#counters) {
      if (counter.templateId !== templateId) continue;
      const remaining = live.get(prefix);
      if (remaining === undefined) this.#counters.delete(prefix);
      else this.#counters.set(prefix, { value: remaining, templateId: undefined });
    }
  }

  /**
   * Run `load` with each prefix counter set to its floor so a template reload regenerates its saved
   * ids, then keep the higher of the old and new counter values.
   */
  withFloors<T>(floors: ReadonlyMap<string, number>, load: () => T): T {
    const before = new Map<string, Counter | undefined>();
    const seeded = new Map<string, Counter>();
    for (const [prefix, value] of floors) {
      before.set(prefix, this.#counters.get(prefix));
      const counter = { value, templateId: undefined };
      seeded.set(prefix, counter);
      this.#counters.set(prefix, counter);
    }
    try {
      return load();
    } finally {
      for (const [prefix, previous] of before) {
        const now = this.#counters.get(prefix);
        const untouched = now === undefined || now === seeded.get(prefix);
        if (untouched || (previous !== undefined && previous.value > now.value)) {
          if (previous === undefined) this.#counters.delete(prefix);
          else this.#counters.set(prefix, previous);
        }
      }
    }
  }

  /** Snapshot the state; call the returned function to roll back to it. */
  checkpoint(): () => void {
    const counters = new Map(this.#counters);
    const owners = new Map(this.#autoPrefixOwners);
    const prefixes = new Map(this.#autoPrefixByModel);
    return () => {
      this.#counters.clear();
      for (const [key, value] of counters) this.#counters.set(key, value);
      this.#autoPrefixOwners.clear();
      for (const [key, value] of owners) this.#autoPrefixOwners.set(key, value);
      this.#autoPrefixByModel.clear();
      for (const [key, value] of prefixes) this.#autoPrefixByModel.set(key, value);
    };
  }
}
