/**
 * Page-side floor probes. Each runs inside the floor page through Playwright's `page.evaluate`,
 * so it must be self-contained: no imports, no closures over this module. Each returns
 * `{ problems: string[], ...data }`; an empty `problems` is a pass.
 *
 * They rely on the shared floor surface: `.floor-scene` > `svg.floor-svg`, `[data-asset]` groups,
 * `[data-alarm="<id>"][data-on]` halos, the alarm chips (`.floor-scene ul button`), `[data-rt]`
 * runtime nodes, and the dev-only `window.__sf` handle (`view`, `select`).
 */

/** Template, asset and fault facts the sweep needs, read from the admin API. */
export async function facts(templateId) {
  const [templates, state] = await Promise.all([
    fetch("/api/templates").then((r) => r.json()),
    fetch("/api/state").then((r) => r.json()),
  ]);
  const template = templates.find((t) => t.templateId === templateId);
  if (!template)
    return {
      problems: [`Template '${templateId}' is not loaded. Load it from the Catalog first.`],
    };
  const faultsOf = new Map(state.models.map((m) => [m.name, m.faultNames ?? []]));
  const owned = new Set(template.assetIds);
  const assets = state.assets
    .filter((a) => owned.has(a.id))
    .map((a) => ({
      id: a.id,
      model: a.model,
      path: a.browsePath,
      faults: faultsOf.get(a.model) ?? [],
    }));
  return { problems: [], speed: state.config?.timeMultiplier ?? 1, assets };
}

/** The floor mounted, drew every engine asset of the template, drives every gauge, and shows no notice. */
export function ready(assetIds) {
  const problems = [];
  const svg = document.querySelector(".floor-svg");
  if (!svg) {
    const notice = document.querySelector("main h1")?.textContent ?? "(no heading)";
    return { problems: [`No floor svg. Page shows: ${notice}`] };
  }
  if (!window.__sf)
    problems.push(
      "window.__sf is missing: probe a dev build (Vite on :5173), not the prod bundle.",
    );
  const drawn = new Set([...svg.querySelectorAll("[data-asset]")].map((g) => g.dataset.asset));
  for (const id of assetIds)
    if (!drawn.has(id)) problems.push(`Engine asset ${id} has no [data-asset] group on the floor.`);
  for (const id of assetIds)
    if (!svg.querySelector(`[data-alarm="${id}"]`))
      problems.push(`Engine asset ${id} has no [data-alarm] halo.`);
  for (const el of svg.querySelectorAll("[data-unwired]"))
    problems.push(
      `Gauge ${el.dataset.needle ?? `bar ${el.dataset.bar}`} has no rule driving it: it rests at 0.`,
    );
  return { problems, drawn: [...drawn] };
}

/**
 * Every fault of every asset: chip and halo appear while active, both clear after. The engine raises
 * faults on its own too, so what was already showing before a trigger is the baseline, not a leftover.
 */
export async function faults({ assets, settleMs }) {
  const post = (body) =>
    fetch("/api/commands", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const svg = document.querySelector(".floor-svg");
  const chips = () =>
    [...document.querySelectorAll(".floor-scene ul button")].map((b) => b.textContent ?? "");
  const halo = (id) => Boolean(svg.querySelector(`[data-alarm="${id}"][data-on]`));
  const problems = [];
  let checked = 0;
  for (const { id, faults: names } of assets)
    for (const fault of names) {
      checked++;
      const before = new Set(chips());
      const litBefore = halo(id);
      const on = await post({ type: "triggerFault", assetId: id, fault });
      if (!on.success) {
        problems.push(`${id} ${fault}: trigger failed (${on.message ?? "no message"})`);
        continue;
      }
      await sleep(settleMs);
      const label = fault.replace(/_/g, " ");
      const chip = chips().some((c) => c.includes(label));
      const lit = halo(id);
      const off = await post({ type: "clearFault", assetId: id, fault });
      await sleep(settleMs);
      const left = chips().filter((c) => !before.has(c)).length;
      const stillLit = halo(id) && !litBefore;
      if (!chip) problems.push(`${id} ${fault}: no alarm chip while active`);
      if (!lit)
        problems.push(`${id} ${fault}: alarm halo [data-alarm="${id}"] not lit while active`);
      if (!off.success)
        problems.push(`${id} ${fault}: clear failed (${off.message ?? "no message"})`);
      if (left) problems.push(`${id} ${fault}: ${left} chip(s) left after clear`);
      if (stillLit) problems.push(`${id} ${fault}: halo still lit after clear`);
    }
  return { problems, checked };
}

/** Fly to each asset: it lands centred and wholly inside the frame. */
export async function fly({ ids, settleMs }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const svg = document.querySelector(".floor-svg");
  const frame = document.querySelector(".floor-scene").getBoundingClientRect();
  const problems = [];
  const landed = {};
  for (const id of ids) {
    window.__sf.view.flyTo(id);
    await sleep(settleMs);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const g of svg.querySelectorAll(`[data-asset="${id}"]`)) {
      const b = g.getBoundingClientRect();
      if (!b.width) continue;
      x0 = Math.min(x0, b.left);
      y0 = Math.min(y0, b.top);
      x1 = Math.max(x1, b.right);
      y1 = Math.max(y1, b.bottom);
    }
    const cx = ((x0 + x1) / 2 - frame.left) / frame.width;
    const cy = ((y0 + y1) / 2 - frame.top) / frame.height;
    const inside =
      x0 >= frame.left - 1 &&
      x1 <= frame.right + 1 &&
      y0 >= frame.top - 1 &&
      y1 <= frame.bottom + 1;
    landed[id] = { cx: +cx.toFixed(2), cy: +cy.toFixed(2), inside };
    if (Math.abs(cx - 0.5) > 0.12 || Math.abs(cy - 0.5) > 0.12)
      problems.push(`${id}: off-centre at (${cx.toFixed(2)}, ${cy.toFixed(2)})`);
    if (!inside) problems.push(`${id}: clipped by the frame after fly-to`);
    window.__sf.view.fit();
    await sleep(600);
  }
  return { problems, landed };
}

