import { choosePdf, useSelectedPdf } from "@/store/pdfSelection";
import { clearWorkspaceDrafts, retireWorkspaceCompletion, useWorkspaceDraftState, useWorkspaceTool, withWorkspaceDrafts, WorkspaceDraftProvider } from "@/store/workspaceDrafts";
import PdfOperationPicker, { type PdfOperationKind } from "./PdfOperationPicker";
import PdfMergeList from "./PdfMergeList";
import PdfMergeAction from "./PdfMergeAction";
import PdfSourceList from "./PdfSourceList";
import PdfSourceOperation, { isSourceOperation, type PdfSourceOperationKind } from "./PdfSourceOperation";
import ImagesToPdfFlow from "./ImagesToPdfFlow";
import ImageOcrFlow from "./ImageOcrFlow";
import { displayNames } from "./pdfNames";

// Merge settings belong to the loaded set, page settings to one PDF and
// operation, and the image operations to neither.
const SET_SCOPE = "pdf";
const SOURCE_SCOPE = "pdf-source";
const IMAGES_SCOPE = "pdf-images";
// The slots the PDF forms own in a set scope older Goop versions shared with the image forms.
const PDF_SLOTS = ["Pdf"];

const setScope = (files: readonly string[]) => [SET_SCOPE, ...[...files].sort()];

interface PdfFlowProps {
  files: string[];
  onFilesChanged: (files: string[]) => void;
  /** Receives the PDFs the finished operation was given. */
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
    <WorkspaceDraftProvider scope={[op]} legacyScope={alone ? setScope([file]) : undefined}>
      <PdfSourceOperation op={op} file={file} onDone={onDone} />
    </WorkspaceDraftProvider>
  );
}

const SourceOperation = withWorkspaceDrafts(SourceForm, undefined, props => [SOURCE_SCOPE, props.file]);
const MergeOperation = withWorkspaceDrafts(PdfMergeAction, undefined, props => setScope(props.files), PDF_SLOTS);

// Images to PDF and image OCR take their own images as input, so finishing one
// must not retire the PDFs loaded in the host page.
function keepHostPdfs(): void {}

export default function PdfFlow({ files, onFilesChanged, onDone, defaultOp = "merge" }: PdfFlowProps) {
  const tool = useWorkspaceTool();
  const [op, setOp] = useWorkspaceDraftState<PdfOperationKind>("PdfFlow.op", defaultOp, setScope(files));
  const selected = useSelectedPdf(tool, files);
  const alone = files.length === 1;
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

  function finishSource() {
    if (alone) clearWorkspaceDrafts(tool, setScope([selected]), PDF_SLOTS);
    onDone([selected]);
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

      <p className="text-xs text-fg-secondary" role="status">
        {op === "merge"
          ? "Merges every PDF in this order"
          : isSourceOperation(op)
            ? `Applies to ${displayNames(files).get(selected) ?? ""}`
            : "Uses the images you pick below, not the PDFs above"}
      </p>

      <div className="mt-2">
        <PdfOperationPicker selected={op} onSelect={chooseOperation} />
      </div>

      {op === "merge" && <MergeOperation files={files} onDone={() => onDone(files)} />}
      {(op === "images_to_pdf" || op === "image_ocr") && (
        <WorkspaceDraftProvider scope={[IMAGES_SCOPE]} legacyScope={setScope(files)}>
          {op === "images_to_pdf" ? <ImagesToPdfFlow onDone={keepHostPdfs} /> : <ImageOcrFlow onDone={keepHostPdfs} />}
        </WorkspaceDraftProvider>
      )}
      {selected !== "" && isSourceOperation(op) && (
        <SourceOperation key={selected} file={selected} op={op} alone={alone} onDone={finishSource} />
      )}
    </div>
  );
}
