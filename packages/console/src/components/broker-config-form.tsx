import type { AvailableAdapter } from "@miravo/shared";
import { Loader2, Power, RotateCw } from "lucide-react";
import { useState } from "react";
import {
  ProtocolAdvancedSettings,
  updateProtocolSetting,
} from "@/components/protocol-advanced-settings";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";

function configString(adapter: AvailableAdapter, key: string, fallback = ""): string {
  const value = adapter.config[key];
  return typeof value === "string" ? value : fallback;
}

function BrokerConfigForm({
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
  const sparkplug = adapter.name === "sparkplug";
  const initialExternal = configString(adapter, "external");
  const [mode, setMode] = useState(adapter.config["embedded"] === false ? "external" : "embedded");
  const [host, setHost] = useState(configString(adapter, "host", "127.0.0.1"));
  const [advanced, setAdvanced] = useState<Record<string, unknown>>({});
  const [port, setPort] = useState(String(adapter.config["port"] ?? (sparkplug ? 1884 : 1883)));
  const [external, setExternal] = useState(initialExternal);
  const [auth, setAuth] = useState("keep");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [groupId, setGroupId] = useState(configString(adapter, "groupId", "Miravo"));
  const [edgeNodeId, setEdgeNodeId] = useState(configString(adapter, "edgeNodeId", "factory"));
  const [primaryHostId, setPrimaryHostId] = useState(configString(adapter, "primaryHostId"));
  const [error, setError] = useState("");
  const command = useEngineCommandMutation();
  const busy = command.isPending || adapter.pending === true;
  const credentialsConfigured = adapter.config["credentialsConfigured"] === true;
  const prefix = `broker-${adapter.name}`;

  const apply = async () => {
    if (stale || command.isDisabled) return;
    setError("");
    const config: Record<string, unknown> = {
      ...advanced,
      expectedRevision: adapter.configRevision,
      embedded: mode === "embedded",
    };
    if (mode === "embedded") {
      const value = Number(port);
      if (port === "" || !Number.isInteger(value) || value < 0 || value > 65535) {
        setError("Enter a port from 0 to 65535. Use 0 to choose an available port.");
        return;
      }
      config["port"] = value;
      config["host"] = host.trim();
    } else {
      try {
        const url = new URL(external);
        if (!["mqtt:", "mqtts:", "ws:", "wss:"].includes(url.protocol) || !url.hostname) {
          throw new Error("invalid broker URL");
        }
        if (url.username || url.password) {
          setError("Remove credentials from the broker URL. Use the credential fields below.");
          return;
        }
      } catch {
        setError("Enter an mqtt://, mqtts://, ws:// or wss:// broker URL.");
        return;
      }
      if (external !== initialExternal) {
        if (credentialsConfigured && auth === "keep") {
          setError("The broker URL changed. Choose Replace credentials or No credentials.");
          return;
        }
        config["external"] = external;
      }
      if (auth === "replace") {
        if (!username.trim()) {
          setError("Enter a username for the replacement credentials.");
          return;
        }
        config["username"] = username;
        config["password"] = password;
      } else if (auth === "clear") {
        config["username"] = null;
        config["password"] = null;
      }
    }
    if (sparkplug) {
      config["groupId"] = groupId;
      config["edgeNodeId"] = edgeNodeId;
      config["primaryHostId"] = primaryHostId || null;
    }
    try {
      await command.mutateAsync({
        type: "enableAdapter",
        adapter: adapter.name,
        reconfigure: true,
        config,
      });
      if (mode === "external") {
        const url = new URL(external);
        setExternal(`${url.protocol}//${url.host}${url.pathname}`);
      }
      setUsername("");
      setPassword("");
      setAuth("keep");
      onApplied();
    } catch {
      // The command mutation reports errors without exposing credentials.
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
    >
      <fieldset disabled={busy || stale} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${prefix}-mode`} className="text-xs">
            Broker
          </Label>
          <Select
            value={mode}
            onValueChange={(value) => {
              if (value) {
                setMode(value);
                setUsername("");
                setPassword("");
              }
            }}
          >
            <SelectTrigger id={`${prefix}-mode`} className="w-full">
              <SelectValue>
                {mode === "embedded" ? "Embedded broker" : "External broker"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="embedded">Embedded broker</SelectItem>
              <SelectItem value="external">External broker</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {mode === "embedded" ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-host`} className="text-xs">
                Bind address
              </Label>
              <Input
                id={`${prefix}-host`}
                required
                value={host}
                onChange={(event) => setHost(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-port`} className="text-xs">
                Broker port
              </Label>
              <Input
                id={`${prefix}-port`}
                type="number"
                min={0}
                max={65535}
                required
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                The host port must be available and exposed to subscribers.
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-url`} className="text-xs">
                Broker URL
              </Label>
              <Input
                id={`${prefix}-url`}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="mqtt://broker:1883"
                value={external}
                onChange={(e) => setExternal(e.target.value)}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`${prefix}-auth`} className="text-xs">
                Credentials
              </Label>
              <Select
                value={auth}
                onValueChange={(value) => {
                  if (value) {
                    setAuth(value);
                    setUsername("");
                    setPassword("");
                  }
                }}
              >
                <SelectTrigger id={`${prefix}-auth`} className="w-full">
                  <SelectValue>
                    {auth === "replace"
                      ? "Replace credentials"
                      : auth === "clear"
                        ? "No credentials"
                        : "Keep existing credentials"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="keep">Keep existing credentials</SelectItem>
                  <SelectItem value="replace">Replace credentials</SelectItem>
                  <SelectItem value="clear">No credentials</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {credentialsConfigured
                  ? "Credentials are configured and hidden."
                  : "No credentials are configured."}{" "}
                Unchanged broker URLs retain hidden connection settings.
              </p>
            </div>
            {auth === "replace" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor={`${prefix}-username`} className="text-xs">
                    Username
                  </Label>
                  <Input
                    id={`${prefix}-username`}
                    required
                    autoComplete="off"
                    spellCheck={false}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${prefix}-password`} className="text-xs">
                    Password
                  </Label>
                  <Input
                    id={`${prefix}-password`}
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              </>
            )}
          </>
        )}
        {sparkplug && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-group`} className="text-xs">
                Group ID
              </Label>
              <Input
                id={`${prefix}-group`}
                required
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-node`} className="text-xs">
                Edge Node ID
              </Label>
              <Input
                id={`${prefix}-node`}
                required
                value={edgeNodeId}
                onChange={(e) => setEdgeNodeId(e.target.value)}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`${prefix}-primary`} className="text-xs">
                Primary Host ID (optional)
              </Label>
              <Input
                id={`${prefix}-primary`}
                value={primaryHostId}
                onChange={(e) => setPrimaryHostId(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                When set, Miravo consumes spBv1.0/STATE/{primaryHostId || "<Primary Host ID>"} on
                this same broker and waits for the host to be online before publishing births and
                data.
              </p>
            </div>
          </>
        )}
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
          ? "Apply interrupts this adapter’s active connections and reconnects with the new configuration."
          : "Configure the broker, then enable this adapter."}{" "}
        Embedded mode removes external credentials. Credentials stay in server memory and must be
        supplied again after a restart.
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <RuntimeCommandNotice />
      <div className="flex gap-2">
        <Button
          size="sm"
          type="submit"
          className="gap-1.5"
          disabled={command.isDisabled || busy || stale}
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : adapter.enabled ? (
            <RotateCw className="size-3.5" />
          ) : (
            <Power className="size-3.5" />
          )}
          {busy ? "Applying..." : adapter.enabled ? "Apply & restart" : "Apply & enable"}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export { BrokerConfigForm };
