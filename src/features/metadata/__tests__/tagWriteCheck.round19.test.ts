import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "@/store/draftStorageKeys";
import type { FileMatch } from "../fileIdentity";

// Round 19 (R19-1): a stored value for a file whose Greek name was upper-cased
// with its accent left behind the iota holds a save until the autosave retires
// it, also when the names in the saved files' folders wait for a second call.
// The draft store and its reach are real; the backend's answers and the queue
// are not.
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
  const stored = () => Object.keys((JSON.parse(values.get(V2) ?? "{}") as { entries: Record<string, unknown> }).entries);
  return { check, send, recover: () => { refusing = false; }, stored };
}

const asked = () => mocks.sameFiles.mock.calls.map(([, candidates]) => (candidates as string[]).length);

// The same name in lower and upper case: the iota below the letter becomes a
// letter of its own, and the accent stays after it.
const LOWER = "\u1F80\u0302";
const UPPER = LOWER.toUpperCase();

describe("a save of a file whose Greek name was upper-cased as it stood", () => {
  it("covers the iota becoming a letter before the accent", () => {
    expect(UPPER).toBe("\u1F08\u0399\u0302");
  });

  it.each([[LOWER, UPPER], [UPPER, LOWER]])("holds %s to %s until the stored title is retired", async (old, kept) => {
    const entry = title(`/earlier/${old}.flac`);
    const env = await staleAt([`/earlier/${old}.flac`]);
    const saved = [`/album/${kept}.flac`];
    expect(await env.check(saved)).toEqual({ held: { kind: "stale", files: 1 } });
    expect(env.send).not.toHaveBeenCalled();
    expect(env.stored()).toContain(entry);

    env.recover();
    const atSend: string[][] = [];
    env.send.mockImplementation(() => { atSend.push(env.stored()); return "job"; });
    expect(await env.check(saved)).toEqual({ sent: "job" });
    expect(atSend).toHaveLength(1);
    expect(atSend[0]).not.toContain(entry);
  });

  it.each([
    { old: LOWER, kept: UPPER, others: 240, calls: [241 + 240 * 16] },
    { old: UPPER, kept: LOWER, others: 240, calls: [241 + 240 * 16] },
    { old: LOWER, kept: UPPER, others: 241, calls: [242, 241 * 16] },
    { old: UPPER, kept: LOWER, others: 241, calls: [242, 241 * 16] },
  ])("holds $old to $kept as well among $others other stored titles and 16 folders", async ({ old, kept, others, calls }) => {
    const stale = [`/earlier/${old}.flac`, ...Array.from({ length: others }, (_, index) => `/earlier/s${index}.flac`)];
    const saved = [`/album/${kept}.flac`, ...Array.from({ length: 15 }, (_, index) => `/f${index}/song.flac`)];
    const env = await staleAt(stale);
    expect(await env.check(saved)).toEqual({ held: { kind: "stale", files: 16 } });
    expect(asked()).toEqual(calls);
    expect(env.send).not.toHaveBeenCalled();
    expect(env.stored()).toEqual(expect.arrayContaining(stale.map(title)));

    env.recover();
    const atSend: string[][] = [];
    env.send.mockImplementation(() => { atSend.push(env.stored()); return "job"; });
    expect(await env.check(saved)).toEqual({ sent: "job" });
    expect(atSend).toHaveLength(1);
    expect(atSend[0]?.filter(key => stale.map(title).includes(key))).toEqual([]);
  });

  it("control: sends past a stored title for an unrelated name while storage refuses writes", async () => {
    const env = await staleAt(["/earlier/\u03C0\u03CC\u03C4\u03B5.flac"]);
    expect(await env.check(["/album/\u03C0\u03BF\u03C4\u03AD.flac"])).toEqual({ sent: "job" });
    expect(env.stored()).toContain(title("/earlier/\u03C0\u03CC\u03C4\u03B5.flac"));
  });
});
