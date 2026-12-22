import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TagEdits } from "@/features/metadata/tagEdits";
import { draftTextHash } from "../draftPair";
import { DRAFT_STORAGE_KEY as V2, TAG_EDIT_STORAGE_KEY as SIDE } from "../draftStorageKeys";
import { legacyTagValues } from "../legacyTagDrafts";
import type { DraftEntries } from "../workspacePersistence";
import type { WorkspaceTool } from "../workspaceDrafts";

// Round 8: an older value this Goop already took in, and that no edit holds, is
// set aside in the tag save. The shared save, which 0.3.12 treats as live input,
// never keeps an older slot after a save, and never a partial track map.

const LIMIT = 512 * 1024;
const LEGACY_SLOTS: ReadonlySet<string> = new Set([
  "AudioTagForm.title", "AudioTagForm.artist", "AudioTagForm.album", "AudioTagForm.albumArtist", "AudioTagForm.track",
  "AudioTagForm.disc", "AudioTagForm.year", "AudioTagForm.genre", "AudioTagForm.composer", "AudioTagForm.comment",
  "AudioBatchEditor.titles", "AudioBatchEditor.tracks",
]);
const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storedEntries = (raw: string | null | undefined) =>
  (JSON.parse(raw ?? "{}") as { entries?: Record<string, { value: unknown }> }).entries ?? {};
const legacySlotsIn = (raw: string) =>
  Object.keys(storedEntries(raw)).filter(k => LEGACY_SLOTS.has((JSON.parse(k) as string[]).at(-1) ?? ""));
const bytes = (value: string) => new TextEncoder().encode(value).length;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

type Attempt = { key: string; value: string; refused: boolean };

async function boot(saved: Record<string, string>, refuseWrite: (key: string) => boolean = () => false) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  const attempts: Attempt[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, value: string) => {
      const refused = refuseWrite(k);
      attempts.push({ key: k, value, refused });
      if (refused) throw new Error("storage unavailable");
      values.set(k, value);
    },
    removeItem: (k: string) => { values.delete(k); },
  });
  const drafts = await import("../workspaceDrafts");
  const persistence = await import("../workspacePersistence");
  function field<T>(tool: WorkspaceTool, scope: string[], slot: string, initial: T) {
    const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool, scope }, children);
    return renderHook(() => drafts.useWorkspaceDraftState<T>(slot, initial), { wrapper });
  }
  const status = renderHook(() => ({ persistence: drafts.useDraftPersistence(), entries: drafts.useWorkspaceDraftEntries() }));
  const reader = { getItem: (k: string) => values.get(k) ?? null, setItem: () => { throw new Error("a second load must not write"); } };
  const reload = () => persistence.loadDraftEntriesOutcome(reader as unknown as Storage);
  const snapshot = () => Object.fromEntries(values);
  const writes = () => attempts.map(attempt => attempt.key);
  return { values, attempts, writes, drafts, field, status, reload, snapshot };
}

// ---- 0.3.12's requests, modelled on its released forms ----

// The album form fills a missing map from the files; with a map, a row it lacks is "".
function released0312Batch(raw: string | undefined, scope: readonly string[], files: Record<string, { title: string; track: string }>) {
  const entries = storedEntries(raw);
  const titles = entries[key(...scope, "AudioBatchEditor.titles")]?.value as Record<string, string> | undefined;
  const tracks = entries[key(...scope, "AudioBatchEditor.tracks")]?.value as Record<string, string> | undefined;
  const sent = (map: Record<string, string> | undefined, path: string, file: string) => {
    const shown = map === undefined ? file : (map[path] ?? "");
    return shown === file ? null : shown;
  };
  return Object.fromEntries(Object.entries(files).map(([path, file]) =>
    [path, { title: sent(titles, path, file.title), track: sent(tracks, path, file.track) }]));
}

