#!/usr/bin/env node
const opts = { api: "http://localhost:8080", seconds: "60" };
let templateId = "";
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) opts[a.slice(2)] = process.argv[++i];
  else templateId ||= a;
}
const api = opts.api;
const seconds = Number(opts.seconds);

if (!templateId) {
  console.error("Usage: inventory.mjs <template-id> [--seconds 60] [--api http://localhost:8080]");
  process.exit(2);
}

const get = (path) =>
  fetch(new URL(path, api)).then((r) => {
    if (!r.ok) throw new Error(`GET ${path} -> ${r.status}. Is the engine running (bun run dev)?`);
    return r.json();
  });

const templates = await get("/api/templates");
const template = templates.find((t) => t.templateId === templateId);
if (!template) {
  console.error(
    `Template '${templateId}' is not loaded (loaded: ${templates.map((t) => t.templateId).join(", ") || "none"}). ` +
      `Load it: POST ${api}/api/commands {"type":"loadTemplate","templatePath":"${templateId}"}`,
  );
  process.exit(1);
}

const state = await get("/api/state");
const faultsOf = new Map(state.models.map((m) => [m.name, m.faultNames ?? []]));
const summaries = new Map(state.assets.map((a) => [a.id, a]));
const detail = () =>
  Promise.all(template.assetIds.map((id) => get(`/api/assets/${encodeURIComponent(id)}`)));

const first = await detail();
await new Promise((r) => setTimeout(r, seconds * 1000));
const second = await detail();

const show = (v) => (typeof v === "number" ? +v.toFixed(3) : v);
console.log(
  `# ${template.templateName} (${templateId}): ${template.assetIds.length} assets, engine speed ${state.config?.timeMultiplier ?? "?"}x, sampled ${seconds}s apart\n`,
);
for (const [i, a] of first.entries()) {
  const b = second[i];
  const s = summaries.get(a.id);
  const [, , area = "", line = ""] = s?.browsePath ?? a.browsePath ?? [];
  const params = Object.entries(a.parameters ?? {})
    .map(([k, p]) => `${k}=${show(p.value)}${p.unit ? ` ${p.unit}` : ""}`)
    .join(", ");
  const inputs = Object.entries(a.inputs ?? {})
    .map(([k, v]) => `${k} <- ${JSON.stringify(v)}`)
    .join(", ");
  console.log(
    `## ${a.id}  model=${a.assetType}  area=${area}  line=${line}  stage=${a.lifecycleStage}  faults now=[${a.activeFaults.join(", ")}]`,
  );
  console.log(`params: ${params || "-"}`);
  console.log(`inputs: ${inputs || "- (no inputs wired from other assets)"}`);
  console.log(`faults: ${(faultsOf.get(a.assetType) ?? []).join(", ") || "-"}`);
  const rows = [];
  for (const [name, m] of Object.entries(a.members)) {
    if (m.meta?.kind === "property") continue;
    const v0 = show(m.value);
    const v1 = show(b.members[name]?.value);
    const unit = m.meta?.unit ? ` ${m.meta.unit}` : "";
    rows.push(`${v0 === v1 ? " " : "~"} ${name} = ${v0} -> ${v1}${unit}`);
  }
  console.log(`${rows.join("\n")}\n`);
}
