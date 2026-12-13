/**
 * The staging pallets as drawn. Every hoist lift is booked in the trolley's FIFO order, so a lift's
 * case slot follows from the drawn count plus every lift booked before it: a drop lands on the slot
 * above them, a pick takes the top one. A drop shows when it lands and a pick when it lifts. The
 * pallets are the trailer-staging lane, not the warehouse: `stagingTarget` gives what the lane
 * should hold, and the drawing reaches it once they have disagreed for longer than SETTLE_S.
 */
export const CASES_PER_LAYER = 12;
const SETTLE_S = 4;

/** The 0-based layer that holds the `n`th case (counting from 1). */
export const layerOf = (n: number): number => Math.max(0, Math.ceil(n / CASES_PER_LAYER) - 1);

/**
 * The cases the trailer-staging lane should hold: the dock's stock (the whole warehouse, QA-held
 * lots included) as far as the lane's `capacity`. While a trailer loads, the lane only runs down
 * with the picks drawn from it; the warehouse restocks it between trailers or once it runs empty.
 */
export function stagingTarget(
  stock: number,
  lane: number,
  capacity: number,
  loading: boolean,
): number {
  const full = Math.min(stock, capacity);
  return loading && lane > 0 ? Math.min(lane, full) : full;
}

export function createPalletStack() {
  let shown: number | undefined;
  let booked: { at: number; delta: 1 | -1 }[] = [];
  let since: number | undefined;
  const projected = (): number => (shown ?? 0) + booked.reduce((n, b) => n + b.delta, 0);
  return {
    /** Cases drawn on the pallets. */
    shown: (): number => shown ?? 0,
    /** Cases on the pallets once every booked lift has run. */
    projected,
    /** The case slot the next booked lift uses: the slot it drops onto, or the one it picks; null for a pick with nothing left. */
    next(delta: 1 | -1): number | null {
      const n = projected();
      if (delta === 1) return n + 1;
      return n > 0 ? n : null;
    },
    /** Books a lift whose case lands (+1) or leaves (-1) the pallet at time `at`. */
    book(delta: 1 | -1, at: number): void {
      booked.push({ at, delta });
    },
    /** Shows every booked lift due by `now`. */
    advance(now: number): void {
      for (const b of booked) if (b.at <= now) shown = (shown ?? 0) + b.delta;
      booked = booked.filter((b) => b.at > now);
    },
    /** Brings the drawing to the plant's `count` once they have disagreed for SETTLE_S (wall seconds). */
    settle(count: number, wallNow: number): void {
      const gap = count - projected();
      if (shown === undefined) shown = count;
      else if (gap === 0) since = undefined;
      else if (since === undefined) since = wallNow;
      else if (wallNow - since >= SETTLE_S) {
        shown = Math.max(0, shown + gap);
        since = undefined;
      }
    },
    clear(): void {
      shown = undefined;
      booked = [];
      since = undefined;
    },
  };
}
