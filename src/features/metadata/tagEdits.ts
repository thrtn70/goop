import type { AudioTags, ExpectedTags, MetadataView } from "@/types";
import storedTagKeys from "./storedTagKeys.json";

/** One text item a file stores for a field, under the tag key the reader lists it by. */
export type StoredItem = { readonly tag: string; readonly value: string };

/**
 * One typed tag value and the value it replaced, so a later save of the same
 * file can tell a real edit from text the file has since overtaken. A null
 * base marks an edit whose replaced value is not known: an older Goop saved it
 * without one, or it was too much for a draft to keep.
 * Alternatives are different drafts an older Goop saved for the same field
 * since, oldest first; the user picks between them before anything is sent.
 * Stored lists the items the file stored for the field when the edit was made,
 * in file order, when it stored any; the edit only sends while they are unchanged.
 */
export type TagEdit = {
  readonly value: string;
  readonly base: string | null;
  readonly alternatives?: readonly string[];
  readonly stored?: readonly StoredItem[];
};
/** Edits keyed by tag name (single file) or by file path (album per-track). */
export type TagEdits = Readonly<Record<string, TagEdit>>;
/** The file's tag values for the same keys; null is an absent tag. */
export type TagValues = Readonly<Record<string, string | null>>;
/** The items the file stores now for the same keys. */
export type StoredValues = Readonly<Record<string, readonly StoredItem[]>>;

export type TagField =
  | { kind: "current"; shown: string }
  | { kind: "edited"; shown: string }
  | { kind: "conflict"; shown: string; current: string; older: readonly string[]; storedAs?: readonly string[] };

/** Every audio tag a form edits. Keyed by the type so a new tag fails to compile here. */
export const AUDIO_TAG_KEYS: readonly string[] = Object.keys({
  title: true, artist: true, album: true, album_artist: true, track: true,
  disc: true, year: true, genre: true, comment: true, composer: true,
} satisfies Record<keyof AudioTags, true>);

const text = (value: string | null | undefined) => value ?? "";

const NO_TAGS: AudioTags = {
  title: null, artist: null, album: null, album_artist: null, track: null,
  disc: null, year: null, genre: null, comment: null, composer: null,
};

/** Every tag of a read as the editor shows it, an absent tag as null; a new object. */
export function shownTags(audio: AudioTags | null | undefined): AudioTags {
  return { ...NO_TAGS, ...(audio ?? {}) };
}

/** The group of a view's raw entries that lists the text stored in the file's primary tag. */
const STORED_TAGS_GROUP = "Tags";

/**
 * What a save of this view was edited from: the tags shown, and every text item
 * the file stores, in file order. The writer refuses the save if either changed
 * since this read. That covers only text the reader lists: a value stored in a
 * form Goop cannot read back is not compared. New objects throughout.
 */
export function expectedTags(view: MetadataView): ExpectedTags {
  return {
    shown: shownTags(view.audio),
    stored: view.raw.filter(entry => entry.group === STORED_TAGS_GROUP).map(entry => ({ ...entry })),
  };
}

/** The tag keys the writer replaces for each field, shared with the writer's own test. */
const STORED_KEYS: Readonly<Record<string, readonly string[]>> = storedTagKeys;
const NO_KEYS: readonly string[] = [];
const NO_ITEMS: readonly StoredItem[] = [];

/** The items a view's file stores for one field, in file order, without empty ones; new objects. */
export function storedItems(view: MetadataView, field: string): readonly StoredItem[] {
  const keys = Object.hasOwn(STORED_KEYS, field) ? STORED_KEYS[field] : NO_KEYS;
  return view.raw
    .filter(entry => entry.group === STORED_TAGS_GROUP && keys.includes(entry.tag) && entry.value !== "")
    .map(entry => ({ tag: entry.tag, value: entry.value }));
}

/** The items a view's file stores for every field a form edits. */
export function storedFields(view: MetadataView): StoredValues {
  return Object.fromEntries(AUDIO_TAG_KEYS.map(key => [key, storedItems(view, key)]));
}

const sameStored = (recorded: readonly StoredItem[], now: readonly StoredItem[]) =>
  recorded.length === now.length && recorded.every((item, index) => item.tag === now[index].tag && item.value === now[index].value);

// The stored values a conflict lists: only when they say more than the shown text.
const storedAs = (items: readonly StoredItem[], now: string) => {
  const values = [...new Set(items.map(item => item.value))];
  return values.length === 0 || (values.length === 1 && values[0] === now) ? {} : { storedAs: values };
};

const NO_DRAFTS: readonly string[] = [];
const olderDrafts = (edit: TagEdit) => edit.alternatives ?? NO_DRAFTS;

/**
 * What a field shows and whether saving would send it. An edit sends only while
 * the file shows what it replaced and stores the same items for the field; an
 * edit with older drafts asks unless every draft is the file's value.
 */
