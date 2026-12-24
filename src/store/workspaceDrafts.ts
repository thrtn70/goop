import { cloneVideoOptions } from "@/features/convert/videoOptions";
import { cloneAudioOptions, type AudioConvertOptions } from "@/features/convert/audioOptions";
import type { TrackConvertOptions, TrackPresetPolicy, VideoConvertOptions } from "@/types";
import { cloneImageAlphaPolicy } from "@/features/convert/imageAlphaPolicy";
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, type ComponentType, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  admitDraftEntries,
  classifySavedDrafts,
  cloneTrackOptions,
  combinedLimit,
  decodeDraftEntries,
  DRAFT_BACKUP_KEY,
  loadDraftEntriesOutcome,
  mergeRestoredDrafts,
  readDraftEntriesOutcome,
  readSavedDrafts,
  readSavedDraftsRaw,
  saveDraftEntriesOutcome,
  type DraftKeyClass,
  type DraftLoadOutcome,
  type DraftProtectionReason,
  type DraftSaveOutcome,
} from "./workspacePersistence";
import { staleTagDraftPaths } from "./staleTagDrafts";
import { staleReach } from "./staleTagReach";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "./draftStorageKeys";
import type { FileMatch } from "@/features/metadata/fileIdentity";
import { cloneVideoTrackPolicyDraft, type VideoTrackPolicyDraft } from "@/features/convert/videoTrackOptions";

export type WorkspaceTool = "extract" | "convert" | "compress" | "image" | "metadata" | "recognize";
// legacyPath: where an earlier Goop saved this scope's values. It is only read.
type DraftScope = { tool: WorkspaceTool; path: readonly string[]; sources: readonly string[]; legacyPath?: readonly string[] };
type DraftEntry = { value: unknown };
// replacement: Forget backed up savedRaw and kept only this session's entries,
// but saving them failed. Until they are saved they replace savedRaw; the saved
// copy never comes back over them.
type DraftProtection =
  | { kind: "load"; reason: DraftProtectionReason; hydrated?: boolean }
  | { kind: "migration"; legacyRaw: string }
  | { kind: "replacement"; savedRaw: string }
  // Recovery merged saved and live entries: memory is the authority until
  // both saves hold it, and storage is never read back over it.
  | { kind: "recovered" }
  | null;
export type DraftForgetFailure = "no_backup_room" | "failed";
// session: keys this launch seeded or wrote; every field on screen is one of them.
type DraftState = { entries: Record<string, DraftEntry>; epochs: Record<string, number>; scopeEpochs: Record<string, number>; completionEpochs: Record<string, number>; resetEpoch: number; revisions: Record<string, number>; persistence: DraftSaveOutcome; session: ReadonlySet<string>; recoveryFailed: boolean; forgetFailure: DraftForgetFailure | null; protection: DraftProtection; staleTags: boolean };
const SAVED: DraftSaveOutcome = { kind: "ok" };
const WRITE_FAILED: DraftSaveOutcome = { kind: "write_failed" };
const DRAFT_TEXT_KEYS: readonly string[] = [DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY];
const isDraftText = (key: string) => DRAFT_TEXT_KEYS.includes(key);
// The stored shared drafts and tag save as this window last wrote them, or read
// them at launch or in Try again. Only a write that returned or a read that
// returned sets one; a missing key is unknown. Nothing is read back after a
// write, so a read that fails then can't pass for another window's change.
const expected = new Map<string, string | null>();
// Which reads `recording` takes as the stored text: none, every one (the
// launch load), or only one of a key whose text is unknown (Try again).
type ReadsKept = "none" | "all" | "unknown";
// Storage that records the draft texts this window wrote, and the ones it read as `reads` says.
function recording(storage: Storage, reads: ReadsKept = "none"): Storage {
  return {
    get length() { return storage.length; },
    key: index => storage.key(index),
    getItem: key => {
      const kept = isDraftText(key) && (reads === "all" || (reads === "unknown" && !expected.has(key)));
      // A read that throws leaves what an earlier read recorded: one Goop
      // writes these texts, so the text read before is still the stored one.
      const value = storage.getItem(key);
      if (kept) expected.set(key, value);
      return value;
    },
    setItem: (key, value) => {
      storage.setItem(key, value);
      if (isDraftText(key)) expected.set(key, value);
    },
    removeItem: key => {
      storage.removeItem(key);
      if (isDraftText(key)) expected.set(key, null);
    },
    clear: () => {
      storage.clear();
      for (const key of DRAFT_TEXT_KEYS) expected.set(key, null);
    },
  };
}
/** Whether this window has read or written both stored draft texts, so a Save can check them. */
export function draftTextsKnown(): boolean {
  return DRAFT_TEXT_KEYS.every(key => expected.has(key));
}
/**
 * Whether the stored drafts still hold the texts this window expects: "unknown"
 * while either text was never read or written here. Throws when storage can't
 * be read now.
 */
