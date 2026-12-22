import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TagEdits } from "@/features/metadata/tagEdits";
import { DRAFT_STORAGE_KEY as V2, TAG_EDIT_STORAGE_KEY as SIDE } from "../draftStorageKeys";
import type { WorkspaceTool } from "../workspaceDrafts";
import { readDraftEntriesOutcome as readAsReleased } from "./fixtures/releasedV0312WorkspacePersistence";

// Round 5 (D-70): the tag save and the shared save are one save. A write cut
// between them, a 0.3.12 session in between, a save Goop cannot read and the
// combined limit must never cost the user an edit or overwrite stored work.

const savedKey = (i: number) => JSON.stringify(["image", "source", `/photo-${i}.png`, "ImageRotateFlow.degrees"]);
const savedEntries = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [savedKey(i), { value: "cw90" }]));
const savedRaw = (count: number, version = 2) => JSON.stringify({ version, entries: savedEntries(count) });
const imageKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
const legacyTitle = JSON.stringify(["metadata", "source", "/a.flac", "AudioTagForm.title"]);
const soloEdits = JSON.stringify(["metadata", "source", "/a.flac", "AudioTagForm.edits"]);
const setAside = JSON.stringify(["metadata", "source", "/a.flac", "AudioTagForm.setAside"]);
const batchTracks = JSON.stringify(["metadata", "batch", "/a.flac", "/b.flac", "AudioBatchEditor.trackEdits"]);
const tagRaw = (version = 1) => JSON.stringify({ version, entries: { [soloEdits]: { value: { title: { value: "tag", base: "disk" } } } } });
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }])) });
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

const LIVE_SOLO: TagEdits = { artist: { value: "Live edit", base: "Artist 1" } };
const LIVE_TRACKS: TagEdits = { "/a.flac": { value: "11", base: null }, "/b.flac": { value: "17", base: null } };
// The same edits once the file value each replaced is no longer known.
const unchecked = (edits: TagEdits): TagEdits =>
  Object.fromEntries(Object.entries(edits).map(([field, edit]) => [field, { ...edit, base: null }]));

type Control = { refuseWrite: (key: string) => boolean; failReadKey: string | null };
const healthy: Control = { refuseWrite: () => false, failReadKey: null };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

async function boot(saved: Record<string, string>, control: Control = healthy) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (key === control.failReadKey) throw new Error("storage unavailable");
      return values.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      writes.push(key);
      if (control.refuseWrite(key)) throw new Error("quota");
      values.set(key, value);
    },
    removeItem: (key: string) => { writes.push(`remove ${key}`); values.delete(key); },
  });
  const drafts = await import("../workspaceDrafts");
  const persistence = await import("../workspacePersistence");
  function field<T>(tool: WorkspaceTool, scope: string[], slot: string, initial: T) {
    const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool, scope }, children);
    return renderHook(() => drafts.useWorkspaceDraftState<T>(slot, initial), { wrapper });
  }
  const status = renderHook(() => ({
    persistence: drafts.useDraftPersistence(),
    failed: drafts.useDraftPersistenceFailed(),
    entries: drafts.useWorkspaceDraftEntries(),
  }));
  const reader = { getItem: (key: string) => values.get(key) ?? null, setItem: () => { throw new Error("a reload must not write"); } };
  const reload = () => persistence.loadDraftEntriesOutcome(reader as unknown as Storage);
  const reloaded = () => {
    const loaded = reload();
    return loaded.kind === "protected" ? null : loaded.entries;
  };
  const released = () => readAsReleased(reader as unknown as Storage).kind;
  return { values, writes, drafts, field, status, reload, reloaded, released };
}
type Booted = Awaited<ReturnType<typeof boot>>;

