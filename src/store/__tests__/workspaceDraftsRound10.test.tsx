import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2, TAG_EDIT_STORAGE_KEY as SIDE } from "../draftStorageKeys";
import type { FileMatch } from "@/features/metadata/fileIdentity";
import type { WorkspaceTool } from "../workspaceDrafts";

// Round 10: a stored tag value holds a save for every file the backend calls
// the same file, and a save never writes over drafts another window stored
// since this one last read or wrote them.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>, version = 2) =>
  JSON.stringify({ version, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storedEntries = (raw: string | null | undefined) =>
  (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const TITLE_A = key("source", "/a.flac", "AudioTagForm.title");
const ARTIST_B = key("source", "/b.flac", "AudioTagForm.artist");
const answers = (entries: Record<string, FileMatch>) => new Map(Object.entries(entries));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

async function boot(saved: Record<string, string>) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  const refused = new Set<string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, value: string) => {
      if (refused.has(k)) throw new Error("storage unavailable");
      values.set(k, value);
    },
    removeItem: (k: string) => { values.delete(k); },
  });
  return { values, refused };
}

async function open(env: Awaited<ReturnType<typeof boot>>) {
  const drafts = await import("../workspaceDrafts");
  function field<T>(tool: WorkspaceTool, scope: string[], slot: string, initial: T) {
    const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool, scope }, children);
    return renderHook(() => drafts.useWorkspaceDraftState<T>(slot, initial), { wrapper });
  }
  const status = renderHook(() => drafts.useDraftPersistence());
  const prepare = (paths: string[], matches?: ReadonlyMap<string, FileMatch>) => {
    let outcome: ReturnType<typeof drafts.prepareTagWrite> = null;
    act(() => { outcome = drafts.prepareTagWrite(paths, matches); });
    return outcome;
  };
  return { ...env, drafts, field, status, prepare };
}

// The shared save holds an older title for /a.flac that memory no longer does,
// and writes to it fail.
async function staleA() {
  const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }) });
  before.refused.add(V2);
  return open(before);
}

describe("prepareTagWrite with the backend's file answers", () => {
  it("holds a save for another spelling of a file with an older stored value", async () => {
    const env = await staleA();
    const raw = env.values.get(V2);
    expect(env.prepare(["/A.flac"], answers({ "/a.flac": "same" }))).toBe("stale");
    expect(env.values.get(V2)).toBe(raw);
  });

  // A different file of the same name holds too (R14-3), so this one has another name.
  it("lets a different file through", async () => {
    const env = await staleA();
    expect(env.prepare(["/b.flac"], answers({ "/a.flac": "none" }))).toBeNull();
  });

  it("holds as unchecked when the answer is uncertain or missing", async () => {
    const env = await staleA();
    expect(env.prepare(["/A.flac"], answers({ "/a.flac": "uncertain" }))).toBe("unchecked");
    expect(env.prepare(["/A.flac"], answers({}))).toBe("unchecked");
  });

  it("always holds the same spelling, whatever the answer says", async () => {
    const env = await staleA();
    expect(env.prepare(["/a.flac"], answers({ "/a.flac": "none" }))).toBe("stale");
  });

  it("compares spellings exactly when no answers are given", async () => {
    const env = await staleA();
    expect(env.prepare(["/A.flac"])).toBeNull();
    expect(env.prepare(["/a.flac"])).toBe("stale");
  });
});

describe("prepareTagWrite and drafts another window stored", () => {
  it("holds a save it could only clear by writing over another window's drafts", async () => {
    const env = await staleA();
    const outside = shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older", [ARTIST_B]: "Outside" });
    env.values.set(V2, outside);
    env.refused.clear();
    expect(env.prepare(["/a.flac"])).toBe("elsewhere");
    expect(env.values.get(V2)).toBe(outside);
    expect(env.prepare(["/A.flac"], answers({ "/a.flac": "same", "/b.flac": "none" }))).toBe("elsewhere");
    expect(env.values.get(V2)).toBe(outside);
  });

  it("lets an unaffected save through without writing over them", async () => {
    const env = await staleA();
    const outside = shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older", [ARTIST_B]: "Outside" });
    env.values.set(V2, outside);
    env.refused.clear();
    expect(env.prepare(["/c.flac"])).toBeNull();
    expect(env.prepare(["/c.flac"], answers({ "/a.flac": "none", "/b.flac": "none" }))).toBeNull();
    expect(env.values.get(V2)).toBe(outside);
  });

  it("treats a changed tag save as another window's too", async () => {
    const env = await staleA();
    const raw = env.values.get(V2);
    const outside = JSON.stringify({ version: 1, entries: {} });
    env.values.set(SIDE, outside);
    env.refused.clear();
    expect(env.prepare(["/a.flac"])).toBe("elsewhere");
    expect(env.values.get(V2)).toBe(raw);
    expect(env.values.get(SIDE)).toBe(outside);
  });

  it("still retries its own failed write, even one that changed the tag save", async () => {
    const before = await boot({
      [V2]: shared({ [FILES]: ["/a.flac"] }),
      [SIDE]: JSON.stringify({ version: 1, entries: {} }),
    });
    const env = await open(before);
    const title = env.field<string | null>("metadata", ["source", "/a.flac"], "AudioTagForm.title", null);
    act(() => title.result.current[1]("Mine"));
    expect(storedEntries(env.values.get(V2))[TITLE_A]?.value).toBe("Mine");

    env.refused.add(V2);
    const side = env.values.get(SIDE);
    act(() => title.result.current[1]("Newer"));
    expect(env.status.result.current.kind).not.toBe("ok");
    expect(storedEntries(env.values.get(V2))[TITLE_A]?.value).toBe("Mine");
    expect(env.values.get(SIDE)).not.toBe(side);

    env.refused.clear();
    expect(env.prepare(["/a.flac"])).toBeNull();
    expect(storedEntries(env.values.get(V2))[TITLE_A]?.value).toBe("Newer");
  });

  it("goes back to retrying once this window writes again", async () => {
    const env = await staleA();
    env.values.set(V2, shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older", [ARTIST_B]: "Outside" }));
    env.refused.clear();
    expect(env.prepare(["/a.flac"])).toBe("elsewhere");
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(env.status.result.current.kind).toBe("ok");
    expect(env.prepare(["/a.flac"])).toBeNull();
  });
});
