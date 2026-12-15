import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the demo launcher leaves an existing manual installation alone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-manual-"));
  try {
    const script = join(dir, "demo.sh");
    await Bun.write(script, Bun.file(join(import.meta.dir, "demo.sh")));
    const settings = join(dir, ".env");
    const manual = "COMPOSE_PROJECT_NAME=my-site\nLE_ADMIN_PASSWORD=manual-only\n";
    await Bun.write(settings, manual);
    for (const args of [[], ["credentials"]]) {
      const result = Bun.spawnSync(["sh", script, ...args]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("Existing .env");
      expect(result.stdout.toString()).toBe("");
      expect(await Bun.file(settings).text()).toBe(manual);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function demoConfig(accept: boolean) {
  const result = Bun.spawnSync(
    [
      "docker",
      "compose",
      "-f",
      "demo.yml",
      ...(accept ? ["--profile", "accept-eula"] : []),
      "config",
      "--format",
      "json",
    ],
    {
      cwd: join(import.meta.dir, "../.."),
      env: { PATH: Bun.env.PATH, HOME: Bun.env.HOME, COMPOSE_DISABLE_ENV_FILE: "1" },
    },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

test("the quick start requires consent and keeps shared logins on localhost", () => {
  expect(Object.keys(demoConfig(false).services ?? {})).toEqual([]);
  const { name, services } = demoConfig(true);
  expect(name).toBe("miravo-detroit");
  expect(services["litmus-edge"].environment.ACCEPT_EULA).toBe("Y");
  expect(services["le-setup"].environment.LE_ACCEPT_EULA).toBe("Y");
  expect(services.postgresql.environment.DETROIT_LOCAL_DEMO).toBe("true");
  for (const [service, keys] of Object.entries({
    miravo: ["MIRAVO_ADMIN_PASSWORD"],
    "le-setup": [
      "LE_ADMIN_PASSWORD",
      "MIRAVO_ADMIN_PASSWORD",
      "LE_TSDB_PASSWORD",
      "PLANT_EVENTS_PASSWORD",
      "POSTGRES_READER_PASSWORD",
    ],
    postgresql: [
      "POSTGRES_PASSWORD",
      "PLANT_EVENTS_PASSWORD",
      "POSTGRES_READER_PASSWORD",
      "DETROIT_BUSINESS_PASSWORD",
    ],
    business: ["PGPASSWORD"],
    grafana: ["GF_SECURITY_ADMIN_PASSWORD", "LE_TSDB_PASSWORD", "POSTGRES_READER_PASSWORD"],
  })) {
    for (const key of keys) expect(services[service].environment[key]).toBe("Miravo@Litmus1");
  }
  for (const service of Object.keys(services)) {
    for (const port of services[service].ports ?? []) expect(port.host_ip).toBe("127.0.0.1");
  }
  expect(services.grafana.depends_on["le-setup"].condition).toBe("service_completed_successfully");
  expect(services.grafana.depends_on.business.condition).toBe("service_healthy");
});
