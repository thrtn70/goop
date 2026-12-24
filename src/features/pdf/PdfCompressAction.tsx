import { save } from "@tauri-apps/plugin-dialog";
import { api, pdfCompress } from "@/ipc/commands";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import type { PdfQuality } from "@/types";
import PdfCompressPicker from "./PdfCompressPicker";
import PdfRunRow from "./PdfRunRow";
import { DEFAULT_QUALITY } from "./pdfDrafts";
import { basename, stemOf } from "./pdfNames";
import { usePdfPageCount } from "./usePdfPageCount";
import { usePdfRun } from "./usePdfRun";

export default function PdfCompressAction({ file, onDone }: { file: string; onDone: () => void }) {
  const [quality, setQuality] = useWorkspaceDraftState<PdfQuality>("PdfFlow.quality", DEFAULT_QUALITY);
  const { busy, error, setError, run } = usePdfRun("compress", basename(file), onDone);
  usePdfPageCount(file, setError);

  const compress = () => run(async () => {
    const dest = await save({ defaultPath: `${stemOf(file)}-compressed.pdf`, title: "Save compressed PDF" });
    if (!dest) return false;
    await api.pdf.run(pdfCompress(file, dest, quality));
    return true;
  });

  return (
    <>
      <PdfCompressPicker selected={quality} onSelect={setQuality} />
      <PdfRunRow label="Compress PDF" busy={busy} disabled={false} error={error} onRun={() => void compress()} />
    </>
  );
}
