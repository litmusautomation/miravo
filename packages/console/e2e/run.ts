import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Page } from "./page";
import { type Stack, startStack } from "./stack";

const anonymousSpecs = new Set(["anonymous", "factory-lifecycle", "factory-edge"]);
const here = new URL("./", import.meta.url).pathname;
const consoleRoot = new URL("../", import.meta.url).pathname;
const ci = Boolean(process.env.CI);
const retries = Number(process.env.E2E_RETRIES ?? (ci ? 2 : 0));
const concurrency = Number(process.env.E2E_CONCURRENCY ?? (ci ? 2 : 4));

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
      env: { ...process.env, ...env, E2E_STACK: anonymousSpecs.has(spec) ? "anonymous" : "admin" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { spec, code, output: out + err };
}

async function runPlaywright(): Promise<number> {
  const proc = Bun.spawn(["bunx", "playwright", "test"], {
    cwd: consoleRoot,
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}

async function main(): Promise<number> {
  const work = mkdtempSync(join(tmpdir(), "miravo-e2e-run-"));
  const reportDir = process.env.E2E_REPORT_DIR ?? join(consoleRoot, "e2e-report");
  rmSync(reportDir, { recursive: true, force: true });
  mkdirSync(reportDir, { recursive: true });
  const stacks: Stack[] = [];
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
    stacks.push(admin);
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
    stacks.push(anonymous);
    const authState = join(work, "admin.json");
    await login(admin.consoleUrl, authState);

    const env = {
      E2E_CONSOLE_URL: admin.consoleUrl,
      E2E_ADMIN_URL: admin.adminUrl,
      E2E_ANON_CONSOLE_URL: anonymous.consoleUrl,
      E2E_ANON_ADMIN_URL: anonymous.adminUrl,
      E2E_AUTH_STATE: authState,
    };
    const queue = [...specs];
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        for (let spec = queue.shift(); spec; spec = queue.shift()) {
          const outcome = await runSpec(spec, env, reportDir);
          outcomes.push(outcome);
          if (outcome.code !== 0) console.log(`\n=== ${spec} FAILED ===\n${outcome.output}`);
          else console.log(`ok   ${spec}  ${(outcome.output.match(/\d+ pass/) ?? [""])[0]}`);
        }
      }),
    );
    const failed = outcomes.filter((o) => o.code !== 0);
    console.log(`\n${outcomes.length - failed.length}/${outcomes.length} spec files passed`);
    if (failed.length > 0)
      console.log(`failed: ${failed.map((f) => f.spec).join(", ")}\n${admin.logs().slice(-3000)}`);
    const playwrightCode =
      filters.length === 0 || filters.some((f) => "plant-kit-clock".includes(f))
        ? await runPlaywright()
        : 0;
    return failed.length > 0 || playwrightCode !== 0 ? 1 : 0;
  } finally {
    await Promise.all(stacks.map((s) => s.stop()));
    rmSync(work, { recursive: true, force: true });
  }
}

process.exitCode = await main();