function compareStored(): "same" | "changed" | "unknown" {
  if (!draftTextsKnown()) return "unknown";
  const storage = window.localStorage;
  return DRAFT_TEXT_KEYS.every(key => storage.getItem(key) === expected.get(key)) ? "same" : "changed";
}
function loadAtLaunch(): DraftLoadOutcome {
  if (typeof window === "undefined") return { kind: "ready", entries: {} };
  try { return loadDraftEntriesOutcome(recording(window.localStorage, "all")); }
  catch { return { kind: "protected", reason: "read_error" }; }
}
const initialDraftLoad = loadAtLaunch();
// A load whose own save failed (migration_pending, save_pending) shows as a
// failed save: memory holds what storage lacks until Try again or the next save.
const initialPersistence = (): DraftSaveOutcome => {
  if (initialDraftLoad.kind === "ready") return SAVED;
  return initialDraftLoad.kind === "full" ? { kind: "full", ...initialDraftLoad.limit } : WRITE_FAILED;
};
const useDraftStore = create<DraftState>(() => ({
  entries: initialDraftLoad.kind === "protected" ? {} : initialDraftLoad.entries,
  epochs: {}, scopeEpochs: {}, completionEpochs: {}, resetEpoch: 0, revisions: {},
  persistence: initialPersistence(),
  session: new Set(),
  recoveryFailed: false,
  forgetFailure: null,
  staleTags: false,
  protection: initialDraftLoad.kind === "protected"
    ? { kind: "load", reason: initialDraftLoad.reason }
    : initialDraftLoad.kind === "migration_pending"
      ? { kind: "migration", legacyRaw: initialDraftLoad.legacy_raw }
      : null,
}));
// Entries this launch created from a form's default. An edit or a saved copy
// always replaces the entry object, so membership means nobody chose the value.
const untouchedSeeds = new WeakSet<DraftEntry>();
/** Whether a form only showed this default, so it replaces no older setting. */
export const isUntouchedDraft = (entry: DraftEntry) => untouchedSeeds.has(entry);
// The old key each untouched default was looked up in. Recover drops these
// defaults: they were made before the old drafts could be read, and keeping one
// would hide the old draft of this file or of the next one opened.
const seedLegacyKeys = new WeakMap<DraftEntry, string>();
const withoutHidingSeeds = (entries: Record<string, DraftEntry>) =>
  Object.fromEntries(Object.entries(entries).filter(([, entry]) => !seedLegacyKeys.has(entry)));
// Image, metadata and PDF forms re-create untouched defaults from the file on the
// next launch. Saving them would keep a finished file's forms after a restart,
// use draft room, and could restore a default the file has since overtaken.
// Page-level slots such as the file list sit directly under the tool and stay.
const sourceFormKey = (key: string) => {
  const parts = JSON.parse(key) as string[];
  if (parts[1] === "pdf-source" || parts[1] === "pdf-images") return true;
  return (parts[0] === "image" || parts[0] === "metadata") && parts.length > 2;
};
const persistable = (entries: Record<string, DraftEntry>) =>
  Object.fromEntries(Object.entries(entries).filter(([key, entry]) => !(untouchedSeeds.has(entry) && sourceFormKey(key))));
function saveDrafts(entries: Record<string, DraftEntry>): DraftSaveOutcome {
  return saveDraftEntriesOutcome(recording(window.localStorage), persistable(entries));
}
const sameOutcome = (a: DraftSaveOutcome, b: DraftSaveOutcome) =>
  a.kind === b.kind && (a.kind !== "full" || (b.kind === "full" && a.entries === b.entries && a.bytes === b.bytes));
// Set while Forget replaces memory, so only its own explicit save writes.
let replacingMemory = false;
// Set by the cleanup after a tag save: until the next edit, the ordinary
// autosave writes only over the texts this window expects. Drafts another
// window stored meanwhile stay, and no alert shows.
let afterSave = false;
let cleaningUp = 0;
/** Runs the cleanup after a tag save, which must not write over drafts another window stored. */
export function runSaveCleanup(cleanup: () => void) {
  afterSave = true;
  cleaningUp += 1;
  try { cleanup(); } finally { cleaningUp -= 1; }
}
function storedAsExpected(): boolean {
  try { return compareStored() === "same"; } catch { return false; }
}
/** The save the store makes on its own after an edit, in its current state. */
function autosave(state: DraftState) {
  if (state.protection?.kind === "replacement") {
    try { finishReplacement(state.protection.savedRaw); } catch { useDraftStore.setState({ persistence: WRITE_FAILED }); }
    return;
  }
  if (state.protection?.kind === "recovered") {
    saveRecovered();
    return;
  }
  if (state.protection !== null) return;
  if (afterSave && !storedAsExpected()) return;
  let persistence: DraftSaveOutcome = WRITE_FAILED;
  try { persistence = saveDrafts(state.entries); } catch { /* Storage may be disabled. */ }
  if (!sameOutcome(state.persistence, persistence)) useDraftStore.setState({ persistence });
}
useDraftStore.subscribe((state, previous) => {
  if (state.entries === previous.entries || typeof window === "undefined" || replacingMemory) return;
  autosave(state);
});
// Files whose tags an older Goop could still set from the shared save: values
// it holds that the drafts a save would write now no longer do.
const staleFiles = (entries: Record<string, DraftEntry>) =>
  staleTagDraftPaths(window.localStorage, admitDraftEntries(persistable(entries)).admitted);
// After a successful save the shared save holds memory, so only a failed one is read.
function staleTagsNow(state: DraftState): boolean {
  if (state.persistence.kind === "ok" || typeof window === "undefined") return false;
  try {
    const stale = staleFiles(state.entries);
    return stale === "unreadable" || stale.size > 0;
  } catch { return true; }
}
// Runs after autosave, whose own update notifies first, so it reads the latest state.
useDraftStore.subscribe((state, previous) => {
  if (state.entries === previous.entries && state.persistence === previous.persistence && state.protection === previous.protection) return;
  const current = useDraftStore.getState();
  const staleTags = staleTagsNow(current);
  if (staleTags !== current.staleTags) useDraftStore.setState({ staleTags });
});
if (staleTagsNow(useDraftStore.getState())) useDraftStore.setState({ staleTags: true });
/** The shared save still holds tag values an older Goop could show or send, which no save here has replaced yet. */
export function useDraftStaleTags() { return useDraftStore(state => state.staleTags); }

