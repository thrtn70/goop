import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SetStateAction } from "react";
import type { SetAside } from "../setAside";
import type { TagValues } from "../tagEdits";
import { useSettledSetAside } from "../useSettledSetAside";

// Round 9 (case 37): only the file removes a kept text, compared by value. A map
// rebuilt with equal values on every keystroke settles nothing and writes nothing.
function settle(initial: TagValues) {
  const calls: SetStateAction<SetAside>[] = [];
  const setSetAside = vi.fn((next: SetStateAction<SetAside>) => { calls.push(next); });
  const hook = renderHook(({ currents }) => useSettledSetAside(setSetAside, currents), { initialProps: { currents: initial } });
  const apply = (lists: SetAside) => calls.reduce<SetAside>((value, next) => (typeof next === "function" ? next(value) : next), lists);
  return { hook, setSetAside, calls, apply };
}

describe("useSettledSetAside", () => {
  it("settles once against the file values it opens with", () => {
    const { setSetAside, apply } = settle({ "/a.flac": "1", "/b.flac": "2" });
    expect(setSetAside).toHaveBeenCalledTimes(1);
    expect(apply({ "/a.flac": ["1", "7"], "/b.flac": ["1"] })).toEqual({ "/a.flac": ["7"], "/b.flac": ["1"] });
  });

  it("does nothing when the file values are rebuilt with the same content", () => {
    const { hook, setSetAside } = settle({ "/a.flac": "1", "/b.flac": "2" });
    hook.rerender({ currents: { "/a.flac": "1", "/b.flac": "2" } });
    hook.rerender({ currents: { "/b.flac": "2", "/a.flac": "1" } });
    expect(setSetAside).toHaveBeenCalledTimes(1);
  });

  it("removes a text once the file changes to it, and only for that file", () => {
    const { hook, setSetAside, calls } = settle({ "/a.flac": "1", "/b.flac": "2" });
    hook.rerender({ currents: { "/a.flac": "1", "/b.flac": "7" } });
    expect(setSetAside).toHaveBeenCalledTimes(2);
    const changed = calls[1];
    const lists = { "/a.flac": ["2"], "/b.flac": ["7", "9"] };
    expect(typeof changed === "function" ? changed(lists) : changed).toEqual({ "/a.flac": ["2"], "/b.flac": ["9"] });
  });

  it("takes only the file values: typing can't reach it", () => {
    expect(useSettledSetAside.length).toBe(2);
  });
});
