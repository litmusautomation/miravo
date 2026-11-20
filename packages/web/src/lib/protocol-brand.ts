const PROTOCOL_BRAND = {
  mqtt: { accent: "#660066" },
  opcua: { accent: "#005EA8" },
  modbus: { accent: "#F59E0B" },
} as const;

type ProtocolBrandId = keyof typeof PROTOCOL_BRAND;

export function getProtocolAccent(id: string): string {
  if (id in PROTOCOL_BRAND) {
    return PROTOCOL_BRAND[id as ProtocolBrandId].accent;
  }
  return "#64748b";
}
