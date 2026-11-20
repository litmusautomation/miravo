import type { ProtocolName } from "@miravo/shared";
import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const SPAWN_PROTOCOL_OPTIONS: readonly { readonly value: ProtocolName; readonly label: string }[] =
  [
    { value: "mqtt", label: "MQTT" },
    { value: "opcua", label: "OPC UA" },
    { value: "modbus", label: "Modbus" },
    { value: "s7", label: "Siemens S7" },
  ];

interface SpawnProtocolScopePickerProps {
  readonly value: readonly ProtocolName[];
  readonly onChange: (value: ProtocolName[]) => void;
  readonly className?: string | undefined;
}

function SpawnProtocolScopePicker({ value, onChange, className }: SpawnProtocolScopePickerProps) {
  const id = useId();
  const selected = new Set(value);
  const adapters = useEngineStore((state) => state.availableAdapters);
  const willEnable = SPAWN_PROTOCOL_OPTIONS.filter(
    (option) =>
      selected.has(option.value) && adapters.some((a) => a.name === option.value && !a.enabled),
  );

  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="mb-2 text-xs font-medium text-foreground">Protocol exposure</legend>
      <div className="grid min-w-0 gap-2 sm:grid-cols-3">
        {SPAWN_PROTOCOL_OPTIONS.map((option) => (
          <Label
            key={option.value}
            htmlFor={`${id}-${option.value}`}
            className="min-w-0 rounded-[var(--miravo-radius-tight)] border border-border/80 px-2.5 py-2 text-xs"
          >
            <Checkbox
              id={`${id}-${option.value}`}
              checked={selected.has(option.value)}
              onCheckedChange={(checked) => {
                const next = value.filter((protocol) => protocol !== option.value);
                if (checked === true) next.push(option.value);
                onChange(next);
              }}
            />
            <span>{option.label}</span>
          </Label>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">
        {value.length > 0 ? `${value.length} selected` : "Default: enabled adapters"}
      </p>
      {adapters.some((adapter) => adapter.name === "sparkplug" && adapter.enabled) && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          Sparkplug exposes every asset automatically.
        </p>
      )}
      {willEnable.length > 0 && (
        <p role="status" className="mt-1 text-[11px] text-warning">
          Spawning will also enable the {willEnable.map((option) => option.label).join(", ")}{" "}
          {willEnable.length === 1 ? "adapter" : "adapters"} and open{" "}
          {willEnable.length === 1 ? "its port" : "their ports"}.
        </p>
      )}
    </fieldset>
  );
}

export { SpawnProtocolScopePicker };
