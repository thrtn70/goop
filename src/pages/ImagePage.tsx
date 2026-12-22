import { forgetWorkspaceSource, retireWorkspaceCompletion, retireWorkspaceSource } from "@/store/workspaceDrafts";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import { useCallback, useMemo } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import DropNote, { skippedNote, useDropNote } from "@/features/convert/DropNote";
import DropZone from "@/features/convert/DropZone";
import { fileName } from "@/features/metadata/pathNames";
import ImageOperationPicker, {
  type ImageOperationKind,
} from "@/features/image/ImageOperationPicker";
import ImageRotateFlow from "@/features/image/ImageRotateFlow";
import ImageResizeFlow from "@/features/image/ImageResizeFlow";
import ImageCropFlow from "@/features/image/ImageCropFlow";
import ImageWatermarkFlow from "@/features/image/ImageWatermarkFlow";
import ImageRecompressFlow from "@/features/image/ImageRecompressFlow";
import ImageAppIconFlow from "@/features/image/ImageAppIconFlow";
import RecognizeChip from "@/features/recognize/RecognizeChip";
import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";
import { chooseImage, forgetImageChoice, useImageSelection } from "@/store/imageSelection";

// Extensions accepted by the Image Workshop ops (rotate/resize/crop/
// watermark/recompress/appicon). Subset of ImagesToPdfFlow's filter —
// that flow also accepts `ico` and `hdr` for PDF page composition,
// but those formats aren't meaningful inputs for image-editing ops.
const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "bmp",
  "gif",
  "tiff",
  "tif",
  "avif",
  "jxl",
  "heic",
  "heif",
];

function isImage(p: string): boolean {
  const dot = p.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXTENSIONS.includes(p.slice(dot + 1).toLowerCase());
}

function basename(p: string): string {
  return p.replace(/\\/g, "/").split("/").pop() ?? p;
}

function displayNames(files: readonly string[]): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const p of files) counts.set(basename(p), (counts.get(basename(p)) ?? 0) + 1);
  return new Map(files.map(p => [p, (counts.get(basename(p)) ?? 0) > 1 ? p : basename(p)]));
}

/**
 * Image Workshop landing page. Owns the file list, the selected image and the
 * operation; the per-op flow component (rotate, resize, etc.)
 * owns the operation-specific form + Apply button. Mirrors the same
 * "page owns inputs, flow owns submit" split that `PdfFlow` uses, so
 * the two routes stay structurally similar.
 *
 * v0.2.5 Phase 4 ships Rotate + Resize. Phases 5–7 fill in Crop,
 * Watermark, Recompress, AppIcon; the picker greys them out with a
 * "soon" badge in the meantime.
 */
