import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "@/store/draftStorageKeys";
import type { FileMatch } from "../fileIdentity";

// Round 18 (R18-1): a stored value for a file whose accented name changed case
// holds a save until the autosave retires it, also when the names in the saved
// files' folders wait for a second call. The draft store and its reach are real; the
// backend's answers and the queue are not.
const mocks = vi.hoisted(() => ({ sameFiles: vi.fn() }));
vi.mock("../fileIdentity", async (importOriginal) => ({ ...(await importOriginal<typeof import("../fileIdentity")>()), sameFiles: mocks.sameFiles }));
vi.mock("../pendingTagWrites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pendingTagWrites")>()),
  queuedTagPathsNow: () => new Set<string>(),
  watchTagJobs: () => ({ take: () => ({ fresh: new Set<string>(), all: new Set<string>(), unreadable: false }) }),
  requestTagReread: vi.fn(),
  tagMovedSince: () => false,
}));

const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const title = (path: string) => JSON.stringify(["metadata", "source", path, "AudioTagForm.title"]);

beforeEach(() => { mocks.sameFiles.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

// The shared save holds older titles for the stale paths, and writes to it
// fail until `recover`. Every stale path is another file now, and its name in
// a saved folder is gone.
async function staleAt(stale: readonly string[]) {
  vi.resetModules();
  const entries = Object.fromEntries([[FILES, { value: [...stale] }], ...stale.map(path => [title(path), { value: "Older" }])]);
  const values = new Map([[V2, JSON.stringify({ version: 2, entries })]]);
  let refusing = true;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refusing && key === V2) throw new Error("storage unavailable");
      values.set(key, value);
    },
    removeItem: (key: string) => { values.delete(key); },
  });
  mocks.sameFiles.mockImplementation(async (_targets: readonly string[], candidates: readonly string[]) =>
    new Map<string, FileMatch>(candidates.map(path => [path, stale.includes(path) ? "none" : "missing"])));
  const drafts = await import("@/store/workspaceDrafts");
  const { checkTagWrite } = await import("../tagWriteCheck");
  renderHook(() => drafts.useDraftPersistence());
  const send = vi.fn(() => "job");
  const check = async (saved: readonly string[]) => {
    let outcome: Awaited<ReturnType<typeof checkTagWrite<string>>> | undefined;
    await act(async () => { outcome = await checkTagWrite(saved, send, () => true, 0); });
    return outcome;
  };
  return { check, send, recover: () => { refusing = false; }, stored: () => values.get(V2) ?? "" };
}

const asked = () => mocks.sameFiles.mock.calls.map(([, candidates]) => (candidates as string[]).length);

// The same name in lower and upper case: the lower-case letter is one
// character, and the upper-case one a letter and a separate accent.
const LOWER = "\u039C\u03B1\u0390\u03BF\u03C5";
const UPPER = "\u039C\u0391\u03AA\u0301\u039F\u03A5";
const UNACCENTED = "\u039C\u03B1\u03B9\u03BF\u03C5";

describe("a save of a file whose accented name changed case", () => {
  it.each([[LOWER, UPPER], [UPPER, LOWER]])("holds %s to %s until the stored title is retired", async (old, kept) => {
    const env = await staleAt([`/earlier/${old}.flac`]);
    const saved = [`/album/${kept}.flac`];
    expect(await env.check(saved)).toEqual({ held: { kind: "stale", files: 1 } });
    expect(env.send).not.toHaveBeenCalled();
    expect(env.stored()).toContain("Older");

    env.recover();
    expect(await env.check(saved)).toEqual({ sent: "job" });
    expect(env.send).toHaveBeenCalledTimes(1);
    expect(env.stored()).not.toContain("Older");
  });

  it.each([
    { others: 240, calls: [241 + 240 * 16] },
    { others: 241, calls: [242, 241 * 16] },
  ])("holds as well among $others other stored titles and 16 folders", async ({ others, calls }) => {
    const stale = [`/earlier/${LOWER}.flac`, ...Array.from({ length: others }, (_, index) => `/earlier/s${index}.flac`)];
    const saved = [`/album/${UPPER}.flac`, ...Array.from({ length: 15 }, (_, index) => `/f${index}/song.flac`)];
    const env = await staleAt(stale);
    expect(await env.check(saved)).toEqual({ held: { kind: "stale", files: 16 } });
    expect(asked()).toEqual(calls);
    expect(env.send).not.toHaveBeenCalled();

    env.recover();
    expect(await env.check(saved)).toEqual({ sent: "job" });
    expect(env.stored()).not.toContain("Older");
  });

  it("control: sends past a stored title for the unaccented name while storage refuses writes", async () => {
    const env = await staleAt([`/earlier/${UNACCENTED}.flac`]);
    expect(await env.check([`/album/${UPPER}.flac`])).toEqual({ sent: "job" });
    expect(env.stored()).toContain("Older");
  });
});