// The single-file form fills a missing slot from the file and sends a saved one when it differs.
function released0312Solo(raw: string | undefined, scope: readonly string[], fileTitle: string) {
  const saved = storedEntries(raw)[key(...scope, "AudioTagForm.title")]?.value;
  const shown = typeof saved === "string" ? saved : fileTitle;
  return { title: shown === fileTitle ? null : shown };
}

// ---- 31: the album rollback ----

const BATCH = ["batch", "/a.flac", "/b.flac"];
const titlesKey = key(...BATCH, "AudioBatchEditor.titles");
const tracksKey = key(...BATCH, "AudioBatchEditor.tracks");
const titlesSetAside = key(...BATCH, "AudioBatchEditor.titlesSetAside");
const tracksSetAside = key(...BATCH, "AudioBatchEditor.tracksSetAside");
const ALBUM_FILES = { "/a.flac": { title: "Song 1", track: "1" }, "/b.flac": { title: "Song 2", track: "2" } };
// 0.3.12 filled both rows from the files, then track two was edited and not saved.
const ALBUM_0312 = shared({
  [titlesKey]: { "/a.flac": "Song 1", "/b.flac": "Draft two" },
  [tracksKey]: { "/a.flac": "1", "/b.flac": "27" },
});

async function albumHistory(refuseFirstLaunch: boolean) {
  const first = await boot({ [V2]: ALBUM_0312 }, k => refuseFirstLaunch && k === V2);
  const titles = first.field<TagEdits>("metadata", BATCH, "AudioBatchEditor.titleEdits", {});
  const tracks = first.field<TagEdits>("metadata", BATCH, "AudioBatchEditor.trackEdits", {});
  expect(titles.result.current[0]["/b.flac"]?.value).toBe("Draft two");
  // The editor opens: row one equals its file and settles.
  act(() => {
    titles.result.current[1]({ "/b.flac": { value: "Draft two", base: null } });
    tracks.result.current[1]({ "/b.flac": { value: "27", base: null } });
  });
  const env = await boot(first.snapshot());
  const again = {
    titles: env.field<TagEdits>("metadata", BATCH, "AudioBatchEditor.titleEdits", {}),
    tracks: env.field<TagEdits>("metadata", BATCH, "AudioBatchEditor.trackEdits", {}),
  };
  // Use current tags.
  act(() => { again.titles.result.current[1]({}); again.tracks.result.current[1]({}); });
  return { first, env };
}

describe("31: an album edited in 0.3.12, then Use current tags here", () => {
  it.each([["refused", true], ["healthy", false]])("(%s first launch) leaves no partial track map, so 0.3.12 changes neither track", async (_, refused) => {
    const { first, env } = await albumHistory(refused);
    if (refused) expect(first.attempts.some(attempt => attempt.key === V2 && attempt.refused)).toBe(true);
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    const stored = env.values.get(V2);
    expect(storedEntries(stored)[titlesKey]).toBeUndefined();
    expect(storedEntries(stored)[tracksKey]).toBeUndefined();
    expect(released0312Batch(stored, BATCH, ALBUM_FILES)).toEqual({
      "/a.flac": { title: null, track: null },
      "/b.flac": { title: null, track: null },
    });
    const entries = env.status.result.current.entries;
    if (refused) {
      expect(entries[titlesSetAside]?.value).toEqual({ "/a.flac": ["Song 1"] });
      expect(entries[tracksSetAside]?.value).toEqual({ "/a.flac": ["1"] });
      expect(storedEntries(env.values.get(SIDE))[titlesSetAside]?.value).toEqual({ "/a.flac": ["Song 1"] });
    } else {
      expect(entries[titlesSetAside]).toBeUndefined();
      expect(entries[tracksSetAside]).toBeUndefined();
    }
    // An emptied edit map is not stored, so a restart reads every other entry back.
    const kept = Object.fromEntries(Object.entries(entries).filter(([, entry]) =>
      !(entry.value !== null && typeof entry.value === "object" && Object.keys(entry.value).length === 0)));
    const again = env.reload();
    expect(again.kind).toBe("ready");
    expect(again.kind === "ready" && again.entries).toEqual(kept);
  });
});

