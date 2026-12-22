import { describe, expect, it } from "vitest";
import {
  AUDIO_TAG_KEYS, DRAFT_TEXT_LIMIT, STORED_ITEMS_LIMIT, TAG_BASE_LIMIT, dropConflicts, dropSettled, editTag, keepConflicts, keepOlderConflicts, restoredEdits, storableTagEdits,
  expectedTags, shownTags, storedFields, storedItems, tagChange, tagField, tooLongForDraft, validTagEdits,
} from "../tagEdits";
import storedTagKeys from "../storedTagKeys.json";
import type { MetadataView } from "@/types";

describe("tagField", () => {
  it("shows the file's value when nothing was edited", () => {
    expect(tagField(undefined, "Song")).toEqual({ kind: "current", shown: "Song" });
    expect(tagField(undefined, null)).toEqual({ kind: "current", shown: "" });
  });

  it("shows an edit made against the value the file still holds", () => {
    expect(tagField({ value: "New", base: "Song" }, "Song")).toEqual({ kind: "edited", shown: "New" });
    expect(tagField({ value: "", base: "Song" }, "Song")).toEqual({ kind: "edited", shown: "" });
    expect(tagField({ value: "New", base: "" }, null)).toEqual({ kind: "edited", shown: "New" });
  });

  it("treats an edit the file already matches as no change", () => {
    expect(tagField({ value: "Saved", base: "Song" }, "Saved")).toEqual({ kind: "current", shown: "Saved" });
  });

  it("flags an edit made against a value the file no longer holds", () => {
    expect(tagField({ value: "Mine", base: "" }, "Theirs")).toEqual({ kind: "conflict", shown: "Mine", current: "Theirs", older: [] });
    expect(tagField({ value: "Mine", base: null }, "Theirs")).toEqual({ kind: "conflict", shown: "Mine", current: "Theirs", older: [] });
    expect(tagField({ value: "", base: null }, "Theirs")).toEqual({ kind: "conflict", shown: "", current: "Theirs", older: [] });
  });

  it("asks about an edit with older drafts, even against the value it replaced", () => {
    expect(tagField({ value: "New 1", base: "Song 1", alternatives: ["Old 2"] }, "Song 1"))
      .toEqual({ kind: "conflict", shown: "New 1", current: "Song 1", older: ["Old 2"] });
  });

  it("still asks when the file holds one of the drafts", () => {
    expect(tagField({ value: "New 1", base: null, alternatives: ["Old 2"] }, "Old 2"))
      .toEqual({ kind: "conflict", shown: "New 1", current: "Old 2", older: ["Old 2"] });
    expect(tagField({ value: "Song 1", base: null, alternatives: ["Old 2", "Old 3"] }, "Song 1"))
      .toEqual({ kind: "conflict", shown: "Song 1", current: "Song 1", older: ["Old 2", "Old 3"] });
  });
});

describe("tagChange", () => {
  it("sends only edits made against the current value", () => {
    expect(tagChange(tagField(undefined, "Song"))).toBeNull();
    expect(tagChange(tagField({ value: "New", base: "Song" }, "Song"))).toBe("New");
    expect(tagChange(tagField({ value: "", base: "Song" }, "Song"))).toBe("");
    expect(tagChange(tagField({ value: "Mine", base: null }, "Theirs"))).toBeNull();
    expect(tagChange(tagField({ value: "New 1", base: "Song 1", alternatives: ["Old 2"] }, "Song 1"))).toBeNull();
  });
});

describe("editTag", () => {
  it("records the value the edit replaced", () => {
    expect(editTag({}, "title", "New", "Song")).toEqual({ title: { value: "New", base: "Song" } });
    expect(editTag({}, "title", "", "Song")).toEqual({ title: { value: "", base: "Song" } });
    expect(editTag({}, "/a.flac", "1", null)).toEqual({ "/a.flac": { value: "1", base: "" } });
  });

  it("forgets an edit typed back to the file's value", () => {
    const edits = { title: { value: "New", base: "Song" }, artist: { value: "Band", base: "" } };
    expect(editTag(edits, "title", "Song", "Song")).toEqual({ artist: { value: "Band", base: "" } });
  });

  it("returns new records without changing the old one", () => {
    const edits = Object.freeze({ title: Object.freeze({ value: "New", base: "Song" }) });
    const next = editTag(edits, "title", "Newer", "Song");
    expect(next).toEqual({ title: { value: "Newer", base: "Song" } });
    expect(edits).toEqual({ title: { value: "New", base: "Song" } });
  });
});