/** The files an older Goop could still set from the shared save, as a tag save would check them now. */
export function staleTagFilesNow(): ReadonlySet<string> | "unreadable" {
  try { return staleFiles(useDraftStore.getState().entries); } catch { return "unreadable"; }
}

/**
 * Why a tag save must wait: an older Goop could still put a stored value back
 * over one of its files ("stale"), the drafts are too large to save ("full"),
 * the shared save can't be read ("unreadable"), Goop couldn't tell whether a
 * file with such a value is one of the files ("unchecked"), clearing the
 * value would write over drafts another window stored ("elsewhere"), or this
 * window never read the stored drafts, so it can't tell ("unverified").
 */
export type TagWriteHold = "stale" | "full" | "unreadable" | "unchecked" | "elsewhere" | "unverified";

/**
 * Call right before sending a tag save for these files, with the backend's
 * answers for every other file the shared save holds a value for, and for each
 * such file's name in the saved files' folders. Null when no
 * stored value an older Goop could replay reaches them, after one more autosave
 * if one did and the stored drafts still hold the texts this window wrote or
 * read; otherwise the hold. Nothing may be sent while one stands.
 */
export function prepareTagWrite(paths: readonly string[], answers?: ReadonlyMap<string, FileMatch>): TagWriteHold | null {
  try {
    if (staleReach(staleFiles(useDraftStore.getState().entries), paths, answers) === "clear") return null;
    const stored = replacingMemory ? "same" : compareStored();
    if (stored === "same" && !replacingMemory) autosave(useDraftStore.getState());
    const state = useDraftStore.getState();
    const stale = staleFiles(state.entries);
    const found = staleReach(stale, paths, answers);
    if (found === "clear") return null;
    if (stale === "unreadable") return "unreadable";
    if (found === "uncertain") return "unchecked";
    if (stored === "changed") return "elsewhere";
    if (stored === "unknown") return "unverified";
    return state.persistence.kind === "full" ? "full" : "stale";
  } catch { return "unreadable"; }
}
// D-58: a newer Goop's save, or one that cannot be read, is never written over.
const refusedKey = (kind: DraftKeyClass) => kind === "future" || kind === "read_error";
/**
 * Saves memory after a recovery. Both keys are classified again right before
 * the write, and the write is refused while either is a newer Goop's or cannot
 * be read. Protection clears only once both writes succeed.
 */
function saveRecovered(): boolean {
  let persistence: DraftSaveOutcome = WRITE_FAILED;
  try {
    const { shared, tag } = classifySavedDrafts(window.localStorage);
    if (!refusedKey(shared) && !refusedKey(tag)) persistence = saveDrafts(useDraftStore.getState().entries);
  } catch { /* Storage may be disabled. */ }
  const state = useDraftStore.getState();
  if (persistence.kind === "ok") useDraftStore.setState({ persistence, protection: null, recoveryFailed: false });
  else if (!sameOutcome(state.persistence, persistence)) useDraftStore.setState({ persistence });
  return persistence.kind === "ok";
}
export function useDraftPersistenceFailed() { return useDraftStore(state => state.persistence.kind !== "ok"); }
export function useDraftPersistence() { return useDraftStore(state => state.persistence); }
// A pending operation never submitted saved values, so hydrating them retires
// cleanup in every tool they belong to, as a new operation choice does: its
// parent callback may remove any source of that tool, not just its own scope.
function hydrateSavedEntries(state: DraftState, saved: Record<string, DraftEntry>, entries = saved): Pick<DraftState, "entries" | "completionEpochs"> {
  const completionEpochs = { ...state.completionEpochs };
  for (const tool of new Set(Object.keys(saved).map(key => (JSON.parse(key) as string[])[0]))) {
    const toolKey = JSON.stringify([tool]);
    completionEpochs[toolKey] = (completionEpochs[toolKey] ?? 0) + 1;
  }
  return { entries, completionEpochs };
}
export function retryDraftPersistence() {
  try {
    const state = useDraftStore.getState();
    if (state.protection?.kind === "replacement") {
      finishReplacement(state.protection.savedRaw);
      return;
    }
    if (state.protection?.kind === "recovered") {
      saveRecovered();
      return;
    }
    const { read, limit, owed } = readSavedDrafts(recording(window.localStorage, "unknown"));
    if (read.kind === "protected") {
      useDraftStore.setState({ persistence: WRITE_FAILED, protection: { kind: "load", reason: read.reason, hydrated: state.protection?.kind !== "load" || state.protection.hydrated } });
      return;
    }
    const restoring = (state.protection?.kind === "load" && !state.protection.hydrated)
      || (state.protection?.kind === "migration" && read.kind === "v2");
    if (restoring && read.kind !== "empty") {
      const saved = read.entries;
      const live = Object.fromEntries(Object.entries(state.entries).filter(([, entry]) => !untouchedSeeds.has(entry)));
      const entries = mergeRestoredDrafts(saved, live);
      useDraftStore.setState(current => hydrateSavedEntries(current, saved, entries));
      if (limit) {
        const counts = entries === saved ? limit : combinedLimit(entries) ?? limit;
        useDraftStore.setState({ persistence: { kind: "full", ...counts }, protection: null });
      } else if (entries !== saved) {
        useDraftStore.setState({ protection: { kind: "recovered" } });
        saveRecovered();
      } else if (read.kind === "legacy") {
        const persistence = saveDrafts(entries);
        useDraftStore.setState(persistence.kind === "ok"
          ? { persistence, protection: null }
          : { persistence, protection: { kind: "migration", legacyRaw: read.legacy_raw } });
      } else {
        // Older tag values taken in or set aside here have no other copy until saved.
        useDraftStore.setState({ persistence: owed ? saveDrafts(entries) : SAVED, protection: null });
      }
      return;
    }
    if (state.protection?.kind === "load") {
      const persistence = saveDrafts(state.entries);
      useDraftStore.setState(persistence.kind === "ok"
        ? { persistence, protection: null }
        : { persistence, protection: { kind: "recovered" } });
      return;
    }
    if (state.protection?.kind === "migration") {
      if (read.kind !== "legacy") {
        useDraftStore.setState({ persistence: WRITE_FAILED });
        return;
      }
      const legacyChanged = read.legacy_raw !== state.protection.legacyRaw;
      const entries = legacyChanged ? read.entries : state.entries;
      if (legacyChanged) useDraftStore.setState(current => hydrateSavedEntries(current, entries));
      const persistence = saveDrafts(entries);
      useDraftStore.setState(persistence.kind === "ok"
        ? { persistence, protection: null }
        : { persistence, protection: { kind: "migration", legacyRaw: read.legacy_raw } });
      return;
    }
    if (read.kind === "legacy") {
      useDraftStore.setState(current => ({ ...hydrateSavedEntries(current, read.entries), persistence: WRITE_FAILED, protection: { kind: "migration", legacyRaw: read.legacy_raw } }));
      return;
    }
    useDraftStore.setState({ persistence: saveDrafts(state.entries) });
  } catch { useDraftStore.setState({ persistence: WRITE_FAILED }); }
}
/**
 * Saved drafts a strict read refused as malformed, or recovered drafts not
 * saved yet. A newer Goop that changed the format version is never offered;
 * one that only added drafts is, and its entries survive in the backup. An
 * oversized save is never offered either: recovery could read none of it.
 */
