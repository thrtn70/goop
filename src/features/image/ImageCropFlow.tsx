import { useLayoutEffect } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api, imageCrop } from "@/ipc/commands";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useWorkspaceOutcomeState } from "@/store/workspaceOutcomes";
import { CropCanvas, CropControls, type EditorRect } from "./CropEditor";
import ImageAction from "./ImageAction";
import ImageOutputSummary from "./ImageOutputSummary";
import { resultFormat, resultName } from "./imageNames";
import { chosenImageScope, type ImageActionProps, type ImagePartProps } from "./imageParts";

/** What the canvas last reported; there is nothing to crop until it has. */
const useRect = () => useWorkspaceOutcomeState<EditorRect | null>("ImageCropFlow.rect", null);

/** Measured again on every visit: in a box of another size the same position shows another part. */
function ImageCropCanvas({ file }: ImagePartProps) {
  const [, setRect] = useRect();
  useLayoutEffect(() => () => setRect(null), [setRect]);
  return <CropCanvas file={file} onChange={setRect} />;
}

function CropSummary({ file, files }: ImagePartProps) {
  const [rect] = useRect();
  const settings = rect
    ? [`Crop to ${rect.width} × ${rect.height} px`, resultFormat(file)]
    : ["Crop"];
  return <ImageOutputSummary total={files.length} settings={settings} />;
}

function CropAction({ file, onDone }: ImageActionProps) {
  const [rect] = useRect();
  return (
    <ImageAction
      errorSlot="ImageCropFlow.error"
      label={rect ? `Crop to ${rect.width}×${rect.height}` : "Adjust the crop"}
      ready={rect !== null}
      queuedMessage="Image crop queued"
      onDone={onDone}
      run={async () => {
        if (!rect) return false;
        const dest = await save({ defaultPath: resultName(file, "cropped"), title: "Save cropped image" });
        if (!dest) return false;
        await api.image.run(imageCrop(file, rect, dest));
        return true;
      }}
    />
  );
}

export const Canvas = withWorkspaceDrafts(ImageCropCanvas, undefined, chosenImageScope);
export const Settings = withWorkspaceDrafts(CropControls, undefined, chosenImageScope);
export const Summary = withWorkspaceDrafts(CropSummary, undefined, chosenImageScope);
export const Action = withWorkspaceDrafts(CropAction, undefined, chosenImageScope, ["ImageCropFlow.", "CropEditor."]);
