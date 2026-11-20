import type { DotStyle, Faded, LineStyle, SolidPaths, SolidStyle } from "./types";

export const tenth = (value: number): string => {
  const text = (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
  return text === "-0" ? "0" : text;
};

const escapeXml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const attrs = (pairs: Readonly<Record<string, string | number | undefined | false>>): string =>
  Object.entries(pairs)
    .filter(([, value]) => value !== undefined && value !== false)
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join("");

export function solidSvg(
  paths: SolidPaths,
  {
    tone = "hi",
    crease = "faint",
    halo = false,
    lit = false,
    flat = false,
    className,
    inner = "",
  }: SolidStyle = {},
): string {
  const parts: string[] = [];
  if (halo) parts.push(`<path class="iso-halo" d="${paths.fill}"/>`);
  parts.push(`<path class="iso-fill" d="${paths.fill}"/>`);
  if (!flat) {
    paths.shades.forEach((d, shade) => {
      if (d) parts.push(`<path class="iso-shade" data-shade="${shade}" d="${d}"/>`);
    });
    parts.push(`<path class="iso-top" d="${paths.top}"/>`);
  }
  if (crease !== "none" && paths.crease)
    parts.push(`<path class="iso-line iso-crease" data-tone="${crease}" d="${paths.crease}"/>`);
  if (crease !== "none" && paths.bevel)
    parts.push(`<path class="iso-line iso-bevel" data-tone="${crease}" d="${paths.bevel}"/>`);
  if (inner) parts.push(inner);
  parts.push(`<path class="iso-line iso-edge" data-tone="${tone}" d="${paths.outline}"/>`);
  return `<g${attrs({ class: className ? `iso-solid ${className}` : "iso-solid", "data-lit": lit ? "" : undefined, "data-seamless": paths.seamless ? "" : undefined })}>${parts.join("")}</g>`;
}

export function lineSvg(
  d: string,
  { tone = "lo", dotted = false, dashed = false, flow = false, className, free }: LineStyle = {},
): string {
  if (!d) return "";
  return `<path${attrs({
    class: className ? `iso-line ${className}` : "iso-line",
    "data-tone": tone,
    "data-free": free === true ? "" : free || undefined,
    "data-dotted": dotted ? "" : undefined,
    "data-dashed": dashed ? "" : undefined,
    "data-flow": flow ? "" : undefined,
    d,
  })}/>`;
}

export function dotsSvg(
  points: ReadonlyArray<readonly number[]>,
  { size = 0.5, tone = "mid", pulse = false }: DotStyle = {},
): string {
  const dots = points
    .map(([x, y, alpha], index) => {
      const fade =
        alpha !== undefined && alpha < 1 ? ` fill-opacity="${Math.max(0, alpha).toFixed(2)}"` : "";
      const beat = pulse ? ` data-pulse="" style="--pulse-at:${(index * 137) % 1600}ms"` : "";
      return `<circle cx="${tenth(x as number)}" cy="${tenth(y as number)}" r="${size}"${fade}${beat}/>`;
    })
    .join("");
  return `<g class="iso-dots" data-tone="${tone}">${dots}</g>`;
}

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function fadedSvg(list: readonly Faded[], style: LineStyle = {}): string {
  const groups = new Map<number, string>();
  for (const { d, alpha } of list) {
    if (!d || !(alpha > 0.02)) continue;
    const level = Math.min(1, Math.round(alpha * 20) / 20);
    groups.set(level, (groups.get(level) ?? "") + d);
  }
  return [...groups]
    .map(([alpha, d]) =>
      alpha >= 1 ? lineSvg(d, style) : `<g opacity="${alpha.toFixed(2)}">${lineSvg(d, style)}</g>`,
    )
    .join("");
}
