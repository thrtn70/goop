import type { Toast, TrashOutcome } from "@/store/appStore";

type TrashToast = Pick<Toast, "variant" | "title" | "detail" | "announceAssertively">;

const DONE = { variant: "info" } as const;
// Announced like an error: VoiceOver can leave a polite message unspoken (see Toast).
const DONE_IN_PART = { variant: "warning", announceAssertively: true } as const;

const failedNote = (failed: number) => `Could not move ${failed} item${failed === 1 ? "" : "s"} to Trash.`;

function historyNote(error: string | null): string {
  if (error === null) return "";
  const note = `History couldn't be updated: ${error}`;
  return /[.!?…]$/.test(note) ? note : `${note}.`;
}

/** What to say after Move to Trash on one item. */
export function trashToast({ moved, failed, historyError }: TrashOutcome): TrashToast {
  if (moved === 0) return { variant: "error", title: "Couldn't move to Trash", detail: failedNote(failed) };
  return {
    ...(historyError === null ? DONE : DONE_IN_PART),
    title: "Moved to Trash",
    detail: historyNote(historyError) || undefined,
  };
}

/**
 * What to say after Move to Trash on a selection, `skipped` of whose items had
 * no file. Only files that moved are said to have moved. What went wrong comes
 * first in the detail, which a toast cuts to one line.
 */
export function bulkTrashToast({ moved, failed, historyError }: TrashOutcome, skipped: number): TrashToast {
  const detail =
    [
      moved === 0 ? failedNote(failed) : "",
      historyNote(historyError),
      skipped > 0 ? `Skipped ${skipped} with no file.` : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  if (moved === 0) return { variant: "error", title: "Trash failed", detail };
  return {
    ...(failed > 0 || historyError !== null ? DONE_IN_PART : DONE),
    title: failed > 0 ? `${moved} moved to Trash, ${failed} couldn't be moved` : `${moved} moved to Trash`,
    detail,
  };
}
