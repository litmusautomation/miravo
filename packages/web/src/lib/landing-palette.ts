export type AssetModelKey =
  | "ac-induction-motor"
  | "centrifugal-pump"
  | "air-compressor"
  | "cnc-spindle"
  | "hydraulic-press"
  | "belt-conveyor"
  | "industrial-chiller"
  | "storage-tank"
  | "diesel-generator"
  | "hot-water-boiler"
  | "hvac-rtu"
  | "heat-substation"
  | "cleanroom-zone"
  | "cooling-tower"
  | "cold-room"
  | "dry-room"
  | "industrial-robot"
  | "variable-frequency-drive"
  | "flow-control-valve"
  | "model-your-own";

// Order is coupled to the templates array in home.ts (consumed via index). Reorder both, or neither.
export const ENV_DOMAIN_ACCENTS = [
  "#d89744",
  "#3aa6b2",
  "#c5683f",
  "#b34a44",
  "#6ea58c",
  "#a88554",
  "#d4a83a",
  "#b66a3c",
  "#e8e0d2",
] as const;

export const ASSET_MODEL_DOMAIN_ACCENTS: Record<AssetModelKey, string> = {
  "ac-induction-motor": "oklch(0.72 0.13 70)",
  "centrifugal-pump": "oklch(0.7 0.1 198)",
  "air-compressor": "oklch(0.72 0.13 70)",
  "cnc-spindle": "oklch(0.64 0.13 45)",
  "hydraulic-press": "oklch(0.56 0.13 28)",
  "belt-conveyor": "oklch(0.65 0.09 72)",
  "industrial-chiller": "oklch(0.67 0.08 155)",
  "storage-tank": "oklch(0.7 0.1 198)",
  "diesel-generator": "oklch(0.64 0.13 45)",
  "hot-water-boiler": "oklch(0.56 0.13 28)",
  "hvac-rtu": "oklch(0.67 0.08 155)",
  "heat-substation": "oklch(0.56 0.13 28)",
  "cleanroom-zone": "oklch(0.7 0.1 198)",
  "cooling-tower": "oklch(0.67 0.08 155)",
  "cold-room": "oklch(0.7 0.1 198)",
  "dry-room": "oklch(0.7 0.1 198)",
  "industrial-robot": "oklch(0.64 0.13 45)",
  "variable-frequency-drive": "oklch(0.72 0.1 85)",
  "flow-control-valve": "oklch(0.7 0.1 198)",
  "model-your-own": "oklch(0.88 0.025 78)",
};
