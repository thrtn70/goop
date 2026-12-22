import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { jobIdKey, useAppStore } from "@/store/appStore";
import type { Job, JobId } from "@/types";
import { sameFiles, type FileMatch } from "./fileIdentity";
import { WINDOWS_PATH } from "./pathNames";

/**
 * Audio files whose tags may still change on disk because a tag save for
 * them waits in the queue. Their editors stay closed until the save ends,
 * so an earlier draft can never replace what the save writes. A file listed
 * under another spelling stays closed too, until the backend says it is not
 * one of the queued files.
 */

/** Extensions the backend treats as audio (`MetadataDomain::detect`). */
const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  "mp3", "m4a", "m4b", "aac", "flac", "ogg", "oga", "opus", "wav",
  "aiff", "aif", "aifc", "wv", "ape", "mpc", "spx",
]);

/** The file name as Rust's `Path::file_name` finds it, or null when there is none. */
function fileName(path: string): string | null {
  const separators = WINDOWS_PATH.test(path) ? /[\\/]/ : /\//;
  // Rust skips empty and "." parts, so a trailing separator or "/." names the file before it.
  const parts = path.split(separators).filter((part) => part !== "" && part !== ".");
  const last = parts.at(-1);
  return last === undefined || last === ".." ? null : last;
}

/** Whether the backend reads `path` as audio, by the same file name and extension rules. */
export function isAudioPath(path: string): boolean {
  const name = fileName(path);
  const dot = name?.lastIndexOf(".") ?? -1;
  if (name === null || dot <= 0) return false;
  // The backend lowercases ASCII letters only.
  const extension = name.slice(dot + 1).replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return AUDIO_EXTENSIONS.has(extension);
}

export type QueueStatus = "loading" | "failed" | "ready";
export interface PendingTagWrites {
  /** Loading also while the backend has not said whether a listed file is a queued one. */
  readonly status: QueueStatus;
  /** Every given path while the queue is not known; otherwise the held ones. */
  readonly held: ReadonlySet<string>;
  /** This listing's own answers, which `watchTagHolds` reads. */
  readonly listing: number;
}

/** A save the backend accepted, kept until a list asked for after it decides. */
interface QueuedNote {
  readonly id: string;
  readonly paths: readonly string[];
  /** Lists asked for up to this generation may predate the job. */
  readonly generation: number;
}
interface PendingState {
  readonly notes: readonly QueuedNote[];
  /** Generation of the latest list request that failed through `checkQueue`. */
  readonly failedGeneration: number;
  readonly requiredGeneration: number;
}

const usePending = create<PendingState>(() => ({ notes: [], failedGeneration: 0, requiredGeneration: 0 }));
const UNFINISHED: ReadonlySet<string> = new Set(["queued", "running", "paused"]);
let firstCheck: Promise<void> | null = null;

/**
 * The backend's answers on whether listed files are the same files on disk as
 * the queued ones, for one set of unfinished tag saves. The epoch moves, and
 * the answers go, whenever a save starts, ends or is retried, so an answer
 * never outlives the saves it was given for, even when a later save writes
 * the same files. Each listing keeps its own answers, keyed by `spellingKey`:
 * a file removed from a listing loses its answer, and a listing opened again
 * asks again, since the file under that path may since have been replaced.
 */
interface SpellingAnswers {
  readonly epoch: number;
  readonly answers: ReadonlyMap<string, FileMatch>;
  /** Each question in flight, by the ask that sent it; only that ask's reply counts. */
  readonly asking: ReadonlyMap<string, number>;
}
const useSpellings = create<SpellingAnswers>(() => ({ epoch: 0, answers: new Map(), asking: new Map() }));
// Paths cannot hold NUL, so a listing and a path joined by one name one answer.
const spellingKey = (listing: number, path: string) => `${listing}\0${path}`;
// Listing 0 belongs to no hook; each hook takes the next number.
let lastListing = 0;
let lastAsk = 0;
// Listings whose hook is mounted; a listing gone after StrictMode's remount forgets its answers.
const liveListings = new Set<number>();

// Paths cannot hold NUL, so the joined sorted list is a content key for the set.
const contentKey = (paths: Iterable<string>) => [...paths].sort().join("\0");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A checked save, and an earlier version's save still in the queue.
const TAG_SAVE_KINDS: ReadonlySet<unknown> = new Set(["checked_write", "write"]);

/** The files a tag save writes, or null when its payload cannot be read. */
function writtenPaths(payload: unknown): readonly string[] | null {
  if (!isRecord(payload) || !TAG_SAVE_KINDS.has(payload.kind) || !Array.isArray(payload.items) || payload.items.length === 0) return null;
  const paths = payload.items.map((item: unknown) => (isRecord(item) && typeof item.path === "string" && item.path.length > 0 ? item.path : null));
  return paths.every((path): path is string => path !== null) ? paths : null;
}

