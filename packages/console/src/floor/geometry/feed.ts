import type { Kit } from "../kit/kit";

export function feedSvg(K: Kit): string {
  const { at, cyl, conveyor } = K;
  const c = conveyor(-82, 44, 8, 14, 23);
  const eye = at([-44, 26.6, 27.6]);
  return [
    c.back,
    c.belt,
    `<g data-belt="feed" data-x0="-81" data-x1="-35" data-y0="8" data-y1="22" data-z="${c.top}"><path class="iso-line" data-tone="faint" data-cleats="" d=""/><g data-parts-back=""></g></g>`,
    `<g data-parts-front="feed"></g>`,
    cyl(-44, 25.5, 1, 24, 4.4, { tone: "mid", crease: "none" }, 12),
    `<circle class="sf-gled" data-feed-eye="" cx="${eye[0].toFixed(2)}" cy="${eye[1].toFixed(2)}" r="0.5"/>`,
    c.front,
  ].join("");
}