describe("conflict choices", () => {
  const edits = { title: { value: "Mine", base: "" }, artist: { value: "Band", base: "Old" }, genre: { value: "Pop", base: null } };
  const current = { title: "Theirs", artist: "Old", genre: "Pop" };

  it("keeps conflicting edits as edits against the file's current value", () => {
    expect(keepConflicts(edits, current)).toEqual({ title: { value: "Mine", base: "Theirs" }, artist: { value: "Band", base: "Old" }, genre: { value: "Pop", base: null } });
  });

  it("drops only the conflicting edits", () => {
    expect(dropConflicts(edits, current)).toEqual({ artist: { value: "Band", base: "Old" }, genre: { value: "Pop", base: null } });
  });
});

describe("choices for drafts from an older Goop", () => {
  // Title has two older drafts; Artist changed on disk under a plain edit.
  const edits = {
    title: { value: "New 1", base: null, alternatives: ["Old 2", "Old 3"] },
    artist: { value: "Mine", base: "Artist 1" },
    genre: { value: "Jazz", base: "Rock" },
  };
  const current = { title: "Song 1", artist: "Artist 2", genre: "Rock" };

  it("Keep my edits keeps this version's drafts against the file and forgets the older ones", () => {
    expect(keepConflicts(edits, current)).toEqual({
      title: { value: "New 1", base: "Song 1" },
      artist: { value: "Mine", base: "Artist 2" },
      genre: { value: "Jazz", base: "Rock" },
    });
  });

  it("Keep my edits forgets a draft the file already holds", () => {
    expect(keepConflicts({ title: { value: "Song 1", base: null, alternatives: ["Old 2"] } }, { title: "Song 1" })).toEqual({});
  });

  it("Use current tags drops older drafts with the edit", () => {
    expect(dropConflicts(edits, current)).toEqual({ genre: { value: "Jazz", base: "Rock" } });
  });

  it("Use the older Goop's edits takes the latest older draft and settles only those conflicts", () => {
    expect(keepOlderConflicts(edits, current)).toEqual({
      title: { value: "Old 3", base: "Song 1" },
      artist: { value: "Mine", base: "Artist 1" },
      genre: { value: "Jazz", base: "Rock" },
    });
  });

  it("Use the older Goop's edits forgets the edit when the file already holds that draft", () => {
    expect(keepOlderConflicts({ title: { value: "New 1", base: null, alternatives: ["Old 2"] } }, { title: "Old 2" })).toEqual({});
  });

  it("returns new records without changing the old one", () => {
    const frozen = Object.freeze({ title: Object.freeze({ value: "New 1", base: null, alternatives: Object.freeze(["Old 2"]) }) });
    expect(keepOlderConflicts(frozen, { title: "Song 1" })).toEqual({ title: { value: "Old 2", base: "Song 1" } });
    expect(keepConflicts(frozen, { title: "Song 1" })).toEqual({ title: { value: "New 1", base: "Song 1" } });
    expect(frozen).toEqual({ title: { value: "New 1", base: null, alternatives: ["Old 2"] } });
  });
});

describe("dropSettled", () => {
  it("leaves a draft unchanged when nothing needs retiring", () => {
    const edits = { title: { value: "Mine", base: "Song" } };
    expect(dropSettled(edits, { title: "Song" })).toBe(edits);
  });

  it("drops unconfirmed edits the file already holds and keeps the rest", () => {
    expect(dropSettled({
      title: { value: "Song 1", base: null },
      artist: { value: "Band", base: null },
      genre: { value: "Pop", base: "Rock" },
      year: { value: "2001", base: null, alternatives: ["1999"] },
    }, { title: "Song 1", artist: "Other", genre: "Pop", year: "2001" })).toEqual({
      artist: { value: "Band", base: null },
      genre: { value: "Pop", base: "Rock" },
      year: { value: "2001", base: null, alternatives: ["1999"] },
    });
  });

  it("treats a missing tag as blank", () => {
    expect(dropSettled({ comment: { value: "", base: null } }, { comment: null })).toEqual({});
  });

  it("keeps edits for fields or files the file values do not cover", () => {
    expect(dropSettled({ "/gone.flac": { value: "", base: null } }, { "/a.flac": null })).toEqual({ "/gone.flac": { value: "", base: null } });
  });
});

