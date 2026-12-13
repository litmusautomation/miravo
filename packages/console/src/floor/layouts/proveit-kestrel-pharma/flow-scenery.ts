import {
  BELT_Z,
  CARTONER_PLAN,
  CASE_PLAN,
  CUTTER_PLAN,
  POUCH_PLAN,
} from "../../geometry/converting";
import { rackSvg } from "../../geometry/curing";
import { hoistBeamSvg, hoistPortalSvg } from "../../geometry/dock";
import {
  beltsSvg,
  cartonSvg,
  caseSvg,
  feedPotSvg,
  moversSvg,
  queueSvg,
  rackCartSvg,
  toteSvg,
} from "../../geometry/patch-flow";
import { padSvg } from "../../geometry/plant";
import type { Kit } from "../../kit/kit";
import {
  CART_AT,
  CARTONER_AT,
  CASE_AT,
  CUTTER_AT,
  FEED_AT,
  GANTRY_X,
  GANTRY_Y,
  GANTRY_Z,
  LINE_Y,
  LOAD_Y,
  LOAD_Z,
  POUCH_AT,
  QUEUE_A,
  QUEUE_B,
  QUEUE_CUT,
  TOTE_PAD,
  TOTE_SLOTS,
  TRAILER,
} from "./scene";

const rack = (K: Kit): string => rackSvg(K);

/**
 * Spans of belt between the packing machines, west to east. The patch and pouch belts carry a
 * continuous stream named after them; cartons and cases ride their belts as discrete movers.
 */
export const BELTS = [
  {
    name: "patch",
    stream: true,
    x0: CUTTER_AT[0] + CUTTER_PLAN.x + CUTTER_PLAN.w - 2,
    x1: POUCH_AT[0] + POUCH_PLAN.x + 2,
  },
  {
    name: "pouch",
    stream: true,
    x0: POUCH_AT[0] + POUCH_PLAN.x + POUCH_PLAN.w - 2,
    x1: CARTONER_AT[0] + CARTONER_PLAN.x + 2,
  },
  {
    name: "carton",
    stream: false,
    x0: CARTONER_AT[0] + CARTONER_PLAN.x + CARTONER_PLAN.w - 2,
    x1: CASE_AT[0] + CASE_PLAN.x + 2,
  },
  { name: "case", stream: false, x0: CASE_AT[0] + CASE_PLAN.x + CASE_PLAN.w - 2, x1: GANTRY_X + 4 },
] as const;
const BELT_D = 10;

export const drawTotes = (K: Kit): string =>
  padSvg(K, TOTE_PAD, 1) +
  queueSvg(K, "totes", TOTE_SLOTS, toteSvg(K)) +
  moversSvg("tote", 2, toteSvg(K));
export const drawFeed = (K: Kit): string => feedPotSvg(K, FEED_AT[0], FEED_AT[1]);
export const drawCart = (K: Kit): string => rackCartSvg(K, CART_AT[0], CART_AT[1]);
export const drawQueueCut = (K: Kit): string => queueSvg(K, "cut", QUEUE_CUT, rack(K));
export const drawBelts = (K: Kit): string => beltsSvg(K, LINE_Y, BELT_D, BELT_Z, BELTS);
export const drawMovers = (K: Kit): string =>
  queueSvg(K, "roomB", QUEUE_B, rack(K)) +
  queueSvg(K, "roomA", QUEUE_A, rack(K)) +
  moversSvg("rack", 3, rack(K)) +
  moversSvg("carton", 6, cartonSvg(K));
/** Cases on the case belt, the hoist and the loader, painted after the staging stacks they land on. */
export const drawDockMovers = (K: Kit): string =>
  moversSvg("case", 4, slungCase(K)) + moversSvg("load", 3, slungCase(K));
const slungCase = (K: Kit): string => `${caseSvg(K)}<path class="pf-cable" data-cable="4,6" d=""/>`;
export const drawGantryNorth = (K: Kit): string =>
  hoistPortalSvg(K, GANTRY_X, GANTRY_Y[0], GANTRY_Z);
export const drawGantry = (K: Kit): string =>
  hoistBeamSvg(K, GANTRY_X, GANTRY_Y[0], GANTRY_Y[1], GANTRY_Z) +
  hoistPortalSvg(K, GANTRY_X, GANTRY_Y[1], GANTRY_Z);
/** The loader conveyor from under the hoist out through the dock door into the trailer, at deck height. */
export const drawLoader = (K: Kit): string => {
  const c = K.conveyor(GANTRY_X - 6, TRAILER.x + 10 - GANTRY_X, LOAD_Y - 5, 10, LOAD_Z - 1);
  return c.back + c.belt + c.front;
};
