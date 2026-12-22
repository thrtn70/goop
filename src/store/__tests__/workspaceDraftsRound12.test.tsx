import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "../draftStorageKeys";
import type { DraftSaveOutcome } from "../workspacePersistence";

// Round 12, R12-5: a read that fails after one that returned keeps the text
// the store already had, and the recovery advice names Try again only while
// the notice shows it.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const A = "/a.flac";
const TITLE_A = key("source", A, "AudioTagForm.title");

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

/** Storage for one launch whose shared drafts can't be read the `failing`th time. */
async function boot(failing: number) {
  vi.resetModules();
  const values = new Map([[V2, shared({ [FILES]: [A], [TITLE_A]: "Older" })]]);
  const refused = new Set<string>();
  let reads = 0;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => {
      if (k === V2 && ++reads === failing) throw new Error("storage unreadable");
      return values.get(k) ?? null;
    },
    setItem: (k: string, value: string) => {
      if (refused.has(k)) throw new Error("storage unavailable");
      values.set(k, value);
    },
    removeItem: (k: string) => { values.delete(k); },
  });
  const drafts = await import("../workspaceDrafts");
  renderHook(() => drafts.useDraftPersistence());
  return { drafts, refused, reads: () => reads };
}

describe("a launch read that fails after one that returned", () => {
  it("keeps the text read first, so the Save holds for its own reason", async () => {
    const env = await boot(2);
    expect(env.reads()).toBeGreaterThanOrEqual(2);
    env.refused.add(V2);
    let hold: ReturnType<typeof env.drafts.prepareTagWrite> = null;
    act(() => { hold = env.drafts.prepareTagWrite([A]); });
    expect(hold).toBe("stale");
  });

  it("still leaves the text unknown when the first read fails", async () => {
    const env = await boot(1);
    env.refused.add(V2);
    let hold: ReturnType<typeof env.drafts.prepareTagWrite> = null;
    act(() => { hold = env.drafts.prepareTagWrite([A]); });
    expect(hold).toBe("unverified");
  });
});

describe("draftRetryShown", () => {
  const FULL: DraftSaveOutcome = { kind: "full", entries: 1, bytes: 1 };
  const OK: DraftSaveOutcome = { kind: "ok" };
  const FAILED: DraftSaveOutcome = { kind: "write_failed" };

  it.each([
    [OK, false, false, false],
    [OK, true, true, false],
    [FAILED, false, false, true],
    [FAILED, false, true, true],
    [FAILED, true, false, false],
    [FAILED, true, true, false],
    [FULL, false, false, false],
    [FULL, false, true, true],
    [FULL, true, false, false],
    [FULL, true, true, true],
  ] as [DraftSaveOutcome, boolean, boolean, boolean][])(
    "%o, saved edits too large %s, autosave off %s: %s",
    async (persistence, tooLarge, autosaveOff, shown) => {
      const drafts = await import("../workspaceDrafts");
      expect(drafts.draftRetryShown(persistence, tooLarge, autosaveOff)).toBe(shown);
    },
  );
});
