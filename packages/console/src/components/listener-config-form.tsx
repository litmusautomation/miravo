import {
  type AvailableAdapter,
  DEFAULT_MODBUS_PORT,
  DEFAULT_OPCUA_PORT,
  DEFAULT_S7_PORT,
} from "@miravo/shared";
import { useState } from "react";
import {
  ProtocolAdvancedSettings,
  updateProtocolSetting,
} from "@/components/protocol-advanced-settings";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";

export function ListenerConfigForm({
  adapter,
  onApplied,
  onCancel,
  stale,
}: {
  readonly adapter: AvailableAdapter;
  readonly onApplied: () => void;
  readonly onCancel: () => void;
  readonly stale: boolean;
}) {
  const defaults: Record<string, number> = {
    opcua: DEFAULT_OPCUA_PORT,
    modbus: DEFAULT_MODBUS_PORT,
    s7: DEFAULT_S7_PORT,
  };
  const [host, setHost] = useState(String(adapter.config["host"] ?? "127.0.0.1"));
  const [port, setPort] = useState(String(adapter.config["port"] ?? defaults[adapter.name]));
  const [advanced, setAdvanced] = useState<Record<string, unknown>>({});
  const command = useEngineCommandMutation();
  const busy = command.isPending || adapter.pending === true;
  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (stale || command.isDisabled) return;
        try {
          await command.mutateAsync({
            type: "enableAdapter",
            adapter: adapter.name,
            reconfigure: true,
            config: {
              ...advanced,
              host: host.trim(),
              port: Number(port),
              expectedRevision: adapter.configRevision,
            },
          });
          onApplied();
        } catch {
          /* Mutation displays the server validation error. */
        }
      }}
    >
      <fieldset disabled={busy || stale} className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`host-${adapter.name}`}>Bind address</Label>
          <Input
            id={`host-${adapter.name}`}
            required
            value={host}
            onChange={(event) => setHost(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`port-${adapter.name}`}>Port</Label>
          <Input
            id={`port-${adapter.name}`}
            type="number"
            min={adapter.name === "s7" ? 1 : 0}
            max={65535}
            required
            value={port}
            onChange={(event) => setPort(event.target.value)}
          />
        </div>
        <ProtocolAdvancedSettings
          name={adapter.name}
          config={{ ...adapter.config, ...advanced }}
          onChange={(key, value) =>
            setAdvanced(updateProtocolSetting(advanced, key, value, adapter.config))
          }
        />
      </fieldset>
      {stale && (
        <p role="alert" className="text-xs text-destructive">
          Settings changed in another session. Cancel and reopen the editor to use the current
          configuration.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {adapter.enabled
          ? "Applying restarts this adapter and disconnects its clients."
          : "Applying enables this adapter."}{" "}
        The bind address and port must be available on this host.{" "}
        {adapter.name !== "s7" && "Port 0 chooses an available port."}
      </p>
      <RuntimeCommandNotice />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={command.isDisabled || busy || stale}>
          {busy ? "Applying..." : adapter.enabled ? "Apply & restart" : "Apply & enable"}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
