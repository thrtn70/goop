import { useCallback, useMemo, useRef, useState } from "react";
import Cropper from "react-easy-crop";
import type { Area, Point } from "react-easy-crop";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import type { CropRect } from "@/types";

/** Source pixels, as the crop engine expects them. */
export type EditorRect = CropRect;

type AspectPreset = "free" | "1:1" | "4:3" | "16:9";

const ASPECTS: { value: AspectPreset; label: string; ratio?: number }[] = [
  { value: "free", label: "Free" },
  { value: "1:1", label: "1:1", ratio: 1 },
  { value: "4:3", label: "4:3", ratio: 4 / 3 },
  { value: "16:9", label: "16:9", ratio: 16 / 9 },
];

const useAspect = () => useWorkspaceDraftState<AspectPreset>("CropEditor.aspect", "free");
const usePosition = () => useWorkspaceDraftState<Point>("CropEditor.crop", { x: 0, y: 0 });
const useZoom = () => useWorkspaceDraftState("CropEditor.zoom", 1);

/**
 * The picture with its crop box. Changing the aspect keeps the current crop:
 * react-easy-crop fits the box to the new ratio around the same focus.
 */
export function CropCanvas({ file, onChange }: {
  file: string;
  /** The rectangle on screen, on every change; null when there is no picture to crop. */
  onChange: (rect: EditorRect | null) => void;
}) {
  const [aspect] = useAspect();
  const [crop, setCrop] = usePosition();
  const [zoom, setZoom] = useZoom();
  const [failed, setFailed] = useState(false);

  // A stable address, so the picture isn't loaded again on every render.
  const image = useMemo(() => convertFileSrc(file), [file]);

  // Until the picture is measured, the library moves every position to the middle.
  const measured = useRef(false);
  const onCropChange = useCallback((next: Point) => {
    if (!measured.current) return;
    setCrop((current) => (current.x === next.x && current.y === next.y ? current : next));
  }, [setCrop]);

  // The library reports fractions of a pixel, and no usable size until the picture is measured.
  const onCropAreaChange = useCallback(
    (_area: Area, pixels: Area) => onChange(pixels.width > 0 && pixels.height > 0 ? {
      x: Math.max(0, Math.round(pixels.x)),
      y: Math.max(0, Math.round(pixels.y)),
      width: Math.max(1, Math.round(pixels.width)),
      height: Math.max(1, Math.round(pixels.height)),
    } : null),
    [onChange],
  );

  const onError = useCallback(() => {
    setFailed(true);
    onChange(null);
  }, [onChange]);

  // The library positions itself inside this box, so the box needs a height of its own.
  return (
    <div className="relative mb-4 h-96 shrink-0 [@media(max-height:700px)]:h-64 overflow-hidden rounded-lg border border-subtle bg-surface-0">
      {failed ? (
        <p className="flex h-full items-center justify-center p-6 text-center text-sm text-fg-secondary">
          This image can&apos;t be shown here, so it can&apos;t be cropped.
        </p>
      ) : (
        <Cropper
          image={image}
          crop={crop}
          zoom={zoom}
          aspect={ASPECTS.find((option) => option.value === aspect)?.ratio}
          onCropChange={onCropChange}
          onZoomChange={setZoom}
          // Not onCropComplete: after a resize that one reports the old position on the new size.
          onCropAreaChange={onCropAreaChange}
          onMediaLoaded={() => { measured.current = true; }}
          mediaProps={{ onError }}
          showGrid
          objectFit="contain"
        />
      )}
    </div>
  );
}

export function CropControls() {
  const [aspect, setAspect] = useAspect();
  const [zoom, setZoom] = useZoom();
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Crop aspect ratio" className="flex flex-col gap-2">
        <span className="text-sm text-fg-secondary">Aspect</span>
        <div className="flex flex-wrap gap-2 text-xs">
          {ASPECTS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={aspect === option.value}
              onClick={() => setAspect(option.value)}
              className={`btn-press rounded-md px-3 py-1.5 transition duration-fast ease-out ${
                aspect === option.value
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
        <span className="shrink-0 text-fg-secondary">Zoom</span>
        <input
          type="range"
          min={1}
          max={4}
          step={0.05}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="min-w-0 flex-1 accent-accent"
        />
        <span className="w-12 shrink-0 text-right tabular-nums text-fg">{zoom.toFixed(2)}×</span>
      </label>
    </div>
  );
}
