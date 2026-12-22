import type { MetadataView } from "@/types";
import { prepareTagWrite, staleTagFilesNow } from "@/store/workspaceDrafts";
import { siblingPaths } from "@/store/staleTagReach";
import { SAME_FILES_LIMIT, sameFiles, type FileMatch } from "./fileIdentity";
import { queuedTagPathsNow, requestTagReread, tagMovedSince, watchTagJobs } from "./pendingTagWrites";
import { tagReadStamps, tagReadsSince, watchTagReads } from "./tagReadWatch";
import type { TagSaveHeld, TagSaveHold } from "./tagWriteHold";

/** How many times one check asks the backend before it gives up on files that keep appearing. */
export const CHECK_ROUNDS = 3;

export type TagWriteCheck<T> = { readonly held: TagSaveHeld } | { readonly sent: T };

const mayBeSame = (answer: FileMatch | undefined) => answer === "same" || answer === "uncertain";

/** A selected file a save moved on, and the other selected rows read before that move. */
type AliasAsk = { readonly path: string; readonly older: readonly string[] };

// A selected row read before a save moved on another selected file may be a
// second spelling of that file, still showing what the save replaced. Each
// moved file not asked about yet is asked about its older rows.
function aliasAsks(
  paths: readonly string[],
  all: ReadonlySet<string>,
  asked: ReadonlyMap<string, FileMatch>,
  readAt: ReadonlyMap<string, number> | undefined,
  since: number,
): AliasAsk[] {
  return paths
    .filter((path) => all.has(path) && !asked.has(path))
    .map((path) => ({ path, older: paths.filter((row) => row !== path && tagMovedSince(path, readAt?.get(row) ?? since)) }))
    .filter((ask) => ask.older.length > 0);
}

/**
 * Runs right before a tag save is sent, after the caller has marked the form
 * busy. Every other file the queue may write, a tag save moved on since
 * `since`, or the shared drafts hold an older tag value for is compared with
 * `paths` on disk by the backend, with each such stored file's name in the
 * saved files' folders; files that appear while it answers are asked about
 * too. An answer counts only for the state it was asked about, so a file whose
 * save moves is asked about again. Those names wait for a later round when
 * they don't fit in one call with the other files, and are never asked when
 * they don't fit alone; the stored drafts' check then holds the save.
 *
 * `since` is the `tagMoveStamp` from when the values the save sends were read,
 * the earliest when they were read at different times, so a save that moved
 * between that read and the click counts as well. `readAt` may give each of
 * `paths` its own stamp: a save on that exact path counts only after its own
 * read, so a file read again after a save is not held by it. A path without
 * one counts from `since`, as does every other file a save moved on.
 *
 * A selected file a save moved on after another selected row was read is
 * asked about against that row in the same round, once until it moves again:
 * a row that is or may be the same file still shows what the save replaced, so
 * the save holds as "changed" and every row is read again.
 *
 * A Save that goes through still carries the tags it was edited from, and the
 * writer refuses it when the file no longer holds them; this check keeps that
 * from happening where Goop can tell in time.
 *
 * Each round, with no wait inside it, holds the save as "changed" when
 * `unchanged` says the form or its files moved, or a save moved on one of the
 * files or may have, or a save that came and went wrote a file that is or may
 * be one of them; the two last also ask for the files to be read again, so the
 * editor shows what the save wrote. It holds as "queue" while the queue is
 * unknown or may still write one of them. Otherwise the stored drafts' own
 * check runs and, when nothing holds, `send` right after it; its result is
 * returned.
 */
export async function checkTagWrite<T>(
  paths: readonly string[],
  send: () => T,
  unchanged: () => boolean,
  since: number,
  readAt?: ReadonlyMap<string, number>,
): Promise<TagWriteCheck<T>> {
  const selected = new Set(paths);
  const held = (kind: TagSaveHold): TagWriteCheck<T> => ({ held: { kind, files: paths.length } });
  const moved = watchTagJobs(since);
  const reread = (): TagWriteCheck<T> => {
    requestTagReread(paths);
    return held("changed");
  };
  const answers = new Map<string, FileMatch>();
  // Whether the older selected rows may be a selected file a save moved on, by that file.
  const aliases = new Map<string, FileMatch>();
  for (let asked = 0; ; asked += 1) {
    if (!unchanged()) return held("changed");
    const { fresh, all, unreadable } = moved.take();
    if (unreadable || paths.some((path) => tagMovedSince(path, readAt?.get(path) ?? since))) return reread();
    for (const path of fresh) {
      answers.delete(path);
      aliases.delete(path);
    }
    const queued = queuedTagPathsNow();
    if (queued === null || paths.some((path) => queued.has(path)) || [...queued].some((path) => mayBeSame(answers.get(path)))) {
      return held("queue");
    }
    if ([...all].some((path) => mayBeSame(answers.get(path))) || [...aliases.values()].some(mayBeSame)) return reread();
    const stale = staleTagFilesNow();
    const unasked = (list: readonly string[]) => [...new Set(list)].filter((path) => !selected.has(path) && !answers.has(path));
    const staleFiles = stale === "unreadable" ? [] : [...stale];
    const siblings = siblingPaths(stale, paths);
    const withSiblings = siblings === "too_many" ? null : unasked([...staleFiles, ...siblings, ...queued, ...all]);
    const candidates = withSiblings !== null && withSiblings.length <= SAME_FILES_LIMIT ? withSiblings : unasked([...staleFiles, ...queued, ...all]);
    const asks = aliasAsks(paths, all, aliases, readAt, since);
    if (candidates.length === 0 && asks.length === 0) {
      const hold = prepareTagWrite(paths, answers);
      return hold === null ? { sent: send() } : held(hold);
    }
    if (asked === CHECK_ROUNDS) return held("unchecked");
    const [found, ...aliasFound] = await Promise.all([
      candidates.length === 0 ? new Map<string, FileMatch>() : sameFiles(paths, candidates),
      ...asks.map((ask) => sameFiles(ask.older, [ask.path])),
    ]);
    for (const [path, answer] of found) answers.set(path, answer);
    asks.forEach((ask, index) => aliases.set(ask.path, aliasFound[index]?.get(ask.path) ?? "uncertain"));
  }
}

/**
 * `checkTagWrite` for the files of `views`, the views the editor shows and
 * whose values the save sends, each counted from its own read. It also holds
 * as "changed" when one of them is read again differently, or its read fails,
 * while the check waits.
 */
export async function checkShownTagWrite<T>(views: readonly MetadataView[], send: () => T, unchanged: () => boolean): Promise<TagWriteCheck<T>> {
  const reads = watchTagReads(views);
  try {
    const paths = views.map((view) => view.path);
    return await checkTagWrite(paths, send, () => unchanged() && !reads.moved(), tagReadsSince(views), tagReadStamps(views));
  } finally {
    reads.stop();
  }
}
