import {
  DEFAULT_PORT_BY_PROTOCOL,
  type IntegrationExposedPorts,
  isValidPort,
  type ProtocolName,
} from "@miravo/shared";
import { ChevronDownIcon } from "lucide-react";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type PortInputs = Partial<Record<ProtocolName, string>>;

const PORT_PROTOCOLS: readonly ProtocolName[] = ["modbus", "opcua", "mqtt", "s7"];
const PORT_PROTOCOL_LABELS: Record<ProtocolName, string> = {
  modbus: "Modbus",
  opcua: "OPC UA",
  mqtt: "MQTT",
  sparkplug: "Sparkplug B",
  s7: "Siemens S7",
};

function validateExposedPort(value: string): string | null {
  if (value === "") return null;
  if (!/^\d+$/.test(value) || !isValidPort(Number(value))) return "Use a port from 1 to 65535.";
  return null;
}

function toPortInputs(ports: IntegrationExposedPorts | undefined): PortInputs {
  return Object.fromEntries(Object.entries(ports ?? {}).map(([p, v]) => [p, String(v)]));
}

/** Merge edited ports over `base`; blank clears. Null when any input is invalid. */
function mergePortInputs(
  base: IntegrationExposedPorts | undefined,
  inputs: PortInputs,
  protocols: readonly ProtocolName[],
): IntegrationExposedPorts | null {
  const merged: Partial<Record<ProtocolName, number>> = { ...base };
  for (const protocol of protocols) {
    const value = (inputs[protocol] ?? "").trim();
    if (validateExposedPort(value)) return null;
    if (value === "") delete merged[protocol];
    else merged[protocol] = Number(value);
  }
  return merged;
}

interface ExposedPortsFieldsProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly protocols: readonly ProtocolName[];
  readonly values: PortInputs;
  readonly onChange: (values: PortInputs) => void;
  readonly hint: string;
}

function ExposedPortsFields({
  open,
  onOpenChange,
  protocols,
  values,
  onChange,
  hint,
}: ExposedPortsFieldsProps) {
  const fieldId = useId();
  return (
    <div>
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1 text-left text-[11px] font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronDownIcon
          className={cn("size-3 transition-transform", !open && "-rotate-90")}
          aria-hidden
        />
        Miravo ports remapped (Docker)?
      </button>
      {open ? (
        <div className="mt-2 space-y-2">
          <p className="text-[11px] leading-snug text-muted-foreground">{hint}</p>
          <div className="flex flex-wrap gap-3">
            {protocols.map((protocol) => {
              const value = values[protocol] ?? "";
              const error = validateExposedPort(value.trim());
              return (
                <div key={protocol} className="w-24 space-y-1">
                  <Label
                    htmlFor={`${fieldId}-${protocol}`}
                    className="text-[11px] text-muted-foreground"
                  >
                    {PORT_PROTOCOL_LABELS[protocol]}
                  </Label>
                  <Input
                    id={`${fieldId}-${protocol}`}
                    inputMode="numeric"
                    placeholder={String(DEFAULT_PORT_BY_PROTOCOL[protocol])}
                    value={value}
                    aria-invalid={error !== null}
                    onChange={(event) =>
                      onChange({ ...values, [protocol]: event.currentTarget.value })
                    }
                    className="h-8 font-mono text-[12px]"
                  />
                  {error ? <p className="text-[10px] text-destructive">{error}</p> : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export type { PortInputs };
export { ExposedPortsFields, mergePortInputs, PORT_PROTOCOLS, toPortInputs };
