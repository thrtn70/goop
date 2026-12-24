import { useKeptPdfs } from "@/store/pdfSelection";
import { useWorkspaceDraftEntries, useWorkspaceTool } from "@/store/workspaceDrafts";
import { operationLabel, type PdfOperationKind } from "./PdfOperationPicker";
import { unfinishedOperations } from "./pdfDrafts";
import { displayNames } from "./pdfNames";

const NAMED_PDFS = 3;

/** Why a finished PDF is still loaded. The operation on screen is not one of its other edits. */
export default function PdfKeptNote({ files, selected, op }: { files: string[]; selected: string; op: PdfOperationKind }) {
  const tool = useWorkspaceTool();
  const kept = useKeptPdfs(tool);
  const drafts = useWorkspaceDraftEntries();
  const names = displayNames(files);
  const held = files.filter(path => kept.includes(path)).flatMap(path => {
    const others = unfinishedOperations(drafts, tool, path, files.length === 1).filter(other => path !== selected || other !== op);
    return others.length > 0 ? [`${names.get(path)} (${others.map(operationLabel).join(", ")})`] : [];
  });
  if (held.length === 0) return null;
  return <p>{held.length > NAMED_PDFS ? `Other edits kept for ${held.length} PDFs` : `Other edits kept: ${held.join(", ")}`}</p>;
}
