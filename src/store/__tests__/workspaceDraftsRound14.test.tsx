import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "../draftStorageKeys";
import type { FileMatch } from "@/features/metadata/fileIdentity";

// Round 14 (R14-3): a folder link changes only folders, so an older Goop's
// stored value for a path that ends in the saved file's name may reach it
// through a link that points elsewhere now. It holds the save, even when the
// backend calls it another file, until the autosave can retire it.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storedEntries = (raw: string | null | undefined) =>
  (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const title = (path: string) => key("source", path, "AudioTagForm.title");
const none = (path: string) => new Map<string, FileMatch>([[path, "none"]]);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

// The shared save holds an older title for `path` that memory no longer
// does, and writes to it fail.
async function staleAt(path: string) {
  vi.resetModules();
  const values = new Map(Object.entries({ [V2]: shared({ [FILES]: [path], [title(path)]: "Older" }) }));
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
  const prepare = (paths: string[], matches: ReadonlyMap<string, FileMatch>) => {
    let outcome: ReturnType<typeof drafts.prepareTagWrite> = null;
    act(() => { outcome = drafts.prepareTagWrite(paths, matches); });
    return outcome;
  };
  return { values, refused, prepare };
}

describe("prepareTagWrite with a stored value for a file of the same name", () => {
  it.each([
    ["the same name", "/earlier/a.flac", "/album/a.flac"],
    ["a name in other case", "/earlier/a.flac", "/album/A.FLAC"],
    ["a name in another Unicode form", "/earlier/cafe\u0301.flac", "/album/caf\u00e9.flac"],
    ["Windows folders", "C:\\earlier\\a.flac", "D:\\album\\a.flac"],
    ["Windows folders against a slash path", "C:\\earlier\\A.flac", "C:/album/a.flac"],
  ])("holds for %s while the stored value can't be retired", async (_name, stale, saved) => {
    const env = await staleAt(stale);
    const raw = env.values.get(V2);
    expect(env.prepare([saved], none(stale))).toBe("stale");
    expect(env.values.get(V2)).toBe(raw);
  });

  it("checks every file being saved", async () => {
    const env = await staleAt("/earlier/a.flac");
    expect(env.prepare(["/album/b.flac", "/album/a.flac"], none("/earlier/a.flac"))).toBe("stale");
  });

  it("lets the save through once the autosave retires the stored value", async () => {
    const env = await staleAt("/earlier/a.flac");
    env.refused.clear();
    expect(env.prepare(["/album/a.flac"], none("/earlier/a.flac"))).toBeNull();
    expect(storedEntries(env.values.get(V2))[title("/earlier/a.flac")]).toBeUndefined();
  });

  // Since Round 15 the stale name in the saved file's folder is asked about
  // too; here it is another file as well.
  it.each([
    ["another name", "/album/b.flac", "/album/a.flac"],
    ["a name that ends the same", "/album/xa.flac", "/album/a.flac"],
    ["a folder of that name", "/a.flac/b.flac", "/a.flac/a.flac"],
  ])("still lets %s through at once", async (_name, saved, sibling) => {
    const env = await staleAt("/earlier/a.flac");
    expect(env.prepare([saved], new Map<string, FileMatch>([["/earlier/a.flac", "none"], [sibling, "none"]]))).toBeNull();
  });
});
