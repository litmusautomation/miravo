#!/usr/bin/env node
/**
 * Headless checks of a live floor. Drives Chrome through the agent-browser CLI against the dev UI (Vite,
 * where `window.__sf` exists) and prints one JSON report per probe. Exit 1 when any probe finds a problem.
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
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Browser } from "./browser.mjs";
import * as P from "./probes.mjs";

const GATE = ["ready", "origin", "fly", "overflow", "freeze", "remount", "faults"];
const KNOWN = new Set([...GATE, "motion", "perf", "shots", "joints"]);
const JOINT_PX = 56;
const JOINT_SCALE = 6;
const PER_SHEET = 12;
const NOISE_PX = 30;
const EVAL_MARGIN_MS = 120_000;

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
  if (opts.seconds !== undefined) seconds(opts, 0);
  if (!templateId || !probes.length)
    fail("Usage: probe.mjs <template-id> <probe...|all> [--base url] [--width px] ...");
  return { templateId, probes, opts };
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

function seconds(opts, fallback) {
  const value = opts.seconds === undefined ? fallback : Number(opts.seconds);
  if (!Number.isFinite(value) || value <= 0)
    fail(
      `--seconds must be a positive number, got '${opts.seconds}'. Use for example --seconds 60.`,
    );
  return value;
}

const sample = (page, fn, arg) => page.evaluate(fn, arg, arg.seconds * 1000 + EVAL_MARGIN_MS);

async function sendCommand(page, body) {
  return page.evaluate(
    (b) =>
      fetch("/api/commands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(b),
      }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })),
    body,
  );
}

async function command(page, body) {
  let reply;
  try {
    reply = await sendCommand(page, body);
  } catch (error) {
    if (body.type === "pause") {
      await page.waitForSelector("body");
      if ((await engineState(page)) === "paused") await command(page, { type: "resume" });
    }
    throw error;
  }
  if (reply.status >= 400 || !reply.body?.success)
    throw new Error(
      `Engine command '${body.type}' failed (HTTP ${reply.status}): ${reply.body?.message ?? "no JSON reply"}`,
    );
  return reply.body;
}

const engineState = (page) =>
  page.evaluate(() =>
    fetch("/api/metrics")
      .then((r) => r.json())
      .then((m) => m.core.state),
  );

async function withSpeed(page, speed, previous, run) {
  if (!speed || speed === previous) return run();
  try {
    await command(page, { type: "setSpeed", multiplier: speed });
    return await run();
  } finally {
    await command(page, { type: "setSpeed", multiplier: previous });
  }
}

export async function freeze(page, seconds, opts) {
  const scene = ".floor-scene .floor-svg";
  let removeStill;
  let paused = false;
  try {
    const initial = await engineState(page);
    if (initial !== "running" && initial !== "paused")
      throw new Error(`Engine is '${initial}'; start or resume it before the freeze probe.`);
    await page.mouseMove(0, 0);
    if (initial === "running") {
      await command(page, { type: "pause" });
      paused = true;
    }
    removeStill = await page.addStyle(
      ".floor-scene .sf-alarm[data-on], .floor-scene .sf-lamp[data-on], .floor-scene .animate-pulse { animation-play-state: paused !important; }",
    );
    await page.sleep(2500);
    await page.evaluate(P.watchStart);
    const a = await page.screenshotBase64(scene);
    await page.sleep(seconds * 1000);
    const b = await page.screenshotBase64(scene);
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
    try {
      await removeStill?.();
    } finally {
      if (paused) await command(page, { type: "resume" });
    }
  }
}

async function shots(page, ids, opts, templateId) {
  const dir = resolve(opts.out);
  mkdirSync(dir, { recursive: true });
  const files = [];
  const tag = `${templateId}-${opts.width}`;
  await page.evaluate(() => window.__sf.view.fit());
  await page.sleep(800);
  files.push(join(dir, `${tag}-page.png`));
  await page.screenshot(files.at(-1));
  files.push(join(dir, `${tag}-floor.png`));
  await page.screenshot(files.at(-1), ".floor-scene");
  for (const id of ids) {
    await page.evaluate((a) => window.__sf.view.flyTo(a), id);
    await page.sleep(1800);
    files.push(join(dir, `${tag}-${id}.png`));
    await page.screenshot(files.at(-1), ".floor-scene");
    await page.evaluate(() => {
      window.__sf.view.zoomIn();
      window.__sf.view.zoomIn();
    });
    await page.sleep(1200);
    files.push(join(dir, `${tag}-${id}-detail.png`));
    await page.screenshot(files.at(-1), ".floor-scene");
  }
  await page.evaluate(() => window.__sf.view.fit());
  return { problems: [], files };
}

async function joints(url, opts, templateId) {
  const dir = resolve(opts.out, `joints-${templateId}`);
  mkdirSync(dir, { recursive: true });
  const view = new Browser({
    width: Number(opts.width),
    height: Number(opts.height),
    scale: JOINT_SCALE,
  });
  const full = join(dir, "viewport.png");
  let pts;
  try {
    await view.goto(url);
    await view.waitForSelector(".floor-svg [data-asset]");
    await view.sleep(3500);
    await view.mouseMove(0, 0);
    await view.evaluate(() => window.__sf.view.fit());
    await view.sleep(900);
    pts = await view.evaluate(() => {
      const m = document.querySelector(".floor-svg").getScreenCTM();
      return (window.__sf.joints ?? []).map((j) => ({
        name: j.name,
        sx: m.a * j.x + m.c * j.y + m.e,
        sy: m.b * j.x + m.d * j.y + m.f,
      }));
    });
    await view.screenshot(full);
  } finally {
    await view.close();
  }
  const tile = JOINT_PX * JOINT_SCALE;
  const cell = (p, i) =>
    `<div style="position:relative"><div id="j${i}" style="width:${tile}px;height:${tile}px;background:url('./viewport.png') ${-(p.sx - JOINT_PX / 2) * JOINT_SCALE}px ${-(p.sy - JOINT_PX / 2) * JOINT_SCALE}px / ${Number(opts.width) * JOINT_SCALE}px ${Number(opts.height) * JOINT_SCALE}px no-repeat"></div><div style="position:absolute;left:2px;top:2px;background:#000c">${p.name}</div><div style="position:absolute;left:${tile / 2 - 2}px;top:${tile / 2 - 2}px;width:4px;height:4px;background:#f0f"></div></div>`;
  const sheet = (list, offset) =>
    `<html><body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(4,${tile}px);gap:4px;font:14px monospace;color:#ff0">${list.map((p, i) => cell(p, offset + i)).join("")}</body></html>`;
  const files = [];
  const sheets = new Browser({ width: 4 * (tile + 4), height: 3 * (tile + 4) });
  try {
    for (let i = 0; i < pts.length; i += PER_SHEET) {
      const html = join(dir, `sheet-${i / PER_SHEET}.html`);
      writeFileSync(html, sheet(pts.slice(i, i + PER_SHEET), i));
      await sheets.goto(pathToFileURL(html).href);
      files.push(join(dir, `sheet-${i / PER_SHEET}.png`));
      await sheets.screenshot(files.at(-1), "body");
      for (const [k, p] of pts.slice(i, i + PER_SHEET).entries())
        await sheets.screenshot(join(dir, `${p.name}.png`), `#j${i + k}`);
    }
  } finally {
    await sheets.close();
  }
  const problems = pts.length
    ? []
    : ["window.__sf.joints is empty: the floor entry must pass its pipes' joints"];
  return { problems, joints: pts.length, files };
}

async function main() {
  const { templateId, probes, opts } = parse(process.argv.slice(2));
  const page = new Browser({ width: Number(opts.width), height: Number(opts.height) });
  const floorPath = `/floor/${encodeURIComponent(templateId)}`;
  let failed = false;
  try {
    await page.goto(new URL(floorPath, opts.base).href);
    const facts = await page.evaluate(P.facts, templateId);
    if (facts.problems.length) {
      console.log(JSON.stringify({ probe: "facts", ...facts }, null, 2));
      process.exitCode = 1;
      return;
    }
    const only = opts.assets ? new Set(opts.assets.split(",")) : null;
    const assets = facts.assets.filter((a) => !only || only.has(a.id));
    const ids = assets.map((a) => a.id);
    await page.waitForSelector(".floor-svg [data-asset], main h1");
    await page.sleep(3500);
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
            sample(page, P.motion, { seconds: seconds(opts, 60) }),
          );
          result.signals = await page.evaluate(P.signals, ids);
          break;
        case "freeze":
          result = await freeze(page, seconds(opts, 6), opts);
          break;
        case "remount":
          result = await page.evaluate(P.remount, { floorPath });
          break;
        case "perf":
          result = await withSpeed(page, Number(opts.speed ?? 5), facts.speed, () =>
            sample(page, P.perf, { seconds: seconds(opts, 300), sampleSeconds: 30 }),
          );
          break;
        case "shots":
          result = await shots(page, ids, opts, templateId);
          break;
        case "joints":
          result = await joints(new URL(floorPath, opts.base).href, opts, templateId);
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
    const errors = await page.pageErrors();
    if (errors.length) {
      failed = true;
      console.log(
        JSON.stringify({ probe: "console", problems: [...new Set(errors)].slice(0, 20) }, null, 2),
      );
    }
  } finally {
    await page.close();
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  await main();
