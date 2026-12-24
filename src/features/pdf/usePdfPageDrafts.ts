import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import type { PageState } from "./PdfPageCard";

type PageIntent = Omit<PageState, "thumbPath">;
const intentOf = ({ originalPage, deleted, rotation }: PageState): PageIntent => ({ originalPage, deleted, rotation });

function mergePages(intent: PageIntent[], loaded: PageState[]): PageState[] {
  if (loaded.length === 0) return intent.map(page => ({ ...page, thumbPath: null }));
  const fresh = new Map(loaded.map(page => [page.originalPage, page]));
  const retained = intent.flatMap(page => {
    const match = fresh.get(page.originalPage);
    return match ? [{ ...page, thumbPath: match.thumbPath }] : [];
  });
  const seen = new Set(retained.map(page => page.originalPage));
  return [...retained, ...loaded.filter(page => !seen.has(page.originalPage))];
}

/**
 * Keep edits, not thumbnails, while the active route reloads page previews.
 * Loading a PDF's pages is not an edit, so only `setPages` writes the draft.
 * `ready` stays false when the PDF's pages could not be read.
 */
export function usePdfPageDrafts(slot: string) {
  const [intent, setIntent] = useWorkspaceDraftState<PageIntent[]>(slot, []);
  const [loaded, loadPages] = useState<PageState[]>([]);
  const pages = useMemo(() => mergePages(intent, loaded), [intent, loaded]);
  const setPages: Dispatch<SetStateAction<PageState[]>> = useCallback(next => {
    setIntent(current => (typeof next === "function" ? next(mergePages(current, loaded)) : next).map(intentOf));
  }, [setIntent, loaded]);
  return { pages, setPages, loadPages, ready: loaded.length > 0 };
}