function liveWork(env: Booted) {
  const image = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
  const solo = env.field<TagEdits>("metadata", ["source", "/a.flac"], "AudioTagForm.edits", {});
  const tracks = env.field<TagEdits>("metadata", ["batch", "/a.flac", "/b.flac"], "AudioBatchEditor.trackEdits", {});
  act(() => image.result.current[1]("cw180"));
  act(() => solo.result.current[1](LIVE_SOLO));
  act(() => tracks.result.current[1](LIVE_TRACKS));
  return () => [image.result.current[0], solo.result.current[0], tracks.result.current[0]];
}
const LIVE = ["cw180", LIVE_SOLO, LIVE_TRACKS];

describe("a 0.3.12 session between two saves", () => {
  async function absorbedTitle() {
    let refuse = true;
    const env = await boot({ [V2]: shared({ [legacyTitle]: "Old 2" }) }, { refuseWrite: key => refuse && key === V2, failReadKey: null });
    const solo = env.field<TagEdits>("metadata", ["source", "/a.flac"], "AudioTagForm.edits", {});
    act(() => solo.result.current[1]({ title: { value: "New 1", base: "Song 1" } }));
    expect(env.writes).toContain(SIDE);
    return { env, unrefuse: () => { refuse = false; } };
  }

  it("an older Clear that restores the same empty file list still requires a decision", async () => {
    const files = JSON.stringify(["metadata", "MetadataPage.files"]);
    const env = await boot({ [V2]: shared({ [files]: [] }) });
    const solo = env.field<TagEdits>("metadata", ["source", "/a.flac"], "AudioTagForm.edits", {});
    act(() => solo.result.current[1](LIVE_SOLO));
    expect(env.released()).toBe("v2");
    expect(env.reloaded()?.[soloEdits]?.value).toEqual(LIVE_SOLO);
    env.values.set(V2, shared({ [files]: [] }));
    expect(env.reloaded()?.[soloEdits]?.value).toEqual({ artist: { value: "Live edit", base: null } });
  });

  it("12: a legacy title already absorbed and carried forward by 0.3.12 is not a new draft and is set aside", async () => {
    const { env, unrefuse } = await absorbedTitle();
    unrefuse();
    // 0.3.12 still finds "Old 2" in the shared save and writes it back with its own work.
    const carried = JSON.parse(env.values.get(V2) ?? "{}") as { entries: Record<string, unknown> };
    env.values.set(V2, JSON.stringify({ version: 2, entries: { ...carried.entries, [savedKey(0)]: { value: "cw90" } } }));
    const entries = env.reloaded();
    expect(entries).not.toBeNull();
    // Round 8: the same bytes may be a title typed again, so it is set aside, not dropped.
    expect(entries?.[legacyTitle]).toBeUndefined();
    expect(entries?.[setAside]?.value).toEqual({ title: ["Old 2"] });
    expect(entries?.[soloEdits]?.value).toEqual({ title: { value: "New 1", base: null } });
    expect(env.released()).toBe("v2");
  });

  it("keeps a freshly typed older title matching a previously resolved one", async () => {
    const { env, unrefuse } = await absorbedTitle();
    unrefuse();
    act(() => { env.drafts.retryDraftPersistence(); });
    env.values.set(V2, shared({ [legacyTitle]: "Old 2" }));
    expect(env.reloaded()?.[soloEdits]?.value).toEqual({ title: { value: "New 1", base: null, alternatives: ["Old 2"] } });
  });

  it("17: a restart after the shared write failed keeps the tag save, asks about its edit and sets the absorbed title aside", async () => {
    const { env } = await absorbedTitle();
    const entries = env.reloaded();
    expect(entries?.[legacyTitle]).toBeUndefined();
    expect(entries?.[setAside]?.value).toEqual({ title: ["Old 2"] });
    // The shared save still holds the text 0.3.12 could write again, so the file value is asked again.
    expect(entries?.[soloEdits]?.value).toEqual({ title: { value: "New 1", base: null } });
    expect(env.released()).toBe("v2");
  });

  it("RF3: a later save that succeeds never brings the absorbed title back", async () => {
    const { env, unrefuse } = await absorbedTitle();
    unrefuse();
    const image = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
    act(() => image.result.current[1]("cw180"));
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(env.values.get(V2)).not.toContain("AudioTagForm.title");
    const entries = env.reloaded();
    expect(Object.keys(entries ?? {})).not.toContain(legacyTitle);
    expect(entries?.[soloEdits]?.value).toEqual({ title: { value: "New 1", base: "Song 1" } });
    expect(entries?.[imageKey]?.value).toBe("cw180");
    expect(env.released()).toBe("v2");
  });

  it("14: the launch saves the older draft beside the newer one once, and loading twice gives the same entries", async () => {
    const env = await boot({
      [V2]: shared({ [legacyTitle]: "Old 2" }),
      [SIDE]: JSON.stringify({ version: 1, entries: { [soloEdits]: { value: { title: { value: "New 1", base: "Song 1" } } } } }),
    });
    expect(env.writes).toEqual([SIDE, V2, SIDE]);
    const first = env.reloaded();
    expect(env.reloaded()).toEqual(first);
    expect(Object.keys(first ?? {})).not.toContain(legacyTitle);
    expect(first?.[soloEdits]?.value).toEqual({ title: { value: "New 1", base: null, alternatives: ["Old 2"] } });
    expect(env.writes).toEqual([SIDE, V2, SIDE]);
  });
});

