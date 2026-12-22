import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2 } from "../draftStorageKeys";
import type { WorkspaceTool } from "../workspaceDrafts";

// Round 9: a tag save waits while the shared save still holds an older tag
// value that 0.3.12 could send over the file. Storage is read the way
// 0.3.12's reader reads it, so a save that reader refuses holds nothing.

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>, version = 2) =>
  JSON.stringify({ version, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storedEntries = (raw: string | null | undefined) =>
  (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const FILES = JSON.stringify(["metadata", "MetadataPage.files"]);
const TITLE_A = key("source", "/a.flac", "AudioTagForm.title");
const BACKUP_A = key("source", "/a.flac", "AudioTagForm.backup");

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

async function boot(saved: Record<string, string>) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  const refused = new Set<string>();
  const reads = { fail: false };
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => {
      if (reads.fail) throw new Error("storage unavailable");
      return values.get(k) ?? null;
    },
    setItem: (k: string, value: string) => {
      if (refused.has(k)) throw new Error("storage unavailable");
      values.set(k, value);
    },
    removeItem: (k: string) => { values.delete(k); },
  });
  return { values, refused, reads };
}

async function open(env: Awaited<ReturnType<typeof boot>>) {
  const drafts = await import("../workspaceDrafts");
  function field<T>(tool: WorkspaceTool, scope: string[], slot: string, initial: T) {
    const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool, scope }, children);
    return renderHook(() => drafts.useWorkspaceDraftState<T>(slot, initial), { wrapper });
  }
  const status = renderHook(() => ({ persistence: drafts.useDraftPersistence(), stale: drafts.useDraftStaleTags() }));
  const prepare = (paths: string[]) => {
    let outcome: ReturnType<typeof drafts.prepareTagWrite> = null;
    act(() => { outcome = drafts.prepareTagWrite(paths); });
    return outcome;
  };
  return { ...env, drafts, field, status, prepare };
}

describe("prepareTagWrite", () => {
  it("lets a save through when nothing in the shared save is older", async () => {
    const env = await open(await boot({ [V2]: shared({ [FILES]: ["/a.flac"] }) }));
    expect(env.prepare(["/a.flac"])).toBeNull();
  });

  it("clears an older value with one more autosave, then lets the save through", async () => {
    const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }) });
    before.refused.add(V2);
    const env = await open(before);
    expect(env.status.result.current.persistence.kind).not.toBe("ok");
    expect(storedEntries(env.values.get(V2))).toHaveProperty([TITLE_A]);

    env.refused.clear();
    expect(env.prepare(["/a.flac"])).toBeNull();
    expect(storedEntries(env.values.get(V2))).not.toHaveProperty([TITLE_A]);
    expect(env.status.result.current.persistence.kind).toBe("ok");
  });

  it("holds the save while shared writes stay refused", async () => {
    const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }) });
    before.refused.add(V2);
    const env = await open(before);
    const raw = env.values.get(V2);
    expect(env.prepare(["/a.flac"])).toBe("stale");
    expect(env.prepare(["/b.flac"])).toBeNull();
    expect(env.prepare(["/b.flac", "/a.flac"])).toBe("stale");
    expect(env.values.get(V2)).toBe(raw);
  });

  it("names a full save when the edits are too large to store", async () => {
    const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }) });
    before.refused.add(V2);
    const env = await open(before);
    const raw = env.values.get(V2);
    // Each text fits a draft (64 KiB at most); ten of them pass the 512 KiB save.
    const comments = Array.from({ length: 10 }, (_, index) =>
      env.field("metadata", ["batch", `/z${index}.flac`], "AudioBatchEditor.comment", ""));
    act(() => { for (const comment of comments) comment.result.current[1]("x".repeat(60_000)); });
    expect(env.status.result.current.persistence.kind).toBe("full");
    // Writes work again, but the drafts still don't fit, so nothing is written.
    env.refused.clear();
    expect(env.values.get(V2)).toBe(raw);
    expect(env.prepare(["/a.flac"])).toBe("full");
  });

  it("holds when storage can't be read", async () => {
    const env = await open(await boot({ [V2]: shared({ [FILES]: ["/a.flac"] }) }));
    env.reads.fail = true;
    expect(env.prepare(["/a.flac"])).toBe("unreadable");
  });

  it("ignores a newer shared save, which 0.3.12 refuses to read", async () => {
    const env = await open(await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }, 3) }));
    expect(env.prepare(["/a.flac"])).toBeNull();
  });

  it("ignores a stored backup choice, which never reaches the file's tags", async () => {
    const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [BACKUP_A]: true }) });
    const env = await open(before);
    env.refused.add(V2);
    const backup = env.field("metadata", ["source", "/a.flac"], "AudioTagForm.backup", true);
    act(() => backup.result.current[1](false));
    expect(storedEntries(env.values.get(V2))[BACKUP_A]?.value).toBe(true);
    expect(env.prepare(["/a.flac"])).toBeNull();
  });

  it("reads the older shared key when the current one is absent", async () => {
    const before = await boot({ "goop.workspace-drafts.v1": shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }, 1) });
    before.refused.add(V2);
    const env = await open(before);
    expect(env.prepare(["/a.flac"])).toBe("stale");
  });
});

describe("useDraftStaleTags", () => {
  it("is set while an older value waits in storage and cleared once a retry saves", async () => {
    const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"], [TITLE_A]: "Older" }) });
    before.refused.add(V2);
    const env = await open(before);
    expect(env.status.result.current.stale).toBe(true);

    env.refused.clear();
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(env.status.result.current.persistence.kind).toBe("ok");
    expect(env.status.result.current.stale).toBe(false);
  });

  it("stays clear when a save fails with nothing older stored", async () => {
    const before = await boot({ [V2]: shared({ [FILES]: ["/a.flac"] }) });
    const env = await open(before);
    env.refused.add(V2);
    const album = env.field("metadata", ["batch", "/a.flac"], "AudioBatchEditor.album", "");
    act(() => album.result.current[1]("New album"));
    expect(env.status.result.current.persistence.kind).not.toBe("ok");
    expect(env.status.result.current.stale).toBe(false);
  });
});
