import { useShallow } from "zustand/react/shallow";
import { formatNumber } from "@/lib/format";
import { useEngineStore } from "@/stores/engine-store";
import { Section } from "../../ui/asset-panel";
import { Meter } from "../../ui/meter";
import { stateLabel } from "../../ui/state-tone";
import { useMemberHistory } from "../../ui/use-member-history";
import type { Session } from "./presenter-actions";
import { reading } from "./use-presenter";

const drills = {
  air: {
    title: "Shop air leak",
    trigger: "Trigger leak",
    asset: "compressor-001",
    member: "header_pressure",
    unit: "bar",
    station: "press-op40",
    label: "OP40 press",
    before: "Check that the header holds at least 6.5 bar and the pack count is rising.",
    observe:
      "Check whether the pressure drop came before the press stop. Low pressure alone doesn’t prove a leak.",
    edge: "In Incident Evidence, compare the compressor and press timestamps. After output resumes, check for one closed incident and a service request.",
  },
  mqtt: {
    title: "MQTT outage",
    trigger: "Pause MQTT",
    asset: "pump-coolant",
    member: "flow_rate",
    unit: "m3/h",
    station: "conveyor-inspect",
    label: "Inspection conveyor",
    before: "Check for fresh pump and conveyor readings before pausing publication.",
    observe:
      "The simulator still reports local readings. Missing deliveries don’t prove a line stop.",
    edge: "In Edge Operations, look for aging pump and conveyor data while other routes stay fresh. Verify new deliveries after release and check the gap.",
  },
  cooling: {
    title: "Cooling loss",
    trigger: "Trip chiller",
    asset: "chiller-001",
    member: "supply_temp",
    unit: "degC",
    station: "cnc-op10",
    label: "OP10 machining",
    before: "Check the chiller supply temperature and wait for the cooling permit before the trip.",
    observe:
      "Wait for the chiller to lose its permit before ending the drill. Watch the machining centers for changes.",
    edge: "Compare chiller temperature and pump flow with CNC readings. Check that cooling returns before temperatures settle.",
  },
} as const;

function utc(time: number) {
  return new Date(time).toISOString().slice(11, 19);
}

function Signal({ drill, value }: { readonly drill: Session["drill"]; readonly value: number }) {
  const { asset, member, unit } = drills[drill];
  const series = useMemberHistory(`acme-detroit-${asset}`, [member], () => value);
  return (
    <Meter
      reading={{ member, unit, range: null }}
      value={value}
      series={series.get(member) ?? []}
    />
  );
}

function Evidence({
  drill,
  session,
}: {
  readonly drill: Session["drill"];
  readonly session: Session | null;
}) {
  const { asset, member, station, label } = drills[drill];
  const { time, value, permit, flow, packed, condition } = useEngineStore(
    useShallow((store) => {
      const stations = store.lines.find((l) => l.line === "detroit")?.stations;
      return {
        time: store.lastTickReceivedAt,
        value: reading(store, asset, member),
        permit: reading(store, "chiller-001", "cooling_permit"),
        flow: drill === "cooling" ? reading(store, "pump-coolant", "flow_rate") : undefined,
        packed: stations?.find((s) => s.id === "acme-detroit-robot-pack")?.good,
        condition: stations?.find((s) => s.id === `acme-detroit-${station}`)?.state,
      };
    }),
  );
  return (
    <Section title="Miravo simulation" note={`Tick ${utc(time)} UTC`}>
      {typeof value === "number" ? (
        <Signal key={drill} drill={drill} value={value} />
      ) : (
        <p className="text-warning">Waiting for a good {member.replaceAll("_", " ")} reading.</p>
      )}
      <dl className="grid grid-cols-[1fr_auto] gap-1.5 text-xs text-muted-foreground [&_dd]:text-right [&_dd]:font-mono [&_dd]:text-foreground">
        {drill === "air" && session?.baselineBar != null && (
          <>
            <dt>Baseline pressure</dt>
            <dd>{formatNumber(session.baselineBar)} bar</dd>
          </>
        )}
        {drill === "cooling" && (
          <>
            <dt>Pump flow</dt>
            <dd>{typeof flow === "number" ? `${formatNumber(flow)} m³/h` : "unknown"}</dd>
            <dt>Cooling permit</dt>
            <dd>{permit === 1 ? "on" : permit === 0 ? "off" : "unknown"}</dd>
          </>
        )}
        <dt>{label}</dt>
        <dd>{stateLabel(condition)}</dd>
        <dt>Good parts packed</dt>
        <dd>{packed?.toLocaleString() ?? "–"}</dd>
      </dl>
    </Section>
  );
}

function EdgeCheck({
  drill,
  runId,
  session,
}: {
  readonly drill: Session["drill"];
  readonly runId: string;
  readonly session: Session | null;
}) {
  return (
    <Section title="Check Edge separately" note="Grafana">
      <p className="text-pretty leading-relaxed text-muted-foreground">{drills[drill].edge}</p>
      <div className="flex flex-col gap-1.5 font-mono text-[11px] text-muted-foreground">
        {session?.triggeredAt != null && (
          <p>
            Trigger {utc(session.triggeredAt)}
            {session.restoredAt != null && ` · Release ${utc(session.restoredAt)}`} UTC
          </p>
        )}
        <p className="[overflow-wrap:anywhere]">
          Run <span className="select-all text-foreground">{runId}</span>
        </p>
      </div>
    </Section>
  );
}

export { drills, EdgeCheck, Evidence };
