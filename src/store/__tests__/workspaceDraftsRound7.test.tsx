import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TagEdits } from "@/features/metadata/tagEdits";
import { draftTextHash } from "../draftPair";
import { DRAFT_STORAGE_KEY as V2, TAG_EDIT_STORAGE_KEY as SIDE } from "../draftStorageKeys";
import type { WorkspaceTool } from "../workspaceDrafts";
import { readDraftEntriesOutcome as readAsReleased } from "./fixtures/releasedV0312WorkspacePersistence";

// Round 7 (D-70): an older value that matches an earlier decision may be one
// 0.3.12 carried forward or one the user typed again; the stored bytes are the
// same. Round 8: it is never dropped and never left live in the shared save;
// it is set aside in the tag save, where the form offers it.

const SOURCE = ["source", "/a.flac"];
const legacyTitle = JSON.stringify(["metadata", ...SOURCE, "AudioTagForm.title"]);
const legacyArtist = JSON.stringify(["metadata", ...SOURCE, "AudioTagForm.artist"]);
const soloEdits = JSON.stringify(["metadata", ...SOURCE, "AudioTagForm.edits"]);
const setAside = JSON.stringify(["metadata", ...SOURCE, "AudioTagForm.setAside"]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }])) });
const storedEntries = (raw: string | undefined) => (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const OLDER = "Legacy two";
const RETYPED = shared({ [legacyTitle]: OLDER, [legacyArtist]: "New artist" });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

async function boot(saved: Record<string, string>, refuseWrite: (key: string) => boolean = () => false) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key);
      if (refuseWrite(key)) throw new Error("storage unavailable");
      values.set(key, value);
    },
    removeItem: (key: string) => { values.delete(key); },
  });
  const drafts = await import("../workspaceDrafts");
  const persistence = await import("../workspacePersistence");
  function field<T>(tool: WorkspaceTool, scope: string[], slot: string, initial: T) {
    const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool, scope }, children);
    return renderHook(() => drafts.useWorkspaceDraftState<T>(slot, initial), { wrapper });
  }
  const status = renderHook(() => ({ persistence: drafts.useDraftPersistence(), entries: drafts.useWorkspaceDraftEntries() }));
  const reader = { getItem: (key: string) => values.get(key) ?? null, setItem: () => { throw new Error("a second load must not write"); } };
  const reload = () => persistence.loadDraftEntriesOutcome(reader as unknown as Storage);
  const released = () => readAsReleased(reader as unknown as Storage);
  const snapshot = () => Object.fromEntries(values);
  return { values, writes, drafts, field, status, reload, released, snapshot };
}

// The older title is taken in, then dismissed with Use current tags; `cut`
// decides which write of that dismissal's save fails.
async function dismissedOlderTitle(cut: "shared" | "last") {
  let phase: "launch" | "dismiss" = "launch";
  let dismissWrites = 0;
  const env = await boot({ [V2]: shared({ [legacyTitle]: OLDER }) }, key => {
    if (phase === "launch") return key === V2;
    dismissWrites += 1;
    return cut === "shared" ? key === V2 : dismissWrites === 3;
  });
  const solo = env.field<TagEdits>("metadata", SOURCE, "AudioTagForm.edits", {});
  expect(solo.result.current[0]).toEqual({ title: { value: OLDER, base: null } });
  phase = "dismiss";
  act(() => solo.result.current[1]({}));
  expect(dismissWrites).toBe(cut === "shared" ? 2 : 3);
  expect(JSON.parse(env.values.get(SIDE) ?? "{}").absorbed).toBeDefined();
  expect(Object.keys(storedEntries(env.values.get(V2)))).toEqual(cut === "shared" ? [legacyTitle] : []);
  return env;
}

