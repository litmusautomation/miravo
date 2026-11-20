import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { FloorThing } from "../layouts/layout";
import { KEYS_ATTR } from "../runtime/view";

const STEP: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

function MachineKeys({
  things,
  selected,
  label,
  onFocusMachine,
  onActivate,
}: {
  readonly things: readonly FloorThing[];
  readonly selected: string | null;
  readonly label: (thing: FloorThing) => string;
  readonly onFocusMachine: (key: string | null) => void;
  readonly onActivate: (key: string) => void;
}) {
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const i = things.findIndex((t) => t.key === selected);
    if (i >= 0) setActive(i);
  }, [selected, things]);

  const move = (to: number) => {
    const i = (to + things.length) % things.length;
    setActive(i);
    buttons.current[i]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = STEP[e.key];
    let to = step === undefined ? undefined : i + step;
    if (e.key === "Home") to = 0;
    if (e.key === "End") to = -1;
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };

  return (
    <div role="toolbar" aria-label="Machines" {...{ [KEYS_ATTR]: "" }} className="sr-only">
      {things.map((thing, i) => (
        <button
          key={thing.key}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          type="button"
          tabIndex={i === active ? 0 : -1}
          aria-label={label(thing)}
          aria-pressed={thing.key === selected}
          onFocus={() => {
            setActive(i);
            onFocusMachine(thing.key);
          }}
          onBlur={() => onFocusMachine(null)}
          onKeyDown={(e) => onKeyDown(e, i)}
          onClick={(e) => {
            e.stopPropagation();
            onActivate(thing.key);
          }}
        />
      ))}
    </div>
  );
}

export { MachineKeys };
