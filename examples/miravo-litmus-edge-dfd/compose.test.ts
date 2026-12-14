import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindDetroitIdentity, bundledToken, loadPlantIdentity } from "./le-setup/identity.ts";
import source from "./le-setup/le-template.json";

interface Project {
  services: Record<
    string,
    {
      container_name?: string;
      restart?: string;
      ports?: { host_ip: string; published: string; target: number }[];
      environment?: Record<string, string>;
      networks: Record<string, { aliases?: string[] } | null>;
      depends_on?: Record<string, { condition: string }>;
      volumes?: {
        source: string;
        target: string;
        read_only?: boolean;
        volume?: { subpath?: string; nocopy?: boolean };
        bind?: { create_host_path?: boolean };
      }[];
    }
  >;
  volumes: Record<string, { name: string }>;
  networks: Record<string, { name: string }>;
}

function config(name: string, env: Record<string, string> = {}, appliance = false) {
  const files = ["-f", "docker-compose.yml"];
  if (appliance) files.push("-f", "compose-appliance.yml");
  const args = ["docker", "compose", "--env-file", "/dev/null", "-p", name, ...files];
  return Bun.spawnSync([...args, "config", "--format", "json"], {
    cwd: import.meta.dir,
    env: { PATH: Bun.env.PATH, HOME: Bun.env.HOME, ...env },
  });
}

function render(...args: Parameters<typeof config>): Project {
  const result = config(...args);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  // Compose escapes dollars for re-interpolation when rendering config.
  return JSON.parse(result.stdout.toString(), (key, value) =>
    key.endsWith("PASSWORD") && typeof value === "string"
      ? value.replaceAll("$$", () => "$")
      : value,
  );
}

test("bundled projects can coexist without sharing state, DNS or listeners", () => {
  const first = render("det01-a");
  const second = render("det01-b", {
    MIRAVO_PORT: "28080",
    LE_UI_PORT: "28443",
    LE_BROKER_PORT: "24222",
    GRAFANA_PORT: "23000",
  });
  const resources = (project: Project) => [
    ...Object.values(project.volumes).map((v) => v.name),
    ...Object.values(project.networks).map((n) => n.name),
    ...Object.values(project.services).flatMap((service) => {
      expect(service.container_name).toBeUndefined();
      return (service.ports ?? []).map((port) => {
        expect(port.host_ip).toBe("127.0.0.1");
        return port.published;
      });
    }),
  ];
  const names = [...resources(first), ...resources(second)];
  expect(new Set(names).size).toBe(names.length);
});

test("bundled import waits for healthy inputs and requires license consent", () => {
  const { services } = render("det01", { DETROIT_HOST: "192.0.2.10" });
  expect(services.miravo?.environment?.DETROIT_PROJECT).toBe("det01");
  expect(services.postgresql?.environment?.DETROIT_HOST).toBeFalsy();
  expect(services["litmus-edge"]?.environment?.ACCEPT_EULA).toBe("N");
  const setup = services["le-setup"];
  expect(setup?.environment?.LE_ACCEPT_EULA).toBe("N");
  expect(setup?.depends_on?.business).toBeUndefined();
  for (const input of ["litmus-edge", "miravo", "postgresql", "mqtt"]) {
    expect(setup?.depends_on?.[input]?.condition).toBe("service_healthy");
  }
  expect(services.miravo?.depends_on?.mqtt?.condition).toBe("service_healthy");
  expect(services.grafana?.depends_on?.["le-setup"]).toBeUndefined();
  expect(Object.keys(services.mqtt?.networks ?? {})).toEqual(["plant"]);
  for (const name of ["grafana", "postgresql"]) {
    expect(Object.keys(services[name]?.networks ?? {})).toEqual(["operations"]);
  }
});

const history = { LE_TSDB_URL: "http://history.example.invalid:8086" };

const passwords = {
  DETROIT_BUSINESS_PASSWORD: crypto.randomUUID(),
  POSTGRES_PASSWORD: crypto.randomUUID(),
  POSTGRES_OWNER_PASSWORD: crypto.randomUUID(),
  POSTGRES_READER_PASSWORD: `${crypto.randomUUID()}$suffix`,
};