describe("restoredEdits", () => {
  it("restores older saved values that differ from the file as unconfirmed edits", () => {
    expect(restoredEdits({ title: "Old title", artist: "Band", genre: "", comment: 3 }, { title: "Song", artist: "Band", genre: null, comment: null }))
      .toEqual({ title: { value: "Old title", base: null } });
  });

  it("restores a cleared value as an unconfirmed clear", () => {
    expect(restoredEdits({ artist: "" }, { artist: "Band" })).toEqual({ artist: { value: "", base: null } });
  });

  it("ignores values for fields or files the form does not show", () => {
    expect(restoredEdits({ "/gone.flac": "Title" }, { "/a.flac": null })).toEqual({});
  });
});

describe("validTagEdits", () => {
  const anyKey = () => true;
  it("accepts edits with a value and the value it replaced", () => {
    expect(validTagEdits({}, anyKey)).toBe(true);
    expect(validTagEdits({ title: { value: "New", base: "Song" }, artist: { value: "", base: null } }, anyKey)).toBe(true);
  });

  it("refuses other shapes", () => {
    for (const value of [null, "text", [], { title: "New" }, { title: { value: "New" } }, { title: { value: 1, base: "" } }, { title: { value: "New", base: 2 } }, { title: { value: "New", base: "", extra: true } }]) {
      expect(validTagEdits(value, anyKey)).toBe(false);
    }
  });

  it("refuses keys the slot does not allow", () => {
    expect(validTagEdits({ nope: { value: "x", base: "" } }, key => key === "title")).toBe(false);
  });

  it("accepts older drafts as a list of distinct texts other than the edit's own", () => {
    expect(validTagEdits({ title: { value: "New 1", base: null, alternatives: ["Old 2", "Old 3"] } }, anyKey)).toBe(true);
    expect(validTagEdits({ title: { value: "New 1", base: "Song 1", alternatives: [""] } }, anyKey)).toBe(true);
  });

  it("refuses any other shape of older drafts", () => {
    const long = "x".repeat(DRAFT_TEXT_LIMIT + 1);
    for (const alternatives of [[], "Old 2", null, [1], ["Old 2", "Old 2"], ["New 1"], [long]]) {
      expect(validTagEdits({ title: { value: "New 1", base: null, alternatives } }, anyKey)).toBe(false);
    }
    expect(validTagEdits({ title: { value: "New 1", base: null, alternatives: ["Old 2"], extra: true } }, anyKey)).toBe(false);
  });
});

describe("storableTagEdits", () => {
  const anyKey = () => true;

  it("leaves out a value too long to keep as a draft and keeps the rest", () => {
    const long = "x".repeat(DRAFT_TEXT_LIMIT + 1);
    expect(tooLongForDraft(long)).toBe(true);
    expect(storableTagEdits({ title: { value: "Kept", base: "" }, comment: { value: long, base: "" } }, anyKey))
      .toEqual({ title: { value: "Kept", base: "" } });
  });

  it("keeps a value at the limit", () => {
    const edge = "x".repeat(DRAFT_TEXT_LIMIT);
    expect(tooLongForDraft(edge)).toBe(false);
    expect(storableTagEdits({ comment: { value: edge, base: "" } }, anyKey)).toEqual({ comment: { value: edge, base: "" } });
  });

  it("forgets a very long replaced value, so the edit is asked about again", () => {
    const edge = "y".repeat(TAG_BASE_LIMIT);
    expect(storableTagEdits({
      comment: { value: "", base: `${edge}y` },
      title: { value: "New", base: edge },
    }, anyKey)).toEqual({ comment: { value: "", base: null }, title: { value: "New", base: edge } });
  });

  it("keeps older drafts when it forgets a very long replaced value", () => {
    const long = "y".repeat(TAG_BASE_LIMIT + 1);
    expect(storableTagEdits({ comment: { value: "", base: long, alternatives: ["Old"] } }, anyKey))
      .toEqual({ comment: { value: "", base: null, alternatives: ["Old"] } });
  });

  it("returns nothing for no edits", () => {
    expect(storableTagEdits({}, anyKey)).toEqual({});
  });
});

