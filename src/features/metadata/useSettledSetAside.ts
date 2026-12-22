import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { settleSetAside, type SetAside } from "./setAside";
import type { TagValues } from "./tagEdits";

/** The file values that are new or differ from the ones last settled against. */
function changedValues(before: TagValues, after: TagValues): TagValues {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) =>
    !Object.hasOwn(before, key) || !Object.is(before[key], value)));
}

/**
 * Drops kept texts the file already holds: against every file value when the
 * form opens, then against each value the file changes to. Only the file's
 * values come in, compared by content, so typing never drops a kept text and a
 * map rebuilt with the same values settles nothing.
 */
export function useSettledSetAside(setSetAside: Dispatch<SetStateAction<SetAside>>, currents: TagValues) {
  const settledFor = useRef<TagValues | null>(null);
  useEffect(() => {
    const before = settledFor.current;
    const changed = before === null ? currents : changedValues(before, currents);
    settledFor.current = currents;
    if (before !== null && Object.keys(changed).length === 0) return;
    setSetAside(current => settleSetAside(current, changed));
  }, [currents, setSetAside]);
}
