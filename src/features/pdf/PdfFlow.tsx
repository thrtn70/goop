import { clearWorkspaceDrafts, useWorkspaceDraftState, useWorkspaceTool, withWorkspaceDrafts, WorkspaceDraftProvider } from "@/store/workspaceDrafts";
import { useEffect } from "react";
import PdfOperationPicker, { type PdfOperationKind } from "./PdfOperationPicker";
import PdfMergeList from "./PdfMergeList";
import PdfMergeAction from "./PdfMergeAction";
import PdfSourceOperation, { isSourceOperation } from "./PdfSourceOperation";
import ImagesToPdfFlow from "./ImagesToPdfFlow";
import ImageOcrFlow from "./ImageOcrFlow";
import { basename } from "./pdfNames";

// One draft scope per loaded PDF set, and one per PDF and operation.
const SET_SCOPE = "pdf";
const SOURCE_SCOPE = "pdf-source";

interface PdfFlowProps {
  files: string[];
  onFilesChanged: (files: string[]) => void;
  onDone: () => void;
  /** Initial operation. Useful when the host page implies the action
   *  (e.g. CompressPage routes PDFs in here with `compress` preselected). */
  defaultOp?: PdfOperationKind;
}

// Images to PDF and image OCR take their own images as input, so finishing one
// must not retire the PDFs loaded in the host page.
function keepHostPdfs(): void {}

function PdfFlow({
  files,
  onFilesChanged,
  onDone,
  defaultOp = "merge",
}: PdfFlowProps) {
  const tool = useWorkspaceTool();
  // Resolve the initial op against the multi-file constraint so a host page
  // that requests `compress` for two PDFs doesn't silently flip to `merge`
  // on the first render via the auto-switch effect below. images_to_pdf
  // and image_ocr accept multi-file (in fact they ignore any dropped PDFs
  // and use their own image picker), so they're treated alongside merge.
  const initialOp: PdfOperationKind =
    files.length > 1 && isSourceOperation(defaultOp) ? "merge" : defaultOp;
  const [op, setOp] = useWorkspaceDraftState<PdfOperationKind>("PdfFlow.op", initialOp);
  const multiFile = files.length > 1;

  // Auto-switch operation when the file count changes so we never land in
  // an illegal state. merge / images_to_pdf / image_ocr accept multi-file
  // selections; everything else needs a single PDF.
  useEffect(() => {
    if (multiFile && isSourceOperation(op)) setOp("merge");
  }, [multiFile, op, setOp]);

  return (
    <div className="flex flex-col gap-4 p-3">
      <div className="text-xs text-fg-muted">
        {files.length} PDF{files.length !== 1 ? "s" : ""}
      </div>

      {op === "merge" ? (
        <PdfMergeList
          files={files}
          onReorder={onFilesChanged}
          onRemove={(p) => onFilesChanged(files.filter((f) => f !== p))}
        />
      ) : (
        <ul className="flex flex-col gap-1 text-sm text-fg-secondary">
          {files.map((p) => (
            <li
              key={p}
              className="flex items-center gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2"
            >
              <span className="flex-1 truncate text-fg" title={p}>
                {basename(p)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-2">
        <PdfOperationPicker selected={op} onSelect={setOp} multiFile={multiFile} />
      </div>

      {op === "merge" && <PdfMergeAction files={files} onDone={onDone} />}
      {op === "images_to_pdf" && <ImagesToPdfFlow onDone={keepHostPdfs} />}
      {op === "image_ocr" && <ImageOcrFlow onDone={keepHostPdfs} />}
      {files.length === 1 && isSourceOperation(op) && (
        <WorkspaceDraftProvider
          tool={tool}
          scope={[SOURCE_SCOPE, files[0], op]}
          sourcePaths={files}
          legacyScope={[SET_SCOPE, files[0]]}
        >
          <PdfSourceOperation op={op} files={files} onDone={onDone} />
        </WorkspaceDraftProvider>
      )}
    </div>
  );
}

const SetScopedPdfFlow = withWorkspaceDrafts(PdfFlow, undefined, props => [SET_SCOPE, ...props.files.slice().sort()]);

export default function PdfFlowHost(props: PdfFlowProps) {
  const tool = useWorkspaceTool();
  const { files, onDone } = props;
  const finishSource = () => {
    if (files.length === 1) clearWorkspaceDrafts(tool, [SOURCE_SCOPE, files[0]]);
    onDone();
  };
  return <SetScopedPdfFlow {...props} onDone={finishSource} />;
}
