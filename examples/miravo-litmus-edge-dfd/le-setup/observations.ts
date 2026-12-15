import { SQL } from "bun";
import type { ConsoleBootstrapResponse } from "../../../packages/shared/src/index.ts";
import { historyStreams } from "./history.js";
import { FatalError, log, retry } from "./retry.js";
import { observeWire } from "./wire.js";
import { wireRoutes } from "./wire-routes.js";

const probes = [
  {
    protocol: "opcua",
    asset: "cnc-op10",
    tags: ["vibration_x", "bearing_temp", "scheduled_time_s", "time_off_shift_s"],
  },
  {
    protocol: "modbus",
    asset: "compressor-001",
    tags: ["header_pressure", "vibration", "motor_current"],
  },
  {
    protocol: "s7",
    asset: "press-op40",
    tags: ["oil_temperature", "system_pressure", "scheduled_time_s", "time_off_shift_s"],
  },
  { protocol: "mqtt", asset: "pump-coolant", tags: ["elapsed_s", "flow_rate", "motor_current"] },
];

interface PlantSample {
  state: { availableAdapters?: readonly { name: string; enabled: boolean; pending?: boolean }[] };
  metrics: {
    core: { state: string; tickCount: number };
    adapters: readonly {
      name: string;
      metrics: { connected: boolean; messagesPublished: number };
    }[];
  };
  assetDetails: { id: string; members: { name: string; quality: string; value: unknown }[] }[];
}

function goodValues(snapshot: PlantSample, asset: string) {
  const members =
    snapshot.assetDetails.find((item) => item.id === `acme-detroit-${asset}`)?.members ?? [];
  return new Map(
    members
      .filter((member) => member.quality === "good" && Number.isFinite(member.value))
      .map((member) => [member.name, member.value]),
  );
}

export function verifyPlantProgress(before: PlantSample, after: PlantSample) {
  if (
    before.metrics.core.state !== "running" ||
    after.metrics.core.state !== "running" ||
    !(after.metrics.core.tickCount > before.metrics.core.tickCount)
  ) {
    throw new Error("Miravo ticks stalled. Resume the Detroit plant before import.");
  }
  for (const { protocol, asset, tags } of probes) {
    const [first, last] = [before, after].map((snapshot) => {
      const adapter = snapshot.state.availableAdapters?.find((entry) => entry.name === protocol);
      if (!adapter?.enabled || adapter.pending)
        throw new FatalError(`Enable ${protocol} on the Detroit plant before import.`);
      const metrics = snapshot.metrics.adapters.find((entry) => entry.name === protocol)?.metrics;
      if (!metrics?.connected || !Number.isSafeInteger(metrics.messagesPublished))
        throw new Error(`Check ${protocol} connectivity and Miravo metrics before import.`);
      return metrics.messagesPublished;
    });
    if (first === undefined || last === undefined || last <= first)
      throw new Error(`No new ${protocol} publications. Check the adapter and its Detroit routes.`);
    const previous = goodValues(before, asset);
    const current = goodValues(after, asset);
    if (
      !tags.some(
        (tag) => previous.has(tag) && current.has(tag) && previous.get(tag) !== current.get(tag),
      )
    ) {
      throw new Error(
        `No changing good-quality ${protocol} value for ${asset}. Check ${tags.join(", ")} before import.`,
      );
    }
  }
}

