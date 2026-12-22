import { describe, expect, it } from "vitest";
import { draftTextHash } from "../draftPair";
import {
  classifySavedDrafts,
  DRAFT_BYTE_LIMIT,
  DRAFT_STORAGE_KEY,
  LEGACY_DRAFT_STORAGE_KEY,
  loadDraftEntriesOutcome,
  TAG_EDIT_STORAGE_KEY,
} from "../workspacePersistence";

const V2 = DRAFT_STORAGE_KEY;
const TAG = TAG_EDIT_STORAGE_KEY;
const envelope = (version: number, entries: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version, entries, ...extra });
const editKey = JSON.stringify(["metadata", "source", "/a.flac", "AudioTagForm.edits"]);
const rotation = (i: number) => JSON.stringify(["image", "source", `/photo-${i}.png`, "ImageRotateFlow.degrees"]);
const sharedRaw = envelope(2, { [rotation(0)]: { value: "cw90" } });
const edit = { title: { value: "New", base: "Song" } };
const tagRaw = (extra: Record<string, unknown> = {}) => envelope(1, { [editKey]: { value: edit } }, extra);

// Storage holding raw values, where a key in `failing` throws on read.
function storage(values: Record<string, string | null>, failing: readonly string[] = []) {
  const items = new Map(Object.entries(values).filter((pair): pair is [string, string] => pair[1] !== null));
  const writes: string[] = [];
  return {
    writes,
    getItem: (key: string) => {
      if (failing.includes(key)) throw new Error("read failed");
      return items.get(key) ?? null;
    },
    setItem: (key: string, value: string) => { writes.push(key); items.set(key, value); },
  };
}

const KINDS = {
  empty: { [V2]: null, [TAG]: null },
  readable: { [V2]: sharedRaw, [TAG]: tagRaw() },
  malformed: { [V2]: "{", [TAG]: "{" },
  oversized: {
    [V2]: envelope(2, {}, { pad: "x".repeat(DRAFT_BYTE_LIMIT) }),
    [TAG]: envelope(1, {}, { pad: "x".repeat(DRAFT_BYTE_LIMIT) }),
  },
  future: { [V2]: envelope(3, {}), [TAG]: envelope(2, {}) },
  read_error: { [V2]: null, [TAG]: null },
} as const;
type Kind = keyof typeof KINDS;
const stored = (shared: Kind, tag: Kind) => storage(
  { [V2]: KINDS[shared][V2], [TAG]: KINDS[tag][TAG] },
  [...(shared === "read_error" ? [V2] : []), ...(tag === "read_error" ? [TAG] : [])],
);

describe("classifySavedDrafts", () => {
  it.each(Object.keys(KINDS) as Kind[])("reads the shared save as %s on its own", kind => {
    expect(classifySavedDrafts(stored(kind, "empty"))).toEqual({ shared: kind, tag: "empty" });
  });

  it.each(Object.keys(KINDS) as Kind[])("reads the tag save as %s on its own", kind => {
    expect(classifySavedDrafts(stored("empty", kind))).toEqual({ shared: "empty", tag: kind });
  });

  it("reads both saves even when the first cannot be read", () => {
    expect(classifySavedDrafts(stored("malformed", "future"))).toEqual({ shared: "malformed", tag: "future" });
    expect(classifySavedDrafts(stored("read_error", "oversized"))).toEqual({ shared: "read_error", tag: "oversized" });
  });

  it("reads an older version's save in place of a missing shared save", () => {
    const legacy = storage({ [LEGACY_DRAFT_STORAGE_KEY]: envelope(1, { [rotation(0)]: { value: "cw90" } }) });
    expect(classifySavedDrafts(legacy)).toEqual({ shared: "readable", tag: "empty" });
  });
});

