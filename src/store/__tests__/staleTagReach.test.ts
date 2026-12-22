import { describe, expect, it } from "vitest";
import type { FileMatch } from "@/features/metadata/fileIdentity";
import { sameFileName, siblingPaths, staleReach } from "../staleTagReach";

// R15-2: how a file an older Goop's draft could still set reaches the files
// a tag save writes.
describe("sameFileName", () => {
  it("matches names in one Unicode form and either case fold, ß, ẞ and SS alike", () => {
    expect(sameFileName("/earlier/Straße.flac", "/album/STRASSE.flac")).toBe(true);
    expect(sameFileName("/earlier/STRAẞE.flac", "/album/Straße.flac")).toBe(true);
    expect(sameFileName("/earlier/Straße.flac", "/album/STRAẞE.flac")).toBe(true);
    expect(sameFileName("/a/Cafe\u0301.flac", "/b/CAFÉ.flac")).toBe(true);
    expect(sameFileName("C:\\Music\\A.FLAC", "/b/a.flac")).toBe(true);
    expect(sameFileName("/a/b.flac", "/a/c.flac")).toBe(false);
  });

  it("R17-1: matches ẞ with SS directly, both ways, and no other spelling", () => {
    for (const [one, other] of [["STRAẞE", "STRASSE"], ["ẞ\uFB01", "SSFI"], ["\uFB01le", "FILE"], ["ς", "Σ"], ["ſong", "SONG"]]) {
      expect(sameFileName(`/earlier/${one}.flac`, `/album/${other}.flac`)).toBe(true);
      expect(sameFileName(`/earlier/${other}.flac`, `/album/${one}.flac`)).toBe(true);
    }
    expect(sameFileName("/earlier/STRAẞE.flac", "/album/STRASE.flac")).toBe(false);
    expect(sameFileName("/earlier/STRASE.flac", "/album/STRAẞE.flac")).toBe(false);
  });

  // R18-1: a case change can leave a letter and a separate accent, and turn an
  // iota below a letter into a letter of its own.
  it.each([
    ["\u039C\u03B1\u0390\u03BF\u03C5", "\u039C\u0391\u03AA\u0301\u039F\u03A5"],
    ["\uFB01\u0301sica", "F\u00CDSICA"],
    ["STRA\u1E9E\u0301E", "STRAS\u015AE"],
    ["\u1F80\u0302", "\u1F08\u0302\u0399"],
    ["\u1F80\u0302", "\u0391\u0313\u0302\u0399"],
    ["\u1F80\u0302", "\u03B1\u0313\u0302\u03B9"],
  ])("R18-1: matches the accented names %s and %s, both ways", (one, other) => {
    expect(sameFileName(`/earlier/${one}.flac`, `/album/${other}.flac`)).toBe(true);
    expect(sameFileName(`/earlier/${other}.flac`, `/album/${one}.flac`)).toBe(true);
  });

  it("R18-1: keeps names apart when an accent is missing", () => {
    for (const [one, other] of [["F\u00CDSICA", "FISICA"], ["\u039C\u03B1\u0390\u03BF\u03C5", "\u039C\u03B1\u03B9\u03BF\u03C5"]]) {
      expect(sameFileName(`/earlier/${one}.flac`, `/album/${other}.flac`)).toBe(false);
      expect(sameFileName(`/earlier/${other}.flac`, `/album/${one}.flac`)).toBe(false);
    }
  });

  // R19-1: upper case makes the iota below a letter a full letter, so an accent
  // written after it stays behind the iota. No case change moves it back.
  it.each([
    ["\u1F80\u0302", "\u1F08\u0399\u0302"],
    ["\u03B1\u0313\u0345\u0302", "\u0391\u0313\u0399\u0302"],
    ["\u1F08\u0302\u0399", "\u1F08\u0399\u0302"],
  ])("R19-1: matches %s and %s, an iota on either side of an accent, both ways", (one, other) => {
    expect(sameFileName(`/earlier/${one}.flac`, `/album/${other}.flac`)).toBe(true);
    expect(sameFileName(`/earlier/${other}.flac`, `/album/${one}.flac`)).toBe(true);
  });

  it("R19-1: keeps names apart when an accent is on another letter", () => {
    for (const [one, other] of [["\u03C0\u03CC\u03C4\u03B5", "\u03C0\u03BF\u03C4\u03AD"], ["\u03C1\u03CC\u03BB\u03BF\u03B9", "\u03C1\u03BF\u03BB\u03CC\u03B9"]]) {
      expect(sameFileName(`/earlier/${one}.flac`, `/album/${other}.flac`)).toBe(false);
      expect(sameFileName(`/earlier/${other}.flac`, `/album/${one}.flac`)).toBe(false);
    }
  });

  it("splits at a backslash only in a Windows path", () => {
    expect(sameFileName("/earlier/bonus\\alias.flac", "/album/alias.flac")).toBe(false);
    expect(sameFileName("/earlier/bonus\\alias.flac", "/album/BONUS\\Alias.flac")).toBe(true);
    expect(sameFileName("C:\\earlier\\bonus\\alias.flac", "/album/alias.flac")).toBe(true);
    expect(sameFileName("\\\\server\\share\\alias.flac", "/album/alias.flac")).toBe(true);
  });
});

