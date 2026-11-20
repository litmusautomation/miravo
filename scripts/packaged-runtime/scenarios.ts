import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { opcuaProbe } from "./opcua.ts";
import { PrimaryHost } from "./primary-host.ts";
import {
  type Candidate,
  check,
  endpointPort,
  jsonDocument,
  jsonOnly,
  object,
  type Ready,
  type RunResult,
  until,
} from "./support.ts";

export const PROTOCOLS = ["mqtt", "modbus", "opcua", "s7", "sparkplug"] as const;
export const ASSET = "candidate-candidate-001";
const VALUES = new Map<string, number | boolean>([
  ["target", 5],
  ["signed", -17],
  ["running", true],
]);

export async function writeFixture(root: string): Promise<string> {
  await Bun.write(
    join(root, "candidate.asset.yaml"),
    JSON.stringify({
      schema_version: "2",
      model: {
        name: "candidate",
        description: "Installed-candidate boundary fixture; constants are intentional.",
      },
      parameters: { gain: { type: "float", default: 2, min: 1, max: 4 } },
      members: {
        target: {
          kind: "variable",
          data_type: "UInt16",
          access: "readwrite",
          default: 5,
          eu_range: [0, 10],
        },
        signed: { kind: "variable", data_type: "Int32", access: "read", default: -17 },
        running: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
        feedback: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: {
            type: "correlated",
            source: "target",
            factor: 2,
            offset: 0,
          },
        },
      },
      methods: {
        SetTarget: {
          input_arguments: { value: { data_type: "UInt16" } },
          runtime: { type: "set-members", writes: [{ member: "target", argument: "value" }] },
          output_arguments: { accepted: { data_type: "Boolean" } },
        },
        Descriptive: { description: "Not executable" },
      },
    }),
  );
  const path = join(root, "candidate.miravo.yaml");
  await Bun.write(
    path,
    JSON.stringify({
      kind: "MiravoTemplate",
      version: "1",
      name: "Packaged candidate",
      namespace: { prefix: "candidate" },
      areas: [
        {
          name: "qualification",
          lines: [{ name: "wire", assets: [{ model: "candidate", count: 1, variation: 0 }] }],
        },
      ],
      settings: { seed: 42, tick_interval_ms: 100, time_multiplier: 1 },
    }),
  );
  return path;
}

export function startArgs(name: string, template?: string): string[] {
  return [
    "start",
    "-d",
    "--json",
    "--auto-ports",
    "--name",
    name,
    ...(template ? ["--template", template, "--modbus", "--opcua", "--s7", "--sparkplug"] : []),
  ];
}

