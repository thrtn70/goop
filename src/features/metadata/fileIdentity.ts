import { api } from "@/ipc/commands";
import { SAME_FILES_LIMIT } from "./sameFilesLimit";

/**
 * Whether a path is the same file on disk as one of the files being saved:
 * "none" when it is certainly another file, "uncertain" when Goop couldn't tell,
 * "missing" when nothing exists at the path now. A missing path writes no file
 * today, but a link or file that comes back could make it one of them again.
 */
export type FileMatch = "none" | "same" | "uncertain" | "missing";

/** How long a tag save waits for the backend's answer before calling it uncertain. */
export const SAME_FILES_TIMEOUT_MS = 10_000;

export { SAME_FILES_LIMIT };

const MATCHES: ReadonlySet<unknown> = new Set<FileMatch>(["none", "same", "uncertain", "missing"]);

function uncertain(candidates: readonly string[]): ReadonlyMap<string, FileMatch> {
  return new Map(candidates.map(path => [path, "uncertain" as const]));
}

// The backend's reply, if it answers every candidate in order with a known value.
function answered(reply: unknown, candidates: readonly string[]): ReadonlyMap<string, FileMatch> | null {
  if (!Array.isArray(reply) || reply.length !== candidates.length) return null;
  if (!reply.every(answer => MATCHES.has(answer))) return null;
  return new Map(candidates.map((path, index) => [path, reply[index] as FileMatch]));
}

/**
 * Asks the backend whether each candidate is the same file as any target, once
 * per distinct spelling. Nothing is asked without candidates. More targets or
 * distinct candidates than the backend checks, a failed call, a malformed
 * reply, or no reply within the time limit leaves every candidate uncertain,
 * so the caller holds the save rather than guess.
 */
export async function sameFiles(targets: readonly string[], candidates: readonly string[]): Promise<ReadonlyMap<string, FileMatch>> {
  const asked = [...new Set(candidates)];
  if (asked.length === 0) return new Map();
  if (targets.length > SAME_FILES_LIMIT || asked.length > SAME_FILES_LIMIT) return uncertain(asked);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SAME_FILES_TIMEOUT_MS); });
  try {
    const reply = await Promise.race([api.metadata.sameFiles([...targets], asked), timedOut]);
    return (reply === null ? null : answered(reply, asked)) ?? uncertain(asked);
  } catch {
    return uncertain(asked);
  } finally {
    clearTimeout(timer);
  }
}
