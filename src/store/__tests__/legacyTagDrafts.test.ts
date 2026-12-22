import { describe, expect, it } from "vitest";
import { draftTextHash, type PairStatus } from "../draftPair";
import { legacyTagSaveOwed, legacyTagValues, mayHoldLegacyTagDrafts, reconcileTagDrafts, type LegacyAbsorbed } from "../legacyTagDrafts";
import type { DraftEntries } from "../workspacePersistence";

const solo = (slot: string, path = "/a.flac") => JSON.stringify(["metadata", "source", path, slot]);
const batch = (slot: string) => JSON.stringify(["metadata", "batch", "/a.flac", "/b.flac", slot]);
const imageKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
const absorbedId = (legacyKey: string, field: string) => draftTextHash(JSON.stringify([legacyKey, field]));
const reconcile = (entries: DraftEntries, status: PairStatus = "half", absorbed: LegacyAbsorbed = {}) =>
  reconcileTagDrafts({ entries, status, absorbed });
const soloEdits = (value: unknown) => ({ [solo("AudioTagForm.edits")]: { value } });

describe("reconcileTagDrafts", () => {
  it("keeps an older Goop's value as an edit whose file value is unknown when nothing replaced it", () => {
    expect(reconcile({ [solo("AudioTagForm.title")]: { value: "Old" } }))
      .toEqual(soloEdits({ title: { value: "Old", base: null } }));
  });

  it("keeps the edit as it is when the older value is the same", () => {
    const edits = soloEdits({ title: { value: "New", base: "Song" } });
    expect(reconcile({ [solo("AudioTagForm.title")]: { value: "New" }, ...edits })).toEqual(edits);
  });

  it("adds a different older value to the edit's older drafts", () => {
    expect(reconcile({ [solo("AudioTagForm.title")]: { value: "Old" }, ...soloEdits({ title: { value: "New", base: "Song" } }) }))
      .toEqual(soloEdits({ title: { value: "New", base: "Song", alternatives: ["Old"] } }));
  });

  it("does not repeat an older value the edit already lists", () => {
    const edits = soloEdits({ title: { value: "New", base: "Song", alternatives: ["Old"] } });
    expect(reconcile({ [solo("AudioTagForm.title")]: { value: "Old" }, ...edits })).toEqual(edits);
  });

  it("lists older drafts in the order they arrived", () => {
    const edits = soloEdits({ title: { value: "New 1", base: null, alternatives: ["Old 2"] } });
    expect(reconcile({ [solo("AudioTagForm.title")]: { value: "Old 3" }, ...edits }))
      .toEqual(soloEdits({ title: { value: "New 1", base: null, alternatives: ["Old 2", "Old 3"] } }));
  });

  it("sets aside a value it already took in that no edit holds, and takes in one changed since", () => {
    const legacyKey = solo("AudioTagForm.title");
    const edits = soloEdits({ title: { value: "New", base: "Song" } });
    const absorbed = { [absorbedId(legacyKey, "title")]: draftTextHash("Old") };
    expect(reconcile({ [legacyKey]: { value: "Old" }, ...edits }, "half", absorbed))
      .toEqual({ ...edits, [solo("AudioTagForm.setAside")]: { value: { title: ["Old"] } } });
    expect(reconcile({ [legacyKey]: { value: "Other" }, ...edits }, "foreign", absorbed))
      .toEqual(soloEdits({ title: { value: "New", base: null, alternatives: ["Other"] } }));
  });

  it("sets each text aside once, oldest first", () => {
    const legacyKey = solo("AudioTagForm.title");
    const setAside = solo("AudioTagForm.setAside");
    const absorbedAs = (text: string) => ({ [absorbedId(legacyKey, "title")]: draftTextHash(text) });
    expect(reconcile({ [legacyKey]: { value: "Second" }, [setAside]: { value: { title: ["First"] } } }, "half", absorbedAs("Second")))
      .toEqual({ [setAside]: { value: { title: ["First", "Second"] } } });
    expect(reconcile({ [legacyKey]: { value: "First" }, [setAside]: { value: { title: ["First"] } } }, "half", absorbedAs("First")))
      .toEqual({ [setAside]: { value: { title: ["First"] } } });
  });

  it("sets aside under the field the edit uses", () => {
    const legacyKey = solo("AudioTagForm.albumArtist");
    const absorbed = { [absorbedId(legacyKey, "album_artist")]: draftTextHash("Band") };
    expect(reconcile({ [legacyKey]: { value: "Band" } }, "half", absorbed))
      .toEqual({ [solo("AudioTagForm.setAside")]: { value: { album_artist: ["Band"] } } });
  });

  it("drops a set-aside text once the same text is taken in as new, and the list when it empties", () => {
    const legacyKey = solo("AudioTagForm.title");
    const setAside = solo("AudioTagForm.setAside");
    expect(reconcile({ [legacyKey]: { value: "Old" }, [setAside]: { value: { title: ["Old", "Other"] } } }))
      .toEqual({ ...soloEdits({ title: { value: "Old", base: null } }), [setAside]: { value: { title: ["Other"] } } });
    expect(reconcile({ [legacyKey]: { value: "Old" }, [setAside]: { value: { title: ["Old"], artist: ["Band"] } } }))
      .toEqual({ ...soloEdits({ title: { value: "Old", base: null } }), [setAside]: { value: { artist: ["Band"] } } });
    expect(reconcile({ [legacyKey]: { value: "Old" }, [setAside]: { value: { title: ["Old"] } } }))
      .toEqual(soloEdits({ title: { value: "Old", base: null } }));
  });

  it("passes set-aside texts through after a save it did not write", () => {
    const entries = {
      [solo("AudioTagForm.setAside")]: { value: { title: ["Old"] } },
      [batch("AudioBatchEditor.titlesSetAside")]: { value: { "/a.flac": ["One"] } },
      [batch("AudioBatchEditor.tracksSetAside")]: { value: { "/b.flac": ["2"] } },
    };
    expect(reconcile(entries, "foreign")).toEqual(entries);
  });

  it("skips a value it already took in that an edit still holds", () => {
    const legacyKey = solo("AudioTagForm.title");
    const absorbed = { [absorbedId(legacyKey, "title")]: draftTextHash("Old") };
    const asValue = soloEdits({ title: { value: "Old", base: null } });
    const asOlder = soloEdits({ title: { value: "New", base: null, alternatives: ["Old"] } });
    expect(reconcile({ [legacyKey]: { value: "Old" }, ...asValue }, "half", absorbed)).toEqual(asValue);
    expect(reconcile({ [legacyKey]: { value: "Old" }, ...asOlder }, "half", absorbed)).toEqual(asOlder);
  });

  it("drops an older track map whole, setting aside the tracks it already took in, and running it again changes nothing", () => {
    const legacyKey = batch("AudioBatchEditor.titles");
    const original = { "/a.flac": "One", "/b.flac": "Two" };
    const absorbed = { [absorbedId(legacyKey, "/a.flac")]: draftTextHash("One") };
    const first = reconcile({ [legacyKey]: { value: original } }, "half", absorbed);
    expect(first).toEqual({
      [batch("AudioBatchEditor.titleEdits")]: { value: { "/b.flac": { value: "Two", base: null } } },
      [batch("AudioBatchEditor.titlesSetAside")]: { value: { "/a.flac": ["One"] } },
    });
    expect(reconcile(first, "complete", absorbed)).toEqual(first);
    // The shared write failed, so the map is still stored beside what was taken from it.
    const taken = { ...absorbed, ...legacyTagValues({ [legacyKey]: { value: original } }) };
    expect(reconcile({ ...first, [legacyKey]: { value: original } }, "half", taken)).toEqual(first);
  });

  it("forgets which file value every edit replaced after a save it did not write, keeping older drafts", () => {
    const entries = {
      ...soloEdits({ title: { value: "New", base: "Song", alternatives: ["Old"] }, year: { value: "2001", base: null } }),
      [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: "" } } },
      [batch("AudioBatchEditor.trackEdits")]: { value: { "/b.flac": { value: "2", base: "1" } } },
      [imageKey]: { value: "cw90" },
    };
    expect(reconcile(entries, "foreign")).toEqual({
      ...soloEdits({ title: { value: "New", base: null, alternatives: ["Old"] }, year: { value: "2001", base: null } }),
      [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: null } } },
      [batch("AudioBatchEditor.trackEdits")]: { value: { "/b.flac": { value: "2", base: null } } },
      [imageKey]: { value: "cw90" },
    });
  });

  it.each(["complete", "half"] as const)("keeps the file values after a save it wrote (%s)", status => {
    const entries = { ...soloEdits({ title: { value: "New", base: "Song" } }), [imageKey]: { value: "cw90" } };
    expect(reconcile(entries, status)).toEqual(entries);
  });

  it("moves every field and track an older Goop saved into the matching edits", () => {
    const fields = { title: "title", artist: "artist", album: "album", albumArtist: "album_artist", track: "track",
      disc: "disc", year: "year", genre: "genre", composer: "composer", comment: "comment" };
    const legacy = Object.fromEntries(Object.keys(fields).map(slot => [solo(`AudioTagForm.${slot}`), { value: `${slot} old` }]));
    expect(reconcile({
      ...legacy,
      [batch("AudioBatchEditor.titles")]: { value: { "/a.flac": "One", "/b.flac": "Two" } },
      [batch("AudioBatchEditor.tracks")]: { value: { "/b.flac": "2" } },
    })).toEqual({
      ...soloEdits(Object.fromEntries(Object.entries(fields).map(([slot, tag]) => [tag, { value: `${slot} old`, base: null }]))),
      [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: null }, "/b.flac": { value: "Two", base: null } } },
      [batch("AudioBatchEditor.trackEdits")]: { value: { "/b.flac": { value: "2", base: null } } },
    });
  });

  it("leaves album-wide batch fields, covers, backups and other tools alone", () => {
    const entries = {
      [batch("AudioBatchEditor.artist")]: { value: "Band" },
      [batch("AudioBatchEditor.cover")]: { value: { kind: "keep" } },
      [batch("AudioBatchEditor.backup")]: { value: true },
      [solo("AudioTagForm.cover")]: { value: { kind: "remove" } },
      [solo("AudioTagForm.backup")]: { value: false },
      [JSON.stringify(["convert", "source", "/a.flac", "AudioTagForm.title"])]: { value: "Not a tag draft" },
      [imageKey]: { value: "cw90" },
    };
    expect(reconcile(entries, "foreign")).toEqual(entries);
  });

  it("drops a track whose path no edit can hold", () => {
    const long = `/${"p".repeat(4_096)}`;
    expect(reconcile({ [batch("AudioBatchEditor.titles")]: { value: { "": "Blank", [long]: "Long", "/a.flac": "One" } } }))
      .toEqual({ [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: null } } } });
  });

  it("gives the same drafts when run again", () => {
    const entries = {
      [solo("AudioTagForm.title")]: { value: "Old" },
      ...soloEdits({ title: { value: "New", base: "Song" } }),
      [batch("AudioBatchEditor.tracks")]: { value: { "/a.flac": "1" } },
    };
    const once = reconcile(entries, "foreign");
    expect(reconcile(once, "foreign")).toEqual(once);
    expect(reconcile(once, "complete")).toEqual(once);
  });

  it("leaves the entries it was given unchanged", () => {
    const edit = { value: "New", base: "Song" };
    const entries = { [solo("AudioTagForm.title")]: { value: "Old" }, ...soloEdits({ title: edit }) };
    const copy = structuredClone(entries);
    reconcile(entries, "foreign");
    expect(entries).toEqual(copy);
  });

  it("leaves set-aside lists it was given unchanged", () => {
    const titles = batch("AudioBatchEditor.titles");
    const entries = {
      [solo("AudioTagForm.title")]: { value: "Old" },
      [solo("AudioTagForm.artist")]: { value: "Band" },
      [solo("AudioTagForm.setAside")]: { value: { title: ["Older"], artist: ["Band"] } },
      [titles]: { value: { "/a.flac": "One" } },
      [batch("AudioBatchEditor.titlesSetAside")]: { value: { "/a.flac": ["Zero"] } },
    };
    const copy = structuredClone(entries);
    const absorbed = {
      [absorbedId(solo("AudioTagForm.title"), "title")]: draftTextHash("Old"),
      [absorbedId(titles, "/a.flac")]: draftTextHash("One"),
    };
    expect(reconcile(entries, "half", absorbed)).toEqual({
      ...soloEdits({ artist: { value: "Band", base: null } }),
      [solo("AudioTagForm.setAside")]: { value: { title: ["Older", "Old"] } },
      [batch("AudioBatchEditor.titlesSetAside")]: { value: { "/a.flac": ["Zero", "One"] } },
    });
    expect(entries).toEqual(copy);
  });
});