const recoveryAvailable = (state: DraftState) =>
  (state.protection?.kind === "load" && state.protection.reason === "malformed") || state.protection?.kind === "recovered";
export function useDraftRecoveryAvailable() { return useDraftStore(recoveryAvailable); }
export function useDraftRecoveryFailed() { return useDraftStore(state => state.recoveryFailed); }
/** Whether recovery is still offered right now, outside React. */
export function draftRecoveryAvailable() { return recoveryAvailable(useDraftStore.getState()); }

// One copy per distinct save: a later recovery or forget never replaces an
// earlier backup. Few slots, since each can hold a full save in shared storage.
// Returns false, writing nothing, when every slot holds another save.
const MAX_DRAFT_BACKUPS = 5;
function backUpSavedDrafts(storage: Pick<Storage, "getItem" | "setItem">, raw: string): boolean {
  const keys = Array.from({ length: MAX_DRAFT_BACKUPS }, (_, index) => `${DRAFT_BACKUP_KEY}.${index}`);
  const existing = keys.map(key => storage.getItem(key));
  if (existing.includes(raw)) return true;
  const free = existing.indexOf(null);
  if (free < 0) return false;
  storage.setItem(keys[free], raw);
  return true;
}

/**
 * Backs up the saved drafts a strict read refused, then keeps every entry that
 * can still be read. Saved values win where both exist, as a retry would;
 * entries only this session has are kept. Nothing changes if the backup cannot
 * be written. From then on memory is the authority: a failed save leaves the
 * recovered state, and recovering again saves memory without reading storage.
 * Returns whether the recovered drafts were saved.
 */
export function recoverSavedDrafts(): boolean {
  const protection = useDraftStore.getState().protection;
  if (protection?.kind === "recovered") return saveRecovered();
  if (protection?.kind !== "load") return false;
  let raw: string;
  try {
    const storage = window.localStorage;
    const read = readDraftEntriesOutcome(storage);
    // The saved drafts may have changed since launch; recover only refused ones.
    if (read.kind !== "protected" || read.reason !== "malformed") {
      retryDraftPersistence();
      return useDraftStore.getState().persistence.kind === "ok";
    }
    const saved = readSavedDraftsRaw(storage);
    if (saved === null) throw new Error("No saved drafts to recover");
    if (!backUpSavedDrafts(storage, saved)) throw new Error("No room for another draft backup");
    raw = saved;
  } catch {
    useDraftStore.setState({ recoveryFailed: true });
    return false;
  }
  try {
    const saved = decodeDraftEntries(raw);
    // Hydrate while protection is still active, so only the save below writes.
    useDraftStore.setState(current => ({ ...hydrateSavedEntries(current, saved, mergeRestoredDrafts(saved, withoutHidingSeeds(current.entries))), recoveryFailed: false }));
    // Entries are unchanged here, so autosave stays quiet until the save below.
    useDraftStore.setState({ protection: { kind: "recovered" } });
    return saveRecovered();
  } catch {
    useDraftStore.setState({ persistence: WRITE_FAILED });
    return false;
  }
}

const hasEarlierEntries = (state: DraftState) => Object.keys(state.entries).some(key => !state.session.has(key));
const savedEditsTooLarge = (state: DraftState) => state.protection?.kind === "load" && state.protection.reason === "oversized";
const canForgetEarlierDrafts = (state: DraftState) =>
  savedEditsTooLarge(state) || (state.persistence.kind === "full" && hasEarlierEntries(state));
/** A save over the limit at launch, which no reader here can restore. */
export function useDraftSavedEditsTooLarge() { return useDraftStore(savedEditsTooLarge); }
/** A save too large at launch, or a save over the limit holding entries from earlier sessions that Forget would drop. */
export function useDraftForgetAvailable() { return useDraftStore(canForgetEarlierDrafts); }
export function useDraftForgetFailure() { return useDraftStore(state => state.forgetFailure); }
/** Whether Forget is still offered right now, outside React. */
export function draftForgetAvailable() { return canForgetEarlierDrafts(useDraftStore.getState()); }
/** Forget kept this session's edits, but they have not replaced the saved copy yet. */
export function useDraftReplacementPending() { return useDraftStore(state => state.protection?.kind === "replacement"); }
/**
 * Autosave is off, so only Try again, recovery or Forget can save; or recovered
 * edits are not saved yet, and every edit tries again. A pending Forget
 * replacement still autosaves.
 */
