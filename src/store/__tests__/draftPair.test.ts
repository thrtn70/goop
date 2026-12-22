import { describe, expect, it } from "vitest";
import { draftTextHash, finishedPair, pairStatus } from "../draftPair";

describe("draftTextHash", () => {
  it("gives the published cyrb53 values as 14 lowercase hex characters", () => {
    expect(draftTextHash("a")).toBe((7929297801672961).toString(16).padStart(14, "0"));
    expect(draftTextHash("revenge")).toBe((4051478007546757).toString(16).padStart(14, "0"));
    expect(draftTextHash("revenue")).toBe((8309097637345594).toString(16).padStart(14, "0"));
  });

  it("is stable and always 14 hex characters", () => {
    for (const text of ["", "a", '{"version":2,"entries":{}}', "ż".repeat(1000)]) {
      expect(draftTextHash(text)).toMatch(/^[0-9a-f]{14}$/);
      expect(draftTextHash(text)).toBe(draftTextHash(text));
    }
  });

  it("tells close texts apart", () => {
    const saved = JSON.stringify({ version: 2, entries: { key: { value: "cw90" } } });
    expect(draftTextHash(saved)).not.toBe(draftTextHash(saved.replace("cw90", "cw91")));
    expect(draftTextHash("")).not.toBe(draftTextHash(" "));
  });

  it("marks a missing save with a dash", () => {
    expect(draftTextHash(null)).toBe("-");
  });
});

describe("pairStatus", () => {
  const before = JSON.stringify({ version: 2, entries: {} });
  const after = JSON.stringify({ version: 2, entries: { key: { value: "cw180" } } });
  const pair = { before: draftTextHash(before), after: draftTextHash(after) };

  it("is complete when the shared save holds the text this pair wrote", () => {
    expect(pairStatus(after, pair)).toBe("complete");
  });

  it("is foreign when the shared save still holds the text from before the write, since an older Goop can write that text again", () => {
    expect(pairStatus(before, pair)).toBe("foreign");
  });

  it("is half only when the write found no shared save and there is still none, which no older Goop leaves", () => {
    expect(pairStatus(null, { before: "-", after: draftTextHash(after) })).toBe("half");
  });

  it("is foreign when another writer changed the shared save, or no pair was kept", () => {
    expect(pairStatus(JSON.stringify({ version: 2, entries: { other: { value: "x" } } }), pair)).toBe("foreign");
    expect(pairStatus(after, undefined)).toBe("foreign");
    expect(pairStatus(null, undefined)).toBe("foreign");
  });

  it("calls a write that left the shared text unchanged complete", () => {
    expect(pairStatus(before, { before: draftTextHash(before), after: draftTextHash(before) })).toBe("complete");
  });

  it("forgets the replaced text once the shared write lands, so a later rebuild of that text is foreign", () => {
    const done = finishedPair(pair);
    expect(done).toEqual({ before: pair.after, after: pair.after });
    expect(pairStatus(after, done)).toBe("complete");
    expect(pairStatus(before, done)).toBe("foreign");
  });

  it("matches a missing shared save by its dash", () => {
    expect(pairStatus(null, { before: "-", after: draftTextHash(after) })).toBe("half");
    expect(pairStatus(null, { before: draftTextHash(before), after: "-" })).toBe("complete");
    expect(pairStatus(after, { before: "-", after: draftTextHash(before) })).toBe("foreign");
  });
});
