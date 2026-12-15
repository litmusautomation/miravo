import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Page } from "./page";
import { haltStacks, startStack } from "./stack";

const anonymousSpecs = new Set(["anonymous", "factory-lifecycle", "factory-edge"]);
const mutatingSpecs = new Set([
  "asset-detail-resync",
  "runtime-actions",
  "factory-edge",
  "factory-lifecycle",
]);
const here = fileURLToPath(new URL("./", import.meta.url));
const consoleRoot = fileURLToPath(new URL("../", import.meta.url));
const ci = Boolean(process.env.CI);
const retries = Number(process.env.E2E_RETRIES ?? (ci ? 2 : 0));
const concurrency = Number(process.env.E2E_CONCURRENCY ?? (ci ? 2 : 4));
const children = new Set<Bun.Subprocess>();
let work = "";
let cancelled = false;

const filters = process.argv.slice(2);
const specs = readdirSync(here)
  .filter((file) => file.endsWith(".spec.ts"))
  .map((file) => file.replace(/\.spec\.ts$/, ""))
  .filter((name) => filters.length === 0 || filters.some((f) => name.includes(f)))
  .sort();

async function login(consoleUrl: string, stateFile: string): Promise<void> {
  const page = new Page({ baseURL: consoleUrl });
  try {
    await page.goto("/login");
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("admin");
    await page.getByRole("button", { name: /log in/i }).click();
    const skip = page.getByRole("button", { name: /skip for now/i });
    const deadline = Date.now() + 15_000;
    while (new URL(await page.url()).pathname === "/login") {
      if (await skip.isVisible()) await skip.click();
      if (Date.now() > deadline) throw new Error("admin login did not finish");
      await Bun.sleep(200);
    }
    await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 15_000 });
    await page.session.run(["state", "save", stateFile]);
  } finally {
    await page.close();
  }
}

interface Outcome {
  readonly spec: string;
  readonly code: number;
  readonly output: string;
}

async function runSpec(
  spec: string,
  env: Record<string, string>,
  reportDir: string,
): Promise<Outcome> {
  const proc = Bun.spawn(
    [
      "bun",
      "test",
      `./e2e/${spec}.spec.ts`,
      "--timeout",
      "60000",
      ...(retries > 0 ? ["--retry", String(retries)] : []),
      "--reporter=junit",
      `--reporter-outfile=${join(reportDir, `${spec}.xml`)}`,
    ],
    {
      cwd: consoleRoot,
      env: {
        ...process.env,
        ...env,
        TMPDIR: join(work, "tmp"),
        E2E_ARTIFACT_DIR: reportDir,
        E2E_STACK: anonymousSpecs.has(spec) ? "anonymous" : "admin",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  children.add(proc);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).finally(() => children.delete(proc));
  return { spec, code, output: out + err };
}

async function terminateChildren(): Promise<void> {
  const running = [...children];
  for (const child of running) child.kill("SIGTERM");
  await Promise.race([Promise.all(running.map((c) => c.exited)), Bun.sleep(15_000)]);
  for (const child of running) if (child.exitCode === null) child.kill("SIGKILL");
  await Promise.all(running.map((c) => c.exited));
}

let cleaning: Promise<void> | undefined;
function cleanup(): Promise<void> {
  cleaning ??= (async () => {
    cancelled = true;
    await terminateChildren();
    await haltStacks();
    rmSync(work, { recursive: true, force: true });
  })();
  return cleaning;
}

function cancelOnSignal(): void {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (cancelled) return;
      void cleanup().finally(() => process.exit(130));
    });
  }
}

function fail(message: string): number {
  console.error(message);
  return 1;
}

async function main(): Promise<number> {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    return fail(
      `E2E_CONCURRENCY must be a whole number of at least 1, got "${process.env.E2E_CONCURRENCY}". Unset it or set it to 2.`,
    );
  if (specs.length === 0)
    return fail(
      `No spec file matches ${filters.length ? `"${filters.join(" ")}"` : "e2e/*.spec.ts"}. Run \`bun run e2e\` with no filter or a part of a file name such as "assets".`,
    );
  work = mkdtempSync(join(tmpdir(), "miravo-e2e-run-"));
  mkdirSync(join(work, "tmp"));
  const reportParent = process.env.E2E_REPORT_DIR ?? join(consoleRoot, "e2e-report");
  mkdirSync(reportParent, { recursive: true });
  const reportDir = mkdtempSync(join(reportParent, "run-"));
  console.log(`JUnit reports: ${reportDir}`);
  cancelOnSignal();
  try {
    const admin = await startStack({
      anonymous: false,
      ports: {
        admin: [8076, 8176],
        console: [5174, 5274],
        opcua: [4841, 4941],
        mqtt: [1884, 1984],
        modbus: [8502, 8602],
      },
    });
    const anonymous = await startStack({
      anonymous: true,
      ports: {
        admin: [8177, 8277],
        console: [5275, 5375],
        opcua: [4942, 5042],
        mqtt: [1985, 2085],
        modbus: [8603, 8703],
      },
    });
    const authState = join(work, "admin.json");
    await login(admin.consoleUrl, authState);

    const env = {
      E2E_CONSOLE_URL: admin.consoleUrl,
      E2E_ADMIN_URL: admin.adminUrl,
      E2E_ANON_CONSOLE_URL: anonymous.consoleUrl,
      E2E_ANON_ADMIN_URL: anonymous.adminUrl,
      E2E_AUTH_STATE: authState,
    };
    const outcomes: Outcome[] = [];
    const runAll = (names: string[], workers: number) => {
      const queue = [...names];
      return Promise.all(
        Array.from({ length: Math.min(workers, queue.length) }, async () => {
          for (let spec = queue.shift(); spec && !cancelled; spec = queue.shift()) {
            const outcome = await runSpec(spec, env, reportDir);
            outcomes.push(outcome);
            if (outcome.code !== 0) console.log(`\n=== ${spec} FAILED ===\n${outcome.output}`);
            else console.log(`ok   ${spec}  ${(outcome.output.match(/\d+ pass/) ?? [""])[0]}`);
          }
        }),
      );
    };
    await runAll(
      specs.filter((spec) => !mutatingSpecs.has(spec)),
      concurrency,
    );
    await runAll(
      specs.filter((spec) => mutatingSpecs.has(spec)),
      1,
    );
    const failed = outcomes.filter((o) => o.code !== 0);
    console.log(`\n${outcomes.length - failed.length}/${specs.length} spec files passed`);
    if (outcomes.length !== specs.length) return fail("Not every selected spec file ran.");
    if (failed.length > 0)
      console.log(`failed: ${failed.map((f) => f.spec).join(", ")}\n${admin.logs().slice(-3000)}`);
    return failed.length > 0 ? 1 : 0;
  } finally {
    await cleanup();
  }
}

process.exitCode = await main();