describe("siblingPaths", () => {
  it("puts each stale name, as written, in each saved file's folder", () => {
    expect(siblingPaths(new Set(["/earlier/STRASS~1.FLA"]), ["/album/Straße.flac", "/other/b.flac"]))
      .toEqual(["/album/STRASS~1.FLA", "/other/STRASS~1.FLA"]);
  });

  it("keeps the saved file's own folder text and separator", () => {
    expect(siblingPaths(new Set(["D:\\earlier\\STRASS~1.FLA"]), ["C:\\Album\\Straße.flac"])).toEqual(["C:\\Album\\STRASS~1.FLA"]);
    expect(siblingPaths(new Set(["/earlier/STRASS~1.FLA"]), ["C:\\Album\\Straße.flac"])).toEqual(["C:\\Album\\STRASS~1.FLA"]);
    expect(siblingPaths(new Set(["C:\\earlier\\b.flac"]), ["/album/a.flac"])).toEqual(["/album/b.flac"]);
  });

  it("asks nothing twice, nor about a saved file, a saved name or a stale file itself", () => {
    const stale = new Set(["/album/a.flac", "/earlier/A.FLAC", "/earlier/Straße.flac", "/album/x.flac", "/elsewhere/x.flac", "/earlier/c.flac", "/later/c.flac"]);
    expect(siblingPaths(stale, ["/album/a.flac", "/album/STRASSE.flac", "/album/b.flac"])).toEqual(["/album/c.flac"]);
  });

  it("asks nothing when the shared save can't be read", () => {
    expect(siblingPaths("unreadable", ["/album/a.flac"])).toEqual([]);
  });

  it("keeps a backslash in a name outside a Windows path", () => {
    expect(siblingPaths(new Set(["/earlier/bonus\\alias.flac"]), ["/album/song.flac"])).toEqual(["/album/bonus\\alias.flac"]);
    expect(siblingPaths(new Set(["C:\\earlier\\bonus\\alias.flac"]), ["/album/song.flac"])).toEqual(["/album/alias.flac"]);
  });

  it("asks nothing about a stale file that shares a saved name in either case fold", () => {
    expect(siblingPaths(new Set(["/earlier/STRAẞE.flac"]), ["/album/Straße.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/Straße.flac"]), ["/album/STRAẞE.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/STRAẞE.flac"]), ["/album/STRASSE.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/STRASSE.flac"]), ["/album/STRAẞE.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/\u0390.flac"]), ["/album/\u03AA\u0301.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/\u03AA\u0301.flac"]), ["/album/\u0390.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/\u1F80\u0302.flac"]), ["/album/\u1F08\u0399\u0302.flac"])).toEqual([]);
    expect(siblingPaths(new Set(["/earlier/\u1F08\u0399\u0302.flac"]), ["/album/\u1F80\u0302.flac"])).toEqual([]);
  });

  const folders = (count: number) => Array.from({ length: count }, (_, index) => `/f${index}/song.flac`);

  it("counts each name in each folder once toward the limit", () => {
    const stale = new Set(["/e1/s.flac", "/e2/s.flac"]);
    expect(siblingPaths(stale, [...folders(4_096), "/f0/other.flac"])).toHaveLength(4_096);
    expect(siblingPaths(stale, folders(4_097))).toBe("too_many");
  });

  it("stops at the limit instead of building every pair", () => {
    const stale = new Set(Array.from({ length: 1_024 }, (_, index) => `/earlier/s${index}.flac`));
    expect(siblingPaths(stale, folders(512))).toBe("too_many");
  });
});

