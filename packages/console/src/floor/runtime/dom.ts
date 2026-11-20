const SVG_NS = "http://www.w3.org/2000/svg";

export function $<E extends Element = SVGElement>(root: ParentNode, selector: string): E | null {
  return root.querySelector<E>(selector);
}

export function $$<E extends Element = SVGElement>(root: ParentNode, selector: string): E[] {
  return [...root.querySelectorAll<E>(selector)];
}

export function setAttr(el: Element | null | undefined, name: string, value: string | null): void {
  if (!el) return;
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/**
 * Fade a pooled particle. A particle at zero opacity also leaves layout (`display: none`): until it
 * is first placed it sits at its layer's origin, and it would stretch the machine's bounds there
 * (hover tag, hit-testing, fly-to).
 */
export function fade(el: SVGElement, opacity: string): void {
  if (el.style.opacity !== opacity) el.style.opacity = opacity;
  const display = Number(opacity) > 0 ? "" : "none";
  if (el.style.display !== display) el.style.display = display;
}

export const RUNTIME_NODE = "data-rt";

export function make<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string>>,
  parent?: Element | null,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.setAttribute(RUNTIME_NODE, "");
  parent?.append(node);
  return node;
}

export const nums = (s: string | undefined): number[] => (s ?? "").split(",").map(Number);

export function assetAt(svg: SVGSVGElement, x: number, y: number): string | null {
  let best: string | null = null;
  let area = Infinity;
  for (const g of $$(svg, "[data-asset]")) {
    const b = g.getBoundingClientRect();
    const a = b.width * b.height;
    if (b.width && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom && a < area) {
      best = g.dataset.asset ?? null;
      area = a;
    }
  }
  return best;
}