// ---- 32: the song rollback ----

const SOURCE = ["source", "/a.flac"];
const legacyTitle = key(...SOURCE, "AudioTagForm.title");
const soloEdits = key(...SOURCE, "AudioTagForm.edits");
const setAside = key(...SOURCE, "AudioTagForm.setAside");

// 0.3.12 saved `older` under its title slot; this Goop's first launch takes it in, then
// the form settles it (it equals the file) or the user dismisses it with Use current tags.
async function songHistory(older: string, refuseFirstLaunch: boolean) {
  const first = await boot({ [V2]: shared({ [legacyTitle]: older }) }, k => refuseFirstLaunch && k === V2);
  const solo = first.field<TagEdits>("metadata", SOURCE, "AudioTagForm.edits", {});
  expect(solo.result.current[0]).toEqual({ title: { value: older, base: null } });
  act(() => solo.result.current[1]({}));
  return boot(first.snapshot());
}

describe("32: a title 0.3.12 saved, then a save here", () => {
  it.each([["refused", true], ["healthy", false]])("(%s first launch) an untouched title Disk is never sent after saving New", async (_, refused) => {
    const env = await songHistory("Disk", refused);
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(storedEntries(env.values.get(V2))[legacyTitle]).toBeUndefined();
    expect(env.status.result.current.entries[soloEdits]).toBeUndefined();
    expect(env.status.result.current.entries[setAside]?.value).toEqual(refused ? { title: ["Disk"] } : undefined);
    const solo = env.field<TagEdits>("metadata", SOURCE, "AudioTagForm.edits", {});
    act(() => solo.result.current[1]({ title: { value: "New", base: "Disk" } }));
    // Save in place, then the queue finishes.
    act(() => env.drafts.clearWorkspaceDrafts("metadata", SOURCE, ["AudioTagForm."]));
    act(() => env.drafts.retireWorkspaceSource("metadata", "/a.flac"));
    expect(env.status.result.current.entries[setAside]).toBeUndefined();
    expect(storedEntries(env.values.get(SIDE))[setAside]).toBeUndefined();
    expect(storedEntries(env.values.get(V2))[legacyTitle]).toBeUndefined();
    expect(released0312Solo(env.values.get(V2), SOURCE, "New")).toEqual({ title: null });
  });

  it.each([["refused", true], ["healthy", false]])("(%s first launch) a dismissed older title is never offered or left in the shared save", async (_, refused) => {
    const env = await songHistory("Older", refused);
    expect(env.status.result.current.entries[soloEdits]).toBeUndefined();
    expect(env.status.result.current.entries[setAside]?.value).toEqual(refused ? { title: ["Older"] } : undefined);
    expect(storedEntries(env.values.get(V2))[legacyTitle]).toBeUndefined();
    expect(released0312Solo(env.values.get(V2), SOURCE, "Disk")).toEqual({ title: null });
    const again = env.reload();
    expect(again.kind).toBe("ready");
    expect(again.kind === "ready" && again.entries[soloEdits]).toBeUndefined();
  });
});

// ---- 34: no shared text this Goop writes holds an older slot ----

const legacyArtist = key(...SOURCE, "AudioTagForm.artist");
const OLDER = "Legacy two";
const RETYPED = shared({ [legacyTitle]: OLDER, [legacyArtist]: "New artist" });

// Case 27's histories: the older title is taken in and dismissed, one write of that
// save is cut, 0.3.12 then rewrites the shared save, and this Goop launches again.
async function history27(cut: "shared" | "last", between: boolean, after: string) {
  let phase: "launch" | "dismiss" = "launch";
  let dismissWrites = 0;
  const first = await boot({ [V2]: shared({ [legacyTitle]: OLDER }) }, k => {
    if (phase === "launch") return k === V2;
    dismissWrites += 1;
    return cut === "shared" ? k === V2 : dismissWrites === 3;
  });
  const solo = first.field<TagEdits>("metadata", SOURCE, "AudioTagForm.edits", {});
  phase = "dismiss";
  act(() => solo.result.current[1]({}));
  const runs = [first];
  let saved = first.snapshot();
  if (between) {
    const middle = await boot(saved);
    runs.push(middle);
    saved = middle.snapshot();
  }
  const last = await boot({ ...saved, [V2]: after });
  runs.push(last);
  return runs;
}