/** Nodes that would sit at their layer origin and stretch bounds: empty paths, unplaced particles. */
export function origin() {
  const svg = document.querySelector(".floor-svg");
  const visible = (e) => {
    const cs = getComputedStyle(e);
    return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0.01;
  };
  const describe = (e) => {
    const owner = e.closest("[data-asset]")?.getAttribute("data-asset") ?? "scenery";
    return `${owner}: <${e.tagName} class="${e.getAttribute("class") ?? ""}">`;
  };
  const problems = [];
  for (const e of svg.querySelectorAll('path[d=""], path:not([d])'))
    if (visible(e)) problems.push(`${describe(e)} has no geometry but is displayed`);
  for (const e of svg.querySelectorAll("circle:not([cx]), ellipse:not([cx])"))
    if (visible(e)) problems.push(`${describe(e)} is displayed before it was placed`);
  const suspects = [];
  for (const e of svg.querySelectorAll("[data-asset] *")) {
    if (!(e instanceof SVGGraphicsElement) || e.tagName === "g" || !visible(e)) continue;
    let b;
    try {
      b = e.getBBox();
    } catch {
      continue;
    }
    if (b.width === 0 && b.height === 0) continue;
    if (b.x > -1 && b.y > -1 && b.x < 30 && b.y < 30)
      suspects.push(`${describe(e)} at (${Math.round(b.x)}, ${Math.round(b.y)})`);
  }
  return { problems, suspects: suspects.slice(0, 20) };
}

/** No horizontal overflow on the page, with nothing and with each asset selected. */
export async function overflow({ ids, settleMs }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (label) => {
    const vw = document.documentElement.clientWidth;
    const out = [];
    if (document.scrollingElement.scrollWidth > vw + 1)
      out.push(
        `${label}: page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`,
      );
    for (const e of document.querySelectorAll("main *")) {
      if (e.closest("svg")) continue;
      const r = e.getBoundingClientRect();
      if (r.width && r.right > vw + 1) {
        out.push(
          `${label}: <${e.tagName.toLowerCase()} class="${String(e.className).slice(0, 60)}"> ends at ${Math.round(r.right)} > ${vw}`,
        );
        break;
      }
    }
    return out;
  };
  const problems = [...check("no selection")];
  for (const id of ids) {
    window.__sf.select(id);
    await sleep(settleMs);
    problems.push(...check(id));
  }
  window.__sf.select(null);
  return { problems };
}

/** Count attribute, text and child changes per asset for `seconds`: which parts the runtime moves. */
export async function motion({ seconds }) {
  const svg = document.querySelector(".floor-svg");
  const counts = {};
  const ignore = new Set(["data-hover", "data-selected", "viewBox"]);
  const observer = new MutationObserver((records) => {
    for (const m of records) {
      if (m.type === "attributes" && ignore.has(m.attributeName)) continue;
      const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!node || node === svg) continue;
      const owner = node.closest("[data-asset]")?.getAttribute("data-asset") ?? "scenery";
      counts[owner] = (counts[owner] ?? 0) + 1;
    }
  });
  observer.observe(svg, { attributes: true, characterData: true, childList: true, subtree: true });
  await new Promise((r) => setTimeout(r, seconds * 1000));
  observer.disconnect();
  return { problems: [], changesPerAsset: counts };
}

/** Run signals of each asset (the members that say whether it moves), keyed by id. */
export async function signals(ids) {
  const keys = ["running", "speed_feedback", "availability_state", "level_percent", "flow_rate"];
  const out = {};
  for (const id of ids) {
    const detail = await fetch(`/api/assets/${encodeURIComponent(id)}`).then((r) => r.json());
    const row = {};
    for (const k of keys) {
      const v = detail.members?.[k]?.value;
      if (v !== undefined) row[k] = typeof v === "number" ? +v.toFixed(2) : v;
    }
    out[id] = row;
  }
  return out;
}

