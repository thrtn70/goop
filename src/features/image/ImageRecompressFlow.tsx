import { open } from "@tauri-apps/plugin-dialog";
import { api, imageRecompress } from "@/ipc/commands";
import { useWorkspaceDraftState, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import ImageAction from "./ImageAction";
import ImageOutputSummary from "./ImageOutputSummary";
import type { ImageActionProps, ImagePartProps } from "./imageParts";

const DEFAULT_QUALITY = 75;

const useQuality = () => useWorkspaceDraftState<number>("ImageRecompressFlow.quality", DEFAULT_QUALITY);

const countLabel = (files: string[]) => `${files.length} image${files.length === 1 ? "" : "s"}`;

function RecompressSettings({ files }: ImagePartProps) {
  const [quality, setQuality] = useQuality();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-fg-muted">
        Re-encode {countLabel(files)} at quality {quality}. JPEGs are
        re-compressed; WebPs and lossless formats are re-saved through the
        same codec.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <span className="shrink-0 text-fg-secondary">Quality</span>
        <input
          type="range"
          min={1}
          max={100}
          step={1}
          value={quality}
          onChange={(e) => setQuality(Number(e.target.value))}
          className="min-w-0 flex-1 accent-accent"
        />
        <span className="w-10 shrink-0 text-right tabular-nums text-fg">{quality}</span>
      </label>
    </div>
  );
}

function RecompressSummary({ files }: ImagePartProps) {
  const [quality] = useQuality();
  return <ImageOutputSummary total={files.length} all folder settings={["Recompress", `Quality ${quality}`]} />;
}

function RecompressAction({ files, onDone }: ImageActionProps) {
  const [quality] = useQuality();
  return (
    <ImageAction
      errorSlot="ImageRecompressFlow.error"
      label={`Recompress ${countLabel(files)}`}
      ready={files.length > 0}
      queuedMessage="Image recompress queued"
      onDone={onDone}
      run={async () => {
        const folder = await open({ directory: true, title: "Choose output folder" });
        if (typeof folder !== "string") return false;
        await api.image.run(imageRecompress(files, folder, quality));
        return true;
      }}
    />
  );
}

/** One quality for the whole list, so its settings belong to that set of images. */
const allImagesScope = ({ files }: ImagePartProps) => ["ImageRecompressFlow", ...files.slice().sort()];

export const Settings = withWorkspaceDrafts(RecompressSettings, undefined, allImagesScope);
export const Summary = withWorkspaceDrafts(RecompressSummary, undefined, allImagesScope);
export const Action = withWorkspaceDrafts(RecompressAction, undefined, allImagesScope, ["ImageRecompressFlow."]);