function provision(template: string, env: Record<string, string>) {
  const lookup = (_: string, key: string) => env[key] ?? "";
  return Bun.YAML.parse(template.replace(/\$\{(\w+)\}/g, lookup).replace(/\$(\w+)/g, lookup));
}

test("Edge writes as acme and the provisioned Grafana datasource receives only reader credentials", async () => {
  const file = join(import.meta.dir, "grafana/provisioning/datasources/datasources.yaml");
  const template = await Bun.file(file).text();
  for (const env of [{}, passwords]) {
    const { services } = render("det01", env);
    const db = services.postgresql?.environment;
    const setup = services["le-setup"]?.environment;
    const grafana = services.grafana?.environment ?? {};
    const provisioned = provision(template, grafana) as {
      datasources: {
        uid: string;
        user: string;
        jsonData: {
          database: string;
          maxOpenConns: number;
          maxIdleConns: number;
          maxIdleConnsAuto: boolean;
        };
        secureJsonData: { password: string };
      }[];
    };
    const events = provisioned.datasources.find((ds) => ds.uid === "plant-events");
    if (!events) throw new Error("Missing Plant Events datasource");
    expect(db?.POSTGRES_USER).not.toBe("acme");
    expect(events.user).toBe("acme_reader");
    expect(events.jsonData).toMatchObject({
      database: db?.POSTGRES_DB,
      maxOpenConns: 12,
      maxIdleConns: 4,
      maxIdleConnsAuto: false,
    });
    expect(events.secureJsonData.password).toBeTruthy();
    expect(events.secureJsonData.password).toBe(db?.POSTGRES_READER_PASSWORD);
    expect(setup?.PLANT_EVENTS_PASSWORD).toBe(db?.PLANT_EVENTS_PASSWORD);
    expect(setup?.POSTGRES_READER_PASSWORD).toBe(db?.POSTGRES_READER_PASSWORD);
    expect(events.secureJsonData.password).not.toBe(setup?.PLANT_EVENTS_PASSWORD);
    if (env === passwords) {
      expect(setup?.PLANT_EVENTS_PASSWORD).toBe(passwords.POSTGRES_PASSWORD);
      expect(events.secureJsonData.password).toBe(passwords.POSTGRES_READER_PASSWORD);
      expect(db?.POSTGRES_PASSWORD).toBe(passwords.POSTGRES_OWNER_PASSWORD);
      expect(Object.values(grafana)).not.toContain(passwords.POSTGRES_PASSWORD);
      for (const service of [grafana, setup]) {
        expect(Object.values(service ?? {})).not.toContain(passwords.POSTGRES_OWNER_PASSWORD);
        expect(Object.values(service ?? {})).not.toContain(passwords.DETROIT_BUSINESS_PASSWORD);
      }
    }
  }
});

