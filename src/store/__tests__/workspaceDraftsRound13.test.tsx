import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "../draftStorageKeys";
import type { FileMatch } from "@/features/metadata/fileIdentity";

// Round 13: a stored value for a path that no longer exists may still reach
// the file being saved (a link moved, or the file came back), so it holds a
// save until the autosave can retire it, like an uncertain answer.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storedEntries = (raw: string | null | undefined) =>
  (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const TITLE_A = key("source", "/a.flac", "AudioTagForm.title");
const answers = (entries: Record<string, FileMatch>) => new Map(Object.entries(entries));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

// The shared save holds an older title for /a.flac that memory no longer does,
// and writes to it fail.
async function staleA() {
  vi.resetModules();
  const values = new Map(Object.entries({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }) }));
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
  const prepare = (paths: string[], matches?: ReadonlyMap<string, FileMatch>) => {
    let outcome: ReturnType<typeof drafts.prepareTagWrite> = null;
    act(() => { outcome = drafts.prepareTagWrite(paths, matches); });
    return outcome;
  };
  return { values, refused, prepare };
}

describe("prepareTagWrite with a missing answer", () => {
  it("holds as unchecked while the stored value can't be retired", async () => {
    const env = await staleA();
    const raw = env.values.get(V2);
    expect(env.prepare(["/A.flac"], answers({ "/a.flac": "missing" }))).toBe("unchecked");
    expect(env.values.get(V2)).toBe(raw);
  });

  it("lets the save through once the autosave retires the stored value", async () => {
    const env = await staleA();
    env.refused.clear();
    expect(env.prepare(["/A.flac"], answers({ "/a.flac": "missing" }))).toBeNull();
    expect(storedEntries(env.values.get(V2))[TITLE_A]).toBeUndefined();
  });

  // A different file of the same name holds too (R14-3), so this one has another name.
  it("still lets a different file through at once", async () => {
    const env = await staleA();
    expect(env.prepare(["/b.flac"], answers({ "/a.flac": "none" }))).toBeNull();
  });
});
