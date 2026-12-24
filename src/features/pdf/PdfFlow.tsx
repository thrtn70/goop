import { choosePdf, keepPdfs, useSelectedPdf } from "@/store/pdfSelection";
import { clearWorkspaceDrafts, getWorkspaceDraftEntries, retireWorkspaceCompletion, useWorkspaceDraftEntries, useWorkspaceDraftState, useWorkspaceTool, withWorkspaceDrafts, WorkspaceDraftProvider } from "@/store/workspaceDrafts";
import PdfOperationPicker, { type PdfOperationKind } from "./PdfOperationPicker";
import PdfMergeList from "./PdfMergeList";
import PdfMergeAction from "./PdfMergeAction";
import PdfSourceList from "./PdfSourceList";
import PdfSourceOperation, { isSourceOperation, type PdfSourceOperationKind } from "./PdfSourceOperation";
import ImagesToPdfFlow from "./ImagesToPdfFlow";
import ImageOcrFlow from "./ImageOcrFlow";
import PdfKeptNote from "./PdfKeptNote";
import { displayNames } from "./pdfNames";
import { hidesOldSettings, IMAGES_SCOPE, MERGE_SLOTS, OLD_SLOTS, SET_SCOPE, setScope, SOURCE_SCOPE, submittedOldSettings, unfinishedOperations } from "./pdfDrafts";

interface PdfFlowProps {
  files: string[];
  onFilesChanged: (files: string[]) => void;
  /** Receives the finished PDFs that no other unfinished edit needs. */
  onDone: (finished: string[]) => void;
  /** Initial operation. Useful when the host page implies the action
   *  (e.g. CompressPage routes PDFs in here with `compress` preselected). */
  defaultOp?: PdfOperationKind;
}

interface SourceFormProps {
  file: string;
  op: PdfSourceOperationKind;
  /** Older Goop versions kept one PDF's settings under a set of just that PDF. */
  alone: boolean;
  onDone: () => void;
}

function SourceForm({ file, op, alone, onDone }: SourceFormProps) {
  return (
    <WorkspaceDraftProvider legacyScope={alone ? setScope([file]) : undefined}>
      <PdfSourceOperation op={op} file={file} onDone={onDone} />
    </WorkspaceDraftProvider>
  );
}

const SourceOperation = withWorkspaceDrafts(SourceForm, undefined, props => [props.op]);
const MergeOperation = withWorkspaceDrafts(PdfMergeAction, undefined, props => setScope(props.files), MERGE_SLOTS);

// Images to PDF and image OCR take their own images as input, so finishing one
// must not retire the PDFs loaded in the host page.
function keepHostPdfs(): void {}

export default function PdfFlow({ files, onFilesChanged, onDone, defaultOp = "merge" }: PdfFlowProps) {
  const tool = useWorkspaceTool();
  const [op, setOp] = useWorkspaceDraftState<PdfOperationKind>("PdfFlow.op", defaultOp, setScope(files));
  const selected = useSelectedPdf(tool, files);
  const alone = files.length === 1;
  // A form keeps the finish from the render it submitted, so these are the submitted drafts.
  const submitted = useWorkspaceDraftEntries();
  const remove = (path: string) => onFilesChanged(files.filter(file => file !== path));

  function chooseOperation(next: PdfOperationKind) {
    if (next === op) return;
    retireWorkspaceCompletion(tool, [SET_SCOPE]);
    retireWorkspaceCompletion(tool, [SOURCE_SCOPE]);
    setOp(next);
  }

  function reorder(next: string[]) {
    choosePdf(tool, selected);
    onFilesChanged(next);
  }

  function finish(finished: string[]) {
    const drafts = getWorkspaceDraftEntries();
    const stay = finished.filter(path => unfinishedOperations(drafts, tool, path, alone).length > 0);
    keepPdfs(tool, finished, stay);
    const leave = finished.filter(path => !stay.includes(path));
    leave.filter(path => !hidesOldSettings(drafts, tool, path)).forEach(path => clearWorkspaceDrafts(tool, [SOURCE_SCOPE, path]));
    onDone(leave);
  }

  function finishSource(done: PdfSourceOperationKind) {
    const old = setScope([selected]);
    if (alone) clearWorkspaceDrafts(tool, old, ["PdfFlow.op", ...OLD_SLOTS[done]]);
    else if (submittedOldSettings(submitted, tool, selected, done)) clearWorkspaceDrafts(tool, old, OLD_SLOTS[done]);
    finish([selected]);
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      <div className="text-xs text-fg-muted">
        {files.length} PDF{files.length !== 1 ? "s" : ""}
      </div>

      {op === "merge" ? (
        <PdfMergeList files={files} onReorder={reorder} onRemove={remove} />
      ) : (
        <PdfSourceList files={files} selected={selected} onSelect={path => choosePdf(tool, path)} onRemove={remove} />
      )}

      <div className="flex flex-col gap-1 text-xs text-fg-secondary" role="status">
        <p>{op === "merge"
          ? "Merges every PDF in this order"
          : isSourceOperation(op)
            ? `Applies to ${displayNames(files).get(selected) ?? ""}`
            : "Uses the images you pick below, not the PDFs above"}</p>
        <PdfKeptNote files={files} selected={selected} op={op} />
      </div>

      <div className="mt-2">
        <PdfOperationPicker selected={op} onSelect={chooseOperation} />
      </div>

      {op === "merge" && <MergeOperation files={files} onDone={() => finish(files)} />}
      {(op === "images_to_pdf" || op === "image_ocr") && (
        <WorkspaceDraftProvider scope={[IMAGES_SCOPE]} legacyScope={setScope(files)}>
          {op === "images_to_pdf" ? <ImagesToPdfFlow onDone={keepHostPdfs} /> : <ImageOcrFlow onDone={keepHostPdfs} />}
        </WorkspaceDraftProvider>
      )}
      {selected !== "" && isSourceOperation(op) && (
        <WorkspaceDraftProvider key={selected} scope={[SOURCE_SCOPE, selected]} sourcePaths={[selected]}>
          <SourceOperation file={selected} op={op} alone={alone} onDone={() => finishSource(op)} />
        </WorkspaceDraftProvider>
      )}
    </div>
  );
}