function unfinishedTagSave(job: Job): boolean {
  return job.kind === "metadata" && typeof job.state === "string" && UNFINISHED.has(job.state);
}

/** Saves noted that no list asked for after them shows yet. */
function unlistedNotes(jobs: readonly Job[], notes: readonly QueuedNote[], snapshot: number): readonly QueuedNote[] {
  const listed = new Set(jobs.map((job) => jobIdKey(job.id)));
  return notes.filter((note) => snapshot <= note.generation && !listed.has(note.id));
}

function queueStatus(snapshot: number, { requiredGeneration, failedGeneration }: PendingState): QueueStatus {
  if (requiredGeneration > Math.max(snapshot, failedGeneration)) return "loading";
  if (failedGeneration > snapshot) return "failed";
  return snapshot === 0 ? "loading" : "ready";
}

/** The files unfinished tag saves may still write, or null when one of them can't be read. */
function queuedPaths(jobs: readonly Job[], notes: readonly QueuedNote[], snapshot: number): ReadonlySet<string> | null {
  const written = jobs.filter(unfinishedTagSave).map((job) => writtenPaths(job.payload));
  if (written.some((paths) => paths === null)) return null;
  const noted = unlistedNotes(jobs, notes, snapshot).map((note) => note.paths);
  return new Set([...written, ...noted].flatMap((paths) => paths ?? []));
}

const jobMark = (job: Job) => `${typeof job.state === "string" ? job.state : "error"}@${job.attempts}`;
type SeenSave = { readonly mark: string; readonly paths: readonly string[] | null };
const tagSaves = (jobs: readonly Job[]) =>
  new Map<string, SeenSave>(jobs.filter((job) => job.kind === "metadata").map((job) => [jobIdKey(job.id), { mark: jobMark(job), paths: writtenPaths(job.payload) }]));

/**
 * Every move of a tag save since load, counted: one listed for the first time
 * in any state, one whose state or attempts change, one that leaves the list,
 * and one just noted. A read or a check takes the count as a stamp and later
 * asks which files moved after it, so a save that started and ended between a
 * read and a click still counts.
 */
let moveCount = 0;
// The last move on each file, and the last move of a save that can't be read.
const lastMove = new Map<string, number>();
let lastUnreadableMove = 0;
let seenSaves = tagSaves(useAppStore.getState().jobs);
const seenNotes = new WeakSet<QueuedNote>(usePending.getState().notes);

function recordMove(paths: readonly string[] | null): void {
  moveCount += 1;
  if (paths === null) lastUnreadableMove = moveCount;
  else for (const path of paths) lastMove.set(path, moveCount);
}
// Kept from load on and subscribed first, so every listener after them sees the moves.
useAppStore.subscribe((next, previous) => {
  if (next.jobs === previous.jobs) return;
  const now = tagSaves(next.jobs);
  for (const [id, save] of now) if (seenSaves.get(id)?.mark !== save.mark) recordMove(save.paths);
  for (const [id, save] of seenSaves) if (!now.has(id)) recordMove(save.paths);
  seenSaves = now;
});
usePending.subscribe(({ notes }) => {
  for (const note of notes) {
    if (seenNotes.has(note)) continue;
    seenNotes.add(note);
    recordMove(note.paths);
  }
});

/** The move count now, a stamp for `watchTagJobs`. */
export function tagMoveStamp(): number {
  return moveCount;
}

/** Whether a save moved on exactly this path after `stamp`. */
export function tagMovedSince(path: string, stamp: number): boolean {
  return (lastMove.get(path) ?? 0) > stamp;
}

/** Files a save moved on after `stamp`. */
function movedSince(stamp: number): Set<string> {
  return new Set([...lastMove].filter(([, move]) => move > stamp).map(([path]) => path));
}

// The unfinished tag saves, each with its attempts, and the saves noted but not listed yet.
function savesKey(): string {
  const { jobs, queueSnapshotGeneration: snapshot } = useAppStore.getState();
  const unfinished = jobs.filter(unfinishedTagSave).map((job) => `job:${jobIdKey(job.id)}@${job.attempts}`);
  const noted = unlistedNotes(jobs, usePending.getState().notes, snapshot).map((note) => `note:${note.id}`);
  return JSON.stringify([...unfinished, ...noted].sort());
}
let savesNow = savesKey();
function followSaves(): void {
  const saves = savesKey();
  if (saves === savesNow) return;
  savesNow = saves;
  useSpellings.setState((state) => ({ epoch: state.epoch + 1, answers: new Map(), asking: new Map() }));
}
// Kept from load on, so answers go even while no editor is on screen.
useAppStore.subscribe((next, previous) => {
  if (next.jobs !== previous.jobs || next.queueSnapshotGeneration !== previous.queueSnapshotGeneration) followSaves();
});
usePending.subscribe(followSaves);