describe("legacyTagSaveOwed", () => {
  it("owes a save while the shared save holds an older Goop's slot, even one already taken in", () => {
    const legacyKey = solo("AudioTagForm.title");
    expect(legacyTagSaveOwed({ [legacyKey]: { value: "Old" } }, { [absorbedId(legacyKey, "title")]: draftTextHash("Old") })).toBe(true);
    expect(legacyTagSaveOwed({ [batch("AudioBatchEditor.tracks")]: { value: {} } }, {})).toBe(true);
  });

  it("owes a save while values taken in are still recorded", () => {
    expect(legacyTagSaveOwed({}, { [absorbedId(solo("AudioTagForm.title"), "title")]: draftTextHash("Old") })).toBe(true);
  });

  it("owes nothing once no older slot or record is left", () => {
    expect(legacyTagSaveOwed({
      ...soloEdits({ title: { value: "New", base: null } }),
      [solo("AudioTagForm.setAside")]: { value: { title: ["Old"] } },
      [imageKey]: { value: "cw90" },
    }, {})).toBe(false);
  });
});

describe("legacyTagValues", () => {
  it("records each older value by a fixed-size key and the value's hash", () => {
    const soloTitle = solo("AudioTagForm.title");
    const titles = batch("AudioBatchEditor.titles");
    expect(legacyTagValues({
      [soloTitle]: { value: "Old" },
      [titles]: { value: { "/a.flac": "One", "": "Blank" } },
      [imageKey]: { value: "cw90" },
      ...soloEdits({ title: { value: "New", base: null } }),
    })).toEqual({
      [absorbedId(soloTitle, "title")]: draftTextHash("Old"),
      [absorbedId(titles, "/a.flac")]: draftTextHash("One"),
    });
  });

  it("records nothing when no older value is saved", () => {
    expect(legacyTagValues({ [imageKey]: { value: "cw90" } })).toEqual({});
  });
});

describe("mayHoldLegacyTagDrafts", () => {
  const saved = (entries: DraftEntries) => JSON.stringify({ version: 2, entries });

  it.each([
    solo("AudioTagForm.title"),
    solo("AudioTagForm.albumArtist"),
    batch("AudioBatchEditor.titles"),
    batch("AudioBatchEditor.tracks"),
  ])("finds an older Goop's tag slot in a saved text: %s", key => {
    expect(mayHoldLegacyTagDrafts(saved({ [key]: { value: "Old" } }))).toBe(true);
  });

  it("finds none in drafts that hold only other slots", () => {
    expect(mayHoldLegacyTagDrafts(saved({
      [imageKey]: { value: "cw90" },
      [batch("AudioBatchEditor.titleEdits")]: { value: {} },
      [batch("AudioBatchEditor.trackEdits")]: { value: {} },
      [batch("AudioBatchEditor.album")]: { value: "Album" },
    }))).toBe(false);
  });
});