export function tagField(edit: TagEdit | undefined, current: string | null | undefined, stored: readonly StoredItem[] = NO_ITEMS): TagField {
  const now = text(current);
  if (!edit) return { kind: "current", shown: now };
  const older = olderDrafts(edit);
  if (edit.value === now && older.every(value => value === now)) return { kind: "current", shown: now };
  if (older.length === 0 && edit.base === now && sameStored(edit.stored ?? NO_ITEMS, stored)) return { kind: "edited", shown: edit.value };
  return { kind: "conflict", shown: edit.value, current: now, older, ...storedAs(stored, now) };
}

/** The write value for a field: null leaves the tag, "" clears it, text sets it. */
export function tagChange(field: TagField): string | null {
  return field.kind === "edited" ? field.shown : null;
}

const without = (edits: TagEdits, key: string): TagEdits =>
  Object.fromEntries(Object.entries(edits).filter(([name]) => name !== key));

// An edit against the file's current text and stored items; no record when it stores none.
const editAgainst = (value: string, now: string, stored: readonly StoredItem[]): TagEdit =>
  stored.length > 0 ? { value, base: now, stored } : { value, base: now };

// Typing changes only the value: what the edit replaced stays, so a conflict
// still asks until a button settles it. An older draft typed out is no longer listed.
const retyped = (edit: TagEdit, value: string): TagEdit => {
  const { alternatives, ...kept } = edit;
  const left = (alternatives ?? NO_DRAFTS).filter(draft => draft !== value);
  return left.length > 0 ? { ...kept, value, alternatives: left } : { ...kept, value };
};

/**
 * Records a typed value. An edit whose field asks keeps what it replaced; any
 * other typed value is an edit against the file's current text and stored
 * items. Typing the file's value back forgets the edit.
 */
export function editTag(
  edits: TagEdits, key: string, value: string, current: string | null | undefined, stored: readonly StoredItem[] = NO_ITEMS,
): TagEdits {
  const now = text(current);
  const rest = without(edits, key);
  if (value === now) return rest;
  const edit = Object.hasOwn(edits, key) ? edits[key] : undefined;
  const asks = edit !== undefined && tagField(edit, current, stored).kind === "conflict";
  return { ...rest, [key]: asks ? retyped(edit, value) : editAgainst(value, now, stored) };
}

const storedFor = (stored: StoredValues | undefined, key: string) =>
  stored !== undefined && Object.hasOwn(stored, key) ? stored[key] : NO_ITEMS;

const conflicting = (edits: TagEdits, currents: TagValues, stored: StoredValues | undefined) =>
  (key: string) => tagField(edits[key], currents[key], storedFor(stored, key)).kind === "conflict";

/**
 * Settles each conflict the chooser picks a value for: the value becomes an
 * edit against the file's current text and stored items, with no older drafts
 * left, and is forgotten when the file already shows it. Other edits are kept
 * as they are.
 */
function settleConflicts(
  edits: TagEdits, currents: TagValues, stored: StoredValues | undefined, choose: (edit: TagEdit) => string | null,
): TagEdits {
  const conflict = conflicting(edits, currents, stored);
  return Object.fromEntries(Object.entries(edits).flatMap(([key, edit]) => {
    const value = conflict(key) ? choose(edit) : null;
    if (value === null) return [[key, edit]];
    const now = text(currents[key]);
    return value === now ? [] : [[key, editAgainst(value, now, storedFor(stored, key))]];
  }));
}

/** Keeps each conflicting edit as an edit against the file's current tags. */
export function keepConflicts(edits: TagEdits, currents: TagValues, stored?: StoredValues): TagEdits {
  return settleConflicts(edits, currents, stored, edit => edit.value);
}

/** Takes the latest older Goop draft for each conflict that has one; other conflicts stay open. */
export function keepOlderConflicts(edits: TagEdits, currents: TagValues, stored?: StoredValues): TagEdits {
  return settleConflicts(edits, currents, stored, edit => olderDrafts(edit).at(-1) ?? null);
}

/** Drops each conflicting edit, older drafts included, so its field shows the file's current value. */
export function dropConflicts(edits: TagEdits, currents: TagValues, stored?: StoredValues): TagEdits {
  const conflict = conflicting(edits, currents, stored);
  return Object.fromEntries(Object.entries(edits).filter(([key]) => !conflict(key)));
}

/**
 * Drops restored values the file already holds: an edit with no known base
 * and no older drafts whose value is the file's, as when an older Goop only
 * saved the values a form opened with. Keys the file values do not cover stay.
 */
export function dropSettled(edits: TagEdits, currents: TagValues): TagEdits {
  const entries = Object.entries(edits);
  const remaining = entries.filter(([key, edit]) =>
    !(Object.hasOwn(currents, key) && edit.base === null && olderDrafts(edit).length === 0 && edit.value === text(currents[key])));
  return entries.length === remaining.length ? edits : Object.fromEntries(remaining);
}