interface Holds {
  readonly held: readonly string[];
  /** Listed files the backend has not yet compared with the queued ones. */
  readonly unanswered: readonly string[];
}

/**
 * Every listed file while a queued save can't be read; otherwise each queued
 * file, and each other file until the backend calls it another file, or a path
 * with nothing at it, for this listing.
 */
function holdsFor(listing: number, paths: readonly string[], queued: ReadonlySet<string> | null, answers: ReadonlyMap<string, FileMatch>): Holds {
  if (queued === null) return { held: paths, unanswered: [] };
  if (queued.size === 0) return { held: [], unanswered: [] };
  const answer = (path: string) => answers.get(spellingKey(listing, path));
  const another = (path: string) => answer(path) === "none" || answer(path) === "missing";
  return {
    held: paths.filter((path) => queued.has(path) || !another(path)),
    unanswered: paths.filter((path) => !queued.has(path) && answer(path) === undefined),
  };
}

function queuedNow(): ReadonlySet<string> | null {
  const { jobs, queueSnapshotGeneration: snapshot } = useAppStore.getState();
  const pending = usePending.getState();
  return queueStatus(snapshot, pending) === "ready" ? queuedPaths(jobs, pending.notes, snapshot) : null;
}

function pendingNow(listing: number, paths: readonly string[]): readonly string[] {
  const queued = queuedNow();
  return queued === null ? paths : holdsFor(listing, paths, queued, useSpellings.getState().answers).held;
}

/** Asks the backend about files of a listing it has not compared with the current queue. */
function askSpellings(listing: number, paths: readonly string[]): void {
  const queued = queuedNow();
  if (queued === null || queued.size === 0) return;
  const { epoch, answers, asking } = useSpellings.getState();
  const ask = paths.filter((path) => {
    const key = spellingKey(listing, path);
    return !queued.has(path) && !answers.has(key) && !asking.has(key);
  });
  if (ask.length === 0) return;
  lastAsk += 1;
  const token = lastAsk;
  const keys = ask.map((path) => spellingKey(listing, path));
  useSpellings.setState({ asking: new Map([...asking, ...keys.map((key) => [key, token] as const)]) });
  void sameFiles([...queued], ask).then((found) => {
    useSpellings.setState((state) => {
      // A reply about saves that have since moved, or about a file since
      // removed from the listing, no longer counts.
      const current = state.epoch !== epoch ? [] : ask.filter((_path, index) => state.asking.get(keys[index]) === token);
      if (current.length === 0) return state;
      return {
        answers: new Map([...state.answers, ...current.map((path) => [spellingKey(listing, path), found.get(path) ?? "uncertain"] as const)]),
        asking: new Map([...state.asking].filter(([, asked]) => asked !== token)),
      };
    });
  });
}

/** Drops a listing's answers and questions for files it no longer lists. */
function forgetSpellings(listing: number, keep: ReadonlySet<string>): void {
  const prefix = spellingKey(listing, "");
  const gone = (key: string) => key.startsWith(prefix) && !keep.has(key.slice(prefix.length));
  useSpellings.setState((state) => {
    const answers = [...state.answers].filter(([key]) => !gone(key));
    const asking = [...state.asking].filter(([key]) => !gone(key));
    return answers.length === state.answers.size && asking.length === state.asking.size ? state : { answers: new Map(answers), asking: new Map(asking) };
  });
}

function pruneNotes(): void {
  const snapshot = useAppStore.getState().queueSnapshotGeneration;
  usePending.setState((state) => {
    const notes = state.notes.filter((note) => note.generation >= snapshot);
    return notes.length === state.notes.length ? {} : { notes };
  });
}

/** Record a tag save the backend just accepted, before any list shows it. */
export function noteQueuedTagWrite(id: JobId, paths: readonly string[]): void {
  const generation = useAppStore.getState().queueRequestGeneration;
  usePending.setState((state) => ({ notes: [...state.notes, { id: jobIdKey(id), paths: [...paths], generation }] }));
  pruneNotes();
}

/** Ask the backend for the queue. A failure keeps tag editing closed; it never throws. */
export async function checkQueue(requireFresh = false): Promise<void> {
  const app = useAppStore.getState();
  const generation = app.queueRequestGeneration + 1;
  if (requireFresh) usePending.setState({ requiredGeneration: generation });
  try {
    await app.refreshJobs();
  } catch {
    usePending.setState((state) => ({ failedGeneration: Math.max(state.failedGeneration, generation) }));
  }
  pruneNotes();
}

/**
 * The files unfinished tag saves in the queue may still write, right now: null
 * while the queue is not known or a save in it can't be read.
 */
