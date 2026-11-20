import { useEffect, useRef, useState } from "react";
import { useEngineStore } from "@/stores/engine-store";

const HISTORY = 90;

function useMemberHistory(
  assetId: string | undefined,
  members: readonly string[],
  fallback: (member: string) => number | undefined,
): ReadonlyMap<string, readonly number[]> {
  const history = useRef(new Map<string, number[]>());
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  const [, setVersion] = useState(0);
  const key = members.join("|");

  useEffect(() => {
    history.current = new Map();
    if (!assetId) return;
    const names = key.split("|").filter(Boolean);
    return useEngineStore.subscribe((state, prev) => {
      if (state.tick === prev.tick) return;
      const values = state.memberValues.get(assetId);
      for (const name of names) {
        const series = history.current.get(name) ?? [];
        const live = values?.get(name)?.value;
        const v = typeof live === "number" ? live : (series.at(-1) ?? fallbackRef.current(name));
        if (v === undefined) continue;
        series.push(v);
        if (series.length > HISTORY) series.shift();
        history.current.set(name, series);
      }
      setVersion((n) => n + 1);
    });
  }, [assetId, key]);

  return history.current;
}

export { HISTORY, useMemberHistory };