export async function start(
  candidate: Candidate,
  home: string,
  name: string,
  template?: string,
): Promise<Ready> {
  const result = await candidate.run(home, startArgs(name, template));
  check(result.code === 0, `Installed startup failed with exit ${result.code}`);
  const raw = jsonOnly(result.stdout);
  check(
    raw["schemaVersion"] === 1 && raw["status"] === "ready",
    "Startup did not report schema v1 ready",
  );
  check(
    typeof raw["pid"] === "number" && Number.isInteger(raw["pid"]) && raw["pid"] > 0,
    "Startup omitted child identity",
  );
  check(
    typeof raw["processId"] === "string" && raw["processId"].length > 0,
    "Startup omitted processId",
  );
  check(
    raw["seed"] === 42 &&
      raw["speed"] === 1 &&
      Array.isArray(raw["templateIds"]) &&
      raw["templateIds"].length === 1,
    "Startup lost seed/speed/template identity",
  );
  const ready = raw as unknown as Ready;
  check(
    (await candidate.ownedPids()).includes(ready.pid),
    "Process inventory cannot see the installed startup child",
  );
  endpointPort(ready.adminUrl);
  for (const protocol of PROTOCOLS) endpointPort(ready.protocols[protocol] ?? "");
  const pointer = object(await Bun.file(join(home, "detached.json")).json());
  check(
    pointer["pid"] === ready.pid &&
      pointer["processId"] === ready.processId &&
      pointer["adminPort"] === endpointPort(ready.adminUrl),
    "Runtime pointer differs from actual startup identity/endpoints",
  );
  const healthResponse = await fetch(`${ready.adminUrl}/api/readyz`, {
    signal: AbortSignal.timeout(5000),
  });
  check(healthResponse.ok, "Installed readiness endpoint failed");
  const health = object(await healthResponse.json());
  check(
    health["processId"] === ready.processId && health["status"] === "ok",
    "Readiness does not match owned child",
  );
  const metrics = await candidate.api(ready, "/metrics");
  check(
    Number(object(metrics["core"])["tickCount"]) > 0,
    "Startup succeeded without an engine tick",
  );
  const state = await candidate.api(ready, "/state");
  const adapters = state["availableAdapters"];
  check(Array.isArray(adapters), "Runtime state omitted adapters");
  const manifest = await candidate.api(ready, "/manifest");
  await Bun.write(
    join(candidate.logs, `${name}-${ready.processId}-manifest.json`),
    candidate.redact(JSON.stringify(manifest, null, 2)),
  );
  const manifestProtocols = object(manifest["protocols"]);
  for (const protocol of PROTOCOLS) {
    const adapter = object(adapters.find((item) => object(item)["name"] === protocol));
    check(adapter["enabled"] === true && adapter["pending"] !== true, `${protocol} not ready`);
    check(
      adapter["boundPort"] === endpointPort(ready.protocols[protocol] ?? ""),
      `${protocol} runtime endpoint differs from startup`,
    );
    check(
      object(manifestProtocols[protocol])["port"] === adapter["boundPort"],
      `${protocol} manifest omitted actual port`,
    );
  }
  check(ready.console.url && !ready.console.warning, "Packaged console missing");
  const response = await fetch(ready.console.url, { signal: AbortSignal.timeout(5000) });
  check(
    response.ok && response.headers.get("content-type")?.includes("text/html"),
    "Packaged console HTML unreachable",
  );
  const html = await response.text();
  const asset = /(?:src|href)=["']([^"']*\/assets\/[^"']+\.(?:js|css))["']/.exec(html)?.[1];
  check(asset, "Console HTML has no compiled asset");
  const assetResponse = await fetch(new URL(asset, ready.console.url), {
    signal: AbortSignal.timeout(5000),
  });
  check(
    assetResponse.ok &&
      (await assetResponse.arrayBuffer()).byteLength > 0 &&
      !assetResponse.headers.get("content-type")?.includes("text/html"),
    "Console asset absent or replaced by SPA fallback",
  );
  await candidate.noHandshake(home);
  return ready;
}

async function detail(candidate: Candidate, ready: Ready): Promise<Record<string, unknown>> {
  return candidate.api(ready, `/assets/${ASSET}`);
}
function memberValue(detail: Record<string, unknown>, name: string): unknown {
  return object(object(detail["members"])[name])["value"];
}

export async function controls(candidate: Candidate, home: string, ready: Ready): Promise<void> {
  const initial = await detail(candidate, ready);
  const descriptors = object(initial["controls"]);
  check(
    Array.isArray(descriptors["members"]) &&
      descriptors["members"].some(
        (entry) =>
          object(entry)["name"] === "target" && JSON.stringify(object(entry)["range"]) === "[0,10]",
      ),
    "Bounded writable control undiscoverable",
  );
  check(
    Array.isArray(descriptors["methods"]) &&
      descriptors["methods"].some((entry) => object(entry)["name"] === "SetTarget") &&
      !descriptors["methods"].some((entry) => object(entry)["name"] === "Descriptive"),
    "Executable method discovery is incorrect",
  );
  const parameter = object(object(initial["parameters"])["gain"]);
  check(
    parameter["value"] === 2 &&
      parameter["min"] === 1 &&
      parameter["max"] === 4 &&
      parameter["settable"] === true,
    "Authoritative parameter limits/value missing",
  );
  check((await candidate.run(home, ["pause", "--json"])).code === 0, "Pause failed");
  const core = object((await candidate.api(ready, "/metrics"))["core"]);
  check(core["state"] === "paused", "Factory not paused for control checks");
  const errorsBefore = core["engineErrorsCount"];
  for (const [args, value] of [
    [["write", ASSET, "target", "7"], 7],
    [["call", ASSET, "SetTarget", "--arguments", '{"value":4}'], 4],
  ] as const) {
    const applied = await candidate.run(home, [...args, "--json"]);
    check(
      applied.code === 0 && jsonDocument(applied.stdout)["success"] === true,
      "Installed mutation not acknowledged",
    );
    check(
      memberValue(await detail(candidate, ready), "target") === value,
      "Acknowledged mutation absent from authoritative paused state",
    );
  }
  for (const args of [
    ["write", ASSET, "target", "11"],
    ["call", ASSET, "SetTarget", "--arguments", '{"value":11}'],
  ]) {
    const rejected = await candidate.run(home, [...args, "--json"]);
    check(rejected.code === 3, "Out-of-range mutation did not return domain exit 3");
    const error = object(jsonDocument(rejected.stderr)["error"]);
    check(
      /range|between|0.*10/i.test(String(error["message"]) + String(error["hint"])),
      "Rejection lost the actual range reason",
    );
    check(
      memberValue(await detail(candidate, ready), "target") === 4,
      "Rejected mutation changed runtime state",
    );
  }
  const set = await candidate.run(home, ["set", ASSET, "gain", "3", "--json"]);
  check(
    set.code === 0 && jsonDocument(set.stdout)["success"] === true,
    "Valid parameter set failed",
  );
  const invalid = await candidate.run(home, ["set", ASSET, "gain", "5", "--json"]);
  check(invalid.code === 3, "Invalid parameter did not return domain exit 3");
  check(
    object(object((await detail(candidate, ready))["parameters"])["gain"])["value"] === 3,
    "Rejected parameter changed authoritative value",
  );
  check(
    object((await candidate.api(ready, "/metrics"))["core"])["engineErrorsCount"] === errorsBefore,
    "Caller rejection incremented internal error count",
  );
  check(
    object((await candidate.api(ready, "/metrics"))["core"])["tickCount"] === core["tickCount"],
    "Engine ticks advanced while paused",
  );
  check((await candidate.run(home, ["resume", "--json"])).code === 0, "Resume failed");
  await until(
    "method command's causal process response",
    async () => memberValue(await detail(candidate, ready), "feedback") === 8,
  );
  check(
    (await candidate.run(home, ["write", ASSET, "target", "5", "--json"])).code === 0,
    "Fixture target reset failed",
  );
  await until(
    "deterministic target-to-feedback process",
    async () => memberValue(await detail(candidate, ready), "feedback") === 10,
  );
}

