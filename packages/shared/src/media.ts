/** What a physical connection carries. */
export const MEDIA = [
  "water",
  "coolant",
  "air",
  "steam",
  "heat",
  "power",
  "fuel",
  "hydraulic",
] as const;

export type Medium = (typeof MEDIA)[number];

/** Direction of a physical input port: `in` = bound asset -> this asset, `out` = the reverse. */
export const PORT_FLOWS = ["in", "out"] as const;

export type PortFlow = (typeof PORT_FLOWS)[number];