export function useDraftProtected() { return useDraftStore(autosaveOff); }
function autosaveOff(state: DraftState) { return state.protection !== null && state.protection.kind !== "replacement"; }

/**
 * Whether the notice about unfinished edits shows Try again: always when they
 * could not be saved, and for a save over the limit or too large to restore
 * only while autosave is off and the edits are over the limit.
 */
export function draftRetryShown(persistence: DraftSaveOutcome, savedEditsTooLarge: boolean, autosaveIsOff: boolean): boolean {
  if (persistence.kind === "ok") return false;
  if (persistence.kind === "full" || savedEditsTooLarge) return autosaveIsOff && persistence.kind === "full";
  return true;
}
/** Whether the notice about unfinished edits shows Try again right now. */
export function useDraftRetryAvailable() { return useDraftStore(state => draftRetryShown(state.persistence, savedEditsTooLarge(state), autosaveOff(state))); }

// Saves Forget may back up and replace. A newer Goop's save, or one that
// cannot be read at all, is left alone and the action refuses.
const FORGETTABLE_PROTECTION = new Set<DraftProtectionReason>(["oversized", "malformed"]);

// Saves the kept entries over savedRaw. Protection stays on until that save
// succeeds, so neither autosave nor Try again can restore the saved copy.
function saveReplacement(savedRaw: string) {
  let persistence: DraftSaveOutcome = WRITE_FAILED;
  try { persistence = saveDrafts(useDraftStore.getState().entries); } catch { /* Storage may be disabled. */ }
  useDraftStore.setState(persistence.kind === "ok"
    ? { persistence, protection: null, forgetFailure: null }
    : { persistence, protection: { kind: "replacement", savedRaw } });
}

/**
 * Try again after Forget's save failed. A newer Goop's save or unreadable
 * storage is still refused. A save that changed meanwhile is backed up like
 * the one Forget replaced; then the kept entries are saved without reading it.
 */
function finishReplacement(savedRaw: string) {
  const storage = window.localStorage;
  const read = readDraftEntriesOutcome(storage);
  if (read.kind === "protected" && !FORGETTABLE_PROTECTION.has(read.reason)) {
    useDraftStore.setState({ persistence: WRITE_FAILED });
    return;
  }
  const current = readSavedDraftsRaw(storage);
  if (current !== null && current !== savedRaw && !backUpSavedDrafts(storage, current)) {
    useDraftStore.setState({ persistence: WRITE_FAILED, forgetFailure: "no_backup_room" });
    return;
  }
  // Every copy that needs one is backed up now, so an earlier capacity refusal
  // no longer explains anything.
  if (useDraftStore.getState().forgetFailure !== null) useDraftStore.setState({ forgetFailure: null });
  saveReplacement(current ?? savedRaw);
}

function keepSessionEntries(savedRaw: string) {
  replacingMemory = true;
  try {
    useDraftStore.setState(state => ({
      entries: Object.fromEntries(Object.entries(state.entries).filter(([key]) => state.session.has(key))),
      protection: { kind: "replacement", savedRaw },
      forgetFailure: null,
    }));
  } finally { replacingMemory = false; }
  saveReplacement(savedRaw);
}

/**
 * Backs up the saved drafts, then keeps only the entries this session seeded
 * or wrote and saves those. The saved copy never replaces memory. Nothing
 * changes if the backup cannot be written, or if the save is a newer Goop's or
 * cannot be read. Returns whether earlier entries were dropped, whether or not
 * the kept ones then fit.
 */
export function forgetEarlierDrafts(): boolean {
  const state = useDraftStore.getState();
  if (!canForgetEarlierDrafts(state)) return false;
  let savedRaw: string;
  try {
    const storage = window.localStorage;
    const read = readDraftEntriesOutcome(storage);
    if (read.kind === "protected" && !FORGETTABLE_PROTECTION.has(read.reason)) {
      // Recovered edits stay in charge; otherwise storage is refused as at launch.
      const protection = state.protection?.kind === "recovered" ? state.protection : { kind: "load" as const, reason: read.reason, hydrated: state.protection?.kind !== "load" || state.protection.hydrated };
      useDraftStore.setState({ persistence: WRITE_FAILED, protection, forgetFailure: "failed" });
      return false;
    }
    const saved = readSavedDraftsRaw(storage);
    if (saved === null) throw new Error("No saved drafts to back up");
    if (!backUpSavedDrafts(storage, saved)) {
      useDraftStore.setState({ forgetFailure: "no_backup_room" });
      return false;
    }
    savedRaw = saved;
  } catch {
    useDraftStore.setState({ forgetFailure: "failed" });
    return false;
  }
  keepSessionEntries(savedRaw);
  return true;
}
const ScopeContext = createContext<DraftScope>({ tool: "convert", path: [], sources: [] });
const matches = (key: string, prefix: readonly string[]) => {
  const parts = JSON.parse(key) as string[];
  return prefix.every((part, i) => parts[i] === part);
};

function scopeLifetime(state: DraftState, path: readonly string[], includeCompletion = true) {
  let epoch = 0;
  for (let length = 1; length <= path.length; length++) {
    const key = JSON.stringify(path.slice(0, length));
    epoch += state.scopeEpochs[key] ?? 0;
    if (includeCompletion) epoch += state.completionEpochs[key] ?? 0;
  }
  return `${state.resetEpoch}:${epoch}`;
}

