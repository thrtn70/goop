import { describe, expect, it } from "vitest";
import { DRAFT_STORAGE_KEY as V2, LEGACY_DRAFT_STORAGE_KEY as V1 } from "../draftStorageKeys";
import { staleTagDraftPaths } from "../staleTagDrafts";
import { DRAFT_BYTE_LIMIT, DRAFT_ENTRY_LIMIT } from "../workspacePersistence";
import { tagWriteHeld } from "@/features/metadata/tagWriteHold";
import { decodeDraftEntries as released } from "./fixtures/releasedV0312WorkspacePersistence";

const key = (...parts: string[]) => JSON.stringify(["metadata", ...parts]);
const TITLE_A = key("source", "/a.flac", "AudioTagForm.title");
const ALBUM_AB = key("batch", "/a.flac", "/b.flac", "AudioBatchEditor.album");
const envelope = (values: Record<string, unknown>, version = 2) =>
  JSON.stringify({ version, entries: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])) });
const storage = (saved: Record<string, string>) => ({ getItem: (k: string) => saved[k] ?? null }) as Storage;
const stale = (saved: Record<string, string>, memory: Record<string, unknown> = {}) => {
  const found = staleTagDraftPaths(storage(saved), Object.fromEntries(Object.entries(memory).map(([k, value]) => [k, { value }])));
  return found === "unreadable" ? found : [...found].sort();
};

describe("staleTagDraftPaths", () => {
  it("names every file a stored tag value covers that memory no longer holds", () => {
    expect(stale({ [V2]: envelope({ [TITLE_A]: "Older", [ALBUM_AB]: "Older" }) })).toEqual(["/a.flac", "/b.flac"]);
    expect(stale({ [V2]: envelope({ [TITLE_A]: "Older" }) }, { [TITLE_A]: "Newer" })).toEqual(["/a.flac"]);
  });

  it("matches memory by value, ignoring key order", () => {
    const titles = key("batch", "/a.flac", "/b.flac", "AudioBatchEditor.titles");
    const cover = key("source", "/a.flac", "AudioTagForm.cover");
    const stored = { [V2]: envelope({
      [titles]: { "/b.flac": "Two", "/a.flac": "One" },
      [cover]: { source_path: "/art.png", kind: "replace" },
    }) };
    expect(stale(stored, {
      [titles]: { "/a.flac": "One", "/b.flac": "Two" },
      [cover]: { kind: "replace", source_path: "/art.png" },
    })).toEqual([]);
    expect(stale(stored, { [titles]: { "/a.flac": "One", "/b.flac": "Changed" } })).toEqual(["/a.flac", "/b.flac"]);
  });

  it("ignores slots an older Goop never sends to the file", () => {
    expect(stale({ [V2]: envelope({
      [key("source", "/a.flac", "AudioTagForm.backup")]: true,
      [key("source", "/a.flac", "AudioTagForm.edits")]: {},
      [key("MetadataPage.files")]: ["/a.flac"],
      [JSON.stringify(["convert", "/a.flac", "AudioTagForm.title"])]: "x",
      "not json": "x",
    }) })).toEqual([]);
  });

  it("keeps a colon in a file name as part of that file", () => {
    expect(stale({ [V2]: envelope({ [key("source", "/one.flac:mix.flac", "AudioTagForm.title")]: "Older" }) })).toEqual(["/one.flac:mix.flac"]);
  });

  it("reads the older key only when the current one is absent", () => {
    const legacy = envelope({ [TITLE_A]: "Older" }, 1);
    expect(stale({ [V1]: legacy })).toEqual(["/a.flac"]);
    expect(stale({ [V2]: envelope({}), [V1]: legacy })).toEqual([]);
  });

  it("finds nothing in a save the older reader refuses outright", () => {
    const tooMany = Object.fromEntries(Array.from({ length: DRAFT_ENTRY_LIMIT + 1 }, (_, i) => [key("source", `/${i}.flac`, "AudioTagForm.title"), "x"]));
    for (const raw of [
      envelope({ [TITLE_A]: "Older" }, 3),
      envelope({ [TITLE_A]: "x".repeat(DRAFT_BYTE_LIMIT) }),
      envelope(tooMany),
      "not json",
      JSON.stringify({ version: "2", entries: {} }),
      JSON.stringify({ version: 2, entries: [] }),
    ]) expect(stale({ [V2]: raw })).toEqual([]);
    // A version-2 save under the version-1 key is newer than that reader.
    expect(stale({ [V1]: envelope({ [TITLE_A]: "Older" }) })).toEqual([]);
  });

  it("still finds values a lenient read recovers from a save with one bad entry", () => {
    const raw = JSON.stringify({ version: 2, entries: { [TITLE_A]: { value: "Older" }, [key("source", "/b.flac", "AudioTagForm.title")]: "no value" } });
    expect(stale({ [V2]: raw })).toEqual(["/a.flac"]);
  });

  // Round 10: 0.3.12's recovery drops an entry its own checks refuse, so such
  // an entry can never be sent, while a valid one beside it still can.
  it.each([
    ["a number", TITLE_A, 19],
    ["an unknown slot", key("source", "/a.flac", "AudioTagForm.mood"), "Calm"],
    ["a bad cover", key("source", "/a.flac", "AudioTagForm.cover"), { kind: "bogus" }],
    ["a nested object", TITLE_A, { a: { b: "Older" } }],
  ])("holds nothing for %s an older Goop drops", (_name, slot, value) => {
    const raw = envelope({ [slot]: value, [key("source", "/b.flac", "AudioTagForm.title")]: "Older" });
    expect(stale({ [V2]: raw })).toEqual(["/b.flac"]);
    expect(stale({ [V2]: envelope({ [slot]: value }) })).toEqual([]);
  });

  it("holds nothing for a value nested too deep, and never calls it unreadable", () => {
    const deep = (depth: number) => envelope({ [TITLE_A]: 0 }).replace('{"value":0}', `{"value":${"[".repeat(depth)}1${"]".repeat(depth)}}`);
    expect(stale({ [V2]: deep(17) })).toEqual([]);
    expect(stale({ [V2]: deep(15_000) })).toEqual([]);
  });

  it("holds an entry the released recovery admits, after its own checks", () => {
    const raw = envelope({
      [key("batch", "/a.flac", "/b.flac", "AudioBatchEditor.titles")]: { "/a.flac": "One" },
      [key("source", "/c.flac", "AudioTagForm.cover")]: { kind: "remove" },
    });
    expect(Object.keys(released(raw)).length).toBe(2);
    expect(stale({ [V2]: raw })).toEqual(["/a.flac", "/b.flac", "/c.flac"]);
  });

  it("reports storage it can't read", () => {
    expect(staleTagDraftPaths({ getItem: () => { throw new Error("denied"); } } as unknown as Storage, {})).toBe("unreadable");
  });
});

