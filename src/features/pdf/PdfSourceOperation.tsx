import type { PdfOperationKind } from "./PdfOperationPicker";
import PdfSplitAction from "./PdfSplitAction";
import PdfCompressAction from "./PdfCompressAction";
import PdfReorderFlow from "./PdfReorderFlow";
import PdfDeleteFlow from "./PdfDeleteFlow";
import PdfRotateFlow from "./PdfRotateFlow";
import PdfExtractFlow from "./PdfExtractFlow";
import PdfInsertBlankFlow from "./PdfInsertBlankFlow";
import PdfMetadataForm from "./PdfMetadataForm";
import PdfTextExtractFlow from "./PdfTextExtractFlow";
import PdfToImagesFlow from "./PdfToImagesFlow";
import PdfOcrFlow from "./PdfOcrFlow";

export type PdfSourceOperationKind = Exclude<PdfOperationKind, "merge" | "images_to_pdf" | "image_ocr">;

export const isSourceOperation = (op: PdfOperationKind): op is PdfSourceOperationKind =>
  op !== "merge" && op !== "images_to_pdf" && op !== "image_ocr";

interface PdfSourceOperationProps {
  op: PdfSourceOperationKind;
  file: string;
  onDone: () => void;
}

export default function PdfSourceOperation({ op, file, onDone }: PdfSourceOperationProps) {
  switch (op) {
    case "split": return <PdfSplitAction file={file} onDone={onDone} />;
    case "compress": return <PdfCompressAction file={file} onDone={onDone} />;
    case "reorder": return <PdfReorderFlow file={file} onDone={onDone} />;
    case "delete_pages": return <PdfDeleteFlow file={file} onDone={onDone} />;
    case "rotate": return <PdfRotateFlow file={file} onDone={onDone} />;
    case "extract_pages": return <PdfExtractFlow file={file} onDone={onDone} />;
    case "insert_blank": return <PdfInsertBlankFlow file={file} onDone={onDone} />;
    case "set_metadata": return <PdfMetadataForm file={file} onDone={onDone} />;
    case "extract_text": return <PdfTextExtractFlow file={file} onDone={onDone} />;
    case "extract_images": return <PdfToImagesFlow file={file} onDone={onDone} />;
    case "pdf_ocr": return <PdfOcrFlow file={file} onDone={onDone} />;
  }
}