describe("staleReach", () => {
  const SHORT = "/earlier/STRASS~1.FLA";
  const SIBLING = "/album/STRASS~1.FLA";
  const saved = ["/album/Straße.flac"];
  const stale = new Set([SHORT]);
  const asked = (own: FileMatch, sibling?: FileMatch) =>
    new Map<string, FileMatch>([[SHORT, own], ...(sibling === undefined ? [] : [[SIBLING, sibling] as const])]);

  it("is affected when the stale name in the saved file's folder is the saved file", () => {
    expect(staleReach(stale, saved, asked("none", "same"))).toBe("affected");
  });

  it("is uncertain when that name has no certain answer, or none yet", () => {
    expect(staleReach(stale, saved, asked("none", "uncertain"))).toBe("uncertain");
    expect(staleReach(stale, saved, asked("none"))).toBe("uncertain");
  });

  it("adds nothing when that name is another file or nothing", () => {
    expect(staleReach(stale, saved, asked("none", "none"))).toBe("clear");
    expect(staleReach(stale, saved, asked("none", "missing"))).toBe("clear");
  });

  it("keeps the earlier rules", () => {
    expect(staleReach("unreadable", saved, undefined)).toBe("affected");
    expect(staleReach(new Set(saved), saved, undefined)).toBe("affected");
    expect(staleReach(stale, saved, undefined)).toBe("clear");
    expect(staleReach(stale, saved, asked("same", "none"))).toBe("affected");
    expect(staleReach(stale, saved, asked("missing", "none"))).toBe("uncertain");
    expect(staleReach(stale, saved, asked("uncertain", "none"))).toBe("uncertain");
    expect(staleReach(stale, saved, new Map([[SIBLING, "none"]]))).toBe("uncertain");
  });

  it("holds a file of the same name, ß and SS alike, that the backend calls another file", () => {
    expect(staleReach(new Set(["/earlier/Straße.flac"]), ["/album/STRASSE.flac"], new Map([["/earlier/Straße.flac", "none"]]))).toBe("affected");
    expect(staleReach(new Set(["/earlier/b.flac"]), ["/album/a.flac"], new Map<string, FileMatch>([["/earlier/b.flac", "none"], ["/album/b.flac", "none"]])))
      .toBe("clear");
  });

  it.each([
    ["STRAẞE", "Straße"], ["Straße", "STRAẞE"], ["STRAẞE", "STRASSE"], ["STRASSE", "STRAẞE"],
    ["\u0390", "\u03AA\u0301"], ["\u03AA\u0301", "\u0390"],
    ["\u1F80\u0302", "\u1F08\u0399\u0302"], ["\u1F08\u0399\u0302", "\u1F80\u0302"],
  ])("holds a stale %s and a saved %s when the stale name in the saved folder is gone", (old, kept) => {
    const answers = new Map<string, FileMatch>([[`/earlier/${old}.flac`, "none"], [`/album/${old}.flac`, "missing"]]);
    expect(staleReach(new Set([`/earlier/${old}.flac`]), [`/album/${kept}.flac`], answers)).toBe("affected");
  });

  // R20-1: a character this engine doesn't know may have case forms that a newer
  // one knows. U+FFFFF is one that no Unicode version assigns.
  const goneAt = (old: string) => new Map<string, FileMatch>([[`/earlier/${old}.flac`, "none"], [`/album/${old}.flac`, "missing"]]);

  it.each([
    ["song\u{FFFFF}", "other"], ["other", "song\u{FFFFF}"], ["a\u{FFFFF}", "b\u{FFFFF}"],
  ])("R20-1: is uncertain for a stale %j and a saved %j, one with an unknown character", (old, kept) => {
    expect(staleReach(new Set([`/earlier/${old}.flac`]), [`/album/${kept}.flac`], goneAt(old))).toBe("uncertain");
  });

  it("R20-1: is uncertain when only one of several saved names has an unknown character", () => {
    const answers = new Map<string, FileMatch>([...goneAt("song"), ["/more/song.flac", "missing"]]);
    expect(staleReach(new Set(["/earlier/song.flac"]), ["/album/other.flac", "/more/a\u{FFFFF}.flac"], answers)).toBe("uncertain");
    expect(staleReach(new Set(["/earlier/song.flac"]), ["/album/other.flac", "/more/a.flac"], answers)).toBe("clear");
  });

  it("R20-1: is affected when the names match, with an unknown character or not", () => {
    expect(staleReach(new Set(["/earlier/song\u{FFFFF}.flac"]), ["/album/SONG\u{FFFFF}.flac"], goneAt("song\u{FFFFF}"))).toBe("affected");
    const siblingSame = new Map<string, FileMatch>([["/earlier/a\u{FFFFF}.flac", "none"], ["/album/a\u{FFFFF}.flac", "same"]]);
    expect(staleReach(new Set(["/earlier/a\u{FFFFF}.flac"]), ["/album/b.flac"], siblingSame)).toBe("affected");
  });

  it("R20-1: looks only at the names, not the folders", () => {
    const answers = new Map<string, FileMatch>([["/e\u{FFFFF}/song.flac", "none"], ["/a\u{FFFFF}/song.flac", "missing"]]);
    expect(staleReach(new Set(["/e\u{FFFFF}/song.flac"]), ["/a\u{FFFFF}/other.flac"], answers)).toBe("clear");
  });

  it("asks about the stale name with its backslash kept, not a shorter name", () => {
    const old = "/earlier/bonus\\alias.flac";
    const answers = new Map<string, FileMatch>([[old, "none"], ["/album/alias.flac", "same"], ["/album/bonus\\alias.flac", "none"]]);
    expect(staleReach(new Set([old]), ["/album/song.flac"], answers)).toBe("clear");
  });

  it("is uncertain when the names in the saved folders are too many to ask", () => {
    const old = new Set(["/earlier/s1.flac", "/earlier/s2.flac"]);
    const many = Array.from({ length: 2_049 }, (_, index) => `/f${index}/song.flac`);
    const answers = new Map<string, FileMatch>([...old].map(file => [file, "none"] as const));
    for (const path of many) for (const name of ["s1.flac", "s2.flac"]) answers.set(path.replace("song.flac", name), "none");
    expect(staleReach(old, many, answers)).toBe("uncertain");
    expect(staleReach(old, many.slice(0, 2_048), answers)).toBe("clear");
  });
});