export function queuedTagPathsNow(): ReadonlySet<string> | null {
  return queuedNow();
}

/** What tag saves did since a stamp, as `watchTagJobs` hands it out. */
export interface TagJobMoves {
  /** Files of saves that moved since the last take, or since the stamp on the first. */
  readonly fresh: ReadonlySet<string>;
  /** Files of every save that moved since the stamp. */
  readonly all: ReadonlySet<string>;
  /** A save that moved since the stamp can't be read, so it may have written any file. */
  readonly unreadable: boolean;
}
export interface TagJobWatch {
  take(): TagJobMoves;
}

/** Hands out the tag saves that moved after `since`, a `tagMoveStamp`. */
export function watchTagJobs(since: number): TagJobWatch {
  let taken = since;
  return {
    take: () => {
      const fresh = movedSince(taken);
      taken = moveCount;
      return { fresh, all: movedSince(since), unreadable: lastUnreadableMove > since };
    },
  };
}

const rereadListeners = new Set<(paths: readonly string[]) => void>();

/** Asks each listing that shows one of `paths` to read it again. */
export function requestTagReread(paths: readonly string[]): void {
  for (const listener of [...rereadListeners]) listener(paths);
}

/**
 * Calls `invalidate` with the listed files whose views no longer count: each
 * one held now, by `listing`'s answers, each one a save moved on since the
 * last call (every one when a save that moved can't be read), and each one a
 * reread was asked for. Returns the stop.
 */
export function watchTagHolds(paths: readonly string[], listing: number, invalidate: (held: readonly string[]) => void): () => void {
  let checked = moveCount;
  const check = () => {
    const touched = lastUnreadableMove > checked ? paths : paths.filter((path) => (lastMove.get(path) ?? 0) > checked);
    checked = moveCount;
    const held = [...new Set([...pendingNow(listing, paths), ...touched])];
    if (held.length) invalidate(held);
  };
  const reread = (asked: readonly string[]) => {
    const listed = paths.filter((path) => asked.includes(path));
    if (listed.length) invalidate(listed);
  };
  rereadListeners.add(reread);
  const unsubscribeQueue = useAppStore.subscribe((next, previous) => {
    if (next.jobs !== previous.jobs || next.queueSnapshotGeneration !== previous.queueSnapshotGeneration) check();
  });
  const unsubscribeNotes = usePending.subscribe(check);
  return () => {
    unsubscribeQueue();
    unsubscribeNotes();
    rereadListeners.delete(reread);
  };
}

function startFirstCheck(): void {
  firstCheck ??= checkQueue().finally(() => {
    firstCheck = null;
  });
}

export function usePendingTagWrites(paths: readonly string[]): PendingTagWrites {
  const [listing] = useState(() => {
    lastListing += 1;
    return lastListing;
  });
  const jobs = useAppStore((state) => state.jobs);
  const snapshot = useAppStore((state) => state.queueSnapshotGeneration);
  const pending = usePending();
  const spellings = useSpellings();
  const queueKnown = queueStatus(snapshot, pending);
  const wanted = paths.length > 0;

  useEffect(() => {
    if (wanted && queueKnown === "loading" && snapshot === 0 && !pending.requiredGeneration) startFirstCheck();
  }, [wanted, queueKnown, snapshot, pending.requiredGeneration]);

  useEffect(() => {
    liveListings.add(listing);
    return () => {
      liveListings.delete(listing);
      // StrictMode mounts again before this runs; a listing really gone forgets its answers.
      queueMicrotask(() => {
        if (!liveListings.has(listing)) forgetSpellings(listing, new Set());
      });
    };
  }, [listing]);

  // Paths cannot hold NUL, so a joined list is a content key for its paths.
  const listed = paths.join("\0");
  // Runs before the ask below, so a file removed and added back is asked about again.
  useEffect(() => {
    forgetSpellings(listing, new Set(listed === "" ? [] : listed.split("\0")));
  }, [listing, listed]);

  const queued = queueKnown === "ready" ? queuedPaths(jobs, pending.notes, snapshot) : null;
  const { held: heldList, unanswered } = queueKnown === "ready" ? holdsFor(listing, paths, queued, spellings.answers) : { held: paths, unanswered: [] };
  const queue = queued === null ? "" : contentKey(queued);
  const asked = unanswered.join("\0");
  const { epoch } = spellings;
  useEffect(() => {
    if (asked !== "") askSpellings(listing, asked.split("\0"));
  }, [listing, asked, queue, epoch]);

  const key = heldList.join("\0");
  const held = useMemo(() => new Set(key === "" ? [] : key.split("\0")), [key]);
  return { status: unanswered.length > 0 ? "loading" : queueKnown, held, listing };
}
