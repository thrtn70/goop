import { DRAFT_STORAGE_KEY, LEGACY_DRAFT_STORAGE_KEY } from "./draftStorageKeys";
import { decodeReplayableDrafts, type DraftEntries } from "./workspacePersistence";

/**
 * Older tag values the shared drafts still hold that memory no longer does.
 *
 * Goop 0.3.12 sends a tag form's saved values over the file the next time that
 * form opens there. A tag save from this Goop must not leave the shared drafts
 * holding a value it has since replaced or dropped, or going back to 0.3.12
 * could put earlier tag edits back over what was just written.
 *
 * Storage is read the way 0.3.12 reads it, recovery included: a save it never
 * reads (newer, too large, not JSON) holds nothing it could send.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Slots this Goop keeps in the tag save, which 0.3.12 never reads, and the
// backup choice, which never reaches the file's tags.
const UNSENT_SLOTS: ReadonlySet<string> = new Set([
  "AudioTagForm.edits", "AudioTagForm.setAside", "AudioTagForm.backup",
  "AudioBatchEditor.titleEdits", "AudioBatchEditor.trackEdits",
  "AudioBatchEditor.titlesSetAside", "AudioBatchEditor.tracksSetAside", "AudioBatchEditor.backup",
]);

/** The files a tag form's slot writes to, or null when the key is not one 0.3.12 would send. */
function sentToFiles(key: string): readonly string[] | null {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { return null; }
  if (!Array.isArray(parts) || parts.length < 3 || parts[0] !== "metadata") return null;
  if (!parts.every(part => typeof part === "string")) return null;
  const slot = parts[parts.length - 1] as string;
  if (!(slot.startsWith("AudioTagForm.") || slot.startsWith("AudioBatchEditor.")) || UNSENT_SLOTS.has(slot)) return null;
  const scope = parts[1] === "source" || parts[1] === "batch" ? parts.slice(2, -1) : parts.slice(1, -1);
  return scope as string[];
}

// Plain JSON with object keys in a fixed order, so equal values compare equal.
function sortedJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (!isRecord(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, sorted(item[key])]));
  };
  return JSON.stringify(sorted(value));
}

// As a save writes a value: bigints as safe numbers, sets as {set}.
function savedForm(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new Error("Draft number is too large");
    return number;
  }
  return value instanceof Set ? { set: [...value as Set<unknown>] } : value;
}

type Candidate = { files: readonly string[]; value: string };

/**
 * The entries 0.3.12 could send from one stored save: its load reads them, or
 * its recovery offers them. Recovery skips an entry it can't use, such as a
 * number where text belongs, an unknown slot or a value nested too deep, so
 * such an entry holds nothing. Empty when it reads none.
 */
function replayable(raw: string, keyVersion: 1 | 2): Map<string, Candidate> {
  const found = new Map<string, Candidate>();
  for (const [key, entry] of Object.entries(decodeReplayableDrafts(raw, keyVersion))) {
    const files = sentToFiles(key);
    if (files === null) continue;
    found.set(key, { files, value: sortedJson(JSON.parse(JSON.stringify(entry.value, savedForm))) });
  }
  return found;
}

let lastRead: { raw: string; keyVersion: 1 | 2; candidates: Map<string, Candidate> } | null = null;
function storedCandidates(raw: string, keyVersion: 1 | 2) {
  if (lastRead?.raw !== raw || lastRead.keyVersion !== keyVersion) lastRead = { raw, keyVersion, candidates: replayable(raw, keyVersion) };
  return lastRead.candidates;
}

// Entries are replaced, never mutated, so one entry's stored form holds while it lives.
const memoryForms = new WeakMap<object, string | undefined>();
function memoryForm(entry: { value: unknown }) {
  if (!memoryForms.has(entry)) {
    let form: string | undefined;
    try { form = sortedJson(JSON.parse(JSON.stringify(entry.value, savedForm))); } catch { form = undefined; }
    memoryForms.set(entry, form);
  }
  return memoryForms.get(entry);
}

/**
 * The files whose tags 0.3.12 could still set from a stored value that memory,
 * the drafts a save would write now, no longer holds. "unreadable" when storage
 * can't be read, so nothing is known.
 */
export function staleTagDraftPaths(storage: Storage, memory: DraftEntries): ReadonlySet<string> | "unreadable" {
  let raw: string | null;
  let keyVersion: 1 | 2 = 2;
  try {
    raw = storage.getItem(DRAFT_STORAGE_KEY);
    if (raw === null) {
      raw = storage.getItem(LEGACY_DRAFT_STORAGE_KEY);
      keyVersion = 1;
    }
  } catch { return "unreadable"; }
  const stale = new Set<string>();
  if (raw === null) return stale;
  try {
    for (const [key, stored] of storedCandidates(raw, keyVersion)) {
      const entry = Object.hasOwn(memory, key) ? memory[key] : undefined;
      if (entry !== undefined && memoryForm(entry) === stored.value) continue;
      for (const file of stored.files) stale.add(file);
    }
  } catch { return "unreadable"; }
  return stale;
}
