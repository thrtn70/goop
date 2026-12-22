import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "@/store/draftStorageKeys";
import type { FileMatch } from "../fileIdentity";

// Round 20 (R20-1): when a stored or a saved name has a character this engine
// doesn't know, a newer one may join the two names, so the save waits until the
// autosave retires the stored value. The draft store and its reach are real; the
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
  const stored = () => Object.keys((JSON.parse(values.get(V2) ?? "{}") as { entries: Record<string, unknown> }).entries);
  return { check, send, recover: () => { refusing = false; }, stored };
}

// No Unicode version assigns U+FFFFF, so every engine calls it unknown.
const UNKNOWN = "song\u{FFFFF}";

describe("a save where a name has a character this engine doesn't know", () => {
  it.each([[UNKNOWN, "other"], ["other", UNKNOWN]])("holds a stored %j and a saved %j until the stored title is retired", async (old, kept) => {
    const entry = title(`/earlier/${old}.flac`);
    const env = await staleAt([`/earlier/${old}.flac`]);
    const saved = [`/album/${kept}.flac`];
    expect(await env.check(saved)).toEqual({ held: { kind: "unchecked", files: 1 } });
    expect(env.send).not.toHaveBeenCalled();
    expect(env.stored()).toContain(entry);

    env.recover();
    const atSend: string[][] = [];
    env.send.mockImplementation(() => { atSend.push(env.stored()); return "job"; });
    expect(await env.check(saved)).toEqual({ sent: "job" });
    expect(atSend).toHaveLength(1);
    expect(atSend[0]).not.toContain(entry);
  });

  it("control: sends past a stored title for another known name while storage refuses writes", async () => {
    const env = await staleAt(["/earlier/song.flac"]);
    expect(await env.check(["/album/other.flac"])).toEqual({ sent: "job" });
    expect(env.stored()).toContain(title("/earlier/song.flac"));
  });
});
