import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, type SessionOptions } from "./session";

export const ACTION_TIMEOUT = 5_000;
export const EXPECT_TIMEOUT = 5_000;
export const POLL_MS = 100;
const STABLE_MS = 80;
const SETTLE_BUDGET_MS = 2_000;
const MIN_CALL_MS = 1_000;
type Rect = { x: number; y: number; width: number; height: number };

export type Pattern = string | RegExp;
type Matcher = { text: string; exact?: boolean } | { re: string; flags: string };
type Step = Record<string, unknown> & { k: string };
type Chain = Step[];

const matcher = (value: Pattern, exact?: boolean): Matcher =>
  value instanceof RegExp ? { re: value.source, flags: value.flags } : { text: value, exact };

export const chainText = (chain: Chain) => JSON.stringify(chain).slice(0, 160);

async function until<T>(
  timeoutMs: number,
  what: string,
  attempt: (remainingMs: number) => Promise<{ done: boolean; value?: T; note?: string }>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let note = "";
  for (;;) {
    try {
      const result = await attempt(Math.max(deadline - Date.now(), MIN_CALL_MS));
      if (result.done) return result.value as T;
      note = result.note ?? note;
    } catch (error) {
      note = (error as Error).message;
    }
    if (Date.now() > deadline)
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for ${what}${note ? `: ${note}` : ""}`,
      );
    await Bun.sleep(POLL_MS);
  }
}

export interface LocatorState {
  count: number;
  visible: boolean[];
  enabled: boolean[];
  editable: boolean[];
  checked: boolean[];
  text: string[];
  inner: string[];
  value: string[];
  focused: boolean[];
}

export class Locator {
  constructor(
    readonly page: Page,
    readonly chain: Chain,
  ) {}

  private extend(step: Step): Locator {
    return new Locator(this.page, [...this.chain, step]);
  }

  locator(selector: string): Locator {
    return this.extend({ k: "css", s: selector });
  }
  getByRole(role: string, options: RoleOptions = {}): Locator {
    const { name, exact, includeHidden, ...states } = options;
    return this.extend({
      k: "role",
      role,
      ...(name === undefined ? {} : { name: matcher(name, exact) }),
      ...(includeHidden ? { hidden: true } : {}),
      ...states,
    });
  }
  getByText(text: Pattern, options: { exact?: boolean } = {}): Locator {
    return this.extend({ k: "text", m: matcher(text, options.exact) });
  }
  getByLabel(text: Pattern, options: { exact?: boolean } = {}): Locator {
    return this.extend({ k: "label", m: matcher(text, options.exact) });
  }
  getByPlaceholder(text: Pattern, options: { exact?: boolean } = {}): Locator {
    return this.extend({ k: "attr", name: "placeholder", m: matcher(text, options.exact) });
  }
  getByTitle(text: Pattern, options: { exact?: boolean } = {}): Locator {
    return this.extend({ k: "attr", name: "title", m: matcher(text, options.exact) });
  }
  filter(options: {
    has?: Locator;
    hasNot?: Locator;
    hasText?: Pattern;
    hasNotText?: Pattern;
  }): Locator {
    return this.extend({
      k: "filter",
      ...(options.has ? { has: options.has.chain } : {}),
      ...(options.hasNot ? { hasNot: options.hasNot.chain } : {}),
      ...(options.hasText === undefined ? {} : { hasText: matcher(options.hasText) }),
      ...(options.hasNotText === undefined ? {} : { hasNotText: matcher(options.hasNotText) }),
    });
  }
  first(): Locator {
    return this.extend({ k: "nth", i: 0 });
  }
  last(): Locator {
    return this.extend({ k: "nth", i: -1 });
  }
  nth(i: number): Locator {
    return this.extend({ k: "nth", i });
  }
  or(other: Locator): Locator {
    return new Locator(this.page, [{ k: "union", chains: [this.chain, other.chain] }]);
  }

  async state(): Promise<LocatorState> {
    return this.page.call<LocatorState>("state", [this.chain]);
  }
  async count(): Promise<number> {
    return this.page.call<number>("count", [this.chain]);
  }
  async all(): Promise<Locator[]> {
    const n = await this.count();
    return Array.from({ length: n }, (_, i) => this.nth(i));
  }
  async isVisible(): Promise<boolean> {
    const state = await this.state();
    return state.visible.length === 1 && state.visible[0] === true;
  }
  async isEnabled(): Promise<boolean> {
    return (await this.single()).enabled;
  }
  async isDisabled(): Promise<boolean> {
    return !(await this.single()).enabled;
  }
  private async single() {
    const state = await this.state();
    if (state.count > 1)
      throw new Error(
        `strict mode violation: ${chainText(this.chain)} resolved to ${state.count} elements`,
      );
    if (state.count === 0) throw new Error(`no element for ${chainText(this.chain)}`);
    return {
      visible: state.visible[0] as boolean,
      enabled: state.enabled[0] as boolean,
      editable: state.editable[0] as boolean,
      checked: state.checked[0] as boolean,
      text: state.text[0] as string,
      inner: state.inner[0] as string,
      value: state.value[0] as string,
      focused: state.focused[0] as boolean,
    };
  }
  async textContent(): Promise<string> {
    return until(ACTION_TIMEOUT, `element ${chainText(this.chain)}`, async () => {
      const state = await this.state();
      if (state.count === 1) return { done: true, value: state.text[0] as string };
      return { done: false, note: `${state.count} elements` };
    });
  }
  async innerText(): Promise<string> {
    return until(ACTION_TIMEOUT, `element ${chainText(this.chain)}`, async () => {
      const state = await this.state();
      return state.count === 1 ? { done: true, value: state.inner[0] as string } : { done: false };
    });
  }
  async inputValue(): Promise<string> {
    return (await this.single()).value;
  }
  async getAttribute(name: string): Promise<string | null> {
    return until(ACTION_TIMEOUT, `element ${chainText(this.chain)}`, async () => {
      const state = await this.state();
      if (state.count !== 1) return { done: false, note: `${state.count} elements` };
      return { done: true, value: await this.page.call<string | null>("attr", [this.chain, name]) };
    });
  }
  async boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> {
    return this.page.call("box", [this.chain]);
  }
  async evaluate<R, A = undefined>(
    fn: (el: Element, arg: A) => R | Promise<R>,
    arg?: A,
  ): Promise<R> {
    return this.page.script<R>(
      `(${fn})(window.__e2e.one(${JSON.stringify(this.chain)}), ${JSON.stringify(arg ?? null)})`,
    );
  }
  async evaluateAll<R, A = undefined>(
    fn: (els: Element[], arg: A) => R | Promise<R>,
    arg?: A,
  ): Promise<R> {
    return this.page.script<R>(
      `(${fn})(window.__e2e.all(${JSON.stringify(this.chain)}), ${JSON.stringify(arg ?? null)})`,
    );
  }
  async waitFor(
    options: { state?: "visible" | "hidden" | "attached" | "detached"; timeout?: number } = {},
  ): Promise<void> {
    const wanted = options.state ?? "visible";
    await until(
      options.timeout ?? ACTION_TIMEOUT,
      `${chainText(this.chain)} to be ${wanted}`,
      async () => {
        const state = await this.state();
        const visible = state.count === 1 && state.visible[0] === true;
        const ok =
          wanted === "visible"
            ? visible
            : wanted === "hidden"
              ? !visible
              : wanted === "attached"
                ? state.count > 0
                : state.count === 0;
        return { done: ok, note: `count=${state.count}` };
      },
    );
  }

  private async target<T>(
    action: (selector: string, budgetMs: number) => Promise<T>,
    timeout = ACTION_TIMEOUT,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    const settleUntil = Date.now() + SETTLE_BUDGET_MS;
    const id = await until<string>(
      timeout,
      `${chainText(this.chain)} to be actionable`,
      async (budgetMs) => {
        const check = await this.page.call<{ ok: boolean; why?: string; rect?: Rect }>(
          "actionable",
          [this.chain],
          budgetMs,
        );
        if (!check.ok) return { done: false, note: check.why };
        await Bun.sleep(STABLE_MS);
        if (settleUntil > Date.now() && !(await this.page.call<boolean>("settled", [], budgetMs)))
          return { done: false, note: "page is still changing" };
        const again = await this.page.call<{ ok: boolean; why?: string; rect?: Rect }>(
          "actionable",
          [this.chain],
          budgetMs,
        );
        if (!again.ok || JSON.stringify(again.rect) !== JSON.stringify(check.rect))
          return { done: false, note: "element is not stable" };
        return { done: true, value: await this.page.call<string>("tag", [this.chain], budgetMs) };
      },
    );
    try {
      const budget = Math.min(ACTION_TIMEOUT, Math.max(deadline - Date.now(), MIN_CALL_MS));
      return await action(`[data-e2e-target="${id}"]`, budget);
    } finally {
      await this.page.call("untag", [id], MIN_CALL_MS).catch(() => undefined);
    }
  }
  async click(options: { timeout?: number } = {}): Promise<void> {
    await this.target(
      (selector, budget) => this.page.session.run(["click", selector], budget),
      options.timeout,
    );
  }
  async hover(): Promise<void> {
    await this.target((selector, budget) => this.page.session.run(["hover", selector], budget));
  }
  async fill(text: string): Promise<void> {
    await this.target((selector, budget) =>
      this.page.session.run(["fill", selector, text], budget),
    );
  }
  async focus(): Promise<void> {
    await this.target((selector, budget) => this.page.session.run(["focus", selector], budget));
  }
  async press(key: string): Promise<void> {
    await this.target(async (selector, budget) => {
      await this.page.session.run(["focus", selector], budget);
      await this.page.session.run(["press", key], budget);
    });
  }
}

interface RoleOptions {
  name?: Pattern;
  exact?: boolean;
  level?: number;
  selected?: boolean;
  checked?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  includeHidden?: boolean;
}

export interface ApiResponse {
  readonly status: number;
  ok(): boolean;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export interface PageOptions extends Omit<SessionOptions, "initScripts"> {
  readonly baseURL: string;
  readonly viewport?: { width: number; height: number };
}

export class Page {
  readonly session: Session;
  readonly baseURL: string;
  private launched = false;
  private readonly cookieless: boolean;
  private viewport: { width: number; height: number };
  private readonly initScripts: string[] = [];
  private scriptDir: string | undefined;

  constructor(options: PageOptions) {
    this.session = new Session({ ...options, initScripts: this.initScripts });
    this.baseURL = options.baseURL;
    this.cookieless = options.state === undefined;
    this.viewport = options.viewport ?? { width: 1280, height: 720 };
  }

  resolve(path: string): string {
    return /^[a-z][a-z0-9+.-]*:/i.test(path) ? path : new URL(path, this.baseURL).toString();
  }

  private async launch(): Promise<void> {
    if (this.launched) return;
    this.launched = true;
    await this.session.run(
      ["set", "viewport", String(this.viewport.width), String(this.viewport.height)],
      30_000,
    );
  }

  async call<T>(method: string, args: unknown[], timeoutMs?: number): Promise<T> {
    return this.script<T>(`window.__e2e.${method}(...${JSON.stringify(args)})`, timeoutMs);
  }

  async script<T>(expression: string, timeoutMs?: number): Promise<T> {
    await this.launch();
    return this.session.evaluate<T>(`(async () => ${expression})()`, timeoutMs);
  }

  addInitScript<A = undefined>(fn: (arg: A) => void, arg?: A): void {
    if (this.launched) throw new Error("addInitScript must run before the first navigation");
    this.scriptDir ??= mkdtempSync(join(tmpdir(), "miravo-e2e-init-"));
    const file = join(this.scriptDir, `init-${this.initScripts.length}.js`);
    writeFileSync(file, `(${fn.toString()})(${JSON.stringify(arg ?? null)});`);
    this.initScripts.push(file);
  }

  addInitScriptFile(file: string): void {
    if (this.launched) throw new Error("addInitScriptFile must run before the first navigation");
    this.initScripts.push(file);
  }

  async waitForFunction(fn: () => unknown, timeoutMs = 10_000): Promise<void> {
    await until(timeoutMs, "function to return a truthy value", async () => ({
      done: Boolean(await this.evaluate(fn)),
    }));
  }

  readonly request = {
    get: (path: string) => this.api("GET", path),
    post: (path: string, options: { data?: unknown } = {}) => this.api("POST", path, options.data),
    delete: (path: string) => this.api("DELETE", path),
  };

  private async api(method: string, path: string, data?: unknown): Promise<ApiResponse> {
    const cookies = this.cookieless
      ? []
      : (((await this.session.run(["cookies", "get"])).cookies ?? []) as {
          name: string;
          value: string;
        }[]);
    const response = await fetch(this.resolve(path), {
      method,
      headers: {
        cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
        ...(data === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      ok: () => response.ok,
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  }

  async goto(path: string): Promise<void> {
    await this.launch();
    await this.session.run(["open", this.resolve(path)], 30_000);
  }
  async reload(): Promise<void> {
    await this.session.run(["reload"], 30_000);
  }
  async url(): Promise<string> {
    await this.launch();
    return String((await this.session.run(["get", "url"])).url);
  }
  async evaluate<R, A = undefined>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    return this.script<R>(`(${fn})(${JSON.stringify(arg ?? null)})`);
  }
  async waitForTimeout(ms: number): Promise<void> {
    await Bun.sleep(ms);
  }
  async setViewportSize(size: { width: number; height: number }): Promise<void> {
    this.viewport = size;
    if (!this.launched) return;
    await this.session.run(["set", "viewport", String(size.width), String(size.height)]);
  }
  async clearCookies(): Promise<void> {
    await this.session.run(["cookies", "clear"]);
  }
  readonly keyboard = {
    press: async (key: string) => {
      await this.session.run(["press", key], ACTION_TIMEOUT);
    },
  };

  locator(selector: string): Locator {
    return new Locator(this, []).locator(selector);
  }
  getByRole(role: string, options?: RoleOptions): Locator {
    return new Locator(this, []).getByRole(role, options);
  }
  getByText(text: Pattern, options?: { exact?: boolean }): Locator {
    return new Locator(this, []).getByText(text, options);
  }
  getByLabel(text: Pattern, options?: { exact?: boolean }): Locator {
    return new Locator(this, []).getByLabel(text, options);
  }
  getByPlaceholder(text: Pattern, options?: { exact?: boolean }): Locator {
    return new Locator(this, []).getByPlaceholder(text, options);
  }
  getByTitle(text: Pattern, options?: { exact?: boolean }): Locator {
    return new Locator(this, []).getByTitle(text, options);
  }

  async close(): Promise<void> {
    await this.session.close();
    if (this.scriptDir) rmSync(this.scriptDir, { recursive: true, force: true });
  }
}