describe("shownTags", () => {
  const NONE = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };

  it("gives every tag, absent ones as null", () => {
    expect(shownTags(null)).toEqual(NONE);
    expect(shownTags(undefined)).toEqual(NONE);
    expect(shownTags({ ...NONE, title: "Song", year: "1999" })).toEqual({ ...NONE, title: "Song", year: "1999" });
  });

  it("returns a copy", () => {
    const audio = { ...NONE, title: "Song" };
    const tags = shownTags(audio);
    expect(tags).not.toBe(audio);
    expect(audio).toEqual({ ...NONE, title: "Song" });
  });
});

// R14-1: a save carries the tags shown and every text item the file stored.
describe("expectedTags", () => {
  const NONE = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
  const view = (audio: MetadataView["audio"], raw: MetadataView["raw"]): MetadataView => ({ path: "/a.flac", domain: "audio", audio, cover_art: null, raw });

  it("takes the shown tags and the Tags group only, in file order", () => {
    const raw = [
      { group: "Audio", tag: "Duration", value: "3:00" },
      { group: "Tags", tag: "TrackArtist", value: "A" },
      { group: "Cover", tag: "Front", value: "image/jpeg" },
      { group: "Tags", tag: "TrackArtist", value: "Guest" },
      { group: "Tags", tag: "RecordingDate", value: "2024" },
    ];
    expect(expectedTags(view({ ...NONE, artist: "A", year: "2024" }, raw))).toEqual({
      shown: { ...NONE, artist: "A", year: "2024" },
      stored: [
        { group: "Tags", tag: "TrackArtist", value: "A" },
        { group: "Tags", tag: "TrackArtist", value: "Guest" },
        { group: "Tags", tag: "RecordingDate", value: "2024" },
      ],
    });
  });

  it("gives empty tags for a file with none", () => {
    expect(expectedTags(view(null, []))).toEqual({ shown: NONE, stored: [] });
  });

  it("returns new objects", () => {
    const entry = { group: "Tags", tag: "TrackTitle", value: "Song" };
    const audio = { ...NONE, title: "Song" };
    const shown = view(audio, [entry]);
    const expected = expectedTags(shown);
    expect(expected.shown).not.toBe(audio);
    expect(expected.stored).not.toBe(shown.raw);
    expect(expected.stored[0]).not.toBe(entry);
    expect(shown.raw).toEqual([entry]);
  });
});

