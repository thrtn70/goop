export type ImageOperationKind =
  | "rotate"
  | "resize"
  | "crop"
  | "watermark"
  | "recompress"
  | "app_icon";

const OPTIONS: readonly { kind: ImageOperationKind; label: string; hint: string }[] = [
  { kind: "rotate", label: "Rotate", hint: "Spin 90°, 180°, or 270° clockwise" },
  { kind: "resize", label: "Resize", hint: "Change pixel dimensions or scale by %" },
  { kind: "crop", label: "Crop", hint: "Trim to a rectangle with aspect-ratio presets" },
  { kind: "watermark", label: "Watermark", hint: "Overlay text in a corner of the image" },
  { kind: "recompress", label: "Recompress", hint: "Re-encode every loaded image at the same quality" },
  { kind: "app_icon", label: "App icon", hint: ".icns / .ico / favicon PNG set from one source image" },
];

/** A saved operation this version doesn't offer falls back to the first one. */
export function offeredOperation(saved: string): ImageOperationKind {
  return OPTIONS.find((option) => option.kind === saved)?.kind ?? "rotate";
}

export default function ImageOperationPicker({ selected, onSelect }: {
  selected: ImageOperationKind;
  onSelect: (kind: ImageOperationKind) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Image operation" className="grid grid-cols-2 gap-2">
        {OPTIONS.map(({ kind, label, hint }) => (
          <button
            key={kind}
            type="button"
            aria-pressed={kind === selected}
            title={hint}
            onClick={() => onSelect(kind)}
            className={`btn-press rounded-md border px-3 py-2 text-left text-sm font-medium transition duration-fast ease-out ${
              kind === selected
                ? "border-accent bg-accent-subtle text-fg"
                : "border-subtle bg-surface-1 text-fg-secondary hover:border-accent/60 hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="text-xs text-fg-secondary">{OPTIONS.find((option) => option.kind === selected)?.hint}</p>
    </div>
  );
}