async function viewFetch(
  ready: Ready,
  path: string,
  init: {
    readonly method: "POST";
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  },
): Promise<{ readonly status: number; readonly body: unknown; readonly headers: Headers }> {
  const response = await fetch(`${ready.adminUrl}/api${path}`, {
    method: init.method,
    headers: { "content-type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body, headers: response.headers };
}

export async function skill(candidate: Candidate, home: string): Promise<void> {
  const installed = await candidate.run(home, ["skill", "install"]);
  check(installed.code === 0, "Packaged skill install failed");
  const root = join(candidate.cwd, ".agents", "skills", "miravo");
  const link = join(candidate.cwd, ".claude", "skills", "miravo");
  const shipped: Array<[string, string]> = [
    ["SKILL.md", "name: miravo"],
    ["references/factory-view.md", "controlToken"],
    ["references/install.md", "miravo skill install --force"],
    ["kit/plant-kit.css", "--miravo-primary"],
    ["kit/plant-kit.js", "MiravoPlant"],
    ["agents/openai.yaml", "miravo"],
  ];
  for (const [file, marker] of shipped) {
    const text = await Bun.file(join(root, file))
      .text()
      .catch(() => "");
    check(text.includes(marker), `Packaged skill is missing ${file}`);
  }
  check(
    (await lstat(link)).isSymbolicLink() && (await realpath(link)) === (await realpath(root)),
    "Claude Code skill folder is not a link to the shared skill",
  );
  const rerun = await candidate.run(home, ["skill", "install"]);
  check(
    rerun.code === 0 && rerun.stdout.includes("up to date"),
    "Skill rerun did not report up to date",
  );
  const skillFile = join(root, "SKILL.md");
  await Bun.write(skillFile, "older skill");
  const updated = await candidate.run(home, ["skill", "install"]);
  check(
    updated.code === 0 && updated.stdout.includes("updated"),
    "Skill rerun did not update in place",
  );
  check((await Bun.file(skillFile).text()).includes("name: miravo"), "Skill not restored");
}

export async function controlToken(
  candidate: Candidate,
  home: string,
  ready: Ready,
): Promise<void> {
  const status = await candidate.run(home, ["status", "--json"]);
  check(status.code === 0, "Status failed during control-token checks");
  const token = jsonDocument(status.stdout)["controlToken"];
  check(
    typeof token === "string" && /^[0-9a-f]{64}$/.test(token),
    "Status JSON lacks a 256-bit control token",
  );
  const human = await candidate.run(home, ["status"]);
  check(!human.stdout.includes(String(token)), "Human status output leaks the control token");

  const command = { type: "setMember", assetId: ASSET, member: "target", value: 7 };
  const applied = await viewFetch(ready, "/view/commands", {
    method: "POST",
    headers: { origin: "null", authorization: `Bearer ${String(token)}` },
    body: command,
  });
  check(
    applied.status === 200 && object(applied.body)["success"] === true,
    "A file-origin command with the control token did not apply",
  );
  check(
    applied.headers.get("access-control-allow-origin") === "null",
    "Control response did not reflect the file origin",
  );
  check(
    memberValue(await detail(candidate, ready), "target") === 7,
    "Control write absent from state",
  );
  const missing = await viewFetch(ready, "/view/commands", {
    method: "POST",
    headers: { origin: "null" },
    body: command,
  });
  check(missing.status === 401, "A command without the control token was not rejected");
  check(
    (await candidate.run(home, ["write", ASSET, "target", "5", "--json"])).code === 0,
    "Fixture target reset failed",
  );
}

function probeArgs(protocol: string, samples = 2, timeout = 8000): string[] {
  return [
    "probe",
    protocol,
    "--asset",
    ASSET,
    ...[...VALUES.keys()].flatMap((name) => ["--member", name]),
    "--samples",
    String(samples),
    "--interval-ms",
    "100",
    "--timeout-ms",
    String(timeout),
    "--json",
  ];
}

function verifyProbe(result: RunResult, protocol: string, samples = 2): void {
  check(result.code === 0, `Installed ${protocol} probe failed with exit ${result.code}`);
  const report = jsonOnly(result.stdout);
  check(
    report["schemaVersion"] === 1 &&
      report["protocol"] === protocol &&
      object(report["outcome"])["code"] === "VERIFIED",
    `${protocol} probe envelope not verified`,
  );
  check(typeof report["endpoint"] === "string", `${protocol} probe omitted endpoint`);
  endpointPort(report["endpoint"]);
  check(
    Array.isArray(report["results"]) && report["results"].length === VALUES.size,
    `${protocol} omitted requested members`,
  );
  const seen = new Set<string>();
  for (const raw of report["results"]) {
    const member = object(raw);
    check(
      member["asset"] === ASSET &&
        typeof member["member"] === "string" &&
        VALUES.has(member["member"]),
      `${protocol} probe paired wrong asset/member`,
    );
    check(!seen.has(member["member"]), `${protocol} duplicated member results`);
    seen.add(member["member"]);
    check(Object.keys(object(member["address"])).length > 0, `${protocol} omitted wire address`);
    check(object(member["outcome"])["code"] === "VERIFIED", `${protocol} member not verified`);
    check(
      Array.isArray(member["observations"]) && member["observations"].length === samples,
      `${protocol} fabricated or omitted samples`,
    );
    const received: number[] = [];
    for (const rawObservation of member["observations"]) {
      const observation = object(rawObservation);
      check(
        observation["value"] === VALUES.get(member["member"]),
        `${protocol} returned wrong typed constant for ${member["member"]}`,
      );
      const time = Date.parse(String(observation["receivedAt"]));
      check(
        Number.isFinite(time) && time <= Date.now() + 1000 && time >= Date.now() - 30000,
        `${protocol} missing receive timestamp`,
      );
      received.push(time);
      const kind = observation["sourceKind"];
      check(
        protocol === "sparkplug"
          ? kind === "birth"
          : protocol === "mqtt"
            ? kind === "data" || kind === "retained"
            : kind === "read",
        `${protocol} evidence has wrong source kind`,
      );
    }
    if (protocol !== "mqtt" && protocol !== "sparkplug")
      check(
        (received[1] ?? 0) - (received[0] ?? 0) >= 75,
        `${protocol} reads did not honor sample spacing`,
      );
  }
}

export async function probeAll(candidate: Candidate, home: string, ready: Ready): Promise<void> {
  for (const protocol of ["mqtt", "modbus", "opcua", "s7"]) {
    // Constants may publish only once. MQTT verifies the retained wire publication;
    // pull protocols must perform two separate reads of the same constant.
    const samples = protocol === "mqtt" ? 1 : 2;
    const before = await adapterMetrics(candidate, ready, protocol);
    const args = probeArgs(protocol, samples);
    const report =
      protocol === "opcua"
        ? await opcuaProbe(candidate, home, args)
        : await candidate.run(home, args, 12000);
    verifyProbe(report, protocol, samples);
    if (protocol === "modbus" || protocol === "s7") {
      const after = await adapterMetrics(candidate, ready, protocol);
      check(
        Number(object(after["clients"])["reads"]) - Number(object(before["clients"])["reads"]) >=
          samples,
        `${protocol} reported evidence without actual server reads`,
      );
    }
    check(
      endpointPort(String(jsonOnly(report.stdout)["endpoint"])) ===
        endpointPort(ready.protocols[protocol] ?? ""),
      `${protocol} probed stale endpoint`,
    );
  }
}

async function adapterMetrics(
  candidate: Candidate,
  ready: Ready,
  protocol: string,
): Promise<Record<string, unknown>> {
  const metrics = await candidate.api(ready, "/metrics");
  check(Array.isArray(metrics["adapters"]), "Adapter metrics missing");
  const adapter = object(metrics["adapters"].find((entry) => object(entry)["name"] === protocol));
  return object(adapter["metrics"]);
}

export async function sparkplug(candidate: Candidate, home: string, ready: Ready): Promise<void> {
  const command = await candidate.api(ready, "/commands", {
    type: "enableAdapter",
    adapter: "sparkplug",
    reconfigure: true,
    config: { primaryHostId: "fixture-host", host: "127.0.0.1", port: 0 },
  });
  check(command["success"] === true, "Primary-host fixture reconfiguration failed");
  let adapter: Record<string, unknown> = {};
  await until("gated Sparkplug adapter reconfiguration", async () => {
    const state = await candidate.api(ready, "/state");
    check(Array.isArray(state["availableAdapters"]), "Adapter state missing");
    adapter = object(
      state["availableAdapters"].find((entry) => object(entry)["name"] === "sparkplug"),
    );
    return (
      adapter["enabled"] === true &&
      adapter["pending"] !== true &&
      object(adapter["config"])["primaryHostId"] === "fixture-host"
    );
  });
  const config = object(adapter["config"]);
  check(
    typeof config["groupId"] === "string" && typeof config["edgeNodeId"] === "string",
    "Sparkplug session identity missing",
  );
  check(typeof adapter["endpoint"] === "string", "Reconfigured Sparkplug endpoint missing");
  const controller = await PrimaryHost.open(adapter["endpoint"]);
  try {
    await controller.state(true);
    await until(
      "initial primary-host birth",
      async () => (await adapterMetrics(candidate, ready, "sparkplug"))["publishing"] === true,
    );
    const late = await candidate.run(home, probeArgs("sparkplug", 2, 1500), 5000);
    check(late.code === 2, "Late Sparkplug subscriber falsely succeeded");
    const report = jsonOnly(late.stdout);
    check(
      Array.isArray(report["results"]) && report["results"].length === VALUES.size,
      "Late probe lost member outcomes",
    );
    for (const result of report["results"]) {
      const entry = object(result);
      check(
        ["BIRTH_NOT_OBSERVED", "INSUFFICIENT_OBSERVATIONS"].includes(
          String(object(entry["outcome"])["code"]),
        ),
        "Late Sparkplug probe returned dishonest outcome",
      );
      check(
        Array.isArray(entry["observations"]) && entry["observations"].length < 2,
        "Late probe fabricated observations",
      );
    }
    const deaths = controller.publications.filter((topic) => topic.includes("/NDEATH/")).length;
    await controller.state(false);
    await until(
      "primary-host OFFLINE publication pause and death",
      async () =>
        (await adapterMetrics(candidate, ready, "sparkplug"))["publishing"] === false &&
        controller.publications.filter((topic) => topic.includes("/NDEATH/")).length > deaths,
    );
    const before = controller.subscriberIds();
    const publications = controller.publications.length;
    const probing = candidate.run(home, probeArgs("sparkplug", 1), 12000);
    void probing.catch(() => {});
    await controller.probeSubscribed(before, config["groupId"], config["edgeNodeId"]);
    await controller.state(true);
    verifyProbe(await probing, "sparkplug", 1);
    check(
      !controller.publications.some(
        (topic) => topic.includes("/NCMD/") || topic.includes("/DCMD/"),
      ),
      "Probe wrote a Sparkplug command",
    );
    check(
      controller.publications.slice(publications).some((topic) => topic.includes("/NBIRTH/")) &&
        controller.publications.slice(publications).some((topic) => topic.includes("/DBIRTH/")),
      "Fixture did not observe actual node/device births",
    );
  } finally {
    controller.close();
  }
}
