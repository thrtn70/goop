import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "../draftStorageKeys";
import type { FileMatch } from "@/features/metadata/fileIdentity";

// Round 16 (R16-4): when the stale names in the saved files' folders are more
// than the backend answers, they are not asked about, so the reach is
// uncertain. The save still tries one autosave, which may retire the stored
// values, and otherwise holds as unchecked.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const title = (path: string) => key("source", path, "AudioTagForm.title");
const STALE = ["/earlier/s1.flac", "/earlier/s2.flac"];
const SAVED = Array.from({ length: 2_049 }, (_, index) => `/f${index}/song.flac`);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

// Every stale path and every stale name in a saved folder is another file.
function allNone(): ReadonlyMap<string, FileMatch> {
  const answers = new Map<string, FileMatch>(STALE.map(path => [path, "none"]));
  for (const saved of SAVED) for (const name of ["s1.flac", "s2.flac"]) answers.set(saved.replace("song.flac", name), "none");
  return answers;
}

// The shared save holds older titles for the stale paths that memory no
// longer does, and writes to it fail.
async function staleAt(paths: readonly string[]) {
  vi.resetModules();
  const titles = Object.fromEntries(paths.map(path => [title(path), "Older"]));
  const values = new Map(Object.entries({ [V2]: shared({ [FILES]: [...paths], ...titles }) }));
  const refused = new Set<string>([V2]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, value: string) => {
      if (refused.has(k)) throw new Error("storage unavailable");
      values.set(k, value);
    },
    removeItem: (k: string) => { values.delete(k); },
  });
  const drafts = await import("../workspaceDrafts");
  renderHook(() => drafts.useDraftPersistence());
  const prepare = (saved: string[], matches: ReadonlyMap<string, FileMatch>) => {
    let outcome: ReturnType<typeof drafts.prepareTagWrite> = null;
    act(() => { outcome = drafts.prepareTagWrite(saved, matches); });
    return outcome;
  };
  return { values, refused, prepare };
}

describe("prepareTagWrite with more stale names in the saved folders than can be asked", () => {
  it("holds as unchecked while the stored values can't be retired", async () => {
    const env = await staleAt(STALE);
    expect(env.prepare(SAVED, allNone())).toBe("unchecked");
  });

  it("lets the save through once the autosave retires them", async () => {
    const env = await staleAt(STALE);
    env.refused.clear();
    expect(env.prepare(SAVED, allNone())).toBeNull();
  });

  it("still lets a save through at the limit when every name there is another file", async () => {
    const env = await staleAt(STALE);
    expect(env.prepare(SAVED.slice(0, 2_048), allNone())).toBeNull();
  });
});
