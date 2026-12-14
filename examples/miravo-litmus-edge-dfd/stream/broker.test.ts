import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function config(file: string) {
  const broker = z.looseObject({ environment: z.record(z.string(), z.string()) });
  return z
    .object({ services: z.object({ redpanda: broker }) })
    .parse(Bun.YAML.parse(readFileSync(join(import.meta.dir, file), "utf8"))).services.redpanda;
}

test("only the appliance overlay publishes Kafka, with required host and private key file", () => {
  const base = config("../compose-stream.yml");
  expect(base.profiles).toEqual(["streaming"]);
  expect(base.ports).toBeUndefined();
  expect(base.environment.STREAM_PROJECT).toStartWith("${COMPOSE_PROJECT_NAME:?");
  expect(base.volumes).toContainEqual({
    type: "bind",
    source: expect.stringMatching(/^\$\{STREAM_KEYS:\?/),
    target: "/run/stream-keys",
    read_only: true,
    bind: { create_host_path: false },
  });
  const lab = config("publish.yml");
  expect(lab.environment.STREAM_HOST).toStartWith("${DETROIT_HOST:?");
  expect(lab.ports).toEqual([expect.stringMatching(/^\$\{DETROIT_HOST:\?[^}]+\}:19092:19092$/)]);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "detroit-broker-"));
  roots.push(root);
  mkdirSync(`${root}/data`);
  const script = readFileSync(join(import.meta.dir, "broker.sh"), "utf8")
    .replaceAll("/var/lib/redpanda/data", `${root}/data`)
    .replaceAll("/run/stream-keys", `${root}/keys`);
  writeFileSync(`${root}/broker`, script);
  const admin = "a".repeat(64);
  const edge = "b".repeat(64);
  writeFileSync(`${root}/keys`, `${admin}\n${edge}\n`);
  writeFileSync(
    `${root}/rpk`,
    `#!/bin/sh
set -eu
cd "$ROOT"
echo "$*" >>args
topic=det01.incidents.v1
case "$*" in
  'redpanda start '*) printf '%s\\0' "$@" >listeners; echo "$*";;
  'topic list')
    if [ "$RPK_USER" = detroitEdge ]; then [ ! -f wrong ] && [ "$RPK_PASS" = "$(tail -1 keys)" ] || exit 1; fi
    echo 'NAME PARTITIONS REPLICAS'
    echo 'other 1 1'
    if [ -f topic ]; then echo "$topic 1 1"; fi;;
  'topic create det01.incidents.v1 '*) [ ! -f topic ]; touch topic;;
  'topic describe det01.incidents.v1 -p') echo "0 1 0 [1] 0 \${HIGH:-0}";;
  'topic describe det01.incidents.v1 -c') echo "retention.ms \${RETENTION:-86400000}"; echo 'retention.bytes 134217728'; echo "cleanup.policy \${POLICY:-delete}";;
  'security user list') echo USER; echo detroitAdmin; if [ -f user ]; then echo detroitEdge; fi;;
  'security acl list'*) echo 'PRINCIPAL HOST RESOURCE-TYPE RESOURCE-NAME RESOURCE-PATTERN-TYPE OPERATION PERMISSION ERROR'; if [ -f acl ]; then cat acl; fi;;
  'security acl create '*) [ ! -f interrupt ]; for op in WRITE DESCRIBE; do echo "User:detroitEdge * TOPIC $topic LITERAL $op ALLOW"; done >acl;;
  *) exit 2;;
esac
`,
  );
  writeFileSync(
    `${root}/curl`,
    `#!/bin/sh
set -eu
cd "$ROOT"
echo "$*" >>args
[ ! -f user ]
read -r body
case "$body" in *detroitEdge*"$(tail -1 keys)"*) touch user;; *) exit 1;; esac
`,
  );
  for (const command of ["rpk", "curl"]) chmodSync(`${root}/${command}`, 0o700);
  function run(cmd: string, options: Record<string, string> = {}) {
    const result = Bun.spawnSync(["sh", `${root}/broker`, ...(cmd ? [cmd] : [])], {
      env: { PATH: `${root}:${Bun.env.PATH}`, ROOT: root, STREAM_PROJECT: "demo", ...options },
    });
    const output = `${result.stdout}${result.stderr}`;
    const args = existsSync(`${root}/args`) ? readFileSync(`${root}/args`, "utf8") : "";
    for (const key of [admin, edge]) expect(output + args).not.toContain(key);
    return result.exitCode === 0 ? output : `failed: ${output}`;
  }
  return { root, run };
}

