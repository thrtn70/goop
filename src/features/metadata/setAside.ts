import { DRAFT_TEXT_LIMIT, type TagEdits, type TagValues } from "./tagEdits";

/**
 * Older Goop values a load could not place: per field (or file path), distinct
 * texts, oldest first. Only this Goop reads them. The form lists them to use or
 * discard; nothing applies or sends one on its own.
 */
export type SetAside = Readonly<Record<string, readonly string[]>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const validList = (value: unknown) =>
  Array.isArray(value) && new Set(value).size === value.length
  && value.every(item => typeof item === "string" && item.length <= DRAFT_TEXT_LIMIT);

/** Whether a stored value is a set of lists whose keys the slot allows. */
export function validSetAside(value: unknown, keyAllowed: (key: string) => boolean): value is SetAside {
  return isRecord(value) && Object.entries(value).every(([key, list]) => keyAllowed(key) && validList(list));
}

/** The part of the lists a draft keeps: no empty list. */
export function storableSetAside(setAside: SetAside): SetAside {
  const lists = Object.entries(setAside);
  const kept = lists.filter(([, list]) => list.length > 0);
  return kept.length === lists.length ? setAside : Object.fromEntries(kept);
}

/** The lists without one text, dropping its list once empty. The same lists when it is not there. */
export function withoutSetAsideText(setAside: SetAside, key: string, value: string): SetAside {
  const list = Object.hasOwn(setAside, key) ? setAside[key] : undefined;
  if (list === undefined || !list.includes(value)) return setAside;
  const rest = list.filter(item => item !== value);
  return rest.length > 0
    ? { ...setAside, [key]: rest }
    : Object.fromEntries(Object.entries(setAside).filter(([other]) => other !== key));
}

const fileValue = (currents: TagValues, key: string) =>
  Object.hasOwn(currents, key) ? currents[key] ?? "" : undefined;

/** Each list without the texts `hidden` names; the same lists when none goes. */
function filterSetAside(setAside: SetAside, hidden: (key: string) => ((value: string) => boolean) | null): SetAside {
  let changed = false;
  const kept: Record<string, readonly string[]> = {};
  for (const [key, list] of Object.entries(setAside)) {
    const hides = hidden(key);
    const rest = hides === null ? list : list.filter(value => !hides(value));
    if (rest.length !== list.length) changed = true;
    if (rest.length > 0) kept[key] = rest.length === list.length ? list : rest;
  }
  return changed ? kept : setAside;
}

/**
 * Drops texts the file already holds. Only the file settles a kept text: an
 * edit that matches one hides it (see `shownSetAside`), so typing past it
 * shows it again. A field whose file value is unknown keeps its texts. The
 * same lists when nothing settles.
 */
export function settleSetAside(setAside: SetAside, currents: TagValues): SetAside {
  return filterSetAside(setAside, key => {
    const file = fileValue(currents, key);
    return file === undefined ? null : value => value === file;
  });
}

/**
 * The texts to list: none the file holds, nor one the field's edit holds as its
 * value or an older draft. The lists themselves are left as they are. Each
 * field's older drafts are read once. The same lists when nothing is hidden.
 */
export function shownSetAside(setAside: SetAside, edits: TagEdits, currents: TagValues): SetAside {
  return filterSetAside(setAside, key => {
    const file = fileValue(currents, key);
    const edit = Object.hasOwn(edits, key) ? edits[key] : undefined;
    const drafts = edit?.alternatives !== undefined && edit.alternatives.length > 0 ? new Set(edit.alternatives) : null;
    if (file === undefined && edit === undefined) return null;
    return value => value === file || value === edit?.value || drafts?.has(value) === true;
  });
}