/** Editable intent only: source bytes, probes, previews and platform handles never belong here. */
export function WorkspaceDraftProvider({ tool, scope = [], sourcePaths = [], legacyScope, children }: { tool?: WorkspaceTool; scope?: readonly string[]; sourcePaths?: readonly string[]; legacyScope?: readonly string[]; children?: ReactNode }) {
  const parent = useContext(ScopeContext);
  const selectedTool = tool ?? parent.tool;
  const serialized = JSON.stringify(tool ? scope : [...parent.path, ...scope]);
  const serializedSources = JSON.stringify([...new Set([...(tool ? [] : parent.sources), ...sourcePaths])]);
  const serializedLegacy = JSON.stringify(legacyScope ?? (!tool && parent.legacyPath ? [...parent.legacyPath, ...scope] : null));
  const value = useMemo<DraftScope>(() => ({
    tool: selectedTool,
    path: JSON.parse(serialized) as string[],
    sources: JSON.parse(serializedSources) as string[],
    legacyPath: (JSON.parse(serializedLegacy) as string[] | null) ?? undefined,
  }), [selectedTool, serialized, serializedSources, serializedLegacy]);
  return createElement(ScopeContext.Provider, { value }, children);
}

/**
 * Wrap only the active component, adding data scope without another DOM node.
 * `slots` names the slot prefixes a component owns in a scope it shares with
 * other operations; finishing then clears only those.
 */
export function withWorkspaceDrafts<P extends object>(Component: ComponentType<P>, tool?: WorkspaceTool, source?: (props: P) => readonly string[], slots?: readonly string[]) {
  return function WorkspaceScoped(props: P) {
    const parent = useContext(ScopeContext);
    const path = source?.(props) ?? [];
    const namespace = tool ?? parent.tool;
    // Source callbacks return [scopeLabel, ...sourcePaths], not arbitrary nested labels.
    const sourcePaths = source ? path.slice(1) : [];
    const sources = [...new Set([...(tool ? [] : parent.sources), ...sourcePaths])];
    const fullPath = tool ? path : [...parent.path, ...path];
    const lifetimePath = [namespace, ...fullPath];
    const lifetime = useDraftStore(state => scopeLifetime(state, lifetimePath));
    const revisionKey = JSON.stringify(lifetimePath);
    const revision = useDraftStore(state => state.revisions[revisionKey] ?? 0);
    const sourceRevision = (state: DraftState) => JSON.stringify(sources.map(path => [
      state.scopeEpochs[JSON.stringify(["source", namespace, path])] ?? 0,
      state.revisions[JSON.stringify(["source-edit", namespace, path])] ?? 0,
    ]));
    const submittedSources = useDraftStore(sourceRevision);
    const onDone = "onDone" in props && typeof props.onDone === "function" ? props.onDone as () => void : null;
    const scopedProps = onDone ? { ...props, onDone: () => {
      // Removal/reset retires both cleanup and the parent callback, which may
      // itself remove sources. A route remount alone preserves this authority.
      const current = useDraftStore.getState();
      if (scopeLifetime(current, lifetimePath) !== lifetime || (current.revisions[revisionKey] ?? 0) !== revision || sourceRevision(current) !== submittedSources) return;
      clearWorkspaceDrafts(namespace, fullPath, slots);
      onDone();
    } } : props;
    return createElement(WorkspaceDraftProvider, { tool, scope: path, sourcePaths }, createElement(Component, scopedProps));
  };
}

/** Each editable video boundary owns its nested rate settings. */
function ownMediaDraft<T>(slot: string, value: T): T {
  if (slot === "AudioOptionsPanel.savedCustom") return cloneAudioOptions(value as AudioConvertOptions | null) as T;
  if (slot === "VideoOptionsPanel.savedCustom" || slot === "VideoOptionsPanel.savedSoftware") return cloneVideoOptions(value as VideoConvertOptions | null) as T;
  if (slot === "ConvertPage.files" && Array.isArray(value)) {
    return value.map(file => ({...file,
      ...(file.audioOptions === undefined ? {} : {audioOptions:cloneAudioOptions(file.audioOptions)}),
      ...(file.videoOptions === undefined ? {} : {videoOptions:cloneVideoOptions(file.videoOptions)}),
      ...(file.trackOptions === undefined ? {} : {trackOptions:cloneTrackOptions(file.trackOptions as TrackConvertOptions | null)}),
      ...(file.pendingTrackPolicy === undefined ? {} : {pendingTrackPolicy:file.pendingTrackPolicy ? structuredClone(file.pendingTrackPolicy as TrackPresetPolicy) : null}),
      ...(file.videoTrackPolicyDraft === undefined ? {} : {videoTrackPolicyDraft:cloneVideoTrackPolicyDraft(file.videoTrackPolicyDraft as VideoTrackPolicyDraft | null)}),
      ...(file.imageAlphaPolicy === undefined ? {} : {imageAlphaPolicy:cloneImageAlphaPolicy(file.imageAlphaPolicy)}),
    })) as T;
  }
  return value;
}

// Copied only when a key is new, so a keystroke in a known field costs nothing here.
const withSessionKey = (session: ReadonlySet<string>, key: string): ReadonlySet<string> =>
  session.has(key) ? session : new Set([...session, key]);

// An untouched default gives way to a value saved by an earlier Goop, which can
// arrive after the form opened (Try again, Recover). Once looked up in one old
// place, only that place may replace it.
const chosenEntry = (entry: DraftEntry | undefined, legacy: DraftEntry | undefined, legacyKey: string | null) =>
  entry && legacy && untouchedSeeds.has(entry) && (seedLegacyKeys.get(entry) ?? legacyKey) === legacyKey ? undefined : entry;

