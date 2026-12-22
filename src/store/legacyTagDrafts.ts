import type { TagEdit } from "@/features/metadata/tagEdits";
import { draftTextHash, type PairStatus } from "./draftPair";
import type { DraftEntries } from "./workspacePersistence";

/**
 * Goop 0.3.12 saved tag drafts as whole values under its own slots, in the
 * drafts both versions read, and treats each one as a live value it may write
 * to the file. A load turns each new one into an edit. One a tag save already
 * took in, and that no edit holds, is set aside in the tag save, where only
 * this Goop reads it. Memory never holds an older slot, so a save removes each
 * one whole from the shared drafts.
 */

/**
 * Values an older Goop saved that a tag save already took in: a fixed-size
 * hash of where each one was, to a hash of the value.
 */
export type LegacyAbsorbed = Readonly<Record<string, string>>;

const LEGACY_SOLO_FIELDS: ReadonlyMap<string, string> = new Map([
  ["AudioTagForm.title", "title"], ["AudioTagForm.artist", "artist"], ["AudioTagForm.album", "album"],
  ["AudioTagForm.albumArtist", "album_artist"], ["AudioTagForm.track", "track"], ["AudioTagForm.disc", "disc"],
  ["AudioTagForm.year", "year"], ["AudioTagForm.genre", "genre"], ["AudioTagForm.composer", "composer"],
  ["AudioTagForm.comment", "comment"],
]);
const SOLO_EDITS = "AudioTagForm.edits";
const LEGACY_TRACK_SLOTS: ReadonlyMap<string, string> = new Map([
  ["AudioBatchEditor.titles", "AudioBatchEditor.titleEdits"],
  ["AudioBatchEditor.tracks", "AudioBatchEditor.trackEdits"],
]);
const EDIT_SLOTS: ReadonlySet<string> = new Set([SOLO_EDITS, ...LEGACY_TRACK_SLOTS.values()]);
/** The tag save slot holding each edit slot's set-aside older values. */
const SET_ASIDE_SLOTS: ReadonlyMap<string, string> = new Map([
  [SOLO_EDITS, "AudioTagForm.setAside"],
  ["AudioBatchEditor.titleEdits", "AudioBatchEditor.titlesSetAside"],
  ["AudioBatchEditor.trackEdits", "AudioBatchEditor.tracksSetAside"],
]);
const MAX_EDIT_PATH = 4_096;

/** Whether a file path can key a per-track edit. */
export const editPathAllowed = (path: string) => path.length > 0 && path.length <= MAX_EDIT_PATH;

type LegacyItem = {
  readonly legacyKey: string;
  readonly target: string;
  readonly setAside: string;
  readonly field: string;
  readonly value: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// The parts of a metadata draft key, or null for any other key.
function metadataParts(key: string): string[] | null {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { return null; }
  return Array.isArray(parts) && parts.length >= 2 && parts.every(part => typeof part === "string") && parts[0] === "metadata"
    ? parts as string[]
    : null;
}

const slotOf = (parts: readonly string[]) => parts[parts.length - 1];
const withSlot = (parts: readonly string[], slot: string) => JSON.stringify([...parts.slice(0, -1), slot]);
const isLegacySlot = (slot: string) => LEGACY_SOLO_FIELDS.has(slot) || LEGACY_TRACK_SLOTS.has(slot);

// Whether a draft key is an older Goop's tag slot.
function isLegacyTagDraftKey(key: string): boolean {
  const parts = metadataParts(key);
  return parts !== null && isLegacySlot(slotOf(parts));
}

const legacyItem = (legacyKey: string, parts: readonly string[], editSlot: string, field: string, value: string): LegacyItem =>
  ({ legacyKey, target: withSlot(parts, editSlot), setAside: withSlot(parts, SET_ASIDE_SLOTS.get(editSlot)!), field, value });

// Each value an older Goop saved under a tag slot, with the edit it becomes.
function legacyItems(entries: DraftEntries): LegacyItem[] {
  const items: LegacyItem[] = [];
  for (const [legacyKey, entry] of Object.entries(entries)) {
    const parts = metadataParts(legacyKey);
    if (parts === null) continue;
    const field = LEGACY_SOLO_FIELDS.get(slotOf(parts));
    if (field !== undefined) {
      if (typeof entry.value === "string") items.push(legacyItem(legacyKey, parts, SOLO_EDITS, field, entry.value));
      continue;
    }
    const trackSlot = LEGACY_TRACK_SLOTS.get(slotOf(parts));
    if (trackSlot === undefined || !isRecord(entry.value)) continue;
    for (const [path, value] of Object.entries(entry.value)) {
      if (editPathAllowed(path) && typeof value === "string") items.push(legacyItem(legacyKey, parts, trackSlot, path, value));
    }
  }
  return items;
}

// Every solo slot an older Goop used starts with the first marker.
const LEGACY_SLOT_MARKERS: readonly string[] = ["AudioTagForm.", ...LEGACY_TRACK_SLOTS.keys()];

/** A quick test before decoding a saved text: whether it may hold an older Goop's tag values. */
export function mayHoldLegacyTagDrafts(raw: string): boolean {
  return LEGACY_SLOT_MARKERS.some(marker => raw.includes(marker));
}

const absorbedKey = (item: LegacyItem) => draftTextHash(JSON.stringify([item.legacyKey, item.field]));

/** What a tag save records of the older values it takes in, so a later load skips them. */
export function legacyTagValues(entries: DraftEntries): Record<string, string> {
  return Object.fromEntries(legacyItems(entries).map(item => [absorbedKey(item), draftTextHash(item.value)]));
}

/**
 * Whether a load owes a save: the stored drafts still hold an older Goop's
 * slot, or the tag save still records older values. A new value has no other
 * copy until it is saved, as a later older session may replace its slot, and
 * 0.3.12 would write an older value the load set aside to the file. The save
 * removes every older slot from the shared drafts and empties the record.
 */
export function legacyTagSaveOwed(entries: DraftEntries, absorbed: LegacyAbsorbed): boolean {
  return Object.keys(absorbed).length > 0 || Object.keys(entries).some(isLegacyTagDraftKey);
}

// Another Goop wrote the drafts since: the file values the edits replaced may
// be out of date, so each edit asks again.
function withoutBases(value: unknown): unknown {
  if (!isRecord(value) || Object.values(value).every(edit => isRecord(edit) && edit.base === null)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, edit]) => [key, isRecord(edit) ? { ...edit, base: null } : edit]));
}

