export interface FixtureOptions {
  readonly controlTokenRequired?: boolean;
  readonly simTime?: number;
  readonly pumpAFlow?: number;
  readonly state?: "running" | "paused";
  readonly reconnectSimTime?: number;
}

export const flowMember = (value: number) => ({
  name: "flow_rate",
  value,
  quality: "good",
  unit: "m3/h",
  kind: "variable",
  dataType: "Double",
});
interface ControlMember {
  readonly name: string;
  readonly dataType: string;
  readonly unit: string | null;
  readonly range: number[];
}
const noControls = {
  members: [] as ControlMember[],
  methods: [] as never[],
  faults: [] as never[],
};

export function snapshot({
  simTime = 0,
  pumpAFlow = 12,
  state = "running",
  controlTokenRequired = true,
}: FixtureOptions = {}) {
  const asset = (id: string, model: string, area: string) => ({
    id,
    model,
    activeFaults: [],
    isQuarantined: false,
    browsePath: [area, "line", id],
  });
  const input = (port: string, from: string) => ({
    port,
    asset: from,
    member: "flow_rate",
    flow: "in",
    medium: "water",
  });
  const detail = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    display: { headline: [] as string[] },
    members: [],
    parameters: {},
    controls: noControls,
    inputs: [],
    ...extra,
  });
  return {
    type: "runtime:snapshot",
    snapshot: {
      controlTokenRequired,
      state: {
        assets: [
          asset("pump-a", "centrifugal-pump", "Intake"),
          asset("pump-b", "centrifugal-pump", "Intake"),
          asset("tank-1", "storage-tank", "Intake"),
          asset("outlet", "centrifugal-pump", "Distribution"),
          asset("spare", "centrifugal-pump", "Distribution"),
        ],
        lines: [],
        config: { timeMultiplier: 1, tickIntervalMs: 1000 },
      },
      metrics: {
        core: {
          state,
          simulationTimeSeconds: simTime,
          quarantinedAssetCount: 0,
          circuitBreakerTripsCount: 0,
        },
      },
      templates: [
        {
          templateId: "demo",
          templateName: "Demo plant",
          assetIds: ["pump-a", "pump-b", "tank-1", "outlet", "spare"],
          areas: [
            { name: "Intake", lines: [] as string[] },
            { name: "Distribution", lines: [] as string[] },
          ],
          pipes: [{ from: "tank-1", to: "outlet", medium: "water" }],
          connections: [
            { from: "pump-a", to: "tank-1", medium: "water", kind: "bound" },
            { from: "pump-b", to: "tank-1", medium: "water", kind: "bound" },
            { from: "tank-1", to: "outlet", medium: "water", kind: "declared" },
          ],
        },
      ],
      assetDetails: [
        detail("pump-a", "Pump A", {
          display: { headline: ["flow_rate"] },
          members: [
            flowMember(pumpAFlow),
            { ...flowMember(50), name: "speed_command", unit: "%" },
            {
              name: "running",
              value: true,
              quality: "good",
              unit: null,
              kind: "variable",
              dataType: "Boolean",
            },
          ],
          controls: {
            members: [{ name: "speed_command", dataType: "Double", unit: "%", range: [0, 100] }],
            methods: [],
            faults: [],
          },
        }),
        detail("pump-b", "Pump B", {
          display: { headline: ["flow_rate"] },
          members: [flowMember(0)],
        }),
        detail("tank-1", "Tank", {
          inputs: [input("inlet_a", "pump-a"), input("inlet_b", "pump-b")],
        }),
        detail("outlet", "Outlet"),
        detail("spare", "Spare"),
      ],
      revision: 0,
    },
  };
}

export const tick = (
  delta: { assetId: string; memberName: string; value: number | boolean }[],
) => ({
  type: "runtime:tick",
  revision: 0,
  tick: 1,
  simulationTime: 1,
  delta: delta.map((d) => ({ ...d, quality: "good" })),
  assetCount: 5,
  lines: [],
  timeMultiplier: 1,
  metrics: { core: { quarantinedAssetCount: 0, circuitBreakerTripsCount: 0 } },
});
export const event = (e: Record<string, unknown>) => ({
  type: "runtime:event",
  revision: 0,
  event: e,
});
