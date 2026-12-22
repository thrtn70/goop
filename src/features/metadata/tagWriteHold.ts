import type { TagWriteHold } from "@/store/workspaceDrafts";

/**
 * Why a tag save was held: the stored drafts' own reasons, the files or their
 * edits changed while Goop checked ("changed"), or a save in the queue may
 * still write one of the files ("queue").
 */
export type TagSaveHold = TagWriteHold | "changed" | "queue";

/** A held tag save, kept as its reason so the message can follow what is on screen. */
export interface TagSaveHeld {
  readonly kind: TagSaveHold;
  readonly files: number;
}

/** What a tag save says while a save in the queue may still write one of its files. */
export const QUEUE_HOLD = "Wait for the earlier tag save in the queue to finish, then try again.";

/**
 * What a tag save says when it waits: the shared drafts still hold an older
 * tag value an older Goop would send over the file, and they can't be saved
 * without it yet; the files changed while Goop checked; or the queue may still
 * write them. A full save points to Forget only when Forget is shown, and
 * drafts Goop couldn't check point to Try again only when Try again is shown.
 * Null when the save can go ahead.
 */
export function tagWriteHeld(hold: TagSaveHold, files: number, forgetAvailable: boolean, retryAvailable: boolean): string;
export function tagWriteHeld(hold: TagSaveHold | null, files: number, forgetAvailable: boolean, retryAvailable: boolean): string | null;
export function tagWriteHeld(hold: TagSaveHold | null, files: number, forgetAvailable: boolean, retryAvailable: boolean): string | null {
  if (hold === null) return null;
  const one = files === 1;
  const target = one ? "this file" : "these files";
  switch (hold) {
    case "queue":
      return QUEUE_HOLD;
    case "changed":
      return `These tags weren't saved. ${one ? "This file or its edits" : "These files or their edits"} changed while Goop was checking. Check the tags, then save again.`;
    case "unverified": {
      const next = retryAvailable
        ? "Use Try again in the notice about unfinished edits, then save again."
        : "Save again once unfinished edits are saved for restart.";
      return `These tags weren't saved. Goop couldn't check the unfinished edits saved for restart, so an older Goop could still put earlier tag edits back over ${target}. ${next}`;
    }
    case "full":
      return forgetAvailable
        ? `These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over ${target}. Forget edits from earlier sessions or finish other edits, then try again.`
        : `These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over ${target}. Copy long edits somewhere safe, then shorten them or finish other edits, and try again.`;
    case "unchecked":
      return one
        ? "These tags weren't saved. Goop couldn't check whether this file is the same as one with older tag edits, so an older Goop could still put those edits back over it. Try again."
        : "These tags weren't saved. Goop couldn't check whether these files are the same as ones with older tag edits, so an older Goop could still put those edits back over them. Try again.";
    case "elsewhere":
      return `These tags weren't saved. Unfinished edits were changed outside this window, so an older Goop could still put earlier tag edits back over ${target}. Finish or discard those tag edits there, then try again.`;
    case "stale":
    case "unreadable":
      return `These tags weren't saved. Unfinished edits can't be saved right now, so an older Goop could still put earlier tag edits back over ${target}. Try again once unfinished edits are saved.`;
  }
}
