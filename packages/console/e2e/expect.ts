import { expect as bunExpect } from "bun:test";
import {
  chainText,
  EXPECT_TIMEOUT,
  Locator,
  type LocatorState,
  Page,
  type Pattern,
  POLL_MS,
} from "./page";

const matches = (actual: string, expected: Pattern, contains: boolean): boolean => {
  const clean = actual.replace(/\s+/g, " ").trim();
  if (expected instanceof RegExp) return expected.test(clean);
  return contains
    ? clean.includes(expected.replace(/\s+/g, " ").trim())
    : clean === expected.replace(/\s+/g, " ").trim();
};

type Verdict = { pass: boolean; note: string };
type Options = { timeout?: number };

async function pollVerdict(
  subject: string,
  name: string,
  negate: boolean,
  timeout: number,
  check: () => Promise<Verdict>,
): Promise<void> {
  const deadline = Date.now() + timeout;
  let last = "";
  for (;;) {
    let result: Verdict | undefined;
    try {
      result = await check();
      last = result.note;
    } catch (error) {
      last = (error as Error).message;
    }
    if (result && result.pass !== negate) return;
    if (Date.now() > deadline) {
      throw new Error(
        `expect(${subject})${negate ? ".not" : ""}.${name} failed after ${timeout}ms: ${last}`,
      );
    }
    await Bun.sleep(POLL_MS);
  }
}

class LocatorAssertions {
  private readonly subject: string;

  constructor(
    private readonly locator: Locator,
    private readonly negate = false,
  ) {
    this.subject = chainText(locator.chain);
  }

  get not(): LocatorAssertions {
    return new LocatorAssertions(this.locator, !this.negate);
  }

  private check(
    name: string,
    options: Options | undefined,
    test: (s: LocatorState) => Verdict,
    strictSingle = true,
  ): Promise<void> {
    return pollVerdict(
      this.subject,
      name,
      this.negate,
      options?.timeout ?? EXPECT_TIMEOUT,
      async () => {
        const state = await this.locator.state();
        if (strictSingle && state.count > 1) {
          throw new Error(`strict mode violation: resolved to ${state.count} elements`);
        }
        return test(state);
      },
    );
  }

  toBeVisible = (options?: Options) =>
    this.check("toBeVisible()", options, (s) => ({
      pass: s.count === 1 && s.visible[0] === true,
      note: `count=${s.count} visible=${s.visible.join(",")}`,
    }));
  toBeHidden = (options?: Options) =>
    this.check(
      "toBeHidden()",
      options,
      (s) => ({
        pass: s.count === 0 || s.visible.every((v) => !v),
        note: `count=${s.count} visible=${s.visible.join(",")}`,
      }),
      false,
    );
  toBeEnabled = (options?: Options) =>
    this.check("toBeEnabled()", options, (s) => ({
      pass: s.count === 1 && s.enabled[0] === true,
      note: `count=${s.count} enabled=${s.enabled.join(",")}`,
    }));
  toBeDisabled = (options?: Options) =>
    this.check("toBeDisabled()", options, (s) => ({
      pass: s.count === 1 && s.enabled[0] === false,
      note: `count=${s.count} enabled=${s.enabled.join(",")}`,
    }));
  toBeEditable = (options?: Options) =>
    this.check("toBeEditable()", options, (s) => ({
      pass: s.count === 1 && s.editable[0] === true,
      note: `count=${s.count}`,
    }));
  toBeChecked = (options?: Options) =>
    this.check("toBeChecked()", options, (s) => ({
      pass: s.count === 1 && s.checked[0] === true,
      note: `count=${s.count} checked=${s.checked.join(",")}`,
    }));
  toBeFocused = (options?: Options) =>
    this.check("toBeFocused()", options, (s) => ({
      pass: s.count === 1 && s.focused[0] === true,
      note: `count=${s.count} focused=${s.focused.join(",")}`,
    }));
  toHaveCount = (n: number, options?: Options) =>
    this.check(
      `toHaveCount(${n})`,
      options,
      (s) => ({ pass: s.count === n, note: `count=${s.count}` }),
      false,
    );
  toHaveText = (expected: Pattern | Pattern[], options?: Options) =>
    this.check(
      `toHaveText(${expected})`,
      options,
      (s) => ({
        pass: Array.isArray(expected)
          ? s.count === expected.length &&
            expected.every((e, i) => matches(s.text[i] as string, e, false))
          : s.count === 1 && matches(s.text[0] as string, expected, false),
        note: `text=${JSON.stringify(s.text)}`,
      }),
      !Array.isArray(expected),
    );
  toContainText = (expected: Pattern, options?: Options) =>
    this.check(`toContainText(${expected})`, options, (s) => ({
      pass: s.count === 1 && matches(s.text[0] as string, expected, true),
      note: `text=${JSON.stringify(s.text)}`,
    }));
  toHaveValue = (expected: Pattern, options?: Options) =>
    this.check(`toHaveValue(${expected})`, options, (s) => ({
      pass:
        s.count === 1 &&
        (expected instanceof RegExp
          ? expected.test(s.value[0] as string)
          : s.value[0] === expected),
      note: `value=${JSON.stringify(s.value)}`,
    }));
  toHaveAttribute = (name: string, expected?: Pattern, options?: Options) =>
    pollVerdict(
      this.subject,
      `toHaveAttribute(${name})`,
      this.negate,
      options?.timeout ?? EXPECT_TIMEOUT,
      async () => {
        const state = await this.locator.state();
        if (state.count !== 1) return { pass: false, note: `count=${state.count}` };
        const value = await this.locator.page.call<string | null>("attr", [
          this.locator.chain,
          name,
        ]);
        const pass =
          value !== null &&
          (expected === undefined ||
            (expected instanceof RegExp ? expected.test(value) : value === expected));
        return { pass, note: `value=${JSON.stringify(value)}, expected ${String(expected)}` };
      },
    );
  toBeInViewport = (options: Options & { ratio?: number } = {}) => this.viewport(options);
  private viewport(options: Options & { ratio?: number }): Promise<void> {
    return pollVerdict(
      this.subject,
      "toBeInViewport()",
      this.negate,
      options.timeout ?? EXPECT_TIMEOUT,
      async () => {
        const state = await this.locator.state();
        if (state.count !== 1) return { pass: false, note: `count=${state.count}` };
        const inside = await this.locator.page.call<boolean>("inViewport", [
          this.locator.chain,
          options.ratio ?? null,
        ]);
        return { pass: inside, note: `inViewport=${inside}` };
      },
    );
  }
}

