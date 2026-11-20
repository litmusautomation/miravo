import type { AvailableAdapter } from "@miravo/shared";
import { useState } from "react";
import { BrokerConfigForm } from "@/components/broker-config-form";
import { ListenerConfigForm } from "@/components/listener-config-form";
import { ProtocolAdvancedSettings } from "@/components/protocol-advanced-settings";
import { Button } from "@/components/ui/button";

export function ProtocolSettings({ adapter }: { readonly adapter: AvailableAdapter }) {
  const [editing, setEditing] = useState<AvailableAdapter | null>(null);
  const stale = editing !== null && editing.configRevision !== adapter.configRevision;
  const broker = adapter.name === "mqtt" || adapter.name === "sparkplug";
  const external = broker && adapter.config["embedded"] === false;
  const config = adapter.config;
  const settings: [string, string][] = external
    ? [
        ["Broker", "External"],
        ["Broker URL", String(config["external"] ?? "Not configured")],
        ["Credentials", config["credentialsConfigured"] ? "Configured (hidden)" : "None"],
      ]
    : [
        ...(broker ? [["Broker", "Embedded"] as [string, string]] : []),
        ["Bind address", String(config["host"] ?? "127.0.0.1")],
        ["Port", String(config["port"] ?? "Default")],
      ];
  if (adapter.name === "sparkplug")
    settings.push(
      ["Group ID", String(config["groupId"] ?? "Miravo")],
      ["Edge Node ID", String(config["edgeNodeId"] ?? "factory")],
      ["Primary Host ID", String(config["primaryHostId"] ?? "Not configured")],
    );
  if (adapter.boundPort !== undefined && adapter.boundPort !== config["port"])
    settings.push(["Bound port", String(adapter.boundPort)]);
  return (
    <section
      className="space-y-4 border-t border-border/80 px-4 py-4"
      aria-label={`${adapter.name} configuration`}
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="blueprint-title text-muted-foreground">Configuration</h4>
        {!editing && (
          <Button
            size="sm"
            variant="outline"
            disabled={adapter.pending || !adapter.configRevision}
            onClick={() => setEditing(adapter)}
          >
            Edit settings
          </Button>
        )}
      </div>
      {editing ? (
        broker ? (
          <BrokerConfigForm
            adapter={{ ...adapter, config: editing.config, configRevision: editing.configRevision }}
            stale={stale}
            onApplied={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <ListenerConfigForm
            adapter={{ ...adapter, config: editing.config, configRevision: editing.configRevision }}
            stale={stale}
            onApplied={() => setEditing(null)}
            onCancel={() => setEditing(null)}
          />
        )
      ) : (
        <>
          <dl className="grid gap-3 sm:grid-cols-2">
            {settings.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 break-all font-mono text-xs">{value}</dd>
              </div>
            ))}
          </dl>
          <ProtocolAdvancedSettings name={adapter.name} config={config} />
          <p className="text-xs text-muted-foreground">
            Successful changes are saved when persistence is enabled.
            {external &&
              " Credentials stay in server memory. Supply them at startup to restore saved broker settings; otherwise Miravo reports missing credentials and keeps the saved snapshot for retry."}
          </p>
        </>
      )}
    </section>
  );
}
