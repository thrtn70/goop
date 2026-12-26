import WorkspaceInspector from "@/components/workspace/WorkspaceInspector";
import RecognizeChip from "@/features/recognize/RecognizeChip";
import ImageOperationPicker, { type ImageOperationKind } from "./ImageOperationPicker";
import { canRecompress, imageCount } from "./imageNames";
import { IMAGE_OPERATIONS } from "./imageOperations";
import type { ImageActionProps } from "./imageParts";

const TITLE = "Operation";

export function EmptyImageInspector() {
  return (
    <WorkspaceInspector title={TITLE} description="Select an image to get started.">
      <p className="text-sm text-fg-secondary">Add images or drop them into the list.</p>
    </WorkspaceInspector>
  );
}

function recompressScope(files: string[], name: string): string {
  const included = files.filter(canRecompress).length;
  if (included < files.length) return `${included} of ${imageCount(files.length)}`;
  return files.length > 1 ? `all ${files.length} images` : name;
}

/** The chosen image, what to do with it, and the button that does it. */
export default function ImageInspector({ name, operation, onOperation, file, files, savedFiles, onDone }: ImageActionProps & {
  /** The chosen image as the list shows it. */
  name: string;
  operation: ImageOperationKind;
  onOperation: (next: ImageOperationKind) => void;
}) {
  const { Settings, Action } = IMAGE_OPERATIONS[operation];
  const everyImage = operation === "recompress";
  const scope = everyImage ? recompressScope(files, name) : name;
  return (
    <WorkspaceInspector
      title={TITLE}
      description={
        <>
          <span className="block truncate" title={name}>{`Editing ${name}`}</span>
          <span className="mt-1 block truncate" title={scope}>{`Applies to ${scope}`}</span>
        </>
      }
      // Not keyed by image: the button stays in place when one finishes and the next takes over.
      actions={<Action file={file} files={files} savedFiles={savedFiles} onDone={onDone} />}
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col items-start gap-3">
          <details className="max-w-full text-xs text-fg-secondary">
            <summary className="cursor-pointer hover:text-fg">Full path</summary>
            <p className="mt-1 select-text break-all">{file}</p>
          </details>
          <RecognizeChip path={file} />
        </div>
        <ImageOperationPicker selected={operation} onSelect={onOperation} />
        <Settings key={everyImage ? operation : file} file={file} files={files} savedFiles={savedFiles} />
      </div>
    </WorkspaceInspector>
  );
}
