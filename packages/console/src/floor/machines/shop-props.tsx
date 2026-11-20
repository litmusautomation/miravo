import { useMemo } from "react";
import {
  bollardSvg,
  drainsSvg,
  firePointSvg,
  jackSvg,
  mccSvg,
  palletSvg,
  robotZoneSvg,
} from "../geometry/shop";
import type { Kit } from "../kit/kit";
import { Markup, useFloorKit, useMarkup } from "./markup";

type At = readonly [number, number];

function usePlaced(draw: (K: Kit, x: number, y: number) => string, at: At): string {
  const K = useFloorKit();
  const [x, y] = at;
  return useMemo(() => draw(K, x, y), [K, draw, x, y]);
}

function MotorControlCentre({ intro }: { readonly intro: number }) {
  return <Markup html={useMarkup(mccSvg)} intro={intro} />;
}

function useDrains(): string {
  return useMarkup(drainsSvg);
}

function FirePoint({ at, intro }: { readonly at: At; readonly intro: number }) {
  return <Markup html={usePlaced(firePointSvg, at)} intro={intro} />;
}

/** Yellow safety bollards; `at` must be a stable (module-level) list. */
function Bollards({ at, intro }: { readonly at: readonly At[]; readonly intro: number }) {
  const K = useFloorKit();
  const html = useMemo(() => at.map(([x, y]) => bollardSvg(K, x, y)).join(""), [K, at]);
  return <Markup html={html} intro={intro} />;
}

function PalletBay({
  pallet,
  jack,
  intro,
}: {
  readonly pallet: At;
  readonly jack: At;
  readonly intro: number;
}) {
  const html = usePlaced(palletSvg, pallet) + usePlaced(jackSvg, jack);
  return <Markup html={html} intro={intro} />;
}

function useRobotZone(at: At): string {
  return usePlaced(robotZoneSvg, at);
}

export { Bollards, FirePoint, MotorControlCentre, PalletBay, useDrains, useRobotZone };
