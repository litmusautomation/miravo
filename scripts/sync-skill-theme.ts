import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const kitPath = resolve(root, "skills/miravo/kit/plant-kit.css");
const brand = (await Bun.file(resolve(root, "packages/shared/src/brand.css")).text()).replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const declarations = brand.match(/:root\s*\{([^}]+)\}/)?.[1];
if (!declarations) throw new Error("Missing brand :root. Restore its token declarations.");
const tokens = new Map(
  [...declarations.matchAll(/(--miravo-[\w-]+):\s*([^;]+);/g)].map((match) => [
    match[1],
    match[2]?.trim().replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")"),
  ]),
);
const kit = await Bun.file(kitPath).text();
const tokenBlock = /\.mp\s*\{[^}]*--miravo-[^}]*\}/;
if (!tokenBlock.test(kit)) {
  throw new Error(
    "Missing brand token block. Restore the first .mp { --miravo-* } block in plant-kit.css.",
  );
}
const updated = kit.replace(tokenBlock, (block) =>
  block.replace(/(--miravo-[\w-]+):\s*[^;]+;/g, (_, name: string) => {
    const value = tokens.get(name);
    if (!value) throw new Error(`Unknown brand token ${name}. Remove it from plant-kit.css.`);
    return `${name}: ${value};`;
  }),
);
if (process.argv.includes("--check")) {
  if (updated !== kit) {
    console.error(
      "Miravo skill theme is stale. Run bun run gen:skill-theme and commit the outputs.",
    );
    process.exitCode = 1;
  } else {
    console.log("Miravo skill theme matches brand.css.");
  }
} else if (updated !== kit) {
  await Bun.write(kitPath, updated);
  console.log("Updated plant-kit.css brand tokens.");
}
