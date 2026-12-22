import { useEffect } from "react";
import { draftTextsKnown, useDraftForgetAvailable, useDraftPersistence, useDraftRetryAvailable } from "@/store/workspaceDrafts";
import { useWorkspaceOutcomeState } from "@/store/workspaceOutcomes";
import { tagWriteHeld, type TagSaveHeld } from "./tagWriteHold";

/** A tag form's last save outcome: nothing, an error text, or a hold. */
export type TagSaveOutcome = string | TagSaveHeld | null;

const holdOf = (outcome: TagSaveOutcome) => (outcome !== null && typeof outcome === "object" ? outcome.kind : null);

/**
 * A tag form's last save outcome and the text it shows. A hold's text is
 * worked out each time it shows, so its advice names only what is on screen
 * now. A hold for drafts too large to save goes once they fit, and one for
 * drafts Goop couldn't check goes once they are saved and both stored texts
 * are known, so the next Save can check them.
 */
export function useTagSaveOutcome(slot: string): [string | null, (outcome: TagSaveOutcome) => void] {
  const [outcome, setOutcome] = useWorkspaceOutcomeState<TagSaveOutcome>(slot, null);
  const forgetAvailable = useDraftForgetAvailable();
  const retryAvailable = useDraftRetryAvailable();
  const persistence = useDraftPersistence().kind;
  const hold = holdOf(outcome);
  const settled = (hold === "full" && persistence !== "full") || (hold === "unverified" && persistence === "ok" && draftTextsKnown());
  useEffect(() => {
    if (settled) setOutcome(null);
  }, [settled, setOutcome]);
  if (outcome === null || settled) return [null, setOutcome];
  if (typeof outcome === "string") return [outcome, setOutcome];
  return [tagWriteHeld(outcome.kind, outcome.files, forgetAvailable, retryAvailable), setOutcome];
}