describe("15: live work survives a save cut between the two keys", () => {
  for (const which of [V2, SIDE]) {
    for (const route of ["retry", "recover"] as const) {
      for (const ending of ["continue", "restart"] as const) {
        it(`${which === V2 ? "shared" : "tag"} write refused, ${route}, ${ending}`, async () => {
          let refuse = true;
          const env = await boot({ [V2]: savedRaw(1), [SIDE]: "{" }, { refuseWrite: key => refuse && key === which, failReadKey: null });
          const live = liveWork(env);
          const again = () => act(() => { if (route === "retry") env.drafts.retryDraftPersistence(); else env.drafts.recoverSavedDrafts(); });

          act(() => { env.drafts.recoverSavedDrafts(); });
          expect(live()).toEqual(LIVE);
          expect(env.status.result.current.failed).toBe(true);
          again();
          expect(live()).toEqual(LIVE);
          expect(env.status.result.current.failed).toBe(true);

          if (ending === "restart") {
            // Only what reached storage comes back, and no stored older value replaces a newer one.
            // The shared save still holds text 0.3.12 could write again, so every file value is asked again.
            expect(env.values.get(V2)).toBe(savedRaw(1));
            const entries = env.reloaded();
            if (which === V2) {
              expect(entries?.[soloEdits]?.value).toEqual(unchecked(LIVE_SOLO));
              expect(entries?.[batchTracks]?.value).toEqual(unchecked(LIVE_TRACKS));
            } else {
              expect(env.values.get(SIDE)).toBe("{");
              expect(entries).toBeNull();
            }
            return;
          }

          refuse = false;
          again();
          expect(live()).toEqual(LIVE);
          expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
          const entries = env.reloaded();
          expect(entries?.[imageKey]?.value).toBe("cw180");
          expect(entries?.[soloEdits]?.value).toEqual(LIVE_SOLO);
          expect(entries?.[batchTracks]?.value).toEqual(LIVE_TRACKS);
        });
      }
    }
  }
});

