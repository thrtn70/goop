import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2, TAG_EDIT_STORAGE_KEY as SIDE } from "../draftStorageKeys";
import type { FileMatch } from "@/features/metadata/fileIdentity";
import type { WorkspaceTool } from "../workspaceDrafts";

// Round 11: the store compares storage with the texts it wrote or read at
// launch itself, never with a read-back; cleanup after a Save keeps drafts
// another window stored; and a form's submission mark moves only when the
// form or its files do.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>, version = 2) =>
  JSON.stringify({ version, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storedEntries = (raw: string | null | undefined) =>
  (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const A = "/a.flac";
const TITLE_A = key("source", A, "AudioTagForm.title");
const ARTIST_B = key("source", "/b.flac", "AudioTagForm.artist");
const ARTIST_C = key("source", "/c.flac", "AudioTagForm.artist");
const FORM_A = ["source", A];

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

/**
 * Storage for one launch. `broken` keys throw on every read; a key in `armed`
 * makes the first read after its next write throw once.
 */
async function boot(saved: Record<string, string>, brokenAtLaunch: string[] = []) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  const refused = new Set<string>();
  const broken = new Set<string>(brokenAtLaunch);
  const armed = new Set<string>();
  const once = new Set<string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => {
      if (broken.has(k) || once.delete(k)) throw new Error("storage unreadable");
      return values.get(k) ?? null;
    },
    setItem: (k: string, value: string) => {
      if (armed.delete(k)) once.add(k);
      if (refused.has(k)) throw new Error("storage unavailable");
      values.set(k, value);
    },
    removeItem: (k: string) => { values.delete(k); },
  });
  return { values, refused, broken, armed };
}

async function open(env: Awaited<ReturnType<typeof boot>>) {
  const drafts = await import("../workspaceDrafts");
  const wrapper = (tool: WorkspaceTool, scope: string[], sourcePaths: string[] = []) =>
    function Scope({ children }: { children: ReactNode }) {
      return createElement(drafts.WorkspaceDraftProvider, { tool, scope, sourcePaths }, children);
    };
  function field<T>(tool: WorkspaceTool, scope: string[], slot: string, initial: T) {
    return renderHook(() => drafts.useWorkspaceDraftState<T>(slot, initial), { wrapper: wrapper(tool, scope) });
  }
  const status = renderHook(() => drafts.useDraftPersistence());
  const prepare = (paths: string[], matches?: ReadonlyMap<string, FileMatch>) => {
    let outcome: ReturnType<typeof drafts.prepareTagWrite> = null;
    act(() => { outcome = drafts.prepareTagWrite(paths, matches); });
    return outcome;
  };
  return { ...env, drafts, wrapper, field, status, prepare };
}

// The shared save holds an older title for /a.flac that memory no longer does,
// and writes to it fail.
async function staleA() {
  const before = await boot({ [V2]: shared({ [FILES]: [A], [TITLE_A]: "Older" }) });
  before.refused.add(V2);
  return open(before);
}

describe("prepareTagWrite compares storage with its own texts", () => {
  it("doesn't take a failed read after a failed write for another window", async () => {
    const env = await staleA();
    const other = env.field<string | null>("metadata", ["source", "/b.flac"], "AudioTagForm.title", null);
    env.armed.add(V2);
    act(() => other.result.current[1]("Mine"));
    expect(env.status.result.current.kind).not.toBe("ok");

    env.refused.clear();
    expect(env.prepare([A])).toBeNull();
    expect(storedEntries(env.values.get(V2))[TITLE_A]).toBeUndefined();
    expect(env.status.result.current.kind).toBe("ok");
  });

  it("holds as unverified after a launch read failed, until Try again reads the drafts", async () => {
    const env = await open(await boot({ [V2]: shared({ [FILES]: [A], [TITLE_A]: "Older" }) }, [SIDE]));
    env.broken.clear();
    const raw = env.values.get(V2);
    expect(env.prepare([A])).toBe("unverified");
    expect(env.values.get(V2)).toBe(raw);

    act(() => { env.drafts.retryDraftPersistence(); });
    expect(env.prepare([A])).toBeNull();
  });

  it("still says elsewhere when a stored text really changed", async () => {
    const env = await staleA();
    env.refused.clear();
    const outside = JSON.stringify({ version: 1, entries: {} });
    env.values.set(SIDE, outside);
    expect(env.prepare([A])).toBe("elsewhere");
    expect(env.values.get(SIDE)).toBe(outside);
  });
});