// R15-1: an edit sends only while the file still stores, for its field, what
// it stored when the edit was typed or last chosen.
describe("the stored values an edit replaced", () => {
  const date = [{ tag: "RecordingDate", value: "2024" }];
  const longer = [{ tag: "RecordingDate", value: "2024-12-31" }];
  const artists = [{ tag: "TrackArtist", value: "A" }, { tag: "TrackArtist", value: "Guest" }];

  it("a new edit records the field's stored items, or none", () => {
    expect(editTag({}, "year", "2025", "2024", date)).toEqual({ year: { value: "2025", base: "2024", stored: date } });
    const plain = editTag({}, "genre", "Pop", null, []);
    expect(plain).toEqual({ genre: { value: "Pop", base: "" } });
    expect(Object.keys(plain.genre)).toEqual(["value", "base"]);
    expect(editTag({}, "genre", "Pop", null)).toEqual({ genre: { value: "Pop", base: "" } });
  });

  it("sends the edit while the file stores what it replaced", () => {
    expect(tagField({ value: "2025", base: "2024", stored: date }, "2024", date)).toEqual({ kind: "edited", shown: "2025" });
    expect(tagField({ value: "B", base: "A", stored: artists }, "A", artists)).toEqual({ kind: "edited", shown: "B" });
    expect(tagField({ value: "Pop", base: "" }, null, [])).toEqual({ kind: "edited", shown: "Pop" });
  });

  it("asks when the stored values changed under the same shown text", () => {
    expect(tagField({ value: "2025", base: "2024", stored: date }, "2024", longer))
      .toEqual({ kind: "conflict", shown: "2025", current: "2024", older: [], storedAs: ["2024-12-31"] });
    expect(tagField({ value: "B", base: "A", stored: [artists[0]] }, "A", artists))
      .toEqual({ kind: "conflict", shown: "B", current: "A", older: [], storedAs: ["A", "Guest"] });
  });

  it("compares the stored items in order, by tag and by value", () => {
    const edit = { value: "B", base: "A", stored: artists };
    expect(tagField(edit, "A", [...artists].reverse()).kind).toBe("conflict");
    expect(tagField(edit, "A", [artists[0]]).kind).toBe("conflict");
    expect(tagField({ value: "2025", base: "2024", stored: date }, "2024", [{ tag: "Year", value: "2024" }]).kind).toBe("conflict");
    expect(tagField({ value: "2025", base: "2024", stored: date }, "2024", [...date, { tag: "Year", value: "2024" }]).kind).toBe("conflict");
  });

  it("asks about a draft with no record when the field stores something now", () => {
    expect(tagField({ value: "B", base: "A" }, "A", [{ tag: "TrackArtist", value: "A" }]))
      .toEqual({ kind: "conflict", shown: "B", current: "A", older: [] });
    expect(tagField({ value: "", base: "Song" }, "Song", [{ tag: "TrackTitle", value: "Song" }]).kind).toBe("conflict");
  });

  it("lists the stored values only when they say more than the shown text", () => {
    const edit = { value: "B", base: "A", stored: [{ tag: "TrackArtist", value: "A" }] };
    expect(tagField(edit, "C", [{ tag: "TrackArtist", value: "C" }])).toEqual({ kind: "conflict", shown: "B", current: "C", older: [] });
    expect(tagField(edit, "", [])).toEqual({ kind: "conflict", shown: "B", current: "", older: [] });
    expect(tagField({ value: "2025", base: "2024" }, "2024", [{ tag: "RecordingDate", value: "2024" }, { tag: "Year", value: "2024" }]))
      .toEqual({ kind: "conflict", shown: "2025", current: "2024", older: [] });
    expect(tagField({ value: "2025", base: "2023" }, "2024", [{ tag: "RecordingDate", value: "2024-12-31" }, { tag: "Year", value: "2024" }]))
      .toEqual({ kind: "conflict", shown: "2025", current: "2024", older: [], storedAs: ["2024-12-31", "2024"] });
  });

  it("an edit the file already shows is no change, whatever it stores", () => {
    expect(tagField({ value: "2024", base: "2023", stored: date }, "2024", longer)).toEqual({ kind: "current", shown: "2024" });
  });
});

// R15-1 item 4: typing is not a choice; a button settles a conflict.
describe("typing in a field with an edit", () => {
  const date = [{ tag: "RecordingDate", value: "2024" }];
  const longer = [{ tag: "RecordingDate", value: "2024-12-31" }];

  it("keeps what the edit replaced, so a conflict still asks", () => {
    const typed = editTag({ year: { value: "2025", base: "2024", stored: date } }, "year", "2026", "2024", longer);
    expect(typed).toEqual({ year: { value: "2026", base: "2024", stored: date } });
    expect(tagField(typed.year, "2024", longer)).toEqual({ kind: "conflict", shown: "2026", current: "2024", older: [], storedAs: ["2024-12-31"] });
    const shownMoved = editTag({ title: { value: "Mine", base: "Song" } }, "title", "Mine 2", "Theirs", []);
    expect(shownMoved).toEqual({ title: { value: "Mine 2", base: "Song" } });
  });

  it("keeps a restored edit's unknown base and drops an older draft the user typed", () => {
    expect(editTag({ title: { value: "Old title", base: null } }, "title", "Typed", "Song", []))
      .toEqual({ title: { value: "Typed", base: null } });
    expect(editTag({ title: { value: "New 1", base: null, alternatives: ["Old 2", "Old 3"] } }, "title", "Old 2", "Song 1", []))
      .toEqual({ title: { value: "Old 2", base: null, alternatives: ["Old 3"] } });
    const last = editTag({ title: { value: "New 1", base: null, alternatives: ["Old 2"] } }, "title", "Old 2", "Song 1", []);
    expect(last).toEqual({ title: { value: "Old 2", base: null } });
    expect(Object.keys(last.title)).toEqual(["value", "base"]);
  });

  it("makes a new edit over a field that shows the file's value", () => {
    const now = [{ tag: "TrackTitle", value: "B" }];
    expect(editTag({ title: { value: "B", base: "A" } }, "title", "C", "B", now))
      .toEqual({ title: { value: "C", base: "B", stored: now } });
  });

  it("still forgets the edit when the file's shown value is typed back", () => {
    expect(editTag({ year: { value: "2025", base: "2024", stored: date } }, "year", "2024", "2024", longer)).toEqual({});
  });
});