describe("tagWriteHeld", () => {
  it("says nothing when the save may go", () => {
    expect(tagWriteHeld(null, 1, true, true)).toBeNull();
  });

  it("names the files", () => {
    expect(tagWriteHeld("stale", 1, false, true)).toMatch(/^These tags weren't saved\..*over this file\. Try again once/);
    expect(tagWriteHeld("unreadable", 2, false, true)).toMatch(/over these files\./);
  });

  it("points a full save to Forget only when Forget is offered", () => {
    expect(tagWriteHeld("full", 2, true, true)).toBe(
      "These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over these files. Forget edits from earlier sessions or finish other edits, then try again.",
    );
    expect(tagWriteHeld("full", 1, false, true)).toBe(
      "These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over this file. Copy long edits somewhere safe, then shorten them or finish other edits, and try again.",
    );
  });

  it("explains a file Goop couldn't match, and edits changed in another window", () => {
    expect(tagWriteHeld("unchecked", 1, true, true)).toBe(
      "These tags weren't saved. Goop couldn't check whether this file is the same as one with older tag edits, so an older Goop could still put those edits back over it. Try again.",
    );
    expect(tagWriteHeld("unchecked", 2, true, true)).toBe(
      "These tags weren't saved. Goop couldn't check whether these files are the same as ones with older tag edits, so an older Goop could still put those edits back over them. Try again.",
    );
    expect(tagWriteHeld("elsewhere", 1, true, true)).toBe(
      "These tags weren't saved. Unfinished edits were changed outside this window, so an older Goop could still put earlier tag edits back over this file. Finish or discard those tag edits there, then try again.",
    );
    expect(tagWriteHeld("elsewhere", 3, false, true)).toMatch(/back over these files\. Finish or discard/);
  });

  it("asks for a fresh Save when the files or their edits changed during the check", () => {
    expect(tagWriteHeld("changed", 1, true, true)).toBe(
      "These tags weren't saved. This file or its edits changed while Goop was checking. Check the tags, then save again.",
    );
    expect(tagWriteHeld("changed", 2, false, true)).toBe(
      "These tags weren't saved. These files or their edits changed while Goop was checking. Check the tags, then save again.",
    );
  });

  it("points to Try again when the stored edits couldn't be checked", () => {
    expect(tagWriteHeld("unverified", 1, true, true)).toBe(
      "These tags weren't saved. Goop couldn't check the unfinished edits saved for restart, so an older Goop could still put earlier tag edits back over this file. Use Try again in the notice about unfinished edits, then save again.",
    );
    expect(tagWriteHeld("unverified", 2, false, true)).toMatch(/back over these files\. Use Try again in the notice/);
  });

  it("asks to save again later when the notice shows no Try again", () => {
    expect(tagWriteHeld("unverified", 1, false, false)).toBe(
      "These tags weren't saved. Goop couldn't check the unfinished edits saved for restart, so an older Goop could still put earlier tag edits back over this file. Save again once unfinished edits are saved for restart.",
    );
  });

  it("waits for a queued save", () => {
    expect(tagWriteHeld("queue", 1, true, true)).toBe("Wait for the earlier tag save in the queue to finish, then try again.");
    expect(tagWriteHeld("queue", 3, false, true)).toBe("Wait for the earlier tag save in the queue to finish, then try again.");
  });
});