function authorization(user: string, password: string) {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

async function plantSnapshot() {
  const response = await fetch("http://miravo:8080/api/bootstrap", {
    headers: { authorization: authorization("admin", Bun.env.MIRAVO_ADMIN_PASSWORD ?? "") },
    signal: AbortSignal.timeout(3000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(
      `Miravo bootstrap returned ${response.status}. Check plant health and MIRAVO_ADMIN_PASSWORD.`,
    );
  const body = (await response.json()) as ConsoleBootstrapResponse;
  if (!body.authenticated)
    throw new FatalError("Set MIRAVO_ADMIN_PASSWORD to the running plant's admin password.");
  return body.runtime;
}

export async function waitForPlant(template: unknown) {
  const routes = wireRoutes(template);
  const samples = await retry(
    async () => {
      const before = await plantSnapshot();
      const observed = await observeWire(routes);
      verifyPlantProgress(before, await plantSnapshot());
      return observed;
    },
    { label: "plant/publishing", maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 2000 },
  );
  log("plant/publishing", "All four simulated endpoints delivered changing values", { samples });
}

export async function verifyPostgresHistory(db: SQL, since: number, now: number) {
  const start = new Date(Math.max(since, now - 90000)).toISOString();
  const end = new Date(now).toISOString();
  const rows = await db`SELECT DISTINCT stream FROM (
    SELECT time, tag AS stream FROM sensor_history WHERE value IS NOT NULL
    UNION ALL SELECT time, 'line1_oee' FROM kpi_line1_oee WHERE good_parts IS NOT NULL
    UNION ALL SELECT time, 'energy' FROM kpi_energy WHERE kw_plant IS NOT NULL
    UNION ALL SELECT time, 'asset_health' FROM kpi_asset_health WHERE health_min IS NOT NULL
    UNION ALL SELECT time, 'predictive' FROM kpi_predictive
      WHERE cnc_op10_vibration_rms IS NOT NULL OR cnc_op20_vibration_rms IS NOT NULL
    UNION ALL SELECT time, 'anomaly' FROM kpi_anomaly WHERE value IS NOT NULL
  ) AS delivered WHERE time > ${start} AND time <= ${end}`.catch(() => {
    throw new Error(
      "Cannot query PostgreSQL history. Check acme_reader credentials and dashboard views.",
    );
  });
  const delivered = new Set(rows.map(({ stream }: { stream: string }) => stream));
  const missing = historyStreams.filter((stream) => !delivered.has(stream));
  if (missing.length)
    throw new Error(
      `No fresh PostgreSQL history for ${missing.join(", ")}. Check source activity, Analytics and Integration delivery.`,
    );
}

export async function waitForPostgresHistory(password: string, since: number) {
  await using db = new SQL({
    adapter: "postgres",
    hostname: "postgresql",
    port: 5432,
    database: "acme",
    username: "acme_reader",
    password,
    max: 1,
    connectionTimeout: 5,
    connection: { statement_timeout: "5000", default_transaction_read_only: "on" },
  });
  await retry(() => verifyPostgresHistory(db, since, Date.now()), {
    label: "postgres/history",
    maxAttempts: 32,
    initialDelayMs: 2000,
    maxDelayMs: 5000,
  });
  log("postgres/history", "Fresh sensor and KPI samples reached all 14 dashboard streams");
}

interface History {
  results?: {
    error?: string;
    series?: { name: string; tags?: { tag?: string }; columns: string[]; values: unknown[][] }[];
  }[];
}

function deviceName(asset: string) {
  return `acme_detroit_${asset.replaceAll("-", "_")}`;
}

export function verifyEdgeHistory(history: History, since: number, now: number) {
  for (const [index, { protocol, asset, tags }] of probes.entries()) {
    const result = history.results?.[index];
    const changing = result?.series?.some((series) => {
      if (
        !series.name.startsWith(`${deviceName(asset)}.`) ||
        !tags.includes(series.tags?.tag ?? "")
      )
        return false;
      const time = series.columns.indexOf("time");
      const value = series.columns.indexOf("value");
      const points = new Map<number, number>();
      for (const row of series.values) {
        const at = row[time];
        const raw = row[value];
        if (typeof at !== "number" || at <= since || at > now || now - at > 30000) continue;
        if (typeof raw !== "number" && !(typeof raw === "string" && raw.trim())) continue;
        if (Number.isFinite(Number(raw))) points.set(at, Number(raw));
      }
      return new Set(points.values()).size >= 2;
    });
    if (result?.error || !changing)
      throw new Error(
        `No fresh changing ${protocol} samples in Edge history for ${asset}. Check the DeviceHub driver, tag storage and tsdata reader.`,
      );
  }
}

export function edgeHistoryQuery(since: number) {
  return probes
    .map(
      ({ protocol, asset, tags }) =>
        `SELECT ${protocol === "mqtt" ? '"value_str" AS "value"' : '"value"'} FROM /^${deviceName(asset)}\\./ WHERE time > ${since}ms AND "success" = 1 AND "tag" =~ /^(${tags.join("|")})$/ GROUP BY "tag" ORDER BY time DESC LIMIT 12`,
    )
    .join(";");
}

export async function waitForEdgeHistory(user: string, password: string) {
  const since = Date.now();
  const params = new URLSearchParams({ db: "tsdata", epoch: "ms", q: edgeHistoryQuery(since) });
  await retry(
    async () => {
      const response = await fetch(`http://litmus-edge:8086/query?${params}`, {
        headers: { authorization: authorization(user, password) },
        signal: AbortSignal.timeout(3000),
        redirect: "error",
      });
      if (!response.ok)
        throw new Error(
          `Edge history returned ${response.status}. Check tsdata read access on port 8086.`,
        );
      verifyEdgeHistory((await response.json()) as History, since, Date.now());
    },
    { label: "devices/history", maxAttempts: 12, initialDelayMs: 2000, maxDelayMs: 5000 },
  );
  log("devices/history", "Edge recorded fresh changing samples on all four routes");
}
