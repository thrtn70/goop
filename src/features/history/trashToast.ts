import type { Toast, TrashOutcome } from "@/store/appStore";

type TrashToast = Pick<Toast, "variant" | "title" | "detail">;

const failedNote = (failed: number) => `Could not move ${failed} item${failed === 1 ? "" : "s"} to Trash.`;
const historyNote = (error: string | null) => (error === null ? "" : `History couldn't be updated: ${error}`);

/** What to say after Move to Trash on one item. */
export function trashToast({ moved, failed, historyError }: TrashOutcome): TrashToast {
  if (moved === 0) return { variant: "error", title: "Couldn't move to Trash", detail: failedNote(failed) };
  return {
    variant: historyError === null ? "info" : "warning",
    title: "Moved to Trash",
    detail: historyNote(historyError) || undefined,
  };
}

/**
 * What to say after Move to Trash on a selection, `skipped` of whose items had
 * no file. Only files that moved are said to have moved.
 */
export function bulkTrashToast({ moved, failed, historyError }: TrashOutcome, skipped: number): TrashToast {
  const detail =
    [
      moved === 0 ? failedNote(failed) : "",
      skipped > 0 ? `Skipped ${skipped} with no file.` : "",
      historyNote(historyError),
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  if (moved === 0) return { variant: "error", title: "Trash failed", detail };
  return {
    variant: failed > 0 || historyError !== null ? "warning" : "info",
    title: failed > 0 ? `${moved} moved to Trash, ${failed} couldn't be moved` : `${moved} moved to Trash`,
    detail,
  };
}