function ImagePage() {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const [files, setFiles] = useWorkspaceDraftState<string[]>("ImagePage.files", []);
  const [op, setOp] = useWorkspaceDraftState<ImageOperationKind>("ImagePage.op", "rotate");
  const chosen = useImageSelection(state => state.path);
  // With no choice this session, such as after a restart, the newest image stands in.
  const selected = chosen !== null && files.includes(chosen) ? chosen : files[files.length - 1] ?? "";
  const names = useMemo(() => displayNames(files), [files]);

  const [dropNote, setDropNote] = useDropNote();
  const addPaths = useCallback((paths: string[]) => {
    setDropNote(skippedNote(paths.filter((p) => !isImage(p)).map(fileName), "Image Workshop"));
    const fresh = paths.filter(isImage);
    if (fresh.length === 0) return;
    let added = false;
    // The draft setter runs this against the current list, even from a drop listener bound at mount.
    setFiles((prev) => {
      const existing = new Set(prev);
      const next = [...prev, ...fresh.filter((p) => !existing.has(p))];
      added = next.length > prev.length;
      return next;
    });
    if (added) chooseImage(null);
  }, [setFiles, setDropNote]);

  const handleBrowse = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        title: "Pick images",
        filters: [{ name: "Images", extensions: IMAGE_EXTENSIONS }],
      });
      if (!picked) return;
      const next = Array.isArray(picked) ? picked : [picked];
      addPaths(next);
    } catch (e) {
      enqueueToast({
        variant: "error",
        title: "Couldn't open image picker",
        detail: formatError(e),
      });
    }
  }, [addPaths, enqueueToast]);

  const handleRemove = useCallback((path: string) => {
    forgetWorkspaceSource("image", path);
    setFiles((prev) => prev.filter((f) => f !== path));
    forgetImageChoice([path]);
  }, [setFiles]);

  const handleDone = useCallback((finished: readonly string[]) => {
    finished.forEach(path => retireWorkspaceSource("image", path));
    setFiles(current => current.filter(path => !finished.includes(path)));
    forgetImageChoice(finished);
  }, [setFiles]);
  const finishSelected = useCallback(() => { if (selected) handleDone([selected]); }, [handleDone, selected]);
  const finishAll = useCallback(() => handleDone(files), [handleDone, files]);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-fg">
          Image Workshop
        </h2>
        <p className="text-sm text-fg-muted">
          Rotate, resize, crop, watermark, recompress in batch, or export an
          app icon set. Drop one or more images, pick an operation, and run.
        </p>
      </div>

      <DropZone onFiles={addPaths}>
        <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
          <p className="text-sm text-fg-secondary">
            Drop images here, or
          </p>
          <button
            type="button"
            onClick={() => void handleBrowse()}
            className="btn-press rounded-md border border-subtle bg-surface-2 px-4 py-2 text-sm font-medium text-fg hover:border-accent/60"
          >
            Pick images…
          </button>
          <p className="text-xs text-fg-muted">
            PNG, JPEG, WebP, BMP, GIF, TIFF, AVIF, JXL, HEIC/HEIF
          </p>
        </div>
      </DropZone>

      <DropNote note={dropNote} expandable />

      {files.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-fg-muted">
              {files.length} image{files.length !== 1 ? "s" : ""}
            </span>
            {selected && <RecognizeChip path={selected} />}
          </div>
          <ul className="flex flex-col gap-1 text-sm text-fg-secondary">
            {files.map((p) => (
              <li
                key={p}
                className="flex items-center gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2"
              >
                <button
                  type="button"
                  aria-pressed={p === selected}
                  onClick={() => chooseImage(p)}
                  title={p}
                  className={`flex-1 truncate rounded text-left ${p === selected ? "font-medium text-accent" : "text-fg hover:text-accent"}`}
                >
                  {names.get(p)}
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(p)}
                  aria-label={`Remove ${names.get(p)}`}
                  className="btn-press rounded p-1 text-xs text-fg-muted hover:bg-surface-3 hover:text-error"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>

          <ImageOperationPicker
            selected={op}
            onSelect={next => { if (next !== op) retireWorkspaceCompletion("image"); setOp(next); }}
            count={files.length}
          />

          <p className="text-xs text-fg-muted">
            {op === "recompress"
              ? `Applies to all ${files.length} image${files.length !== 1 ? "s" : ""}`
              : `Applies to ${names.get(selected) ?? basename(selected)}`}
          </p>
          {op === "rotate" && <ImageRotateFlow key={selected} file={selected} onDone={finishSelected} />}
          {op === "resize" && <ImageResizeFlow key={selected} file={selected} onDone={finishSelected} />}
          {op === "crop" && <ImageCropFlow key={selected} file={selected} onDone={finishSelected} />}
          {op === "watermark" && <ImageWatermarkFlow key={selected} file={selected} onDone={finishSelected} />}
          {op === "recompress" && <ImageRecompressFlow files={files} onDone={finishAll} />}
          {op === "app_icon" && <ImageAppIconFlow key={selected} file={selected} onDone={finishSelected} />}
        </>
      )}
    </div>
  );
}

export default withWorkspaceDrafts(ImagePage, "image");
