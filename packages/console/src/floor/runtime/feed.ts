export interface StationReading {
  readonly state: string;
  readonly good: number;
  readonly scrap: number;
}

export interface BufferReading {
  readonly after: string;
  readonly level: number;
  readonly capacity: number;
}

export interface FloorFeed {
  value(assetId: string, member: string): number | string | boolean | undefined;
  num(assetId: string, member: string, fallback?: number): number;
  param(assetId: string, name: string, fallback?: number): number;
  text(assetId: string, member: string): string | undefined;
  station(assetId: string): StationReading | undefined;
  buffers(): readonly BufferReading[];
  faults(assetId: string): readonly string[];
  /** Active faults whose production effect is only scrap or derate: the machine keeps running. */
  qualityFaults(assetId: string): readonly string[];
  engineState(): string;
  simSpeed(): number;
  simTime(): number;
}
