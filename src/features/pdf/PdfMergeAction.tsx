import { save } from "@tauri-apps/plugin-dialog";
import { api, pdfMerge } from "@/ipc/commands";
import PdfRunRow from "./PdfRunRow";
import { stemOf } from "./pdfNames";
import { usePdfPageCount } from "./usePdfPageCount";
import { usePdfRun } from "./usePdfRun";

export default function PdfMergeAction({ files, onDone }: { files: string[]; onDone: () => void }) {
  const { busy, error, setError, run } = usePdfRun("merge", `the merge of ${files.length} PDF${files.length === 1 ? "" : "s"}`, onDone);
  usePdfPageCount(files.length === 1 ? files[0] : null, setError);

  const merge = () => run(async () => {
    const dest = await save({ defaultPath: `${stemOf(files[0])}-merged.pdf`, title: "Save merged PDF" });
    if (!dest) return false;
    await api.pdf.run(pdfMerge(files, dest));
    return true;
  });

  return <PdfRunRow label="Merge PDFs" busy={busy} disabled={files.length === 0} error={error} onRun={() => void merge()} />;
}
