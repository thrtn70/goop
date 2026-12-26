import { save } from "@tauri-apps/plugin-dialog";
import { api, imageRotate } from "@/ipc/commands";
import { useWorkspaceDraftState, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import type { RotationDegrees } from "@/types";
import ImageAction from "./ImageAction";
import ImageOutputSummary from "./ImageOutputSummary";
import { resultFormat, resultName } from "./imageNames";
import { chosenImageScope, type ImageActionProps, type ImagePartProps } from "./imageParts";

const ROTATIONS: { value: RotationDegrees; label: string }[] = [
  { value: "cw90", label: "90° CW" },
  { value: "cw180", label: "180°" },
  { value: "cw270", label: "90° CCW" },
];

const useDegrees = () => useWorkspaceDraftState<RotationDegrees>("ImageRotateFlow.degrees", "cw90");

function RotateSettings() {
  const [degrees, setDegrees] = useDegrees();
  // aria-pressed buttons rather than role="radio", which would promise
  // roving-tabindex and arrow-key handling.
  return (
    <div role="group" aria-label="Rotation amount" className="flex flex-col gap-2">
      <span className="text-sm text-fg-secondary">Rotation</span>
      <div className="flex flex-wrap gap-2 text-xs">
        {ROTATIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={degrees === option.value}
            onClick={() => setDegrees(option.value)}
            className={`btn-press rounded-md px-3 py-1.5 transition duration-fast ease-out ${
              degrees === option.value
                ? "bg-accent text-accent-fg"
                : "bg-surface-2 text-fg-secondary hover:bg-surface-3 hover:text-fg"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function RotateSummary({ file, files }: ImagePartProps) {
  const [degrees] = useDegrees();
  const label = ROTATIONS.find((option) => option.value === degrees)?.label;
  return <ImageOutputSummary total={files.length} settings={[label ? `Rotate ${label}` : "Rotate", resultFormat(file)]} />;
}

/** The result keeps the source's extension, so a rotated JPEG stays a JPEG. */
function RotateAction({ file, onDone }: ImageActionProps) {
  const [degrees] = useDegrees();
  return (
    <ImageAction
      errorSlot="ImageRotateFlow.error"
      label="Rotate image"
      queuedMessage="Image rotate queued"
      onDone={onDone}
      run={async () => {
        const dest = await save({ defaultPath: resultName(file, "rotated"), title: "Save rotated image" });
        if (!dest) return false;
        await api.image.run(imageRotate(file, degrees, dest));
        return true;
      }}
    />
  );
}

export const Settings = withWorkspaceDrafts(RotateSettings, undefined, chosenImageScope);
export const Summary = withWorkspaceDrafts(RotateSummary, undefined, chosenImageScope);
export const Action = withWorkspaceDrafts(RotateAction, undefined, chosenImageScope, ["ImageRotateFlow."]);