/**
 * Start recording visible, value-changing mutations per asset (paired with `watchStop`). Writes of an
 * unchanged value and repositioned hidden particles are not motion and are skipped.
 */
export function watchStart() {
  const svg = document.querySelector(".floor-svg");
  const moved = {};
  const ignore = new Set(["data-hover", "data-selected", "viewBox"]);
  const shown = (el) => {
    for (let e = el; e && e !== svg; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.02)
        return false;
    }
    return true;
  };
  const observer = new MutationObserver((records) => {
    for (const m of records) {
      if (
        m.type === "attributes" &&
        (ignore.has(m.attributeName) || m.oldValue === m.target.getAttribute(m.attributeName))
      )
        continue;
      if (m.type === "childList") continue;
      const node = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!node || node === svg || !shown(node)) continue;
      const owner = node.closest("[data-asset]")?.getAttribute("data-asset") ?? "scenery";
      const cls = node.getAttribute("class");
      const what = `${node.tagName}${cls ? `.${cls.split(" ")[0]}` : ""}@${m.attributeName ?? m.type}`;
      moved[owner] ??= new Set();
      moved[owner].add(what);
    }
  });
  observer.observe(svg, {
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    subtree: true,
  });
  window.__probeWatch = { observer, moved };
}

export function watchStop() {
  const w = window.__probeWatch;
  w.observer.disconnect();
  delete window.__probeWatch;
  return Object.fromEntries(Object.entries(w.moved).map(([k, v]) => [k, [...v].slice(0, 8)]));
}

/** Pixels that differ between two same-size PNGs (base64), and their bounding box in CSS px. */
export async function pixelDiff({ a, b }) {
  const load = (src) =>
    new Promise((ok, no) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = no;
      img.src = `data:image/png;base64,${src}`;
    });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const read = (img) => {
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    return g.getImageData(0, 0, img.width, img.height).data;
  };
  const da = read(ia);
  const db = read(ib);
  let n = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < da.length; i += 4) {
    if (
      Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) <
      6
    )
      continue;
    n++;
    const p = i / 4;
    const x = p % ia.width;
    const y = (p - x) / ia.width;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { changed: n, box: n ? [x0, y0, x1 - x0 + 1, y1 - y0 + 1] : null };
}

/** Leave the floor and come back inside the SPA: runtime nodes are not left behind or doubled. */
export async function remount({ floorPath }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const go = (path) => {
    history.pushState({}, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  };
  const count = () => ({
    rt: document.querySelectorAll(".floor-svg [data-rt]").length,
    groups: document.querySelectorAll(".floor-svg [data-asset]").length,
  });
  await sleep(2000);
  const before = count();
  go("/");
  await sleep(1500);
  const away = document.querySelectorAll(".floor-svg").length;
  go(floorPath);
  await sleep(4000);
  const after = count();
  const problems = [];
  if (away) problems.push("The floor svg is still mounted after leaving the route.");
  if (after.groups !== before.groups)
    problems.push(`[data-asset] groups ${before.groups} -> ${after.groups} after remount`);
  if (after.rt > before.rt * 1.1 + 5)
    problems.push(`[data-rt] nodes grew ${before.rt} -> ${after.rt} after remount`);
  if (!window.__sf)
    problems.push("window.__sf missing after remount: the runtime did not restart.");
  return { problems, before, after };
}

/** Frame cost, DOM size and runtime nodes over time at a raised sim speed. */
export async function perf({ seconds, sampleSeconds }) {
  const rows = [];
  let last = performance.now();
  let frames = 0;
  let sum = 0;
  let long = 0;
  let worst = 0;
  const t0 = performance.now();
  let next = t0 + sampleSeconds * 1000;
  while (performance.now() - t0 < seconds * 1000) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = performance.now();
    const d = now - last;
    last = now;
    frames++;
    sum += d;
    if (d > 50) long++;
    worst = Math.max(worst, d);
    if (now >= next) {
      rows.push({
        s: Math.round((now - t0) / 1000),
        avgMs: +(sum / frames).toFixed(1),
        long,
        worstMs: Math.round(worst),
        nodes: document.getElementsByTagName("*").length,
        rt: document.querySelectorAll("[data-rt]").length,
      });
      frames = 0;
      sum = 0;
      long = 0;
      worst = 0;
      next += sampleSeconds * 1000;
    }
  }
  const problems = [];
  const first = rows[0];
  const end = rows.at(-1);
  if (first && end && end.nodes > first.nodes * 1.02)
    problems.push(`DOM grew ${first.nodes} -> ${end.nodes} nodes`);
  if (first && end && end.rt > first.rt)
    problems.push(`[data-rt] nodes grew ${first.rt} -> ${end.rt}`);
  for (const r of rows)
    if (r.avgMs > 20) problems.push(`slow frames at ${r.s}s: ${r.avgMs} ms average`);
  return { problems, rows };
}
