/**
 * Static `items` for Base UI `<Select items={...}>` so the trigger shows the same
 * label as `<SelectItem>` when value !== visible text.
 */

export const EVENT_TYPE_FILTER_ITEMS: ReadonlyArray<{
  readonly value: string;
  readonly label: string;
}> = [
  { value: "all", label: "All events" },
  { value: "fault:triggered", label: "Fault Triggered" },
  { value: "fault:cleared", label: "Fault Cleared" },
  { value: "lifecycle:changed", label: "Lifecycle Changed" },
  { value: "asset:maintenance", label: "Maintenance" },
  { value: "asset:created", label: "Asset Created" },
  { value: "asset:removed", label: "Asset Removed" },
  { value: "engine:state-changed", label: "Engine State" },
];

export const FLEET_STATUS_FILTER_ITEMS: ReadonlyArray<{
  readonly value: string;
  readonly label: string;
}> = [
  { value: "all", label: "All status" },
  { value: "healthy", label: "Healthy" },
  { value: "faulted", label: "Faulted" },
  { value: "quarantined", label: "Quarantined" },
];
