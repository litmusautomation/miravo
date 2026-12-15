import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe as bunDescribe,
  test as bunTest,
} from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Gateway, startGateway } from "./gateway";
import { Page } from "./page";

export const stack = {
  consoleUrl: process.env.E2E_CONSOLE_URL ?? "",
  anonConsoleUrl: process.env.E2E_ANON_CONSOLE_URL ?? "",
  adminUrl: process.env.E2E_ADMIN_URL ?? "",
  anonAdminUrl: process.env.E2E_ANON_ADMIN_URL ?? "",
  authState: process.env.E2E_AUTH_STATE ?? "",
};

interface Use {
  anonymous: boolean;
  authenticated: boolean;
  gateway: boolean;
}

let use: Use = {
  anonymous: process.env.E2E_STACK === "anonymous",
  authenticated: true,
  gateway: false,
};
let currentGateway: Gateway | undefined;
let current: Page | undefined;
let testName = "";
const extras: Page[] = [];

export function newPage(options: Partial<Use> = {}): Page {
  const settings = { ...use, ...options };
  const consoleUrl = settings.anonymous ? stack.anonConsoleUrl : stack.consoleUrl;
  if (settings.gateway) currentGateway ??= startGateway(consoleUrl);
  return new Page({
    baseURL: currentGateway && settings.gateway ? currentGateway.url : consoleUrl,
    ...(settings.authenticated && !settings.anonymous ? { state: stack.authState } : {}),
  });
}

function currentPage(): Page {
  current ??= newPage();
  return current;
}

const releases = new Set<() => void>();

export function onRelease(cleanup: () => void): void {
  releases.add(cleanup);
}

async function saveDiagnostics(error: unknown): Promise<void> {
  const dir = process.env.E2E_ARTIFACT_DIR;
  if (!dir || !current) return;
  const spec = basename(process.argv.find((arg) => arg.endsWith(".spec.ts")) ?? "spec");
  const file = `${`${spec}-${testName}`.replace(/[^a-z0-9]+/gi, "-").slice(0, 100)}-${Date.now()}.txt`;
  const report = `${error instanceof Error ? error.message : String(error)}\n${await current.diagnostics()}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), report);
}

async function release(): Promise<void> {
  for (const cleanup of releases) cleanup();
  releases.clear();
  const pages = [current, ...extras.splice(0)];
  current = undefined;
  await Promise.all(pages.map((page) => page?.close()));
  currentGateway?.close();
  currentGateway = undefined;
}

export interface Context {
  clearCookies(): Promise<void>;
  newPage(): Page;
}
interface Fixtures {
  page: Page;
  request: Page["request"];
  context: Context;
  gateway: Gateway;
}
type Body = (fixtures: Fixtures) => Promise<void> | void;

function fixtures(): Fixtures {
  const page = currentPage();
  return {
    page,
    request: page.request,
    get gateway(): Gateway {
      if (!currentGateway)
        throw new Error("test.use({ gateway: true }) is required to use the gateway");
      return currentGateway;
    },
    context: {
      clearCookies: () => page.clearCookies(),
      newPage: () => {
        const extra = newPage();
        extras.push(extra);
        return extra;
      },
    },
  };
}

const TIMEOUT_MS = 60_000;

function test(name: string, body: Body, timeoutMs = TIMEOUT_MS) {
  return bunTest(
    name,
    async () => {
      testName = name;
      try {
        await body(fixtures());
      } catch (error) {
        await saveDiagnostics(error).catch(() => undefined);
        throw error;
      } finally {
        await release();
      }
    },
    timeoutMs,
  );
}

test.describe = (name: string, body: () => void) => bunDescribe(name, body);
test.beforeEach = (body: Body) =>
  beforeEach(async () => {
    try {
      await body(fixtures());
    } catch (error) {
      await saveDiagnostics(error).catch(() => undefined);
      await release();
      throw error;
    }
  });
test.afterEach = (body: () => Promise<void> | void) => afterEach(body);
test.use = (options: Partial<Use>) => {
  let saved = use;
  beforeAll(() => {
    saved = use;
    use = { ...use, ...options };
  });
  afterAll(() => {
    use = saved;
  });
};

export { test };
