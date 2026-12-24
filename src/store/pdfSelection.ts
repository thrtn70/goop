import { create } from "zustand";
import { subscribeWorkspaceRetirement, type WorkspaceTool } from "./workspaceDrafts";

// Session-only: older Goop versions refuse a whole draft save that holds a slot they do not know.
const usePdfSelection = create<{ paths: Partial<Record<WorkspaceTool, string>> }>(() => ({ paths: {} }));

export function choosePdf(tool: WorkspaceTool, path: string) {
  usePdfSelection.setState(state => ({ paths: { ...state.paths, [tool]: path } }));
}

/** Adding or handing over PDFs selects the last of them, also when it was already loaded. */
export function chooseLastPdf(tool: WorkspaceTool, paths: readonly string[]) {
  if (paths.length > 0) choosePdf(tool, paths[paths.length - 1]);
}

/** The chosen PDF while it is loaded, otherwise the newest one. */
export function useSelectedPdf(tool: WorkspaceTool, files: readonly string[]): string {
  const chosen = usePdfSelection(state => state.paths[tool]);
  return chosen !== undefined && files.includes(chosen) ? chosen : files[files.length - 1] ?? "";
}

subscribeWorkspaceRetirement(event => {
  if (!event.tool) usePdfSelection.setState({ paths: {} });
});
