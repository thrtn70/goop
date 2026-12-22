import { describe, expect, it } from "vitest";
import { settleSetAside, shownSetAside, storableSetAside, validSetAside, withoutSetAsideText } from "../setAside";
import { DRAFT_TEXT_LIMIT } from "../tagEdits";

const tags = (key: string) => key === "title" || key === "artist";

describe("validSetAside", () => {
  it("accepts lists of distinct texts under allowed keys", () => {
    expect(validSetAside({ title: ["Old", "Older"], artist: [] }, tags)).toBe(true);
    expect(validSetAside({}, tags)).toBe(true);
  });

  it.each([
    ["a list", []],
    ["a text", "Old"],
    ["null", null],
    ["an unknown key", { album: ["Old"] }],
    ["a text in place of a list", { title: "Old" }],
    ["a number in a list", { title: [1] }],
    ["a repeated text", { title: ["Old", "Old"] }],
    ["a text over the limit", { title: ["x".repeat(DRAFT_TEXT_LIMIT + 1)] }],
  ])("refuses %s", (_name, value) => {
    expect(validSetAside(value, tags)).toBe(false);
  });

  it("accepts a text at the limit", () => {
    expect(validSetAside({ title: ["x".repeat(DRAFT_TEXT_LIMIT)] }, tags)).toBe(true);
  });
});

describe("storableSetAside", () => {
  it("drops empty lists", () => {
    expect(storableSetAside({ title: [], artist: ["Band"] })).toEqual({ artist: ["Band"] });
    expect(storableSetAside({ title: [] })).toEqual({});
  });
});

describe("withoutSetAsideText", () => {
  it("removes one text and the list once it empties", () => {
    expect(withoutSetAsideText({ title: ["Old", "Older"] }, "title", "Old")).toEqual({ title: ["Older"] });
    expect(withoutSetAsideText({ title: ["Old"], artist: ["Band"] }, "title", "Old")).toEqual({ artist: ["Band"] });
  });

  it("gives back the same lists when the text is not there", () => {
    const setAside = { title: ["Old"] };
    expect(withoutSetAsideText(setAside, "title", "Other")).toBe(setAside);
    expect(withoutSetAsideText(setAside, "artist", "Old")).toBe(setAside);
  });

  it("leaves the lists it was given unchanged", () => {
    const setAside = { title: ["Old", "Older"] };
    withoutSetAsideText(setAside, "title", "Old");
    expect(setAside).toEqual({ title: ["Old", "Older"] });
  });
});

describe("settleSetAside", () => {
  it("drops texts the file already holds", () => {
    expect(settleSetAside({ title: ["Song", "Old"] }, { title: "Song" })).toEqual({ title: ["Old"] });
    expect(settleSetAside({ title: [""] }, { title: null })).toEqual({});
  });

  it("keeps texts for a field whose file value is unknown", () => {
    const setAside = { title: ["Old"], artist: [""] };
    expect(settleSetAside(setAside, {})).toBe(setAside);
  });

  it("gives back the same lists when nothing settles", () => {
    const setAside = { title: ["Old"] };
    expect(settleSetAside(setAside, { title: "Song" })).toBe(setAside);
  });

  it("leaves the lists it was given unchanged", () => {
    const setAside = { title: ["Song", "Old"] };
    settleSetAside(setAside, { title: "Song" });
    expect(setAside).toEqual({ title: ["Song", "Old"] });
  });
});

// Round 9: an edit hides a kept text but never removes it.
describe("shownSetAside", () => {
  it("hides texts an edit holds as its value or an older draft, and ones the file holds", () => {
    const setAside = { title: ["Mine", "Old", "Kept", "Song"] };
    const edits = { title: { value: "Mine", base: null, alternatives: ["Old"] } };
    expect(shownSetAside(setAside, edits, { title: "Song" })).toEqual({ title: ["Kept"] });
    expect(setAside).toEqual({ title: ["Mine", "Old", "Kept", "Song"] });
  });

  it("shows a text again once the edit stops matching it", () => {
    const setAside = { track: ["1"] };
    expect(shownSetAside(setAside, { track: { value: "1", base: "2" } }, { track: "2" })).toEqual({});
    expect(shownSetAside(setAside, { track: { value: "12", base: "2" } }, { track: "2" })).toBe(setAside);
  });

  it("gives back the same lists when nothing is hidden", () => {
    const setAside = { title: ["Old"] };
    expect(shownSetAside(setAside, { title: { value: "New", base: "Song" } }, { title: "Song" })).toBe(setAside);
  });

  // Case 43: 1,000 kept texts against 1,000 older drafts read the drafts once.
  it("reads a field's older drafts once however many texts are kept", () => {
    const kept = Array.from({ length: 1_000 }, (_, index) => `kept ${index}`);
    const drafts = Array.from({ length: 1_000 }, (_, index) => `draft ${index}`);
    drafts[500] = "kept 5";
    let reads = 0;
    const counted = new Proxy(drafts, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads += 1;
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const shown = shownSetAside({ title: kept }, { title: { value: "Mine", base: null, alternatives: counted } }, { title: "Song" });
    expect(shown.title).toHaveLength(999);
    expect(shown.title).not.toContain("kept 5");
    expect(reads).toBeLessThanOrEqual(1_000);
  });
});
