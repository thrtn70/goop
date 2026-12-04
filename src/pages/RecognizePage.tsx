import { beginRecognizeSession, cancelRecognizeSubmission, clearRecognizeSession, enqueueRecognize, failRecognizeSubmission, refreshRecognizeQueue, retryRecognizePreview, useRecognizeSession } from "@/store/recognizeSession";
import { useWorkspaceOperation } from "@/store/workspaceOperations";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useNavigate } from "react-router-dom";
import { open, save } from "@tauri-apps/plugin-dialog";
import DropZone from "@/features/convert/DropZone";
import RecognizeResultPane from "@/features/recognize/RecognizeResultPane";
import {
  isRecognizable,
  RECOGNIZE_EXTENSIONS,
} from "@/features/recognize/recognizable";
import { api } from "@/ipc/commands";
import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";
import type { IpcLanguagePack } from "@/ipc/commands";
import type { ImageOcrOutput } from "@/types";

// Keep in lockstep with RECOGNIZE_PREVIEW_CHAR_CAP in
// src-tauri/src/commands/pdf.rs. Used only to show a "preview truncated"
// hint; an off-by-a-little mismatch just hides the hint, never breaks.
const PREVIEW_CHAR_CAP = 100_000;

// Only Windows paths use a backslash as a separator; on macOS it can be part
// of a file name.
function basename(p: string): string {
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(p);
  return (windows ? p.replace(/\\/g, "/") : p).split("/").pop() || p;
}

const MAX_LISTED_NAMES = 10;
// handoff_resolve checks at most this many paths per call.
const CHECK_BATCH = 200;

interface DropNote {
  /** Distinct per drop, so a repeated note is announced again. */
  readonly seq: number;
  readonly title: string;
  readonly detail?: string;
  readonly names: readonly string[];
}

/**
 * Which of these paths are regular files now (a folder named like a PDF is
 * not), checked in batches. Rejects if any batch can't be checked.
 */
async function regularFiles(paths: readonly string[]): Promise<string[]> {
  const files: string[] = [];
  for (let at = 0; at < paths.length; at += CHECK_BATCH) {
    const batch = paths.slice(at, at + CHECK_BATCH);
    const resolved = await api.handoff.resolve(batch.map((output_path) => ({ output_path })));
    files.push(...batch.filter((_, i) => (resolved[i]?.paths.length ?? 0) > 0));
  }
  return files;
}

/**
 * Smart "Recognize text" page (v0.2.7). Drop a PDF or an image and goop
 * auto-detects whether to read an existing text layer (fast) or run OCR
 * (scanned docs / images), then shows the recognized text inline with
 * copy + reveal. The detection + routing lives in the backend
 * `recognize_text` orchestrator; this page owns input selection, the
 * output-format + language choices, and the result preview.
 *
 * Single-document by design: multi-image OCR stays in the PDF Studio
 * Image-OCR flow. The explicit Extract-text / OCR ops also remain there
 * for callers who want to force a specific path.
 */