/**
 * `seedScope` is where an earlier Goop kept this value. It fills the slot once;
 * a later change of that scope never replaces the value in use.
 */
export function useWorkspaceDraftState<T>(slot: string, initial: T | (() => T), seedScope?: readonly string[]): [T, Dispatch<SetStateAction<T>>] {
  const { tool, path, sources, legacyPath } = useContext(ScopeContext);
  const key = JSON.stringify([tool, ...path, slot]);
  const olderPath = seedScope ?? legacyPath;
  const legacyKey = olderPath ? JSON.stringify([tool, ...olderPath, slot]) : null;
  const epochKey = key;
  const epoch = useDraftStore(s => s.epochs[epochKey] ?? 0);
  const legacy = useDraftStore(s => legacyKey === null ? undefined : s.entries[legacyKey]);
  const entry = useDraftStore(s => chosenEntry(s.entries[key], legacy, legacyKey));
  // A source change establishes new initial values; ordinary prop changes do
  // not overwrite an unfinished edit (same semantics as useState's initializer).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const seed = useMemo(() => ownMediaDraft(slot, legacy ? legacy.value as T : typeof initial === "function" ? (initial as () => T)() : initial), [key, epoch, legacy]);
  useEffect(() => {
    useDraftStore.setState(s => {
      const session = withSessionKey(s.session, key);
      if (chosenEntry(s.entries[key], legacy, legacyKey)) return session === s.session ? s : { session };
      const seeded: DraftEntry = { value: seed };
      if (!legacy) untouchedSeeds.add(seeded);
      if (!legacy && legacyKey !== null) seedLegacyKeys.set(seeded, legacyKey);
      return { entries: { ...s.entries, [key]: seeded }, session };
    });
  }, [key, legacy, legacyKey, seed]);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    useDraftStore.setState(s => {
      if ((s.epochs[epochKey] ?? 0) !== epoch) return s;
      const saved = chosenEntry(s.entries[key], legacy, legacyKey);
      const current = saved ? saved.value as T : seed;
      const nextValue = typeof next === "function" ? (next as (value: T) => T)(current) : next;
      const value = Object.is(current, nextValue) ? current : ownMediaDraft(slot, nextValue);
      if (Object.is(current, value) && saved) return s;
      const revisions = { ...s.revisions };
      const parts = JSON.parse(key) as string[];
      // A successful old callback may clear only the form values it submitted.
      // Seeds do not increment this counter; route restoration is not an edit.
      for (let length = 1; length < parts.length; length++) {
        const scopeKey = JSON.stringify(parts.slice(0, length));
        revisions[scopeKey] = (revisions[scopeKey] ?? 0) + 1;
      }
      for (const source of sources) {
        const sourceKey = JSON.stringify(["source-edit", tool, source]);
        revisions[sourceKey] = (revisions[sourceKey] ?? 0) + 1;
      }
      // An edit ends the after-save mark, so its own autosave writes as usual.
      if (cleaningUp === 0) afterSave = false;
      return { entries: { ...s.entries, [key]: { value } }, revisions, session: withSessionKey(s.session, key) };
    });
  }, [epoch, epochKey, key, legacy, legacyKey, seed, slot, sources, tool]);
  return [entry ? entry.value as T : seed, setValue];
}

// With slots, the whole scope's lifetime still advances, so its completions stay single-use.
export function clearWorkspaceDrafts(tool: WorkspaceTool, scope: readonly string[] = [], slots?: readonly string[]) {
  notifyRetirement({ tool, scope });
  const prefix = [tool, ...scope];
  const scopeKey = JSON.stringify(prefix);
  const bySlot = (key: string) => slots!.some(slot => String((JSON.parse(key) as string[])[prefix.length]).startsWith(slot));
  const cleared = (key: string) => matches(key, prefix) && (!slots || bySlot(key));
  useDraftStore.setState(s => ({
    scopeEpochs: { ...s.scopeEpochs, [scopeKey]: (s.scopeEpochs[scopeKey] ?? 0) + 1 },
    entries: Object.fromEntries(Object.entries(s.entries).filter(([key]) => !cleared(key))),
    // Only setters belonging to cleared slots are retired.
    epochs: Object.fromEntries([...new Set([...Object.keys(s.epochs), ...Object.keys(s.entries)])].map(key => [key, (s.epochs[key] ?? 0) + (cleared(key) ? 1 : 0)])),
  }));
}

export function useClearWorkspaceScope() {
  const { tool, path } = useContext(ScopeContext);
  return useCallback(() => clearWorkspaceDrafts(tool, path), [tool, path]);
}

let consumedPickerToken = 0;
export function claimWorkspaceFilePicker(token: number) {
  if (token <= consumedPickerToken) return false;
  consumedPickerToken = token;
  return true;
}

export function resetWorkspaceDrafts() {
  notifyRetirement({});
  consumedPickerToken = 0;
  useDraftStore.setState(state => ({ entries: {}, epochs: {}, scopeEpochs: {}, completionEpochs: {}, revisions: {}, resetEpoch: state.resetEpoch + 1,
    ...(state.protection === null ? {} : { persistence: WRITE_FAILED, protection: state.protection }) }));
}

const scopeHasSource = (parts: readonly string[], tool: WorkspaceTool, source: string) =>
  parts[0] === tool && parts.slice(1, -1).includes(source);

/**
 * A finished source leaves the workspace: its runtime outcomes retire and the
 * untouched defaults of its forms, including source-set batch scopes, go.
 * Edited and saved drafts stay.
 */
