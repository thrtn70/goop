import { save } from "@tauri-apps/plugin-dialog";
import { api, imageWatermark } from "@/ipc/commands";
import { useWorkspaceDraftState, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import type { WatermarkPosition } from "@/types";
import ImageAction from "./ImageAction";
import ImageOutputSummary from "./ImageOutputSummary";
import { resultFormat, resultName } from "./imageNames";
import { chosenImageScope, type ImageActionProps, type ImagePartProps } from "./imageParts";

const POSITIONS: { value: WatermarkPosition; label: string }[] = [
  { value: "top_left", label: "Top left" },
  { value: "top_right", label: "Top right" },
  { value: "bottom_left", label: "Bottom left" },
  { value: "bottom_right", label: "Bottom right" },
  { value: "center", label: "Center" },
];

const MAX_TEXT = 120;
const DEFAULT_TEXT = "© goop";
const DEFAULT_POSITION: WatermarkPosition = "bottom_right";
const DEFAULT_OPACITY = 80;

const useText = () => useWorkspaceDraftState("ImageWatermarkFlow.text", DEFAULT_TEXT);
const usePosition = () => useWorkspaceDraftState<WatermarkPosition>("ImageWatermarkFlow.position", DEFAULT_POSITION);
const useOpacity = () => useWorkspaceDraftState<number>("ImageWatermarkFlow.opacity", DEFAULT_OPACITY);

function WatermarkSettings() {
  const [text, setText] = useText();
  const [position, setPosition] = usePosition();
  const [opacity, setOpacity] = useOpacity();

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-2 text-sm">
        <span className="text-fg-secondary">Text</span>
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_TEXT}
          placeholder="© Your Name"
          className="w-full min-w-0 rounded-md border border-subtle bg-surface-1 px-2 py-1 text-sm text-fg"
        />
      </label>

      <div role="group" aria-label="Watermark position" className="flex flex-col gap-2">
        <span className="text-sm text-fg-secondary">Position</span>
        <div className="flex flex-wrap gap-2 text-xs">
          {POSITIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={position === option.value}
              onClick={() => setPosition(option.value)}
              className={`btn-press rounded-md px-3 py-1.5 transition duration-fast ease-out ${
                position === option.value
                  ? "bg-accent text-accent-fg"
                  : "bg-surface-2 text-fg-secondary hover:bg-surface-3 hover:text-fg"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <span className="shrink-0 text-fg-secondary">Opacity</span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={opacity}
          onChange={(e) => setOpacity(Number(e.target.value))}
          className="min-w-0 flex-1 accent-accent"
        />
        <span className="w-10 shrink-0 text-right tabular-nums text-fg">{opacity}%</span>
      </label>
    </div>
  );
}

function WatermarkSummary({ file, files }: ImagePartProps) {
  const [text] = useText();
  const [position] = usePosition();
  const mark = text.trim();
  const anchor = POSITIONS.find((option) => option.value === position)?.label;
  const settings = mark
    ? [`Watermark “${mark}”`, ...(anchor ? [anchor] : []), resultFormat(file)]
    : ["Watermark"];
  return <ImageOutputSummary total={files.length} settings={settings} />;
}

function WatermarkAction({ file, onDone }: ImageActionProps) {
  const [text] = useText();
  const [position] = usePosition();
  const [opacity] = useOpacity();
  const mark = text.trim();
  return (
    <ImageAction
      errorSlot="ImageWatermarkFlow.error"
      label="Apply watermark"
      ready={mark.length > 0}
      queuedMessage="Image watermark queued"
      onDone={onDone}
      run={async () => {
        const dest = await save({ defaultPath: resultName(file, "watermarked"), title: "Save watermarked image" });
        if (!dest) return false;
        await api.image.run(imageWatermark(file, { text: mark, position, opacity }, dest));
        return true;
      }}
    />
  );
}

export const Settings = withWorkspaceDrafts(WatermarkSettings, undefined, chosenImageScope);
export const Summary = withWorkspaceDrafts(WatermarkSummary, undefined, chosenImageScope);
export const Action = withWorkspaceDrafts(WatermarkAction, undefined, chosenImageScope, ["ImageWatermarkFlow."]);
