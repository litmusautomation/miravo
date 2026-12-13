#!/usr/bin/env node
/**
 * Showcase stills for the public site. Drives Chromium through the console's Playwright install
 * against a dev UI and writes, per floor, into `packages/web/public/floors/`:
 *
 *   <id>.webp  the floor page at 1440 × 900, 2x, sidebar hidden (header, floor, inspector)
 *
 *   node .agents/skills/factory-visuals/scripts/media.mjs [template-id...]   (env BASE, default http://localhost:5173)
 *
 * Shoot from a fresh, no-auth engine with every template loaded (`miravo start -t <all> --seed
 * 20261004 --no-auth` under its own MIRAVO_HOME), aged at a high speed and set back to 1x, so the
 * counters read like a running plant and no natural fault chip is on screen. Check every shot.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const require = createRequire(join(ROOT, "packages/console/package.json"));
const { chromium } = require("@playwright/test");

const BASE = process.env.BASE ?? "http://localhost:5173";
const OUT = join(ROOT, "packages/web/public/floors");
const IDS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "smart-factory",
      "water-treatment",
      "commercial-building",
      "backup-power",
      "district-heating",
      "pharma-cleanroom",
      "proveit-kestrel-pharma",
    ];
mkdirSync(OUT, { recursive: true });

/** Re-encode a PNG screenshot as WebP in the page (Chromium's encoder; no image tooling needed). */
const toWebp = async (page, png) =>
  Buffer.from(
    await page.evaluate(async (src) => {
      const img = new Image();
      img.src = `data:image/png;base64,${src}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      c.getContext("2d").drawImage(img, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.88));
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    }, png.toString("base64")),
    "base64",
  );

const browser = await chromium.launch();
for (const id of IDS) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: "dark",
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/floor/${id}`);
  await page.addStyleTag({ content: '[data-slot="sidebar"]{display:none!important}' });
  const floor = page.getByRole("region", { name: "Factory floor" });
  await floor.waitFor();
  await page.mouse.move(1439, 899);
  await page.waitForTimeout(4000);
  const shell = await page.locator('[data-slot="sidebar-inset"]').boundingBox();
  writeFileSync(
    join(OUT, `${id}.webp`),
    await toWebp(page, await page.screenshot({ clip: shell })),
  );

  console.log(id);
  await ctx.close();
}
await browser.close();