export function retireWorkspaceSource(tool: WorkspaceTool, source: string) {
  notifyRetirement({ tool, source });
  const sourceKey = JSON.stringify(["source", tool, source]);
  useDraftStore.setState(state => {
    const scopeEpochs = {...state.scopeEpochs, [sourceKey]: (state.scopeEpochs[sourceKey] ?? 0) + 1};
    const dropped = Object.keys(state.entries).filter(key => untouchedSeeds.has(state.entries[key]) && scopeHasSource(JSON.parse(key) as string[], tool, source));
    if (dropped.length === 0) return { scopeEpochs };
    const entries = { ...state.entries };
    const epochs = { ...state.epochs };
    for (const key of dropped) { delete entries[key]; epochs[key] = (epochs[key] ?? 0) + 1; }
    return { scopeEpochs, entries, epochs };
  });
}

/** Explicit source removal retires its forms, including source-set batch scopes. */
export function forgetWorkspaceSource(tool: WorkspaceTool, source: string) {
  // Read first: retiring drops untouched defaults, whose scopes still need clearing.
  const keys = Object.keys(useDraftStore.getState().entries);
  retireWorkspaceSource(tool, source);
  for (const key of keys) {
    const parts = JSON.parse(key) as string[];
    if (scopeHasSource(parts, tool, source)) {
      clearWorkspaceDrafts(tool, parts.slice(1, -1));
    }
  }
}

/** Runtime operations use tool identity, independently of editable draft lifetime. */
export function useWorkspaceTool() { return useContext(ScopeContext).tool; }

// The form scope's lifetime and edits, and each of its files' lifetime and
// edits in any form: what a submitted form's values were taken from.
function submissionMark(state: DraftState, { tool, path, sources }: DraftScope): string {
  const lifetimePath = [tool, ...path];
  return JSON.stringify([
    scopeLifetime(state, lifetimePath),
    state.revisions[JSON.stringify(lifetimePath)] ?? 0,
    sources.map(source => [state.scopeEpochs[JSON.stringify(["source", tool, source])] ?? 0, state.revisions[JSON.stringify(["source-edit", tool, source])] ?? 0]),
  ]);
}
/**
 * Reads this form's submission mark now. Read it when a save starts; it moves
 * when the form is cleared, removed, finished or recovered, or when it or one
 * of its files is edited, never on a remount or a default seeded again.
 */
export function useWorkspaceSubmissionMark(): () => string {
  const scope = useContext(ScopeContext);
  return useCallback(() => submissionMark(useDraftStore.getState(), scope), [scope]);
}

/** A new operation choice retires cleanup while keeping every editable value. */
export function retireWorkspaceCompletion(tool: WorkspaceTool, scope: readonly string[] = []) {
  const key = JSON.stringify([tool, ...scope]);
  useDraftStore.setState(state => ({ completionEpochs: {...state.completionEpochs, [key]: (state.completionEpochs[key] ?? 0) + 1} }));
}

export type WorkspaceRetirement = { tool?: WorkspaceTool; scope?: readonly string[]; source?: string };
const retirementListeners = new Set<(event: WorkspaceRetirement) => void>();
export function subscribeWorkspaceRetirement(listener: (event: WorkspaceRetirement) => void) {
  retirementListeners.add(listener);
  return () => { retirementListeners.delete(listener); };
}
function notifyRetirement(event: WorkspaceRetirement) {
  retirementListeners.forEach(listener => listener(event));
}
function runtimeScopeLifetime(state: DraftState, scope: DraftScope) {
  return scopeLifetime(state, [scope.tool, ...scope.path], false) + ":" + scope.sources.map(source => state.scopeEpochs[JSON.stringify(["source", scope.tool, source])] ?? 0).join(":");
}
export function getWorkspaceScopeLifetime(scope: DraftScope) {
  return runtimeScopeLifetime(useDraftStore.getState(), scope);
}
export function useWorkspaceScopeLifetime(scope: DraftScope) {
  return useDraftStore(state => runtimeScopeLifetime(state, scope));
}
/** Runtime callbacks share removal authority, but never edit persisted intent. */
export function useWorkspaceScope() { return useContext(ScopeContext); }

/** Parent readiness also observes forms whose inspector is currently unmounted. */
export function useWorkspaceDraftEntries() { return useDraftStore(state => state.entries); }
/** The drafts now, for a callback that outlives the render it came from. */
export function getWorkspaceDraftEntries() { return useDraftStore.getState().entries; }
/** Calls the listener with the drafts after every change, for checks outside React. */
export function subscribeWorkspaceDraftEntries(listener: (entries: Record<string, DraftEntry>) => void) {
  return useDraftStore.subscribe((state, previous) => { if (state.entries !== previous.entries) listener(state.entries); });
}

/** An intentional settings replacement retires only its raw editor slots. */
export function clearWorkspaceDraftSlots(tool: WorkspaceTool, scope: readonly string[], slots: readonly string[]) {
  const keys = slots.map(slot => JSON.stringify([tool, ...scope, slot]));
  useDraftStore.setState(state => {
    const entries = { ...state.entries };
    const epochs = { ...state.epochs };
    for (const key of keys) { delete entries[key]; epochs[key] = (epochs[key] ?? 0) + 1; }
    return { entries, epochs };
  });
}

/**
 * Reads slots a form no longer writes, in the form's own scope, and returns a
 * call that deletes them. A form migrates what an older Goop saved there, then
 * retires the old slots so nothing reads them twice.
 */
export function useRetiredWorkspaceDrafts(slots: readonly string[]): [readonly unknown[], () => void] {
  const { tool, path } = useContext(ScopeContext);
  const values = useDraftStore(useShallow(s => slots.map(slot => s.entries[JSON.stringify([tool, ...path, slot])]?.value)));
  const retire = useCallback(() => clearWorkspaceDraftSlots(tool, path, slots), [tool, path, slots]);
  return [values, retire];
}
