#!/usr/bin/env node
/**
 * Showcase stills for the public site. Drives Chrome through the agent-browser CLI against a dev UI and writes, per floor, into `packages/web/public/floors/`:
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
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Browser } from "./browser.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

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

/** Re-encode a PNG screenshot as WebP in the page (Chrome's encoder; no image tooling needed). */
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
    }, png),
    "base64",
  );

for (const id of IDS) {
  const page = new Browser({ width: 1440, height: 900, scale: 2, dark: true });
  try {
    await page.goto(`${BASE}/floor/${id}`);
    await page.addStyle('[data-slot="sidebar"]{display:none!important}');
    await page.waitForSelector('[aria-label="Factory floor"]');
    await page.mouseMove(1439, 899);
    await page.sleep(4000);
    writeFileSync(
      join(OUT, `${id}.webp`),
      await toWebp(page, await page.screenshotBase64('[data-slot="sidebar-inset"]')),
    );
    console.log(id);
  } finally {
    await page.close();
  }
}
