import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useLocation } from "react-router-dom";
import WorkspaceFrame from "@/components/workspace/WorkspaceFrame";
import WorkspaceList from "@/components/workspace/WorkspaceList";
import { CompactDropNote, skippedNote, useDropNote, type DropNoteContent } from "@/features/convert/DropNote";
import DropZone from "@/features/convert/DropZone";
import ImageInspector, { EmptyImageInspector } from "@/features/image/ImageInspector";
import { offeredOperation, type ImageOperationKind } from "@/features/image/ImageOperationPicker";
import { extensionOf } from "@/features/image/imageNames";
import { IMAGE_OPERATIONS } from "@/features/image/imageOperations";
import { fileName } from "@/features/metadata/pathNames";
import WorkspaceOutputSummary from "@/features/workspace/WorkspaceOutputSummary";
import WorkspaceRow from "@/features/workspace/WorkspaceRow";
import { useRowFocus } from "@/features/workspace/useRowFocus";
import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";
import { chooseImage, forgetImageChoice, useImageSelection } from "@/store/imageSelection";
import {
  claimWorkspaceFilePicker,
  forgetWorkspaceSource,
  retireWorkspaceCompletion,
  retireWorkspaceSource,
  useWorkspaceDraftState,
  withWorkspaceDrafts,
} from "@/store/workspaceDrafts";

// Images to PDF also takes ico and hdr, which make no sense as pictures to edit.
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tiff", "tif", "avif", "jxl", "heic", "heif"];

const isImage = (path: string) => IMAGE_EXTENSIONS.includes(extensionOf(path));

/** File names, or full paths for images that share one. */
function displayNames(files: readonly string[]): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const path of files) counts.set(fileName(path), (counts.get(fileName(path)) ?? 0) + 1);
  return new Map(files.map((path) => [path, (counts.get(fileName(path)) ?? 0) > 1 ? path : fileName(path)]));
}

function addedNote(skipped: readonly string[], repeats: number): DropNoteContent | null {
  const unreadable = skippedNote(skipped, "Image Workshop");
  if (repeats === 0) return unreadable;
  const already = repeats === 1 ? "1 image was already added." : `${repeats} images were already added.`;
  return unreadable ? { ...unreadable, detail: already } : { title: already, names: [] };
}