describe("27: a title typed again in 0.3.12 after it was dismissed here", () => {
  it("(a) a refused shared write, Clear and retype: the title is set aside and leaves the shared save", async () => {
    const before = await dismissedOlderTitle("shared");
    // 0.3.12: Clear, add the file again, type the same title and a new artist.
    const env = await boot({ ...before.snapshot(), [V2]: RETYPED });
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(env.writes).toEqual([SIDE, V2, SIDE]);
    const entries = env.status.result.current.entries;
    expect(entries[legacyTitle]).toBeUndefined();
    expect(entries[setAside]?.value).toEqual({ title: [OLDER] });
    expect(entries[soloEdits]?.value).toEqual({ artist: { value: "New artist", base: null } });
    const stored = storedEntries(env.values.get(V2));
    expect(stored[legacyTitle]).toBeUndefined();
    expect(stored[legacyArtist]).toBeUndefined();
    expect(stored[setAside]).toBeUndefined();
    const released = env.released();
    expect(released.kind).toBe("v2");
    expect(released.kind === "v2" && released.entries[legacyTitle]).toBeUndefined();
    const again = env.reload();
    expect(again.kind).toBe("ready");
    expect(again.kind === "ready" && again.entries).toEqual(entries);
  });

  it("(b) the last write cut, then a launch before 0.3.12: the retyped title is offered", async () => {
    const before = await dismissedOlderTitle("last");
    const between = await boot(before.snapshot());
    // The shared text does not change, so the first tag text is already the finished one.
    expect(between.writes).toEqual([SIDE, V2]);
    expect(JSON.parse(between.values.get(SIDE) ?? "{}").absorbed).toBeUndefined();
    expect(between.reload().kind).toBe("ready");
    const env = await boot({ ...between.snapshot(), [V2]: RETYPED });
    const entries = env.status.result.current.entries;
    expect(entries[legacyTitle]).toBeUndefined();
    expect(entries[soloEdits]?.value).toEqual({ title: { value: OLDER, base: null }, artist: { value: "New artist", base: null } });
  });

  it("(c) the last write cut and no launch between: the retyped title is set aside and leaves the shared save", async () => {
    const before = await dismissedOlderTitle("last");
    const env = await boot({ ...before.snapshot(), [V2]: RETYPED });
    const entries = env.status.result.current.entries;
    expect(entries[legacyTitle]).toBeUndefined();
    expect(entries[setAside]?.value).toEqual({ title: [OLDER] });
    expect(entries[soloEdits]?.value).toEqual({ artist: { value: "New artist", base: null } });
    expect(storedEntries(env.values.get(V2))[legacyTitle]).toBeUndefined();
    expect(env.reload().kind).toBe("ready");
  });

  it("(d) a record of an older value that is gone is pruned by one save", async () => {
    const before = await dismissedOlderTitle("shared");
    // 0.3.12 Clear removes the older title; nothing is typed again.
    const env = await boot({ ...before.snapshot(), [V2]: shared({}) });
    expect(env.writes).toEqual([SIDE, V2]);
    expect(JSON.parse(env.values.get(SIDE) ?? "{}").absorbed).toBeUndefined();
    expect(env.reload().kind).toBe("ready");
  });
});

describe("28: a set-aside older title is cleared by Save and by removal", () => {
  async function setAsideTitle() {
    const before = await dismissedOlderTitle("shared");
    const env = await boot({ ...before.snapshot(), [V2]: RETYPED });
    expect(env.status.result.current.entries[setAside]?.value).toEqual({ title: [OLDER] });
    expect(storedEntries(env.values.get(SIDE))[setAside]?.value).toEqual({ title: [OLDER] });
    return env;
  }

  it("Save in the tag form clears its own slots, the set-aside title with them", async () => {
    const env = await setAsideTitle();
    act(() => env.drafts.clearWorkspaceDrafts("metadata", SOURCE, ["AudioTagForm."]));
    const entries = env.status.result.current.entries;
    expect(entries[soloEdits]).toBeUndefined();
    expect(entries[setAside]).toBeUndefined();
    expect(storedEntries(env.values.get(SIDE))[setAside]).toBeUndefined();
    expect(storedEntries(env.values.get(V2))[legacyTitle]).toBeUndefined();
  });

  it("removing the file clears the set-aside title, as 0.3.12 clears its slots", async () => {
    const env = await setAsideTitle();
    act(() => env.drafts.forgetWorkspaceSource("metadata", "/a.flac"));
    expect(env.status.result.current.entries[setAside]).toBeUndefined();
    expect(storedEntries(env.values.get(SIDE))[setAside]).toBeUndefined();
    expect(storedEntries(env.values.get(V2))[legacyTitle]).toBeUndefined();
  });
});