/**
 * Turns values an older Goop saved for every field into edits. Values the file
 * already holds are dropped; the rest keep a null base, so each one is shown
 * for a decision before anything sends it.
 */
export function restoredEdits(saved: Readonly<Record<string, unknown>>, currents: TagValues): TagEdits {
  return Object.fromEntries(Object.entries(saved)
    .filter(([key, value]) => Object.hasOwn(currents, key) && typeof value === "string" && value !== text(currents[key]))
    .map(([key, value]) => [key, { value: value as string, base: null }]));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The longest text a draft keeps; every draft reader refuses longer strings. */
export const DRAFT_TEXT_LIMIT = 65_536;

// Older drafts are a non-empty list of distinct texts, none the edit's own value.
const validAlternatives = (value: unknown, own: string) =>
  Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
  && value.every(item => typeof item === "string" && item !== own && item.length <= DRAFT_TEXT_LIMIT);

/** The most stored items a draft records for one field. A longer record is forgotten, so the edit is asked about again. */
export const STORED_ITEMS_LIMIT = 64;

const draftText = (value: unknown) => typeof value === "string" && value !== "" && value.length <= DRAFT_TEXT_LIMIT;

const validStoredItem = (item: unknown) =>
  isRecord(item) && Object.keys(item).length === 2 && draftText(item.tag) && draftText(item.value);

// A stored record is a non-empty list of tag and value pairs, none empty.
const validStored = (value: unknown) =>
  Array.isArray(value) && value.length > 0 && value.length <= STORED_ITEMS_LIMIT && value.every(validStoredItem);

// The shape the editors give a stored record: tag and value pairs of any length.
const liveStored = (value: unknown) =>
  Array.isArray(value)
  && value.every(item => isRecord(item) && Object.keys(item).length === 2 && typeof item.tag === "string" && typeof item.value === "string");

// An edit's shape, with its stored record checked by `storedShape`.
const editShape = (edit: unknown, storedShape: (value: unknown) => boolean): edit is TagEdit => {
  if (!isRecord(edit)) return false;
  const keys = Object.keys(edit);
  const withOlder = keys.includes("alternatives");
  const withStored = keys.includes("stored");
  return keys.length === 2 + Number(withOlder) + Number(withStored) && keys.includes("value") && keys.includes("base")
    && typeof edit.value === "string" && (edit.base === null || typeof edit.base === "string")
    && (!withOlder || validAlternatives(edit.alternatives, edit.value))
    && (!withStored || storedShape(edit.stored));
};
const validEdit = (edit: unknown) => editShape(edit, validStored);
const liveEdit = (edit: unknown) => editShape(edit, liveStored);
/** The longest replaced value a draft keeps, and the longest stored record in total. A longer one is forgotten, so the edit is asked about again. */
export const TAG_BASE_LIMIT = 4_096;

/** Whether a typed value is too long to survive a restart as a draft. */
export const tooLongForDraft = (value: string) => value.length > DRAFT_TEXT_LIMIT;

const storedLength = (items: readonly StoredItem[]) => items.reduce((total, item) => total + item.tag.length + item.value.length, 0);

const storableStored = (items: readonly StoredItem[]) => validStored(items) && storedLength(items) <= TAG_BASE_LIMIT;

// What a draft keeps of one edit: a very long replaced value or stored record is
// forgotten. Without its record an edit no longer says what it replaced, and its
// base alone could match a field emptied since, so the base is forgotten with it.
const storableEdit = (edit: TagEdit): TagEdit => {
  const longBase = edit.base !== null && edit.base.length > TAG_BASE_LIMIT;
  const keepStored = edit.stored === undefined || storableStored(edit.stored);
  if (!longBase && keepStored) return edit;
  const { stored, ...rest } = edit;
  const forgotten = !keepStored && stored !== undefined && stored.length > 0;
  const base = longBase || forgotten ? null : edit.base;
  return keepStored && stored !== undefined ? { ...rest, base, stored } : { ...rest, base };
};

/**
 * The part of an editor's edits a draft can keep, edit by edit. An edit for a
 * key `keyAllowed` refuses, of another shape, or whose value is too long to
 * store is left out; the others stay. A kept edit forgets a very long replaced
 * value, and a stored record a draft would not read back along with the value
 * it replaced, so it asks again.
 */
export function storableTagEdits(value: Readonly<Record<string, unknown>>, keyAllowed: (key: string) => boolean): TagEdits {
  return Object.fromEntries(Object.entries(value)
    .filter((entry): entry is [string, TagEdit] => keyAllowed(entry[0]) && liveEdit(entry[1]) && !tooLongForDraft(entry[1].value))
    .map(([key, edit]) => [key, storableEdit(edit)]));
}

/** Whether a stored value is a TagEdits record whose keys the slot allows. */
export function validTagEdits(value: unknown, keyAllowed: (key: string) => boolean): value is TagEdits {
  return isRecord(value) && Object.entries(value).every(([key, edit]) => keyAllowed(key) && validEdit(edit));
}
