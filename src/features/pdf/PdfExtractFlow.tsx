import { useWorkspaceOutcomeState } from "@/store/workspaceOutcomes";
import { useWorkspaceOperation } from "@/store/workspaceOperations";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api, pdfExtractPages } from "@/ipc/commands";
import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";
import PdfSplitEditor from "./PdfSplitEditor";
import type { PageRange } from "@/types";
import { usePdfFailure } from "./usePdfFailure";

interface PdfExtractFlowProps {
  file: string;
  onDone: () => void;
}

function basename(p: string): string {
  return p.replace(/\\/g, "/").split("/").pop() ?? p;
}

function stemOf(p: string): string {
  const name = basename(p);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function PdfExtractFlow({ file, onDone }: PdfExtractFlowProps) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  // A page count belongs to the PDF it was read from; a newer file has none
  // until its own probe returns.
  const [pageCount, setPageCount] = useState<{ path: string; pages: number } | null>(null);
  const totalPages = pageCount?.path === file ? pageCount.pages : 0;
  const [ranges, setRanges] = useWorkspaceDraftState<PageRange[]>("PdfExtractFlow.ranges", []);
  const [rangesValid, setRangesValid] = useState(false);
  const { busy, begin } = useWorkspaceOperation();
  const [error, setError] = useWorkspaceOutcomeState<string | null>("PdfExtractFlow.error", null);
  const fail = usePdfFailure(basename(file), setError);

  useEffect(() => {
    let cancelled = false;
    // Each file reads its own count, even when it returns to one probed before.
    setPageCount(null);
    void api.pdf
      .probe(file)
      .then((r) => {
        if (!cancelled) setPageCount({ path: file, pages: Number(r.pages) });
      })
      .catch((e) => {
        if (!cancelled) setError(formatError(e));
      });
    return () => {
      cancelled = true;
    };
  }, [file, setError]);

  // Valid text needs the page count, so this also waits for the probe.
  const canApply = ranges.length > 0 && rangesValid && totalPages > 0 && !busy;

  async function handleApply() {
    if (!canApply) return;
    const finish = begin();
    if (!finish) return;
    setError(null);
    try {
      const dest = await save({
        defaultPath: `${stemOf(file)}-extracted.pdf`,
        title: "Save extracted PDF",
      });
      if (!dest) {
        return;
      }
      await api.pdf.run(pdfExtractPages(file, ranges, dest));
      enqueueToast({ variant: "success", title: "PDF extract queued" });
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      finish();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <PdfSplitEditor totalPages={totalPages} ranges={ranges} onChange={setRanges} onValidityChange={setRangesValid} />
      <div className="flex items-center gap-3 border-t border-subtle pt-3">
        <button
          type="button"
          disabled={!canApply}
          onClick={() => void handleApply()}
          className="btn-press rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition duration-fast ease-out enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Saving…" : "Extract to single PDF"}
        </button>
        {error && <span className="text-xs text-error">{error}</span>}
      </div>
    </div>
  );
}

export default withWorkspaceDrafts(PdfExtractFlow, undefined, props => ["PdfExtractFlow", props.file]);