describe("cleanup after a Save", () => {
  async function edited() {
    const env = await open(await boot({ [V2]: shared({ [FILES]: [A] }) }));
    const title = env.field<string | null>("metadata", FORM_A, "AudioTagForm.title", null);
    act(() => title.result.current[1]("Mine"));
    expect(storedEntries(env.values.get(V2))[TITLE_A]?.value).toBe("Mine");
    const clear = () => act(() => {
      env.drafts.runSaveCleanup(() => env.drafts.clearWorkspaceDrafts("metadata", FORM_A, ["AudioTagForm."]));
    });
    return { env, clear };
  }

  it("writes as usual when nothing else changed the stored drafts", async () => {
    const { env, clear } = await edited();
    clear();
    expect(storedEntries(env.values.get(V2))[TITLE_A]).toBeUndefined();
    expect(env.status.result.current.kind).toBe("ok");
  });

  it("keeps drafts another window stored, with no alert", async () => {
    const { env, clear } = await edited();
    const outside = shared({ [FILES]: [A], [TITLE_A]: "Mine", [ARTIST_B]: "Outside" });
    env.values.set(V2, outside);
    clear();
    expect(env.values.get(V2)).toBe(outside);
    expect(env.status.result.current.kind).toBe("ok");
  });

  it("keeps them while an editor seeds its defaults, and writes again at the next edit", async () => {
    const { env, clear } = await edited();
    const outside = shared({ [FILES]: [A], [TITLE_A]: "Mine", [ARTIST_B]: "Outside" });
    env.values.set(V2, outside);
    clear();
    const artist = env.field<string>("metadata", ["source", "/c.flac"], "AudioTagForm.artist", "Seed");
    expect(env.values.get(V2)).toBe(outside);
    act(() => artist.result.current[1]("Typed"));
    expect(storedEntries(env.values.get(V2))[ARTIST_C]?.value).toBe("Typed");
  });
});

describe("useWorkspaceSubmissionMark", () => {
  it("stays put across a remount and moves on an edit, a clear and a finished file", async () => {
    const env = await open(await boot({}));
    const form = () => renderHook(() => ({
      mark: env.drafts.useWorkspaceSubmissionMark(),
      title: env.drafts.useWorkspaceDraftState<string>("AudioTagForm.title", "Seed"),
    }), { wrapper: env.wrapper("metadata", FORM_A, [A]) });

    const first = form();
    const mark = first.result.current.mark;
    const atClick = mark();
    first.unmount();
    const second = form();
    expect(mark()).toBe(atClick);

    act(() => second.result.current.title[1]("Mine"));
    const edited = mark();
    expect(edited).not.toBe(atClick);

    act(() => env.drafts.clearWorkspaceDrafts("metadata", FORM_A, ["AudioTagForm."]));
    const cleared = mark();
    expect(cleared).not.toBe(edited);

    act(() => env.drafts.retireWorkspaceSource("metadata", A));
    expect(mark()).not.toBe(cleared);
  });

  it("moves when the file's other forms are edited", async () => {
    const env = await open(await boot({}));
    const { result } = renderHook(() => env.drafts.useWorkspaceSubmissionMark(), { wrapper: env.wrapper("metadata", FORM_A, [A]) });
    const atClick = result.current();
    const batch = renderHook(() => env.drafts.useWorkspaceDraftState<string>("AudioBatchEditor.album", ""), {
      wrapper: env.wrapper("metadata", ["batch", A, "/b.flac"], [A, "/b.flac"]),
    });
    act(() => batch.result.current[1]("Album"));
    expect(result.current()).not.toBe(atClick);
  });
});
