import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
const { bootTemplate, builtinTemplatePath } = await import(
  resolve(ROOT, "tests/validation/template-stack.ts")
);

const opts: Record<string, string> = {
  hours: "48",
  every: "3600",
  seed: "7",
  watch: "level_percent,inflow_rate,outflow_rate,flow_rate,speed_feedback",
};
let templateId = "";
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i] ?? "";
  if (a.startsWith("--")) opts[a.slice(2)] = process.argv[++i] ?? "";
  else templateId ||= a;
}
if (!templateId) {
  console.error(
    "Usage: simulate.ts <template-id> [--hours 48] [--every 3600] [--seed 7] [--watch a,b]",
  );
  process.exit(2);
}

const stack = await bootTemplate(builtinTemplatePath(templateId), {
  seed: Number(opts.seed),
  timeMultiplier: 1,
});
const watch = (opts.watch ?? "").split(",").filter(Boolean);
const ids: string[] = [...stack.graph.getNodes().keys()];
const read = (id: string, member: string): number => {
  try {
    return stack.read(id, member);
  } catch {
    return Number.NaN;
  }
};
const series = ids.flatMap((id) =>
  watch
    .filter((m) => Number.isFinite(read(id, m)))
    .map((member) => ({ id, member, min: Infinity, max: -Infinity, sum: 0, zero: 0 })),
);

const total = Number(opts.hours) * 3600;
const every = Number(opts.every);
const short = (id: string): string => id.replace(`${templateId}-`, "");
console.log(`# ${templateId}: ${ids.length} assets, ${opts.hours} h, seed ${opts.seed}\n`);
for (let t = 1; t <= total; t++) {
  stack.scheduler.tick();
  for (const s of series) {
    const v = read(s.id, s.member);
    s.min = Math.min(s.min, v);
    s.max = Math.max(s.max, v);
    s.sum += v;
    if (Math.abs(v) < 1e-6) s.zero++;
  }
  if (t % every === 0) {
    const row = series.map((s) => `${short(s.id)}.${s.member}=${read(s.id, s.member).toFixed(1)}`);
    console.log(`${(t / 3600).toFixed(1).padStart(5)} h  ${row.join("  ")}`);
  }
}

console.log("\nasset.member                         min      mean       max   at zero");
for (const s of series) {
  const name = `${short(s.id)}.${s.member}`.padEnd(32);
  const pct = ((s.zero / total) * 100).toFixed(0).padStart(6);
  console.log(
    `${name} ${s.min.toFixed(2).padStart(8)} ${(s.sum / total).toFixed(2).padStart(9)} ${s.max.toFixed(2).padStart(9)} ${pct} %`,
  );
}
console.log(`\nengine errors: ${stack.errors.length}`);
for (const e of stack.errors.slice(0, 5)) console.log(`  ${e.message}`);