// Whether an edit holds an older value, as its own value or one of its older drafts.
const holds = (edit: TagEdit | undefined, value: string) =>
  edit !== undefined && (edit.value === value || edit.alternatives?.includes(value) === true);

function absorb(edit: TagEdit | undefined, value: string): TagEdit {
  if (edit === undefined) return { value, base: null };
  if (holds(edit, value)) return edit;
  return { ...edit, alternatives: [...(edit.alternatives ?? []), value] };
}

/**
 * Records the load changes, each copied from the drafts the first time it is
 * written, so no map is copied more than once and the drafts given stay as
 * they were.
 */
class WorkingRecords<T> {
  private readonly records = new Map<string, Record<string, T>>();
  constructor(private readonly drafts: DraftEntries) {}

  read(key: string, field: string): T | undefined {
    const record = this.records.get(key) ?? this.drafts[key]?.value;
    return isRecord(record) && Object.hasOwn(record, field) ? record[field] as T : undefined;
  }

  write(key: string, field: string, value: T | undefined) {
    let record = this.records.get(key);
    if (record === undefined) {
      const stored = this.drafts[key]?.value;
      record = isRecord(stored) ? { ...stored } as Record<string, T> : {};
      this.records.set(key, record);
    }
    if (value === undefined) delete record[field];
    else record[field] = value;
  }

  // Each written record replaces its draft, and an empty one is dropped.
  publish(result: DraftEntries) {
    for (const [key, record] of this.records) {
      if (Object.keys(record).length > 0) result[key] = { value: record };
      else delete result[key];
    }
  }
}

const listOf = (value: unknown): readonly string[] => Array.isArray(value) ? value as string[] : [];

/**
 * The drafts a load keeps. Every older tag value the tag save did not take in
 * becomes an edit or one of an edit's older drafts, and leaves the set-aside
 * list if it was there. One it took in is skipped when an edit still holds it,
 * and set aside otherwise: added once, after the texts already set aside.
 * Older slots are left out whole. Running it again gives the same drafts. The
 * entries given are not changed.
 */
export function reconcileTagDrafts({ entries, status, absorbed }: {
  entries: DraftEntries;
  status: PairStatus;
  absorbed: LegacyAbsorbed;
}): DraftEntries {
  const result: DraftEntries = {};
  for (const [key, entry] of Object.entries(entries)) {
    const parts = metadataParts(key);
    const slot = parts === null ? null : slotOf(parts);
    if (slot !== null && isLegacySlot(slot)) continue;
    result[key] = status === "foreign" && slot !== null && EDIT_SLOTS.has(slot) ? { value: withoutBases(entry.value) } : entry;
  }
  const edits = new WorkingRecords<TagEdit>(result);
  const setAside = new WorkingRecords<readonly string[]>(result);
  for (const item of legacyItems(entries)) {
    const edit = edits.read(item.target, item.field);
    const list = listOf(setAside.read(item.setAside, item.field));
    if (absorbed[absorbedKey(item)] !== draftTextHash(item.value)) {
      edits.write(item.target, item.field, absorb(edit, item.value));
      if (list.includes(item.value)) {
        const rest = list.filter(text => text !== item.value);
        setAside.write(item.setAside, item.field, rest.length > 0 ? rest : undefined);
      }
    } else if (!holds(edit, item.value) && !list.includes(item.value)) {
      setAside.write(item.setAside, item.field, [...list, item.value]);
    }
  }
  edits.publish(result);
  setAside.publish(result);
  return result;
}
