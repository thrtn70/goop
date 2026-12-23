import { useEffect } from "react";
import { clearWorkspaceDraftSlots, useWorkspaceDraftEntries, type WorkspaceTool } from "@/store/workspaceDrafts";

const OPERATION_SLOT = "PdfFlow.op";

/** The chosen operation outlives each PDF, so it goes once the last one leaves. */
export function usePdfOperationReset(tool: WorkspaceTool, pdfs: readonly string[]) {
  const saved = JSON.stringify([tool, OPERATION_SLOT]) in useWorkspaceDraftEntries();
  const leftOver = saved && pdfs.length === 0;
  useEffect(() => {
    if (leftOver) clearWorkspaceDraftSlots(tool, [], [OPERATION_SLOT]);
  }, [leftOver, tool]);
}
