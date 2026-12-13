#!/usr/bin/env node
/**
 * Headless checks of a live floor. Drives Chromium through the console's Playwright install against the
 * dev UI (Vite, where `window.__sf` exists) and prints one JSON report per probe. Exit 1 when any probe
 * finds a problem.
 *
 *   node .agents/skills/factory-visuals/scripts/probe.mjs <template-id> <probe...> [options]
 *
 * Probes: ready, faults, fly, origin, overflow, motion, freeze, remount, perf, shots, joints, all
 *   all = ready origin fly overflow freeze remount faults (the full gate; perf, motion, shots and
 *   joints are separate)
 *
 * Options:
 *   --base <url>       dev UI origin (default http://localhost:5173)
 *   --width <px>       viewport width (default 1440; run overflow and shots again at 390)
 *   --height <px>      viewport height (default 900)
 *   --seconds <n>      motion / freeze / perf duration (defaults 60 / 6 / 300)
 *   --speed <x>        sim speed during motion and perf, restored after (perf default 5)
 *   --assets <a,b>     limit faults / fly / overflow / shots to these asset ids
 *   --out <dir>        where shots and joint sheets go (default ./floor-shots)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as P from "./probes.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const GATE = ["ready", "origin", "fly", "overflow", "freeze", "remount", "faults"];
const KNOWN = new Set([...GATE, "motion", "perf", "shots", "joints"]);
const JOINT_PX = 56;
const JOINT_SCALE = 6;
const PER_SHEET = 12;
const NOISE_PX = 30;

function parse(argv) {
  const opts = { base: "http://localhost:5173", width: 1440, height: 900, out: "floor-shots" };
  const probes = [];
  let templateId = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      opts[a.slice(2)] = argv[++i];
    } else if (!templateId) templateId = a;
    else if (a === "all") probes.push(...GATE);
    else if (KNOWN.has(a)) probes.push(a);
    else fail(`Unknown probe '${a}'. Use one of: ${[...KNOWN].join(", ")}, all.`);
  }
  if (!templateId || !probes.length)
    fail("Usage: probe.mjs <template-id> <probe...|all> [--base url] [--width px] ...");
  return { templateId, probes, opts };
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

async function playwright() {
  const require = createRequire(join(ROOT, "packages/console/package.json"));
  try {
    const mod = await import(require.resolve("@playwright/test"));
    return mod.chromium ? mod : mod.default;
  } catch {
    fail(
      "Playwright is not installed for packages/console. Run `bun install`, then `cd packages/console && bunx playwright install chromium`.",
    );
  }
}

async function command(page, body) {
  return page.evaluate(
    (b) =>
      fetch("/api/commands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(b),
      }).then((r) => r.json()),
    body,
  );
}

async function withSpeed(page, speed, previous, run) {
  if (!speed || speed === previous) return run();
  await command(page, { type: "setSpeed", multiplier: speed });
  try {
    return await run();
  } finally {
    await command(page, { type: "setSpeed", multiplier: previous });
  }
}

async function freeze(page, seconds, opts) {
  const scene = page.locator(".floor-scene .floor-svg");
  await page.mouse.move(0, 0);
  await command(page, { type: "pause" });
  const still = await page.addStyleTag({
    content:
      ".floor-scene .sf-alarm[data-on], .floor-scene .sf-lamp[data-on], .floor-scene .animate-pulse { animation-play-state: paused !important; }",
  });
  try {
    await page.waitForTimeout(2500);
    await page.evaluate(P.watchStart);
    const a = (await scene.screenshot()).toString("base64");
    await page.waitForTimeout(seconds * 1000);
    const b = (await scene.screenshot()).toString("base64");
    const moved = await page.evaluate(P.watchStop);
    const diff = await page.evaluate(P.pixelDiff, { a, b });
    const writes = Object.entries(moved).map(
      ([owner, what]) => `${owner} written while paused: ${what.join(", ")}`,
    );
    if (diff.changed <= NOISE_PX)
      return { problems: writes, changedPx: diff.changed, movedWhilePaused: moved };
    const dir = resolve(opts.out);
    mkdirSync(dir, { recursive: true });
    const files = ["a", "b"].map((k) => join(dir, `freeze-${k}.png`));
    writeFileSync(files[0], Buffer.from(a, "base64"));
    writeFileSync(files[1], Buffer.from(b, "base64"));
    return {
      problems: [
        `${diff.changed} px changed while paused, within [x, y, w, h] ${JSON.stringify(diff.box)} of the floor`,
        ...writes,
      ],
      movedWhilePaused: moved,
      files,
    };
  } finally {
    await still.evaluate((el) => el.remove());
    await command(page, { type: "resume" });
  }
}

async function shots(page, ids, opts, templateId) {
  const dir = resolve(opts.out);
  mkdirSync(dir, { recursive: true });
  const files = [];
  const tag = `${templateId}-${opts.width}`;
  const scene = page.locator(".floor-scene");
  await page.evaluate(() => window.__sf.view.fit());
  await page.waitForTimeout(800);
  files.push(join(dir, `${tag}-page.png`));
  await page.screenshot({ path: files.at(-1) });
  files.push(join(dir, `${tag}-floor.png`));
  await scene.screenshot({ path: files.at(-1) });
  for (const id of ids) {
    await page.evaluate((a) => window.__sf.view.flyTo(a), id);
    await page.waitForTimeout(1800);
    files.push(join(dir, `${tag}-${id}.png`));
    await scene.screenshot({ path: files.at(-1) });
    await page.evaluate(() => {
      window.__sf.view.zoomIn();
      window.__sf.view.zoomIn();
    });
    await page.waitForTimeout(1200);
    files.push(join(dir, `${tag}-${id}-detail.png`));
    await scene.screenshot({ path: files.at(-1) });
  }
  await page.evaluate(() => window.__sf.view.fit());
  return { problems: [], files };
}

async function joints(browser, url, opts, templateId) {
  const dir = resolve(opts.out, `joints-${templateId}`);
  mkdirSync(dir, { recursive: true });
  const viewport = { width: Number(opts.width), height: Number(opts.height) };
  const page = await browser.newPage({ viewport, deviceScaleFactor: JOINT_SCALE });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".floor-svg [data-asset]", { timeout: 20_000 });
  await page.waitForTimeout(3500);
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.__sf.view.fit());
  await page.waitForTimeout(900);
  const pts = await page.evaluate(() => {
    const m = document.querySelector(".floor-svg").getScreenCTM();
    return (window.__sf.joints ?? []).map((j) => ({
      name: j.name,
      sx: m.a * j.x + m.c * j.y + m.e,
      sy: m.b * j.x + m.d * j.y + m.f,
    }));
  });
  for (const p of pts) {
    const clip = {
      x: p.sx - JOINT_PX / 2,
      y: p.sy - JOINT_PX / 2,
      width: JOINT_PX,
      height: JOINT_PX,
    };
    await page.screenshot({ path: join(dir, `${p.name}.png`), clip });
  }
  await page.close();
  const tile = 336;
  const sheet = (list) =>
    `<html><body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(4,${tile}px);gap:4px;font:14px monospace;color:#ff0">${list
      .map(
        (p) =>
          `<div style="position:relative"><img src="./${encodeURIComponent(p.name)}.png" width="${tile}" height="${tile}"/><div style="position:absolute;left:2px;top:2px;background:#000c">${p.name}</div><div style="position:absolute;left:${tile / 2 - 2}px;top:${tile / 2 - 2}px;width:4px;height:4px;background:#f0f"></div></div>`,
      )
      .join("")}</body></html>`;
  const files = [];
  const pg = await browser.newPage({ viewport: { width: 4 * (tile + 4), height: 3 * (tile + 4) } });
  for (let i = 0; i < pts.length; i += PER_SHEET) {
    const html = join(dir, `sheet-${i / PER_SHEET}.html`);
    writeFileSync(html, sheet(pts.slice(i, i + PER_SHEET)));
    await pg.goto(pathToFileURL(html).href);
    files.push(join(dir, `sheet-${i / PER_SHEET}.png`));
    await pg.screenshot({ path: files.at(-1), fullPage: true });
  }
  await pg.close();
  const problems = pts.length
    ? []
    : ["window.__sf.joints is empty: the floor entry must pass its pipes' joints"];
  return { problems, joints: pts.length, files };
}

async function main() {
  const { templateId, probes, opts } = parse(process.argv.slice(2));
  const { chromium } = await playwright();
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: Number(opts.width), height: Number(opts.height) },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const floorPath = `/floor/${encodeURIComponent(templateId)}`;
  let failed = false;
  try {
    await page.goto(new URL(floorPath, opts.base).href, { waitUntil: "domcontentloaded" });
    const facts = await page.evaluate(P.facts, templateId);
    if (facts.problems.length) {
      console.log(JSON.stringify({ probe: "facts", ...facts }, null, 2));
      process.exitCode = 1;
      return;
    }
    const only = opts.assets ? new Set(opts.assets.split(",")) : null;
    const assets = facts.assets.filter((a) => !only || only.has(a.id));
    const ids = assets.map((a) => a.id);
    await page.waitForSelector(".floor-svg [data-asset], main h1", { timeout: 20_000 });
    await page.waitForTimeout(3500);
    for (const name of probes) {
      const started = Date.now();
      let result;
      switch (name) {
        case "ready":
          result = await page.evaluate(
            P.ready,
            facts.assets.map((a) => a.id),
          );
          break;
        case "faults":
          result = await page.evaluate(P.faults, { assets, settleMs: 1800 });
          break;
        case "fly":
          result = await page.evaluate(P.fly, { ids, settleMs: 1800 });
          break;
        case "origin":
          result = await page.evaluate(P.origin);
          break;
        case "overflow":
          result = await page.evaluate(P.overflow, { ids, settleMs: 900 });
          break;
        case "motion":
          result = await withSpeed(page, Number(opts.speed ?? 0), facts.speed, () =>
            page.evaluate(P.motion, { seconds: Number(opts.seconds ?? 60) }),
          );
          result.signals = await page.evaluate(P.signals, ids);
          break;
        case "freeze":
          result = await freeze(page, Number(opts.seconds ?? 6), opts);
          break;
        case "remount":
          result = await page.evaluate(P.remount, { floorPath });
          break;
        case "perf":
          result = await withSpeed(page, Number(opts.speed ?? 5), facts.speed, () =>
            page.evaluate(P.perf, { seconds: Number(opts.seconds ?? 300), sampleSeconds: 30 }),
          );
          break;
        case "shots":
          result = await shots(page, ids, opts, templateId);
          break;
        case "joints":
          result = await joints(browser, new URL(floorPath, opts.base).href, opts, templateId);
          break;
        default:
          throw new Error(`Unhandled probe ${name}`);
      }
      failed ||= result.problems.length > 0;
      console.log(
        JSON.stringify(
          { probe: name, seconds: Math.round((Date.now() - started) / 1000), ...result },
          null,
          2,
        ),
      );
    }
    if (errors.length) {
      failed = true;
      console.log(
        JSON.stringify({ probe: "console", problems: [...new Set(errors)].slice(0, 20) }, null, 2),
      );
    }
  } finally {
    await browser.close();
  }
  if (failed) process.exitCode = 1;
}

await main();