function RecognizePage() {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const navigate = useNavigate();
  const location = useLocation();

  const [input, setInput] = useWorkspaceDraftState<string | null>("RecognizePage.input", null);
  const [outputKind, setOutputKind] = useWorkspaceDraftState<ImageOcrOutput>("RecognizePage.outputKind", "text");
  const [installed, setInstalled] = useState<IpcLanguagePack[]>([]);
  const [lang, setLang] = useWorkspaceDraftState<string>("RecognizePage.lang", "eng");
  const [loadingLangs, setLoadingLangs] = useState<boolean>(true);
  const {phase, result, error, recovery} = useRecognizeSession();
  const { busy: submitting, begin } = useWorkspaceOperation();
  const processing = phase === "running" || phase === "peeking";
  const [languageError, setLanguageError] = useState<string | null>(null);

  // Preload a file when navigated here from a "Recognize text?" chip on
  // another page (it passes the path via router state).
  useEffect(() => {
    const preloaded = (location.state as { recognizeInput?: string } | null)
      ?.recognizeInput;
    if (typeof preloaded === "string" && isRecognizable(preloaded)) {
      clearRecognizeSession();
      setInput(preloaded);
      // Clear the router state so a later back/forward doesn't re-load it.
      navigate(location.pathname, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load installed language packs (same pattern as ImageOcrFlow).
  useEffect(() => {
    let cancelled = false;
    void api.sidecar
      .tessdataInstalled()
      .then((langs) => {
        if (cancelled) return;
        setInstalled(langs);
        if (langs.length > 0 && !langs.some((l) => l.code === lang)) {
          setLang(langs[0].code);
        }
      })
      .catch((e) => {
        if (!cancelled) setLanguageError(formatError(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingLangs(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Recognize reads one file at a time. A drop of several usable files is
  // refused rather than silently using the first; unusable files are named on
  // the page. Only the newest drop or pick may change the source.
  const [dropNote, setNote] = useState<DropNote | null>(null);
  const noteSeq = useRef(0);
  const setDropNote = useCallback((note: Omit<DropNote, "seq"> | null) => {
    setNote(note ? { ...note, seq: ++noteSeq.current } : null);
  }, []);
  // Bumped by each drop, pick and Remove: only the newest may change the source.
  const latestAdd = useRef(0);
  useEffect(() => () => { latestAdd.current++; }, []);
  const addFromPaths = useCallback(async (paths: string[]) => {
    const request = ++latestAdd.current;
    const candidates = paths.filter(isRecognizable);
    let usable: string[];
    try {
      usable = await regularFiles(candidates);
    } catch (e) {
      if (request !== latestAdd.current) return;
      setDropNote({ title: "Couldn't check the dropped files", detail: formatError(e), names: [] });
      return;
    }
    if (request !== latestAdd.current) return;
    const skipped = paths.filter((path) => !usable.includes(path)).map(basename);
    if (usable.length > 1) {
      setDropNote({
        title: "Choose one PDF or image",
        detail: `Recognize reads one file at a time; ${usable.length} were dropped.`,
        names: [],
      });
      return;
    }
    if (usable.length === 0) {
      setDropNote(skipped.length > 0 ? { title: "Choose a PDF or image", detail: "Recognize can't read:", names: skipped } : null);
      return;
    }
    setInput(usable[0]);
    clearRecognizeSession();
    setDropNote(
      skipped.length > 0
        ? { title: `Skipped ${skipped.length} ${skipped.length === 1 ? "file" : "files"} Recognize can't read`, names: skipped }
        : null,
    );
  }, [setInput, setDropNote]);

  const handleBrowse = useCallback(async () => {
    try {
      const picked = await open({
        multiple: false,
        title: "Pick a PDF or image to recognize",
        filters: [{ name: "Documents & images", extensions: RECOGNIZE_EXTENSIONS }],
      });
      if (!picked) return;
      void addFromPaths([picked as string]);
    } catch (e) {
      enqueueToast({
        variant: "error",
        title: "Couldn't open the file picker",
        detail: formatError(e),
      });
    }
  }, [addFromPaths, enqueueToast]);

  async function handleRecognize() {
    if (!input || processing) return;
    const finish = begin();
    if (!finish) return;
    const submitted = {input, outputKind, lang};
    const attempt = beginRecognizeSession(submitted);
    const isText = outputKind === "text";
    const stem = basename(input).replace(/\.[^.]+$/, "");
    try {
      const dest = await save({
        defaultPath: isText ? `${stem}.txt` : `${stem}-recognized.pdf`,
        title: isText ? "Save recognized text" : "Save searchable PDF",
        filters: [
          isText
            ? { name: "Text", extensions: ["txt"] }
            : { name: "PDF", extensions: ["pdf"] },
        ],
      });
      if (!dest) { cancelRecognizeSubmission(attempt); return; }
      await enqueueRecognize(attempt, dest, submitted);
    } catch (e) {
      failRecognizeSubmission(attempt, e);
    } finally {
      finish();
    }
  }

  const canRecognize =
    !!input && !submitting && !processing && installed.length > 0 && !!lang;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-fg">
          Recognize text
        </h2>
        <p className="text-sm text-fg-muted">
          Drop a PDF or image. Goop reads its text — pulling an existing text
          layer when there is one, running OCR when there isn&apos;t — and shows
          the result here to copy or save.
        </p>
      </div>

      <DropZone onFiles={(paths) => void addFromPaths(paths)}>
        <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
          <p className="text-sm text-fg-secondary">
            {input ? "Drop another file to replace, or" : "Drop a PDF or image here, or"}
          </p>
          <button
            type="button"
            onClick={() => void handleBrowse()}
            className="btn-press rounded-md border border-subtle bg-surface-2 px-4 py-2 text-sm font-medium text-fg hover:border-accent/60"
          >
            Pick a file…
          </button>
          <p className="text-xs text-fg-muted">PDF, PNG, JPEG, WebP, BMP, TIFF</p>
        </div>
      </DropZone>

      {/* Always mounted so VoiceOver hears each new note. */}
      <div role="status" aria-label="Dropped files" className="text-xs text-fg-secondary">
        {dropNote && (
          <div key={dropNote.seq} className="mt-1 flex flex-col gap-1">
            <p className="font-medium text-fg">{dropNote.title}</p>
            {dropNote.detail && <p>{dropNote.detail}</p>}
            {dropNote.names.length > 0 && (
              <ul className="flex flex-col gap-0.5">
                {dropNote.names.slice(0, MAX_LISTED_NAMES).map((name, i) => (
                  <li key={`${i}:${name}`} className="break-all">{name}</li>
                ))}
                {dropNote.names.length > MAX_LISTED_NAMES && (
                  <li>and {dropNote.names.length - MAX_LISTED_NAMES} more</li>
                )}
              </ul>
            )}
          </div>
        )}
      </div>

      {input && (
        <div className="flex items-center gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2 text-sm">
          <span className="flex-1 truncate text-fg" title={input}>
            {basename(input)}
          </span>
          <button
            type="button"
            onClick={() => {
              latestAdd.current++;
              setInput(null);
              setDropNote(null);
              clearRecognizeSession();
            }}
            className="btn-press rounded p-1 text-xs text-fg-muted hover:bg-surface-3 hover:text-error"
          >
            Remove
          </button>
        </div>
      )}

      {input && (
        <>
          <fieldset className="flex flex-col gap-2 rounded-md border border-subtle bg-surface-1 p-3">
            <legend className="px-1 text-xs font-medium text-fg-secondary">Output</legend>
            <div className="flex gap-2">
              {([
                ["text", "Text (.txt)"],
                ["searchable_pdf", "Searchable PDF"],
              ] as const).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={outputKind === kind}
                  onClick={() => { if (kind !== outputKind) clearRecognizeSession(); setOutputKind(kind); }}
                  className={`btn-press flex-1 rounded-md border px-3 py-1.5 text-sm transition duration-fast ease-out ${
                    outputKind === kind
                      ? "border-accent bg-accent-subtle text-fg"
                      : "border-subtle bg-surface-2 text-fg-secondary hover:border-accent/60"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-2 rounded-md border border-subtle bg-surface-1 p-3">
            <legend className="px-1 text-xs font-medium text-fg-secondary">Language</legend>
            {loadingLangs ? (
              <p className="text-sm text-fg-muted">Loading installed packs…</p>
            ) : installed.length === 0 ? (
              <p className="text-sm text-fg-muted">
                No language packs installed. Visit{" "}
                <button
                  type="button"
                  onClick={() => navigate("/settings#ocr-languages")}
                  className="text-accent underline hover:no-underline"
                >
                  Settings → OCR Languages
                </button>{" "}
                to add one.
              </p>
            ) : (
              <select
                value={lang}
                onChange={(e) => { clearRecognizeSession(); setLang(e.target.value); }}
                className="rounded-md border border-subtle bg-surface-2 px-3 py-1.5 text-sm text-fg"
              >
                {installed
                  .slice()
                  .sort((a, b) => a.display_name.localeCompare(b.display_name))
                  .map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.display_name}
                      {l.bundled ? " (bundled)" : ""}
                    </option>
                  ))}
              </select>
            )}
          </fieldset>

          <div className="flex items-center gap-3 border-t border-subtle pt-3">
            <button
              type="button"
              disabled={!canRecognize}
              onClick={() => void handleRecognize()}
              className="btn-press rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition duration-fast ease-out enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "Starting…" : processing ? "Recognizing…" : "Recognize text"}
            </button>
            {(error || languageError) && <span className="text-xs text-error">{error || languageError}</span>}
            {recovery === "preview" && <button type="button" onClick={retryRecognizePreview} className="text-sm text-accent">Retry preview</button>}
            {(processing || recovery === "queue") && <button type="button" onClick={() => void refreshRecognizeQueue()} className="text-sm text-accent">Refresh queue</button>}
          </div>
        </>
      )}

      {phase === "done" && result && (
        <RecognizeResultPane
          text={result.text}
          outputPath={result.outputPath}
          truncated={[...result.text].length >= PREVIEW_CHAR_CAP}
        />
      )}
    </div>
  );
}

export default withWorkspaceDrafts(RecognizePage, "recognize");