describe("loading both saves", () => {
  it.each([
    ["malformed", "future", "future"],
    ["oversized", "future", "future"],
    ["readable", "future", "future"],
    ["malformed", "read_error", "read_error"],
    ["future", "read_error", "future"],
    ["read_error", "future", "read_error"],
    ["oversized", "malformed", "oversized"],
    ["malformed", "oversized", "malformed"],
    ["readable", "oversized", "oversized"],
    ["empty", "malformed", "malformed"],
  ] as const)("protects every draft when the shared save is %s and the tag save %s", (shared, tag, reason) => {
    const saved = stored(shared, tag);
    expect(loadDraftEntriesOutcome(saved)).toEqual({ kind: "protected", reason });
    expect(saved.writes).toEqual([]);
  });

  it.each([
    ["a pair that is not an object", { pair: "abc" }],
    ["a pair with another field", { pair: { before: "-", after: "-", extra: "-" } }],
    ["a pair missing a hash", { pair: { before: "-" } }],
    ["a pair hash of another form", { pair: { before: "-", after: "XYZ" } }],
    ["taken-in values that are a list", { absorbed: [] }],
    ["a taken-in key of another form", { absorbed: { title: draftTextHash("Old") } }],
    ["a taken-in hash that is not text", { absorbed: { [draftTextHash("k")]: 1 } }],
  ])("protects every draft when the tag save holds %s", (_case, extra) => {
    const saved = storage({ [V2]: sharedRaw, [TAG]: tagRaw(extra) });
    expect(loadDraftEntriesOutcome(saved)).toEqual({ kind: "protected", reason: "malformed" });
  });

  const loadedEdit = (pair?: { before: string; after: string }) => {
    const outcome = loadDraftEntriesOutcome(storage({ [V2]: sharedRaw, [TAG]: tagRaw(pair === undefined ? {} : { pair }) }));
    return outcome.kind === "ready" ? outcome.entries[editKey] : outcome;
  };

  it("keeps the file values an edit replaced when the shared save is the one written with it", () => {
    expect(loadedEdit({ before: "-", after: draftTextHash(sharedRaw) })).toEqual({ value: edit });
  });

  it("forgets the file values when the shared save is the one from before the tag save, which an older Goop can write again", () => {
    const forgotten = { value: { title: { value: "New", base: null } } };
    expect(loadedEdit({ before: draftTextHash(sharedRaw), after: draftTextHash("other") })).toEqual(forgotten);
  });

  it("keeps the file values when the tag save found no shared save and there is still none", () => {
    const outcome = loadDraftEntriesOutcome(storage({ [TAG]: tagRaw({ pair: { before: "-", after: draftTextHash(sharedRaw) } }) }));
    expect(outcome.kind === "ready" ? outcome.entries[editKey] : outcome).toEqual({ value: edit });
  });

  it("forgets the file values when another Goop wrote the shared save since", () => {
    const forgotten = { value: { title: { value: "New", base: null } } };
    expect(loadedEdit({ before: draftTextHash("one"), after: draftTextHash("two") })).toEqual(forgotten);
    expect(loadedEdit()).toEqual(forgotten);
  });

  it("starts full, keeping every readable draft, when both saves together pass the entry limit", () => {
    const rotations = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [rotation(i), { value: "cw90" }]));
    const saved = storage({ [V2]: envelope(2, rotations), [TAG]: tagRaw() });
    const outcome = loadDraftEntriesOutcome(saved);
    expect(outcome).toMatchObject({ kind: "full", limit: { entries: 501 } });
    expect(Object.keys(outcome.kind === "full" ? outcome.entries : {})).toHaveLength(501);
    expect(saved.writes).toEqual([]);
  });

  it("starts full without moving an older version's save forward", () => {
    const rotations = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [rotation(i), { value: "cw90" }]));
    const saved = storage({ [LEGACY_DRAFT_STORAGE_KEY]: envelope(1, rotations), [TAG]: tagRaw() });
    expect(loadDraftEntriesOutcome(saved)).toMatchObject({ kind: "full", limit: { entries: 501 } });
    expect(saved.writes).toEqual([]);
  });
});
