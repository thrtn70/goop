import { save } from "@tauri-apps/plugin-dialog";
import { api, pdfCompress } from "@/ipc/commands";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import type { PdfQuality } from "@/types";
import PdfCompressPicker from "./PdfCompressPicker";
import PdfRunRow from "./PdfRunRow";
import { stemOf } from "./pdfNames";
import { usePdfPageCount } from "./usePdfPageCount";
import { usePdfRun } from "./usePdfRun";

export default function PdfCompressAction({ files, onDone }: { files: string[]; onDone: () => void }) {
  const [quality, setQuality] = useWorkspaceDraftState<PdfQuality>("PdfFlow.quality", "ebook");
  const { busy, error, setError, run } = usePdfRun("compress", onDone);
  usePdfPageCount(files, setError);

  const compress = () => run(async () => {
    const dest = await save({ defaultPath: `${stemOf(files[0])}-compressed.pdf`, title: "Save compressed PDF" });
    if (!dest) return false;
    await api.pdf.run(pdfCompress(files[0], dest, quality));
    return true;
  });

  return (
    <>
      <PdfCompressPicker selected={quality} onSelect={setQuality} />
      <PdfRunRow label="Compress PDF" busy={busy} disabled={false} error={error} onRun={() => void compress()} />
    </>
  );
}
