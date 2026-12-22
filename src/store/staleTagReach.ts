import type { FileMatch } from "@/features/metadata/fileIdentity";
import { SAME_FILES_LIMIT } from "@/features/metadata/sameFilesLimit";
import { nameStart } from "@/features/metadata/pathNames";

/** The files an older Goop's stored drafts could still set, or "unreadable" when the shared save can't be read. */
export type StaleTagFiles = ReadonlySet<string> | "unreadable";

/** How the files with a replayable value reach the files a tag save writes. */
export type StaleReach = "clear" | "affected" | "uncertain";

/**
 * A path's file name as a volume that ignores case and accent form may compare it.
 * Changing the case or the accent form of a name, in whole or in part, never
 * changes the result. Accents are split off before the case changes, because a
 * joined letter can have no joined form in the other case, and once more after
 * them, because a case change can join them. Lower case first matches ẞ to SS.
 * Upper case comes last because sigma has two lower-case forms, chosen by the
 * letters around it. An iota below a letter becomes a letter of its own in upper
 * case, so an accent can end up on either side of it: each run of accents and
 * iotas is sorted.
 */
function foldedName(path: string): string {
  const name = path.slice(nameStart(path)).normalize("NFD");
  const upper = name.toLowerCase().toUpperCase().normalize("NFD");
  return upper.replace(/[\p{M}\u0399]+/gu, run => [...run].sort().join(""));
}

const savedNames = (paths: readonly string[]): ReadonlySet<string> => new Set(paths.map(foldedName));
const sharesName = (file: string, saved: ReadonlySet<string>) => saved.has(foldedName(file));

/**
 * Whether a path's name has a character this engine's Unicode version doesn't
 * assign. Its case and accent forms are then unknown here, while the program
 * that renamed the file may have known them. Two names that only a newer
 * version joins always have one, since the forms of assigned characters are
 * fixed.
 */
const hasUnknownCharacter = (path: string) => /\p{Cn}/u.test(path.slice(nameStart(path)));

/** Whether two paths end in names a volume that ignores case may treat as one. */
export function sameFileName(a: string, b: string): boolean {
  return foldedName(a) === foldedName(b);
}

/**
 * The paths a tag save of these files must also ask the backend about: each
 * stale file's name, as written, in each saved file's folder, once each. A
 * short or differently spelled name there may be the saved file. None for a
 * stale file that is saved or carries a saved name, since those already
 * count, and none that is a saved file or a stale file of its own. Each path
 * is split at its own separators. "too_many" when the paths are more than the
 * backend checks in one call; the list stops there instead of pairing every
 * name with every folder.
 */
export function siblingPaths(stale: StaleTagFiles, paths: readonly string[]): string[] | "too_many" {
  if (stale === "unreadable") return [];
  const targets = new Set(paths);
  const saved = savedNames(paths);
  const names = new Set([...stale].filter(file => !targets.has(file) && !sharesName(file, saved)).map(file => file.slice(nameStart(file))));
  const folders = new Set(paths.map(path => path.slice(0, nameStart(path))));
  const found = new Set<string>();
  for (const name of names) {
    for (const folder of folders) {
      const path = folder + name;
      if (stale.has(path) || targets.has(path)) continue;
      found.add(path);
      if (found.size > SAME_FILES_LIMIT) return "too_many";
    }
  }
  return [...found];
}

/**
 * How the files with a replayable value reach the files being saved. An equal
 * path always does. Another path does when the backend calls it the same file,
 * and may when it has no certain answer or nothing exists at it now (a link or
 * file that comes back could make it the file again); without answers only
 * equal paths count. A path the backend calls another file still does when it
 * ends in the name of a file being saved: a folder link changes only folders,
 * so it may have reached that file before the link was pointed elsewhere. With
 * another name it still may when either name has a character this engine
 * doesn't know. The stale name in a saved file's folder does when the backend
 * calls it the saved file, and may when it has no certain answer for it, or
 * when those names are too many to ask about.
 */
export function staleReach(stale: StaleTagFiles, paths: readonly string[], answers: ReadonlyMap<string, FileMatch> | undefined): StaleReach {
  if (stale === "unreadable") return "affected";
  const targets = new Set(paths);
  const saved = savedNames(paths);
  const unknownSaved = paths.some(hasUnknownCharacter);
  let uncertain = false;
  for (const file of stale) {
    if (targets.has(file)) return "affected";
    if (answers === undefined) continue;
    const answer = answers.get(file) ?? "uncertain";
    if (answer === "same") return "affected";
    if (answer === "none" && sharesName(file, saved)) return "affected";
    if (answer !== "none" || unknownSaved || hasUnknownCharacter(file)) uncertain = true;
  }
  if (answers === undefined) return "clear";
  const siblings = siblingPaths(stale, paths);
  if (siblings === "too_many") return "uncertain";
  for (const sibling of siblings) {
    const found = answers.get(sibling) ?? "uncertain";
    if (found === "same") return "affected";
    if (found === "uncertain") uncertain = true;
  }
  return uncertain ? "uncertain" : "clear";
}