test("refuses unowned or invalid state before starting or administering the broker", () => {
  const { root, run } = fixture();
  expect(run("")).toContain("Choose");
  expect(run("start", { STREAM_PROJECT: "" })).toStartWith("failed:");
  expect(run("init")).toStartWith("failed:");
  const marker = `${root}/data/.detroit-project`;
  writeFileSync(`${root}/owner`, "demo\n");
  symlinkSync(`${root}/owner`, marker);
  expect(run("start")).toStartWith("failed:");
  rmSync(marker);
  writeFileSync(`${root}/data/existing`, "");
  expect(run("start")).toStartWith("failed:");
  writeFileSync(marker, "other\n");
  for (const cmd of ["start", "init", "rpk"]) expect(run(cmd)).toContain("Wrong stream volume");
  expect(existsSync(`${root}/args`)).toBe(false);
});

test("rejects invalid passwords and addresses and confines auxiliary listeners to loopback", () => {
  const { root, run } = fixture();
  for (const STREAM_HOST of ["0.0.0.0", "1.2.3.256", "1.2", "hostname"])
    expect(run("start", { STREAM_HOST })).toContain("IPv4");
  for (const STREAM_HOST of ["", "192.0.2.1"]) {
    const output = run("start", { STREAM_HOST });
    if (STREAM_HOST) expect(output).toContain("lab://192.0.2.1:19092");
    else expect(output).not.toContain("19092");
    const argv = readFileSync(`${root}/listeners`, "utf8").split("\0");
    for (const [flag, address] of [
      ["--pandaproxy-addr", "127.0.0.1:8082"],
      ["--schema-registry-addr", "127.0.0.1:8081"],
      ["--rpc-addr", "127.0.0.1:33145"],
      ["--advertise-rpc-addr", "127.0.0.1:33145"],
    ]) {
      expect(argv.flatMap((arg, i) => (arg === flag ? [argv[i + 1]] : []))).toEqual([address]);
    }
    const admin = argv.indexOf("redpanda.admin=[{address: 127.0.0.1, port: 9644}]");
    expect(argv[admin - 1]).toBe("--set");
  }
  writeFileSync(`${root}/keys`, `${"a".repeat(64)}\n`.repeat(2));
  expect(run("start")).toContain("distinct");
});

test("retries after topic creation only when the empty topic has the expected retention", () => {
  const { root, run } = fixture();
  expect(run("start")).toContain("redpanda start");
  writeFileSync(`${root}/topic`, "");
  for (const POLICY of ["compact", "compact,delete"]) {
    expect(run("init", { POLICY })).toContain("cleanup");
    expect(existsSync(`${root}/user`)).toBe(false);
    expect(existsSync(`${root}/acl`)).toBe(false);
    expect(readFileSync(`${root}/args`, "utf8")).not.toMatch(/topic (create|alter-config|delete)/);
  }
  expect(run("init", { RETENTION: "0" })).toContain("Conflicting topic retention");
  expect(existsSync(`${root}/user`)).toBe(false);
  expect(run("init")).not.toStartWith("failed:");
  expect(existsSync(`${root}/acl`)).toBe(true);
});

test("resumes after user creation without resetting credentials, topic or unrelated grants", () => {
  const { root, run } = fixture();
  expect(run("start")).toContain("redpanda start");
  writeFileSync(`${root}/interrupt`, "");
  expect(run("init")).toStartWith("failed:");
  expect(existsSync(`${root}/user`)).toBe(true);
  rmSync(`${root}/interrupt`);
  expect(run("init")).not.toStartWith("failed:");
  const args = readFileSync(`${root}/args`, "utf8");
  expect(args).toMatch(/topic create det01\.incidents\.v1 .* -c cleanup\.policy=delete\b/);
  expect(args).toContain(
    "--allow-principal User:detroitEdge --operation write --operation describe --topic det01.incidents.v1",
  );
  expect(run("init")).not.toStartWith("failed:");
  expect(run("init", { HIGH: "1" })).toContain("topic");
  writeFileSync(`${root}/wrong`, "");
  expect(run("init")).toContain("detroitEdge");
  rmSync(`${root}/wrong`);
  writeFileSync(`${root}/acl`, "User:detroitEdge * TOPIC other LITERAL READ ALLOW\n");
  expect(run("init")).toContain("ACL");
  expect(readFileSync(`${root}/acl`, "utf8")).toContain("other");
});
