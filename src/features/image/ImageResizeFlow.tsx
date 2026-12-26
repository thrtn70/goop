import { save } from "@tauri-apps/plugin-dialog";
import { api, imageResize } from "@/ipc/commands";
import { useWorkspaceDraftState, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import type { ResizeMode } from "@/types";
import ImageAction from "./ImageAction";
import ImageOutputSummary from "./ImageOutputSummary";
import { resultFormat, resultName } from "./imageNames";
import { chosenImageScope, type ImageActionProps, type ImagePartProps } from "./imageParts";

const MODES: { value: ResizeMode; label: string; hint: string }[] = [
  {
    value: "fit_within",
    label: "Fit within",
    hint: "Preserve aspect ratio, fit inside the target box",
  },
  {
    value: "fit_exact",
    label: "Fit exact",
    hint: "Stretch or squash to exact dimensions",
  },
  {
    value: "scale",
    label: "Scale %",
    hint: "Resize by a percentage of the source size",
  },
];

const DEFAULT_BOX = 1024;
const DEFAULT_SCALE = 50;
const MAX_SIDE = 32768;
const MAX_SCALE = 2000;

const useMode = () => useWorkspaceDraftState<ResizeMode>("ImageResizeFlow.mode", "fit_within");
const useWidth = () => useWorkspaceDraftState<number>("ImageResizeFlow.width", DEFAULT_BOX);
const useHeight = () => useWorkspaceDraftState<number>("ImageResizeFlow.height", DEFAULT_BOX);
const useScale = () => useWorkspaceDraftState<number>("ImageResizeFlow.scale", DEFAULT_SCALE);

function NumberField({ label, value, max, range, onChange }: {
  label: string;
  value: number;
  max: number;
  range?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-20 shrink-0 text-fg-secondary">{label}</span>
      <input
        type="number"
        min={1}
        max={max}
        value={value}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (Number.isFinite(next)) onChange(Math.round(next));
        }}
        className="w-24 min-w-0 rounded-md border border-subtle bg-surface-1 px-2 py-1 text-sm text-fg"
      />
      {range && <span className="text-xs text-fg-muted">{range}</span>}
    </label>
  );
}

function ResizeSettings() {
  const [mode, setMode] = useMode();
  const [width, setWidth] = useWidth();
  const [height, setHeight] = useHeight();
  const [scale, setScale] = useScale();

  return (
    <div className="flex flex-col gap-3">
      {/* aria-pressed buttons rather than role="radio", which would promise
       *  roving-tabindex and arrow-key handling. */}
      <div role="group" aria-label="Resize mode" className="flex flex-col gap-2">
        {MODES.map((option) => {
          const active = mode === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => setMode(option.value)}
              className={`flex items-start gap-3 rounded-lg border p-3 text-left transition duration-fast ease-out ${
                active
                  ? "border-accent bg-accent-subtle"
                  : "border-subtle bg-surface-1 hover:border-accent/60"
              }`}
            >
              <span
                className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  active ? "border-accent bg-accent" : "border-fg-muted"
                }`}
                aria-hidden="true"
              >
                {active && <span className="h-1.5 w-1.5 rounded-full bg-accent-fg" />}
              </span>
              <span>
                <span className="block text-sm font-medium text-fg">{option.label}</span>
                <span className="block text-xs text-fg-muted">{option.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
      {mode === "scale" ? (
        <NumberField label="Scale (%)" value={scale} max={MAX_SCALE} range={`1–${MAX_SCALE}`} onChange={setScale} />
      ) : (
        <div className="flex flex-col gap-2">
          <NumberField label="Width (px)" value={width} max={MAX_SIDE} onChange={setWidth} />
          <NumberField label="Height (px)" value={height} max={MAX_SIDE} onChange={setHeight} />
        </div>
      )}
    </div>
  );
}

function ResizeSummary({ file, files }: ImagePartProps) {
  const [mode] = useMode();
  const [width] = useWidth();
  const [height] = useHeight();
  const [scale] = useScale();
  const box = `${width} × ${height} px`;
  const size = mode === "scale" ? `Scale to ${scale}%`
    : mode === "fit_exact" ? `Stretch to exactly ${box}`
    : `Fit within ${box}`;
  return <ImageOutputSummary total={files.length} settings={[size, resultFormat(file)]} />;
}

/** The engine checks the numbers again and explains zero or oversized values. */
function ResizeAction({ file, onDone }: ImageActionProps) {
  const [mode] = useMode();
  const [width] = useWidth();
  const [height] = useHeight();
  const [scale] = useScale();
  const isScale = mode === "scale";
  return (
    <ImageAction
      errorSlot="ImageResizeFlow.error"
      label="Resize image"
      ready={isScale ? scale >= 1 && scale <= MAX_SCALE : width > 0 && height > 0}
      queuedMessage="Image resize queued"
      onDone={onDone}
      run={async () => {
        const dest = await save({ defaultPath: resultName(file, "resized"), title: "Save resized image" });
        if (!dest) return false;
        // Scale mode sends the percentage as the width; the height is unused.
        await api.image.run(isScale
          ? imageResize(file, scale, 0, "scale", dest)
          : imageResize(file, width, height, mode, dest));
        return true;
      }}
    />
  );
}

export const Settings = withWorkspaceDrafts(ResizeSettings, undefined, chosenImageScope);
export const Summary = withWorkspaceDrafts(ResizeSummary, undefined, chosenImageScope);
export const Action = withWorkspaceDrafts(ResizeAction, undefined, chosenImageScope, ["ImageResizeFlow."]);