test("lab database refuses default or reused passwords and preserves incompatible volumes", async () => {
  const data = await mkdtemp(join(tmpdir(), "detroit-events-"));
  try {
    await Bun.write(join(data, "PG_VERSION"), "16");
    const start = (credentials: Record<string, string>, script = "start") => {
      const { services } = render(
        "det01",
        { ...history, DETROIT_HOST: "192.0.2.10", ...credentials },
        true,
      );
      const result = Bun.spawnSync(["sh", `postgresql/${script}.sh`, "postgres"], {
        cwd: import.meta.dir,
        env: { PATH: Bun.env.PATH, PGDATA: data, ...services.postgresql?.environment },
      });
      expect(result.exitCode).toBe(1);
      return result.stderr.toString();
    };
    for (const key of Object.keys(passwords)) {
      for (const value of ["", "Miravo@Demo1", "det01-demo-reader", "det01-demo-business"]) {
        expect(start({ ...passwords, [key]: value })).toContain(key);
      }
    }
    expect(
      start({ ...passwords, POSTGRES_PASSWORD: passwords.POSTGRES_READER_PASSWORD }),
    ).toContain("distinct");
    expect(
      start({ ...passwords, DETROIT_BUSINESS_PASSWORD: passwords.POSTGRES_PASSWORD }),
    ).toContain("distinct");
    expect(start(passwords)).toContain("fresh Compose project");
    const marker = join(data, "detroit-owner");
    await Bun.write(marker, "other:appliance:events-v1");
    expect(start(passwords)).toContain("fresh Compose project");
    expect(start(passwords, "upgrade")).toContain("upgrade refused");
    expect(await Bun.file(marker).text()).toBe("other:appliance:events-v1");
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});

test("appliance shares bundled dashboards, with TSDB available only when supplied", async () => {
  const bundled = render("det01").services.grafana?.volumes?.find(
    (v) => v.target === "/var/lib/grafana/dashboards",
  );
  const custom = { LE_TSDB_USER: "historian", LE_TSDB_PASSWORD: `${crypto.randomUUID()}$suffix` };
  for (const settings of [{}, history, { ...history, ...custom }]) {
    const external = "LE_TSDB_URL" in settings;
    const { services } = render(
      "det01",
      { ...passwords, DETROIT_HOST: "192.0.2.10", ...settings },
      true,
    );
    const dashboards = services.grafana?.volumes?.find(
      (v) => v.target === "/var/lib/grafana/dashboards",
    );
    expect(dashboards).toMatchObject({
      source: join(import.meta.dir, "grafana/dashboards"),
      read_only: true,
    });
    expect(dashboards?.bind?.create_host_path).not.toBe(true);
    expect(dashboards?.source).toBe(bundled?.source);
    const mounts = new Map(
      services.grafana?.volumes?.map(({ source, target }) => [target, source]),
    );
    const datasources = mounts.get("/etc/grafana/provisioning/datasources");
    if (!datasources) throw new Error("Missing datasource mount");
    const env = services.grafana?.environment ?? {};
    const yaml = await Bun.file(join(datasources, "datasources.yaml")).text();
    const config = provision(yaml, env) as {
      datasources: { uid: string }[];
    };
    expect(config.datasources.map((ds) => ds.uid)).toEqual(
      external ? ["le-tsdb", "plant-events"] : ["plant-events"],
    );
    if (external) {
      expect(config.datasources[0]).toMatchObject({
        url: history.LE_TSDB_URL,
        user: "LE_TSDB_USER" in settings ? custom.LE_TSDB_USER : "grafana",
        secureJsonData: {
          password: "LE_TSDB_PASSWORD" in settings ? custom.LE_TSDB_PASSWORD : "Miravo@Demo1",
        },
      });
    }

    expect(config.datasources.at(-1)).toMatchObject({
      user: "acme_reader",
      isDefault: true,
      jsonData: { maxOpenConns: 12, maxIdleConns: 4, maxIdleConnsAuto: false },
      secureJsonData: { password: passwords.POSTGRES_READER_PASSWORD },
    });
  }
});

test("business reads only the journal and publishes orders without plant or Edge credentials", () => {
  for (const appliance of [false, true]) {
    const { services } = render("det01", { ...passwords, DETROIT_HOST: "192.0.2.10" }, appliance);
    const { miravo, business, postgresql } = services;
    expect(miravo?.restart).toBe("no");
    expect(miravo?.depends_on?.business).toBeUndefined();
    expect(miravo?.environment?.MIRAVO_ORDER_RELEASE).toBe("/orders/current.json");
    expect(miravo?.volumes).toContainEqual(
      expect.objectContaining({
        source: "order-release",
        target: "/orders",
        read_only: true,
        volume: { nocopy: true },
      }),
    );
    expect(business?.volumes).toMatchObject([
      {
        source: "line-home",
        target: "/journal",
        read_only: true,
        volume: { subpath: "journal", nocopy: true },
      },
      { source: "order-release", target: "/orders" },
    ]);
    expect(business?.volumes?.find((v) => v.target === "/orders")?.read_only).not.toBe(true);
    expect(business?.environment).toEqual({
      JOURNAL_PATH: "/journal/serial.sqlite",
      RELEASE_PATH: "/orders/current.json",
      PGHOST: "postgresql",
      PGDATABASE: "acme",
      PGUSER: "detroit_business",
      PGPASSWORD: passwords.DETROIT_BUSINESS_PASSWORD,
    });
    expect(postgresql?.environment?.DETROIT_BUSINESS_PASSWORD).toBe(
      passwords.DETROIT_BUSINESS_PASSWORD,
    );
    expect(Object.keys(business?.networks ?? {})).toEqual(["operations"]);
    for (const input of ["miravo", "postgresql"])
      expect(business?.depends_on?.[input]?.condition).toBe("service_healthy");
    expect(services.grafana?.depends_on?.business).toBeUndefined();
    expect(services.grafana?.depends_on?.postgresql?.condition).toBe("service_healthy");
  }
});

test("preflight and business accept only read-only journal mounts", async () => {
  for (const [file, target] of [
    ["preflight.sh", "/probe"],
    ["docker-compose.yml", "/journal"],
  ] as const) {
    const text = await Bun.file(join(import.meta.dir, file)).text();
    const command = text.match(/grep -Eq [^\n]+(?= \/proc\/mounts)/)?.[0];
    if (!command) throw new Error(`Missing journal mount check in ${file}`);
    for (const options of ["ro", "ro,nosuid,nodev", "rw", "rw,relatime", "root"]) {
      const result = Bun.spawnSync(["sh", "-c", command], {
        stdin: Buffer.from(`/dev/disk ${target} ext4 ${options} 0 0\n`),
      });
      expect(result.exitCode).toBe(options.split(",")[0] === "ro" ? 0 : 1);
    }
  }
});

test("preflight refuses an old client, daemon or API override before probing volumes", () => {
  for (const [api, override] of [
    ["1.44 1.51", ""],
    ["1.51 1.43", ""],
    ["1.51 1.51", "1.44"],
  ] as const) {
    const result = Bun.spawnSync(
      ["sh", "-c", 'docker() { [ "$1" = version ] && echo "$API"; }; . ./preflight.sh'],
      {
        cwd: import.meta.dir,
        env: { PATH: Bun.env.PATH, API: api, DOCKER_API_VERSION: override },
      },
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("Docker API");
  }
});

test("appliance mode refuses an implicit host interface", () => {
  const result = config("det01", history, true);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("DETROIT_HOST");
});

test("appliance mode publishes only five lab endpoints and needs no local Edge or token", () => {
  const host = "192.0.2.10";
  const { services } = render("det01", { ...history, DETROIT_HOST: host }, true);
  expect(Object.keys(services).sort()).toEqual([
    "business",
    "grafana",
    "miravo",
    "mqtt",
    "postgresql",
  ]);
  expect(services.miravo?.environment?.LE_TOKEN_FILE).toBeUndefined();
  expect(services.miravo?.environment?.MIRAVO_DETROIT_PRESENTER).toBe("true");
  expect(services.miravo?.volumes?.map((volume) => volume.target)).not.toContain(
    "/run/litmus-edge",
  );
  expect(services.grafana?.environment?.LE_TSDB_URL).toBe(history.LE_TSDB_URL);
  expect(services.grafana?.depends_on?.postgresql?.condition).toBe("service_healthy");
  const bindings = Object.entries(services).flatMap(
    ([name, service]) =>
      service.ports?.map((port) => `${name}:${port.target}=${port.host_ip}:${port.published}`) ??
      [],
  );
  expect(bindings.sort()).toEqual(
    [
      "grafana:3000=127.0.0.1:3000",
      "miravo:8080=127.0.0.1:8080",
      `miravo:4840=${host}:14840`,
      `miravo:502=${host}:1502`,
      `miravo:102=${host}:1102`,
      `mqtt:1883=${host}:11883`,
      `postgresql:5432=${host}:15432`,
    ].sort(),
  );
});

test("fresh project identities persist across restarts and bind all exported owners without moving resources", async () => {
  const ids = new Set<string>();
  for (const project of ["det01-a", "det01-b"]) {
    await using plant = await plantFixture(project);
    const { home, bootstrap, start } = plant;
    expect(start("true").exitCode).toBe(0);
    const id = (await Bun.file(join(home, "miravo-id")).text()).trim();
    expect(start("true").exitCode).toBe(0);
    expect((await Bun.file(join(home, "miravo-id")).text()).trim()).toBe(id);
    const baked = source.devicehub.Devs[0]?.Dev.meta_tags.miravo.split(":")[0] ?? "";
    const bound = bindDetroitIdentity(source, id);
    expect(id).not.toBe(baked);
    const expected: typeof source = JSON.parse(JSON.stringify(source).replaceAll(baked, id));
    for (const twin of [...expected.dtwin.models, ...expected.dtwin.instances]) {
      for (const attr of twin.dynamicAttributes) {
        attr.unit = attr.unit === "%" ? "pct" : attr.unit.replaceAll("/", "Per");
      }
    }
    expect(bound).toEqual(expected);
    ids.add(id);
    await Bun.write(join(home, "detroit-owner"), `${project}:bundled:${id}`);
    await Bun.write(join(bootstrap, "detroit-owner"), `${project}:bundled:${id}`);
    expect(await loadPlantIdentity(project, home, bootstrap)).toBe(id);
    await Bun.write(join(bootstrap, "detroit-owner"), `other:bundled:${id}`);
    await expect(loadPlantIdentity(project, home, bootstrap)).rejects.toThrow("ownership mismatch");
  }
  expect(ids.size).toBe(2);
});

test("mixed, missing and wrongly assigned export markers fail before import", () => {
  const id = crypto.randomUUID();
  const corrupted = structuredClone(source);
  const first = corrupted.devicehub.Devs[0].Dev.meta_tags;
  const original = first.miravo;
  first.miravo = corrupted.devicehub.Devs[1].Dev.meta_tags.miravo;
  expect(() => bindDetroitIdentity(corrupted, id)).toThrow("ownership mismatch");
  first.miravo = original;
  for (const group of [corrupted.dtwin.instances, corrupted.dtwin.models]) {
    const marker = group[0].staticAttributes.find((attr) => attr.key === "miravo");
    if (!marker) throw new Error("Expected Detroit marker");
    const before = marker.value;
    marker.value = `${id}:acme-detroit`;
    expect(() => bindDetroitIdentity(corrupted, id)).toThrow("ownership mismatch");
    marker.value = before;
    marker.key = "unrelated";
    expect(() => bindDetroitIdentity(corrupted, id)).toThrow("ownership mismatch");
    marker.key = "miravo";
  }
});

async function plantFixture(project = "det01") {
  const root = await mkdtemp(join(tmpdir(), "detroit-plant-"));
  const home = join(root, "home");
  const bootstrap = join(root, "bootstrap");
  const options = {
    cwd: import.meta.dir,
    env: { PATH: Bun.env.PATH, DETROIT_PROJECT: project, MIRAVO_HOME: home },
  };
  const command = ["sh", "miravo/entrypoint.sh"];
  return {
    home,
    bootstrap,
    options,
    command,
    start: (...args: string[]) => Bun.spawnSync([...command, ...args], options),
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  };
}

test("the runtime image layout commissions and shares only the validated claim across UIDs", async () => {
  await using plant = await plantFixture();
  for (const dir of ["templates/acme-detroit", "integrations", "state"]) {
    await mkdir(join(plant.home, dir), { recursive: true });
  }
  await mkdir(plant.bootstrap);
  const result = Bun.spawnSync([...plant.command, "true"], {
    ...plant.options,
    env: { ...plant.options.env, LE_TOKEN_FILE: join(plant.bootstrap, ".env") },
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(result.exitCode).toBe(0);
  const id = await loadPlantIdentity("det01", plant.home, plant.bootstrap);
  const owner = join(plant.bootstrap, "detroit-owner");
  expect((await stat(owner)).mode & 0o777).toBe(0o644);
  await Bun.write(join(plant.bootstrap, ".detroit-owner"), `det01:bundled:${id}`);
  await bundledToken("det01", id, async () => "fixture", plant.bootstrap, plant.bootstrap);
  expect((await stat(join(plant.bootstrap, "detroit-key"))).mode & 0o777).toBe(0o600);
});

test("an interrupted first claim finishes with the same identity", async () => {
  await using plant = await plantFixture();
  const id = crypto.randomUUID();
  await Bun.write(join(plant.home, "detroit-owner"), `det01:appliance:${id}\n`);
  expect(plant.start("true").exitCode).toBe(0);
  expect((await Bun.file(join(plant.home, "miravo-id")).text()).trim()).toBe(id);
});

test("commissioning requires a command and refuses unowned data", async () => {
  await using plant = await plantFixture();
  expect(plant.start().exitCode).toBe(1);
  for (const path of ["journal/serial.sqlite", "targets.json", "detached.json", "state/old"]) {
    await using dirty = await plantFixture();
    await Bun.write(join(dirty.home, path), "existing");
    expect(dirty.start("true").exitCode).toBe(1);
    expect(await Bun.file(join(dirty.home, path)).text()).toBe("existing");
    expect(await Bun.file(join(dirty.home, "detroit-owner")).exists()).toBe(false);
  }
});

test("a second plant cannot erase the live pointer; exit releases ownership", async () => {
  await using plant = await plantFixture();
  const pointer = join(plant.home, "detached.json");
  const process = Bun.spawn(
    [...plant.command, "sh", "-c", 'echo live > "$MIRAVO_HOME/detached.json"; exec sleep 10'],
    plant.options,
  );
  try {
    for (let i = 0; i < 100 && !(await Bun.file(pointer).exists()); i++) await Bun.sleep(10);
    expect(plant.start("true").exitCode).toBe(1);
    expect(await Bun.file(pointer).text()).toBe("live\n");
  } finally {
    process.kill();
    await process.exited;
  }
  expect(plant.start("true").exitCode).toBe(0);
  expect(await Bun.file(pointer).text()).toBe("live\n");
});

test("a file token needs a matching bundled claim before the plant starts", async () => {
  await using plant = await plantFixture();
  const token = join(plant.bootstrap, ".env");
  const id = crypto.randomUUID();
  const owner = `det01:bundled:${id}`;
  await Bun.write(join(plant.home, "detroit-owner"), owner);
  await Bun.write(join(plant.home, "miravo-id"), id);
  await Bun.write(token, "EDGE_API_TOKEN=fixture\n");
  for (const saved of [null, `other:bundled:${crypto.randomUUID()}`]) {
    if (saved) await Bun.write(join(plant.bootstrap, "detroit-owner"), saved);
    const result = Bun.spawnSync([...plant.command, "true"], {
      ...plant.options,
      env: { ...plant.options.env, LE_TOKEN_FILE: token },
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(result.exitCode).toBe(1);
  }
});

test("a foreign project or export identity cannot overwrite the plant ledger", async () => {
  await using plant = await plantFixture();
  const marker = join(plant.home, "detached.json");
  await Bun.write(marker, "existing");
  const expected = crypto.randomUUID();
  const baked = "b61f2973-e31d-4ee3-bdbd-eddef372177b";
  for (const [owner, claimed, id] of [
    ["other:appliance", expected, expected],
    ["det01:bundled", expected, expected],
    ["det01:appliance", expected, crypto.randomUUID()],
    ["det01:appliance", baked, baked],
  ] as const) {
    await Bun.write(join(plant.home, "detroit-owner"), `${owner}:${claimed}`);
    await Bun.write(join(plant.home, "miravo-id"), id);
    const result = plant.start("true");
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("ownership mismatch");
    expect(await Bun.file(marker).text()).toBe("existing");
  }
});