describe("34: after every history in case 27, no shared text written here holds an older slot", () => {
  it.each([
    ["(a) refused shared write, retyped", "shared", false, RETYPED],
    ["(b) last write cut, a launch between, retyped", "last", true, RETYPED],
    ["(c) last write cut, retyped", "last", false, RETYPED],
    ["(d) refused shared write, cleared", "shared", false, shared({})],
  ] as const)("%s", async (_, cut, between, after) => {
    const runs = await history27(cut, between, after);
    const sharedAttempts = runs.flatMap(run => run.attempts).filter(attempt => attempt.key === V2);
    expect(sharedAttempts.length).toBeGreaterThan(0);
    for (const attempt of sharedAttempts) expect(legacySlotsIn(attempt.value)).toEqual([]);
    const last = runs[runs.length - 1];
    expect(legacySlotsIn(last.values.get(V2) ?? "{}")).toEqual([]);
  });

  it("a refused shared write leaves the stored shared bytes unchanged", async () => {
    const before = shared({ [legacyTitle]: OLDER });
    const env = await boot({ [V2]: before }, k => k === V2);
    expect(env.attempts.some(attempt => attempt.key === V2 && attempt.refused)).toBe(true);
    expect(env.values.get(V2)).toBe(before);
    expect(env.status.result.current.persistence.kind).not.toBe("ok");
  });
});

// ---- 35: set-aside lists past 512 KiB ----

const OTHER_PAIR = { before: draftTextHash("an earlier shared save"), after: draftTextHash("an earlier shared save") };

function nearlyFull() {
  const maps: Record<string, unknown> = {};
  for (let m = 0; m < 3; m++) {
    maps[key("batch", `/x${m}.flac`, "AudioBatchEditor.titles")] =
      Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`/m${m}/p${String(i).padStart(4, "0")}.flac`, "v"]));
  }
  const filler = (lengths: readonly number[]) => Object.fromEntries(lengths.map((length, i) =>
    [JSON.stringify(["metadata", "batch", `/f${i}.flac`, "AudioBatchEditor.album"]), "a".repeat(length)]));
  const build = (lengths: readonly number[]) => {
    const values = { ...maps, ...filler(lengths) };
    const entries: DraftEntries = Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));
    return {
      [V2]: shared(values),
      [SIDE]: JSON.stringify({ version: 1, entries: {}, pair: OTHER_PAIR, absorbed: legacyTagValues(entries) }),
    };
  };
  const total = (saved: Record<string, string>) => bytes(saved[V2]) + bytes(saved[SIDE]);
  const base = [60_000, 60_000, 60_000, 60_000, 60_000];
  const without = total(build([...base, 0]));
  const last = LIMIT - 500 - without;
  expect(last).toBeGreaterThan(0);
  expect(last).toBeLessThanOrEqual(65_536);
  return build([...base, last]);
}

describe("35: set-aside lists past 512 KiB report full and write nothing", () => {
  it("keeps 0.3.12's bytes in both saves", async () => {
    const saved = nearlyFull();
    expect(bytes(saved[V2]) + bytes(saved[SIDE])).toBeLessThanOrEqual(LIMIT);
    expect(Object.keys(storedEntries(saved[V2])).length).toBeLessThanOrEqual(500);
    const env = await boot(saved);
    expect(env.status.result.current.persistence.kind).toBe("full");
    expect(env.writes()).toEqual([]);
    expect(env.snapshot()).toEqual(saved);
    const again = env.reload();
    expect(again.kind).toBe("full");
  });
});