describe("after a recovery, this session's edits stay in charge", () => {
  it("a transient read error on retry never restores the older half over live changes", async () => {
    let refuse = true;
    const control: Control = { refuseWrite: key => refuse && key === V2, failReadKey: null };
    const env = await boot({ [V2]: shared({ [imageKey]: "cw90" }) }, control);
    const live = liveWork(env);
    control.failReadKey = SIDE;
    act(() => { env.drafts.retryDraftPersistence(); });
    control.failReadKey = null;
    refuse = false;
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(live()).toEqual(LIVE);
    expect(env.reloaded()?.[imageKey]?.value).toBe("cw180");
    expect(env.status.result.current.persistence.kind).toBe("ok");
  });

  it("15b: a save cut halfway after a launch read error is never replaced by the half that reached storage", async () => {
    let refuse = true;
    const control: Control = { refuseWrite: key => refuse && key === V2, failReadKey: V2 };
    const env = await boot({}, control);
    const live = liveWork(env);
    control.failReadKey = null;

    act(() => { env.drafts.retryDraftPersistence(); });
    expect(env.values.has(SIDE)).toBe(true);
    expect(env.values.has(V2)).toBe(false);
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(live()).toEqual(LIVE);
    expect(env.status.result.current.failed).toBe(true);

    refuse = false;
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    const entries = env.reloaded();
    expect(entries?.[imageKey]?.value).toBe("cw180");
    expect(entries?.[soloEdits]?.value).toEqual(LIVE_SOLO);
    expect(entries?.[batchTracks]?.value).toEqual(LIVE_TRACKS);
  });

  it("autosave checks both saves first, never writes over a newer Goop's save, and saves once it can", async () => {
    let refuse = true;
    const env = await boot({ [V2]: savedRaw(1), [SIDE]: "{" }, { refuseWrite: key => refuse && key === V2, failReadKey: null });
    const live = liveWork(env);
    const image = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
    act(() => { env.drafts.recoverSavedDrafts(); });
    env.values.set(SIDE, tagRaw(2));
    env.writes.length = 0;
    refuse = false;

    act(() => image.result.current[1]("cw270"));
    act(() => { env.drafts.retryDraftPersistence(); });
    let recovered = true;
    act(() => { recovered = env.drafts.recoverSavedDrafts(); });
    expect(recovered).toBe(false);
    expect(env.writes).toEqual([]);
    expect(env.values.get(SIDE)).toBe(tagRaw(2));
    expect(env.status.result.current.failed).toBe(true);

    env.values.set(SIDE, tagRaw());
    act(() => image.result.current[1]("cw180"));
    expect(live()).toEqual(LIVE);
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    const entries = env.reloaded();
    expect(entries?.[imageKey]?.value).toBe("cw180");
    expect(entries?.[soloEdits]?.value).toEqual(LIVE_SOLO);
    expect(entries?.[batchTracks]?.value).toEqual(LIVE_TRACKS);
  });

  it("a Forget refused over a newer Goop's save leaves memory in charge once storage reads again", async () => {
    const env = await boot({ [V2]: savedRaw(499), [SIDE]: "{" });
    const live = liveWork(env);
    act(() => { env.drafts.recoverSavedDrafts(); });
    expect(env.status.result.current.persistence.kind).toBe("full");
    env.values.set(V2, savedRaw(1, 3));
    env.writes.length = 0;

    let forgot = true;
    act(() => { forgot = env.drafts.forgetEarlierDrafts(); });
    expect(forgot).toBe(false);
    expect(env.writes).toEqual([]);

    env.values.set(V2, savedRaw(1));
    env.values.set(SIDE, tagRaw());
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(live()).toEqual(LIVE);
    expect(Object.keys(env.status.result.current.entries)).toHaveLength(502);
    expect(env.values.get(SIDE)).toBe(tagRaw());
  });
});

it("16: a refused tag-save write leaves the shared save unwritten", async () => {
  const env = await boot({ [V2]: savedRaw(1), [SIDE]: tagRaw() }, { refuseWrite: key => key === SIDE, failReadKey: null });
  const image = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
  act(() => image.result.current[1]("cw180"));
  expect(env.writes).toContain(SIDE);
  expect(env.writes).not.toContain(V2);
  expect(env.values.get(V2)).toBe(savedRaw(1));
  expect(env.status.result.current.persistence).toEqual({ kind: "write_failed" });
});

