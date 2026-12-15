import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onRelease } from "./fixtures";
import type { Page } from "./page";

const FAKED = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "Date",
  "performance",
];

declare global {
  interface Window {
    __clock: { tick(ms: number): void };
  }
}

/** Freezes the page's clock at `now` before any page script runs; time moves only through `runFor`. */
export async function installClock(page: Page, now: Date) {
  const dir = mkdtempSync(join(tmpdir(), "plant-clock-"));
  onRelease(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "entry.js");
  writeFileSync(
    entry,
    `import { install } from ${JSON.stringify(Bun.resolveSync("@sinonjs/fake-timers", import.meta.dir))};
window.__clock = install({ now: ${now.getTime()}, toFake: ${JSON.stringify(FAKED)} });`,
  );
  const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife" });
  if (!built.success) throw new Error(built.logs.join("\n"));
  const script = join(dir, "clock.js");
  writeFileSync(script, await (built.outputs[0] as Blob).text());
  page.addInitScriptFile(script);
  return { runFor: (ms: number) => page.evaluate((delta) => window.__clock.tick(delta), ms) };
}