class PageAssertions {
  constructor(
    private readonly page: Page,
    private readonly negate = false,
  ) {}
  get not() {
    return new PageAssertions(this.page, !this.negate);
  }
  async toHaveURL(expected: Pattern, options?: Options): Promise<void> {
    const want = expected instanceof RegExp ? expected : this.page.resolve(expected);
    const deadline = Date.now() + (options?.timeout ?? EXPECT_TIMEOUT);
    let url = "";
    for (;;) {
      url = await this.page.url().catch(() => url);
      const pass = want instanceof RegExp ? want.test(url) : url === want;
      if (pass !== this.negate) return;
      if (Date.now() > deadline)
        throw new Error(`toHaveURL failed: expected ${String(want)}, got ${url}`);
      await Bun.sleep(POLL_MS);
    }
  }
}

type PollMatchers = {
  [K in keyof ReturnType<typeof bunExpect>]: ReturnType<typeof bunExpect>[K];
};

function poll<T>(
  fn: () => T | Promise<T>,
  options: { timeout?: number } = {},
): PollMatchers & { not: PollMatchers } {
  const timeout = options.timeout ?? EXPECT_TIMEOUT;
  const build = (negate: boolean) =>
    new Proxy({} as PollMatchers, {
      get: (_, name: string) => {
        if (name === "not") return build(!negate);
        return async (...args: unknown[]) => {
          const deadline = Date.now() + timeout;
          for (;;) {
            let failure: unknown;
            try {
              const matcher = bunExpect(await fn()) as unknown as Record<
                string,
                (...a: unknown[]) => void
              > & { not: Record<string, (...a: unknown[]) => void> };
              (negate ? matcher.not : matcher)[name]?.(...args);
              return;
            } catch (error) {
              failure = error;
            }
            if (Date.now() > deadline) throw failure;
            await Bun.sleep(POLL_MS);
          }
        };
      },
    });
  return build(false) as PollMatchers & { not: PollMatchers };
}

export function expect(subject: Locator, message?: string): LocatorAssertions;
export function expect(subject: Page, message?: string): PageAssertions;
export function expect(subject: unknown, message?: string): ReturnType<typeof bunExpect>;
export function expect(subject: unknown): unknown {
  if (subject instanceof Locator) return new LocatorAssertions(subject);
  if (subject instanceof Page) return new PageAssertions(subject);
  return bunExpect(subject);
}
expect.poll = poll;