// R15-1 item 3: the choices adopt the file's current values as the new base.
describe("choices with stored values", () => {
  const date = [{ tag: "RecordingDate", value: "2024" }];
  const longer = [{ tag: "RecordingDate", value: "2024-12-31" }];

  it("Keep my edits takes the current shown text and stored items", () => {
    const kept = keepConflicts({ year: { value: "2025", base: "2024", stored: date } }, { year: "2024" }, { year: longer });
    expect(kept).toEqual({ year: { value: "2025", base: "2024", stored: longer } });
    expect(tagChange(tagField(kept.year, "2024", longer))).toBe("2025");
  });

  it("Keep my edits leaves the record out when the field stores nothing now", () => {
    const kept = keepConflicts({ year: { value: "2025", base: "2024", stored: date } }, { year: null }, { year: [] });
    expect(kept).toEqual({ year: { value: "2025", base: "" } });
    expect(Object.keys(kept.year)).toEqual(["value", "base"]);
  });

  it("the older Goop's edits take the current stored items too", () => {
    expect(keepOlderConflicts({ year: { value: "2025", base: null, alternatives: ["2023"] } }, { year: "2024" }, { year: longer }))
      .toEqual({ year: { value: "2023", base: "2024", stored: longer } });
  });

  it("Use current tags drops an edit whose stored values changed and keeps the rest", () => {
    const edits = { year: { value: "2025", base: "2024", stored: date }, genre: { value: "Pop", base: "" } };
    expect(dropConflicts(edits, { year: "2024", genre: null }, { year: longer, genre: [] })).toEqual({ genre: { value: "Pop", base: "" } });
  });

  it("leaves edits that still match as they are", () => {
    const edits = { year: { value: "2025", base: "2024", stored: date } };
    expect(keepConflicts(edits, { year: "2024" }, { year: date })).toEqual(edits);
  });
});

describe("storedItems", () => {
  const NONE = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
  const view = (raw: MetadataView["raw"]): MetadataView => ({ path: "/a.flac", domain: "audio", audio: { ...NONE, year: "2024" }, cover_art: null, raw });
  const raw = [
    { group: "Tags", tag: "Year", value: "2024" },
    { group: "Audio", tag: "RecordingDate", value: "x" },
    { group: "Tags", tag: "TrackArtist", value: "A" },
    { group: "Tags", tag: "RecordingDate", value: "2024-12-31" },
    { group: "Tags", tag: "RecordingDate", value: "" },
    { group: "Tags", tag: "Unknown", value: "?" },
  ];

  it("takes a field's keys from the Tags group, in file order, without empty values", () => {
    expect(storedItems(view(raw), "year")).toEqual([{ tag: "Year", value: "2024" }, { tag: "RecordingDate", value: "2024-12-31" }]);
    expect(storedItems(view(raw), "artist")).toEqual([{ tag: "TrackArtist", value: "A" }]);
    expect(storedItems(view(raw), "title")).toEqual([]);
    expect(storedItems(view(raw), "/a.flac")).toEqual([]);
  });

  it("gives every field the forms edit", () => {
    const fields = storedFields(view(raw));
    expect(Object.keys(fields).sort()).toEqual([...AUDIO_TAG_KEYS].sort());
    expect(fields.year).toEqual([{ tag: "Year", value: "2024" }, { tag: "RecordingDate", value: "2024-12-31" }]);
    expect(fields.artist).toEqual([{ tag: "TrackArtist", value: "A" }]);
    expect(fields.genre).toEqual([]);
  });

  it("reads the keys the writer replaces for every field", () => {
    expect(Object.keys(storedTagKeys).sort()).toEqual([...AUDIO_TAG_KEYS].sort());
    expect(storedTagKeys.year).toEqual(["RecordingDate", "Year"]);
  });
});

