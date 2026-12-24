import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, pdfSplit } from "@/ipc/commands";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import type { PageRange } from "@/types";
import PdfRunRow from "./PdfRunRow";
import PdfSplitEditor from "./PdfSplitEditor";
import { basename } from "./pdfNames";
import { usePdfPageCount } from "./usePdfPageCount";
import { usePdfRun } from "./usePdfRun";

export default function PdfSplitAction({ file, onDone }: { file: string; onDone: () => void }) {
  const [ranges, setRanges] = useWorkspaceDraftState<PageRange[]>("PdfFlow.ranges", []);
  const [rangesValid, setRangesValid] = useState(false);
  const { busy, error, setError, run } = usePdfRun("split", basename(file), onDone);
  const totalPages = usePdfPageCount(file, setError);

  const split = () => run(async () => {
    const dir = await open({ directory: true, title: "Choose output folder" });
    if (typeof dir !== "string") return false;
    await api.pdf.run(pdfSplit(file, ranges, dir));
    return true;
  });

  return (
    <>
      <PdfSplitEditor totalPages={totalPages} ranges={ranges} onChange={setRanges} onValidityChange={setRangesValid} />
      <PdfRunRow
        label="Split PDF"
        busy={busy}
        disabled={ranges.length === 0 || !rangesValid || totalPages === 0}
        error={error}
        onRun={() => void split()}
      />
    </>
  );
}