describe("a save Goop must not replace is never written", () => {
  const cases: { name: string; saved: Record<string, string>; failReadKey?: string }[] = [
    { name: "18: shared unreadable, tag save from a newer Goop", saved: { [V2]: "{", [SIDE]: tagRaw(2) } },
    { name: "19: shared from a newer Goop, tag save unreadable", saved: { [V2]: savedRaw(1, 3), [SIDE]: "{" } },
    { name: "20: shared over the entry limit, tag save from a newer Goop", saved: { [V2]: savedRaw(501), [SIDE]: tagRaw(2) } },
    { name: "21a: the shared save cannot be read", saved: { [V2]: savedRaw(1), [SIDE]: tagRaw() }, failReadKey: V2 },
    { name: "21b: the tag save cannot be read", saved: { [V2]: savedRaw(1), [SIDE]: tagRaw() }, failReadKey: SIDE },
    { name: "RF5: shared readable, tag save from a newer Goop", saved: { [V2]: savedRaw(1), [SIDE]: tagRaw(2) } },
  ];
  for (const { name, saved, failReadKey } of cases) {
    it(name, async () => {
      const env = await boot(saved, { refuseWrite: () => false, failReadKey: failReadKey ?? null });
      const image = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
      let recovered = true;
      let forgot = true;
      act(() => { recovered = env.drafts.recoverSavedDrafts(); });
      act(() => { forgot = env.drafts.forgetEarlierDrafts(); });
      act(() => { env.drafts.retryDraftPersistence(); });
      act(() => image.result.current[1]("cw180"));
      expect([recovered, forgot]).toEqual([false, false]);
      expect(env.writes).toEqual([]);
      expect(env.values.get(V2)).toBe(saved[V2]);
      expect(env.values.get(SIDE)).toBe(saved[SIDE]);
      expect(env.status.result.current.failed).toBe(true);
    });
  }
});

describe("protection during ordinary typing", () => {
  for (const key of [V2, SIDE]) {
    for (const failure of ["future", "unreadable"]) {
      it(`refuses autosave when ${key} becomes ${failure} after load`, async () => {
        const control: Control = { ...healthy };
        const env = await boot({}, control);
        const edit = env.field<TagEdits>("metadata", ["source", "/a.flac"], "AudioTagForm.edits", {});
        if (failure === "future") env.values.set(key, key === V2 ? savedRaw(1, 3) : tagRaw(2));
        else control.failReadKey = key;
        env.writes.length = 0;
        const before = new Map(env.values);
        act(() => edit.result.current[1](LIVE_SOLO));
        expect(env.writes).toEqual([]);
        expect(env.values).toEqual(before);
        expect(env.status.result.current.failed).toBe(true);
        expect(edit.result.current[0]).toEqual(LIVE_SOLO);
      });
    }
  }
});