describe("validTagEdits with stored values", () => {
  const anyKey = () => true;
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ tag: "TrackArtist", value: `A${index}` }));

  it("accepts a record of up to the limit of tag and value pairs", () => {
    expect(STORED_ITEMS_LIMIT).toBe(64);
    expect(validTagEdits({ artist: { value: "B", base: "A0", stored: many(STORED_ITEMS_LIMIT) } }, anyKey)).toBe(true);
    expect(validTagEdits({ artist: { value: "B", base: null, alternatives: ["C"], stored: [{ tag: "TrackArtist", value: "A" }] } }, anyKey)).toBe(true);
  });

  it("refuses any other record", () => {
    const long = "x".repeat(DRAFT_TEXT_LIMIT + 1);
    for (const stored of [
      [], null, "A", [1], [null], [["TrackArtist", "A"]], [{ tag: "TrackArtist" }], [{ value: "A" }],
      [{ tag: "TrackArtist", value: "" }], [{ tag: "", value: "A" }], [{ tag: "TrackArtist", value: 1 }],
      [{ tag: "TrackArtist", value: "A", extra: 1 }], [{ tag: "TrackArtist", value: long }], [{ tag: long, value: "A" }],
      many(STORED_ITEMS_LIMIT + 1),
    ]) {
      expect(validTagEdits({ artist: { value: "B", base: "A", stored } }, anyKey)).toBe(false);
    }
    expect(validTagEdits({ artist: { value: "B", base: "A", stored: [{ tag: "TrackArtist", value: "A" }], extra: true } }, anyKey)).toBe(false);
  });
});

describe("storableTagEdits with stored values", () => {
  const anyKey = () => true;

  it("keeps a record up to the limit in total and drops a longer one, so the edit asks again", () => {
    const edge = "y".repeat(TAG_BASE_LIMIT - "Comment".length);
    const at = { comment: { value: "", base: "x", stored: [{ tag: "Comment", value: edge }] } };
    expect(storableTagEdits(at, anyKey)).toEqual(at);
    const over = storableTagEdits({ comment: { value: "", base: "x", stored: [{ tag: "Comment", value: "y" }, { tag: "Comment", value: edge }] } }, anyKey);
    expect(over).toEqual({ comment: { value: "", base: null } });
    expect(Object.keys(over.comment)).toEqual(["value", "base"]);
  });

  it("drops a record with more items than a draft keeps", () => {
    const items = Array.from({ length: STORED_ITEMS_LIMIT + 1 }, (_, index) => ({ tag: "TrackArtist", value: `${index}` }));
    expect(storableTagEdits({ artist: { value: "B", base: "0", stored: items } }, anyKey)).toEqual({ artist: { value: "B", base: null } });
    expect(storableTagEdits({ artist: { value: "B", base: "0", stored: items.slice(1) } }, anyKey)).toEqual({ artist: { value: "B", base: "0", stored: items.slice(1) } });
  });
});