// A tag save an earlier session wrote; 0.3.12 has since rewritten the shared save.
const OTHER_PAIR = { before: draftTextHash("an earlier shared save"), after: draftTextHash("an earlier shared save") };
const tagSave = (entries: Record<string, unknown>) =>
  JSON.stringify({ version: 1, entries: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, { value }])), pair: OTHER_PAIR });
const outputDir = JSON.stringify(["convert", "ConvertActionBar.overrideDir"]);
const olderDrafts = (count: number, width = 0) =>
  Array.from({ length: count }, (_, i) => `Older ${String(i).padStart(5, "0")}${"x".repeat(width)}`);

describe("29: tag edit maps are limited by size, not count", () => {
  it.each([999, 1000])("%i older titles, one more from 0.3.12, an artist and a setting survive a restart", async stored => {
    const title = { value: "Mine", base: null, alternatives: olderDrafts(stored) };
    const env = await boot({
      [V2]: shared({ [legacyTitle]: "One more", [outputDir]: "/out" }),
      [SIDE]: tagSave({ [soloEdits]: { title, artist: { value: "My artist", base: null } } }),
    });
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    const entries = env.status.result.current.entries;
    expect(entries[soloEdits]?.value).toEqual({
      title: { ...title, alternatives: [...title.alternatives, "One more"] },
      artist: { value: "My artist", base: null },
    });
    expect(entries[outputDir]?.value).toBe("/out");
    const again = env.reload();
    expect(again.kind).toBe("ready");
    expect(again.kind === "ready" && again.entries).toEqual(entries);
    const released = env.released();
    expect(released.kind === "v2" && released.entries[outputDir]?.value).toBe("/out");
  });

  it("a track map merged past 1,000 paths survives a restart", async () => {
    const scope = ["batch"];
    const legacyTitles = JSON.stringify(["metadata", ...scope, "AudioBatchEditor.titles"]);
    const titleEdits = JSON.stringify(["metadata", ...scope, "AudioBatchEditor.titleEdits"]);
    const older = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`/music/a${i}.flac`, `Old ${i}`]));
    const mine = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`/music/b${i}.flac`, { value: `Mine ${i}`, base: null }]));
    const env = await boot({ [V2]: shared({ [legacyTitles]: older, [outputDir]: "/out" }), [SIDE]: tagSave({ [titleEdits]: mine }) });
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    const entries = env.status.result.current.entries;
    const merged = entries[titleEdits]?.value as Record<string, unknown>;
    expect(Object.keys(merged)).toHaveLength(1200);
    expect(merged["/music/a7.flac"]).toEqual({ value: "Old 7", base: null });
    expect(merged["/music/b7.flac"]).toEqual({ value: "Mine 7", base: null });
    const again = env.reload();
    expect(again.kind).toBe("ready");
    expect(again.kind === "ready" && again.entries).toEqual(entries);
  });
});

describe("30: older drafts past 512 KiB report full and write nothing", () => {
  it("at load, on autosave and on Try again, then saves once when they fit", async () => {
    const title = { value: "Mine", base: null, alternatives: olderDrafts(1600, 295) };
    const saved = {
      [V2]: shared({ [legacyArtist]: "a".repeat(65_000), [outputDir]: "/out" }),
      [SIDE]: tagSave({ [soloEdits]: { title } }),
    };
    expect(new TextEncoder().encode(saved[SIDE]).length).toBeLessThan(512 * 1024);
    const env = await boot(saved);
    expect(env.status.result.current.persistence.kind).toBe("full");
    expect(env.writes).toEqual([]);
    const solo = env.field<TagEdits>("metadata", SOURCE, "AudioTagForm.edits", {});
    expect(solo.result.current[0]).toEqual({ title, artist: { value: "a".repeat(65_000), base: null } });
    const rotate = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
    act(() => rotate.result.current[1]("cw180"));
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(env.status.result.current.persistence.kind).toBe("full");
    expect(env.writes).toEqual([]);
    expect(env.snapshot()).toEqual(saved);
    act(() => solo.result.current[1](edits => ({ ...edits, title: { value: "Mine", base: null } })));
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(env.writes).toEqual([SIDE, V2, SIDE]);
    const again = env.reload();
    expect(again.kind).toBe("ready");
    expect(again.kind === "ready" && again.entries).toEqual(env.status.result.current.entries);
  });
});
