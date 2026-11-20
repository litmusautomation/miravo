import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface Field {
  readonly key: string;
  readonly label: string;
  readonly fallback: string | number | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly options?: readonly string[];
}

const MQTT_FIELDS: readonly Field[] = [
  { key: "retain", label: "Retain latest values", fallback: true },
  { key: "payload", label: "Payload format", fallback: "envelope", options: ["envelope", "plain"] },
  { key: "metadata", label: "Metadata", fallback: "base", options: ["base", "full"] },
  { key: "rbe.enabled", label: "Report by exception", fallback: false },
  { key: "rbe.deadband", label: "Numeric deadband", fallback: 0, min: 0 },
  {
    key: "reconnect.maxAttempts",
    label: "Reconnect attempts (0 = unlimited)",
    fallback: 0,
    min: 0,
  },
  {
    key: "reconnect.initialDelayMs",
    label: "Initial reconnect delay (ms)",
    fallback: 1000,
    min: 1,
  },
  { key: "reconnect.maxDelayMs", label: "Maximum reconnect delay (ms)", fallback: 30000, min: 1 },
  { key: "drain_budget", label: "Messages per drain", fallback: 16384, min: 512, max: 65536 },
  { key: "batch_size", label: "Publish batch size", fallback: 2048, min: 64, max: 16384 },
  { key: "broker_concurrency", label: "Broker concurrency", fallback: 500, min: 10, max: 5000 },
];
const OPCUA_FIELDS: readonly Field[] = [
  { key: "buildInfo.productName", label: "Product name", fallback: "Miravo" },
  { key: "write_budget", label: "Writes per drain", fallback: 8192, min: 512, max: 65536 },
];

function valueAt(config: Record<string, unknown>, key: string): unknown {
  const [parent = "", child] = key.split(".");
  const value = config[parent];
  if (!child) return value;
  return typeof value === "object" && value !== null ? Reflect.get(value, child) : undefined;
}

export function ProtocolAdvancedSettings({
  name,
  config,
  onChange,
}: {
  readonly name: string;
  readonly config: Record<string, unknown>;
  readonly onChange?: (key: string, value: unknown) => void;
}) {
  const reconnect = config["reconnect"] !== undefined && config["reconnect"] !== null;
  const fields =
    name === "mqtt"
      ? MQTT_FIELDS.filter((field) => !field.key.startsWith("reconnect.") || reconnect)
      : name === "opcua"
        ? OPCUA_FIELDS
        : [];
  if (fields.length === 0) return null;
  return (
    <details className="sm:col-span-2">
      <summary className="cursor-pointer text-sm text-muted-foreground">Advanced settings</summary>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {name === "mqtt" && (
          <div className="space-y-1.5">
            <Label htmlFor="mqtt-reconnect" className="text-xs">
              Automatic reconnect (external broker)
            </Label>
            {onChange ? (
              <Select
                value={String(reconnect)}
                onValueChange={(value) =>
                  onChange(
                    "reconnect",
                    value === "true"
                      ? { maxAttempts: 0, initialDelayMs: 1000, maxDelayMs: 30000 }
                      : null,
                  )
                }
              >
                <SelectTrigger id="mqtt-reconnect" className="w-full">
                  <SelectValue>{reconnect ? "Enabled" : "Disabled"}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="false">Disabled</SelectItem>
                  <SelectItem value="true">Enabled</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <p className="font-mono text-xs">{reconnect ? "Enabled" : "Disabled"}</p>
            )}
          </div>
        )}
        {name === "opcua" && (
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Security: None. Miravo supports anonymous, unsecured OPC UA connections.
          </p>
        )}
        {fields.map((field) => {
          const value = valueAt(config, field.key) ?? field.fallback;
          const id = `${name}-${field.key}`;
          return (
            <div key={field.key} className="space-y-1.5">
              <Label htmlFor={id} className="text-xs">
                {field.label}
              </Label>
              {!onChange ? (
                <p className="font-mono text-xs">
                  {value === true ? "Enabled" : value === false ? "Disabled" : String(value)}
                </p>
              ) : typeof field.fallback === "boolean" || field.options ? (
                <Select
                  value={String(value)}
                  onValueChange={(selected) => {
                    if (selected !== null)
                      onChange(
                        field.key,
                        typeof field.fallback === "boolean" ? selected === "true" : selected,
                      );
                  }}
                >
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue>
                      {value === true ? "Enabled" : value === false ? "Disabled" : String(value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {(field.options ?? ["true", "false"]).map((option) => (
                      <SelectItem key={option} value={option}>
                        {option === "true" ? "Enabled" : option === "false" ? "Disabled" : option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={id}
                  type={typeof field.fallback === "number" ? "number" : "text"}
                  min={field.min}
                  max={field.max}
                  step={field.key === "rbe.deadband" ? "any" : 1}
                  required
                  value={String(value)}
                  onChange={(event) =>
                    onChange(
                      field.key,
                      typeof field.fallback === "number"
                        ? event.target.value === ""
                          ? ""
                          : Number(event.target.value)
                        : event.target.value,
                    )
                  }
                />
              )}
            </div>
          );
        })}
      </div>
    </details>
  );
}

export function updateProtocolSetting(
  config: Record<string, unknown>,
  key: string,
  value: unknown,
  saved: Record<string, unknown> = {},
): Record<string, unknown> {
  const [parent = "", child] = key.split(".");
  if (!child) return { ...config, [parent]: value };
  const current = config[parent] ?? saved[parent];
  return {
    ...config,
    [parent]: {
      ...(typeof current === "object" && current !== null ? current : {}),
      [child]: value,
    },
  };
}