describe("storableTagEdits on what the editors hold", () => {
  const anyKey = () => true;
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ tag: "TrackArtist", value: `A${index}` }));
  const long = "x".repeat(DRAFT_TEXT_LIMIT + 1);

  it("keeps an edit whose stored record has more items than a draft reads, without the record", () => {
    const kept = storableTagEdits({ artist: { value: "B", base: "A0", stored: many(STORED_ITEMS_LIMIT + 1) }, genre: { value: "Disco", base: "" } }, anyKey);
    expect(kept).toEqual({ artist: { value: "B", base: null }, genre: { value: "Disco", base: "" } });
    expect(validTagEdits(kept, anyKey)).toBe(true);
  });

  it("keeps a record of exactly the items a draft reads", () => {
    const at = { artist: { value: "B", base: "A0", stored: many(STORED_ITEMS_LIMIT) } };
    expect(storableTagEdits(at, anyKey)).toEqual(at);
  });

  it("forgets a stored item and a replaced value longer than a draft reads", () => {
    const kept = storableTagEdits({ comment: { value: "Short", base: long, stored: [{ tag: "Comment", value: long }] } }, anyKey);
    expect(kept).toEqual({ comment: { value: "Short", base: null } });
    expect(validTagEdits(kept, anyKey)).toBe(true);
  });

  it("forgets a record with an empty item and what it replaced, but only drops an empty record", () => {
    expect(storableTagEdits({ artist: { value: "B", base: "A", stored: [{ tag: "TrackArtist", value: "" }] } }, anyKey))
      .toEqual({ artist: { value: "B", base: null } });
    expect(storableTagEdits({ artist: { value: "B", base: "A", stored: [] } }, anyKey)).toEqual({ artist: { value: "B", base: "A" } });
  });

  const edge = "y".repeat(TAG_BASE_LIMIT);
  const dates = Array.from({ length: STORED_ITEMS_LIMIT + 1 }, (_, index) => ({ tag: "RecordingDate", value: `undated ${index}` }));

  it.each([
    ["more items than a draft reads", many(STORED_ITEMS_LIMIT + 1)],
    ["more text than a draft keeps", [{ tag: "Comment", value: edge }]],
    ["an item longer than a draft reads", [{ tag: "Comment", value: long }]],
    ["an empty item", [{ tag: "TrackArtist", value: "" }]],
    ["dates the Year field shows as blank", dates],
  ])("R17-2: forgets what an edit replaced with a record of %s", (_name, stored) => {
    for (const base of ["", "A0"]) {
      const kept = storableTagEdits({ year: { value: "B", base, stored } }, anyKey);
      expect(kept).toEqual({ year: { value: "B", base: null } });
      expect(tagField(kept.year, null, [])).toEqual({ kind: "conflict", shown: "B", current: "", older: [] });
      expect(validTagEdits(kept, anyKey)).toBe(true);
    }
  });

  it("R17-2: keeps what an edit replaced when no record is forgotten", () => {
    for (const edit of [{ value: "B", base: "" }, { value: "B", base: "", stored: many(STORED_ITEMS_LIMIT) }]) {
      expect(storableTagEdits({ artist: edit }, anyKey)).toEqual({ artist: edit });
    }
    expect(storableTagEdits({ artist: { value: "B", base: "", stored: [] } }, anyKey)).toEqual({ artist: { value: "B", base: "" } });
    const natural = storableTagEdits({ artist: { value: "B", base: "" } }, anyKey).artist;
    expect(tagField(natural, null, [])).toEqual({ kind: "edited", shown: "B" });
    expect(tagField(natural, "", many(1)).kind).toBe("conflict");
  });

  it("drops an edit of another shape and keeps its neighbours", () => {
    for (const edit of [
      null, "x", [], 1, { value: 1, base: "" }, { value: "New" }, { value: "New", base: 1 }, { value: "New", base: "", extra: true },
      { value: "New", base: "", alternatives: [] }, { value: "New", base: "", alternatives: ["New"] }, { value: "New", base: "", stored: "A" },
      { value: "New", base: "", stored: [{ tag: "TrackArtist" }] }, { value: "New", base: "", stored: [{ tag: "TrackArtist", value: 1 }] },
      { value: "New", base: "", stored: [{ tag: "TrackArtist", value: "A", extra: 1 }] }, { value: long, base: "" },
    ]) {
      const kept = storableTagEdits({ title: edit, genre: { value: "Disco", base: "" } }, anyKey);
      expect(kept).toEqual({ genre: { value: "Disco", base: "" } });
    }
  });

  it("drops an edit for a field the form does not have", () => {
    const titleOnly = (key: string) => key === "title";
    expect(storableTagEdits({ titles: { value: "New", base: "" }, title: { value: "Kept", base: "" } }, titleOnly))
      .toEqual({ title: { value: "Kept", base: "" } });
  });

  it("always gives edits a draft reads back", () => {
    const kept = storableTagEdits({
      artist: { value: "B", base: long, alternatives: ["C"], stored: many(STORED_ITEMS_LIMIT + 1) },
      comment: { value: "", base: "x", stored: [{ tag: "Comment", value: "y".repeat(TAG_BASE_LIMIT) }] },
      title: { value: "New", base: null },
    }, anyKey);
    expect(validTagEdits(kept, anyKey)).toBe(true);
    expect(kept).toEqual({ artist: { value: "B", base: null, alternatives: ["C"] }, comment: { value: "", base: null }, title: { value: "New", base: null } });
  });
});
