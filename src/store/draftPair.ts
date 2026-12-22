/**
 * The tag save records which shared save it was written with, so a load can
 * tell a finished save from one that another Goop (such as 0.3.12) may have
 * followed, and from one cut between the two keys where nothing else could.
 */
export type DraftPair = { readonly before: string; readonly after: string };
export type PairStatus = "complete" | "half" | "foreign";

const HASH_DIGITS = 14;
const MISSING = "-";
const HASH_FORM = new RegExp(`^[0-9a-f]{${HASH_DIGITS}}$`);

/** Whether a stored value has the form draftTextHash gives; "-", a missing save, only where one may be named. */
export function isDraftHash(value: unknown, missingAllowed = false): value is string {
  return typeof value === "string" && (HASH_FORM.test(value) || (missingAllowed && value === MISSING));
}

// cyrb53 (public domain): a fast 53-bit string hash. It only tells saves
// apart; nothing depends on it resisting a deliberate collision.
function cyrb53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A short fingerprint of a stored text; a missing save is "-". */
export function draftTextHash(text: string | null): string {
  return text === null ? MISSING : cyrb53(text).toString(16).padStart(HASH_DIGITS, "0");
}

/**
 * The pair a tag save keeps once its shared write has landed. It forgets the
 * text that write replaced: from then on only the text it wrote is its own.
 */
export function finishedPair(pair: DraftPair): DraftPair {
  return { before: pair.after, after: pair.after };
}

/**
 * How the stored shared text relates to the tag save's pair: the text that
 * write produced (complete), still no shared save where the write found none
 * (half), or anything else (foreign). A stored text equal to the one the write
 * replaced is foreign too: an older Goop can write that same text again (0.3.12
 * does after a Clear), so it cannot show the write was only cut short. No older
 * Goop removes the shared save, so a missing one can.
 */
export function pairStatus(sharedRaw: string | null, pair: DraftPair | undefined): PairStatus {
  if (pair === undefined) return "foreign";
  const stored = draftTextHash(sharedRaw);
  if (stored === pair.after) return "complete";
  return stored === MISSING && pair.before === MISSING ? "half" : "foreign";
}