describe("the combined limit is checked at load", () => {
  const filesKey = JSON.stringify(["image", "ImagePage.files"]);
  const files = Array.from({ length: 150 }, (_, i) => `/${i}-${"x".repeat(4000)}.png`);
  const bigShared = JSON.stringify({ version: 2, entries: { [filesKey]: { value: files.slice(0, 126) } } });
  const bigSide = (chars: number) =>
    JSON.stringify({ version: 1, entries: { [soloEdits]: { value: { comment: { value: "c".repeat(chars), base: "" } } } } });

  it.each(["retry", "recover"])("preserves distinct fields inside the same draft on first %s", async route => {
    const control: Control = { ...healthy, failReadKey: route === "retry" ? SIDE : null };
    const side = JSON.parse(tagRaw());
    side.entries[batchTracks] = { value: { "/a.flac": { value: "7", base: null } } };
    const env = await boot({ [V2]: route === "retry" ? savedRaw(1) : "{", [SIDE]: JSON.stringify(side) }, control);
    const work = liveWork(env);
    control.failReadKey = null;
    act(() => {
      if (route === "retry") env.drafts.retryDraftPersistence();
      else env.drafts.recoverSavedDrafts();
    });
    const solo = { ...LIVE_SOLO, title: { value: "tag", base: null } };
    const tracks = { ...LIVE_TRACKS, "/a.flac": { value: "7", base: null } };
    expect(work()).toEqual(["cw180", solo, tracks]);
    expect(env.reloaded()?.[soloEdits]?.value).toEqual(solo);
    expect(env.reloaded()?.[batchTracks]?.value).toEqual(tracks);
  });

  it.each([1, 500])("retains unrelated live work when retry restores %i shared entries", async count => {
    const control: Control = { ...healthy, failReadKey: SIDE };
    const env = await boot({ [V2]: savedRaw(count), [SIDE]: tagRaw() }, control);
    const image = env.field("image", [], "ImageRotateFlow.degrees", "cw90");
    act(() => image.result.current[1]("cw180"));
    control.failReadKey = null;
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(image.result.current[0]).toBe("cw180");
    expect(Object.keys(env.status.result.current.entries)).toHaveLength(count + 2);
    if (count === 500) {
      expect(env.status.result.current.persistence).toMatchObject({ kind: "full", entries: 502 });
      expect(env.writes).toEqual([]);
      expect(env.drafts.draftForgetAvailable()).toBe(true);
    } else {
      expect(env.reloaded()?.[imageKey]?.value).toBe("cw180");
      expect(env.status.result.current.persistence.kind).toBe("ok");
    }
  });

  it("reports the combined limit when a retry first reads both parts", async () => {
    const control: Control = { ...healthy, failReadKey: SIDE };
    const env = await boot({ [V2]: savedRaw(500), [SIDE]: tagRaw() }, control);
    expect(env.status.result.current.persistence.kind).toBe("write_failed");
    control.failReadKey = null;
    act(() => { env.drafts.retryDraftPersistence(); });
    expect(Object.keys(env.status.result.current.entries)).toHaveLength(501);
    expect(env.status.result.current.persistence).toMatchObject({ kind: "full", entries: 501 });
    expect(env.drafts.draftForgetAvailable()).toBe(true);
    expect(env.writes).toEqual([]);
  });

  it("22: 500 shared entries and one tag entry load as full with 501, all kept", async () => {
    const env = await boot({ [V2]: savedRaw(500), [SIDE]: tagRaw() });
    expect(env.writes).toEqual([]);
    expect(env.status.result.current.persistence).toEqual({ kind: "full", entries: 501, bytes: utf8Bytes(savedRaw(500)) + utf8Bytes(tagRaw()) });
    expect(Object.keys(env.status.result.current.entries)).toHaveLength(501);
  });

  it("23: 527,606 combined bytes load as full, nothing dropped", async () => {
    expect(utf8Bytes(bigShared) + utf8Bytes(bigSide(22000))).toBe(527606);
    const env = await boot({ [V2]: bigShared, [SIDE]: bigSide(22000) });
    expect(env.writes).toEqual([]);
    expect(env.status.result.current.persistence).toEqual({ kind: "full", entries: 2, bytes: 527606 });
    expect(Object.keys(env.status.result.current.entries).sort()).toEqual([filesKey, soloEdits].sort());
  });

  it("counts the tag pair required for the next save at launch", async () => {
    const env = await boot({ [V2]: bigShared, [SIDE]: bigSide(18650) });
    expect(env.status.result.current.persistence).toMatchObject({ kind: "full", entries: 2 });
    expect(Object.keys(env.status.result.current.entries).sort()).toEqual([filesKey, soloEdits].sort());
    expect(env.writes).toEqual([]);
  });

  it("24: the 500-entry and 505,706-byte controls load as ok", async () => {
    const counted = await boot({ [V2]: savedRaw(499), [SIDE]: tagRaw() });
    expect(counted.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(Object.keys(counted.status.result.current.entries)).toHaveLength(500);
    cleanup();
    expect(utf8Bytes(bigShared) + utf8Bytes(bigSide(100))).toBe(505706);
    const sized = await boot({ [V2]: bigShared, [SIDE]: bigSide(100) });
    expect(sized.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(Object.keys(sized.status.result.current.entries)).toHaveLength(2);
  });
});