/** Owns the list, the chosen image and the operation; each operation owns its settings and its button. */
function ImagePage() {
  const location = useLocation();
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const pickerToken = useAppStore((s) => s.pendingFilePicker);
  const [savedFiles, setFiles] = useWorkspaceDraftState<string[]>("ImagePage.files", []);
  // Older versions could save the same image twice.
  const files = useMemo(() => [...new Set(savedFiles)], [savedFiles]);
  const [savedOperation, setOperation] = useWorkspaceDraftState<ImageOperationKind>("ImagePage.op", "rotate");
  const operation = offeredOperation(savedOperation);
  const chosen = useImageSelection((state) => state.path);
  // With no choice this session, such as after a restart, the newest image stands in.
  const selected = chosen !== null && files.includes(chosen) ? chosen : files[files.length - 1] ?? "";
  const names = useMemo(() => displayNames(files), [files]);
  const { list, fallback, beforeRemove } = useRowFocus(files);
  const [dropNote, setDropNote] = useDropNote();
  const { Canvas, Summary } = IMAGE_OPERATIONS[operation];
  const canvasBox = useRef<HTMLDivElement>(null);
  const [canvasRequests, showCanvas] = useReducer((count: number) => count + 1, 0);

  // The canvas sits above the list, so a list scrolled down would hide it.
  useEffect(() => {
    canvasBox.current?.scrollIntoView({ block: "nearest" });
  }, [Canvas, canvasRequests]);

  const addPaths = useCallback((paths: string[]) => {
    const images = paths.filter(isImage);
    let added = 0;
    // The draft setter runs this at once and on the current list, even for a drop listener bound at mount.
    setFiles((current) => {
      const fresh = [...new Set(images)].filter((path) => !current.includes(path));
      added = fresh.length;
      return added > 0 ? [...current, ...fresh] : current;
    });
    setDropNote(addedNote(paths.filter((path) => !isImage(path)).map(fileName), images.length - added));
    if (added === 0) return;
    chooseImage(null);
    showCanvas();
  }, [setFiles, setDropNote]);

  const handleBrowse = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        title: "Pick images",
        filters: [{ name: "Images", extensions: IMAGE_EXTENSIONS }],
      });
      if (!picked) return;
      addPaths(Array.isArray(picked) ? picked : [picked]);
    } catch (e) {
      enqueueToast({ variant: "error", title: "Couldn't open image picker", detail: formatError(e) });
    }
  }, [addPaths, enqueueToast]);

  useEffect(() => {
    if (pickerToken > 0 && location.pathname.startsWith("/image") && claimWorkspaceFilePicker(pickerToken)) {
      void handleBrowse();
    }
  }, [pickerToken, handleBrowse, location.pathname]);

  const handleRemove = (path: string) => {
    beforeRemove(path);
    if (path === selected) {
      const index = files.indexOf(path);
      chooseImage(files[index + 1] ?? files[index - 1] ?? null);
    }
    forgetWorkspaceSource("image", path);
    setFiles((current) => current.filter((file) => file !== path));
  };

  const handleOperation = (next: ImageOperationKind) => {
    if (next !== operation) retireWorkspaceCompletion("image");
    setOperation(next);
  };

  const handleDone = () => {
    const finished = operation === "recompress" ? files : [selected];
    finished.forEach((path) => retireWorkspaceSource("image", path));
    setFiles((current) => current.filter((path) => !finished.includes(path)));
    forgetImageChoice(finished);
  };

  const browseButton = (
    <button type="button" onClick={() => void handleBrowse()} className="text-accent underline">
      Pick from your computer
    </button>
  );

  return (
    <WorkspaceFrame
      title="Image Workshop"
      description="Edit one image, recompress all, or make app icons."
      toolbar={
        <button
          ref={fallback}
          type="button"
          onClick={() => void handleBrowse()}
          className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-fg"
        >
          Add images
        </button>
      }
      notice={<CompactDropNote note={dropNote} />}
      inspector={selected ? (
        <ImageInspector
          name={names.get(selected) ?? selected}
          operation={operation}
          onOperation={handleOperation}
          file={selected}
          files={files}
          savedFiles={savedFiles}
          onDone={handleDone}
        />
      ) : <EmptyImageInspector />}
      outputSummary={selected
        ? <Summary file={selected} files={files} savedFiles={savedFiles} />
        : <WorkspaceOutputSummary scope={["No images yet"]} destination={null} />}
    >
      {files.length === 0 ? (
        <DropZone onFiles={addPaths}>
          <div className="px-4 py-5 text-sm text-fg-secondary">
            Drop PNG, JPEG, WebP, BMP, GIF, TIFF, AVIF, JXL, or HEIC/HEIF images here. {browseButton}
          </div>
        </DropZone>
      ) : (
        <>
          {Canvas && <div ref={canvasBox}><Canvas key={selected} file={selected} files={files} savedFiles={savedFiles} /></div>}
          <WorkspaceList label="Sources">
            <ul ref={list}>
              {files.map((path) => (
                <WorkspaceRow
                  key={path}
                  name={names.get(path) ?? path}
                  path={path}
                  selected={path === selected}
                  facts={`${extensionOf(path).toUpperCase()} image`}
                  onSelect={() => {
                    chooseImage(path);
                    showCanvas();
                  }}
                  onRemove={() => handleRemove(path)}
                />
              ))}
            </ul>
          </WorkspaceList>
          <DropZone compact onFiles={addPaths}>
            <div className="px-3 py-2 text-sm text-fg-secondary">Drop more images here. {browseButton}</div>
          </DropZone>
        </>
      )}
    </WorkspaceFrame>
  );
}

export default withWorkspaceDrafts(ImagePage, "image");
