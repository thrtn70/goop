import { draftTextHash, finishedPair, type DraftPair } from "./draftPair";

/** The tag save's format version; 0.3.12 reads only the shared save. */
export const TAG_EDIT_VERSION = 1;

type TagSaveExtras = { readonly pair?: DraftPair; readonly absorbed?: Readonly<Record<string, string>> };

const textBytes = (value: string) => new TextEncoder().encode(value).length;

/** A tag save's text around edits already encoded as JSON, so they are encoded once. */
export function tagSaveEnvelope(entriesJson: string, extras: TagSaveExtras = {}): string {
  const fields = [`"version":${TAG_EDIT_VERSION}`, `"entries":${entriesJson}`];
  if (extras.pair !== undefined) fields.push(`"pair":${JSON.stringify(extras.pair)}`);
  if (extras.absorbed !== undefined && Object.keys(extras.absorbed).length > 0) {
    fields.push(`"absorbed":${JSON.stringify(extras.absorbed)}`);
  }
  return `{${fields.join(",")}}`;
}

export type TagSaveInput = {
  /** The shared text this save writes, and its size in bytes. */
  readonly shared: string;
  readonly sharedBytes: number;
  /** The shared text stored now, which this save replaces. */
  readonly current: string | null;
  readonly entriesJson: string;
  /** Whether the save holds edits or a tag save is already stored. */
  readonly needed: boolean;
  /** The older Goop's values the stored shared text holds. */
  readonly absorbed: Readonly<Record<string, string>>;
  /** The older Goop's values the new shared text still holds, kept inactive. */
  readonly kept: Readonly<Record<string, string>>;
  readonly byteLimit: number;
};

/**
 * The tag text to write before the shared text, if any; the text that marks
 * the save finished after it, when the shared text changes; and the larger of the two
 * combined sizes during the write.
 */
export type PlannedTagSave = {
  readonly text: string | null;
  readonly finished: string | null;
  readonly bytes: number;
  readonly fits: boolean;
};

/**
 * The tag save one write puts beside the shared text. It names the shared text
 * it replaces and the one written with it, so a load can tell a finished save
 * from a cut one; once the shared text is written, the finished text replaces it.
 * The older values the stored shared text holds always go with the first text:
 * an edit saved without them would let a load offer a value the user already
 * dismissed. The finished text records only the ones the new shared text keeps.
 * When they do not fit, the save does not fit and nothing is written.
 */
export function planTagSave(input: TagSaveInput): PlannedTagSave {
  const hasOlder = Object.keys(input.absorbed).length > 0 || Object.keys(input.kept).length > 0;
  if (!input.needed && !hasOlder) return { text: null, finished: null, bytes: input.sharedBytes, fits: true };
  const pair: DraftPair = { before: draftTextHash(input.current), after: draftTextHash(input.shared) };
  const text = tagSaveEnvelope(input.entriesJson, { pair, absorbed: input.absorbed });
  const finished = pair.before === pair.after ? null : tagSaveEnvelope(input.entriesJson, { pair: finishedPair(pair), absorbed: input.kept });
  const bytes = input.sharedBytes + Math.max(textBytes(text), finished === null ? 0 : textBytes(finished));
  return { text, finished, bytes, fits: bytes <= input.byteLimit };
}
