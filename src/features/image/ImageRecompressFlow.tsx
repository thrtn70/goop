import { open } from "@tauri-apps/plugin-dialog";
import { api, imageRecompress } from "@/ipc/commands";
import { useWorkspaceDraftState, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import ImageAction from "./ImageAction";
import { extensionOf } from "./imageNames";
import ImageOutputSummary from "./ImageOutputSummary";
import type { ImageActionProps, ImagePartProps } from "./imageParts";

const DEFAULT_QUALITY = 75;

const useQuality = () => useWorkspaceDraftState<number>("ImageRecompressFlow.quality", DEFAULT_QUALITY);

const isJpeg = (path: string) => ["jpg", "jpeg"].includes(extensionOf(path));

const countLabel = (files: string[]) => `${files.length} image${files.length === 1 ? "" : "s"}`;

function RecompressSettings({ files }: ImagePartProps) {
  const [quality, setQuality] = useQuality();
  if (!files.some(isJpeg)) {
    return <p className="text-xs text-fg-muted">Only JPEGs have a quality setting, and none are loaded.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-fg-muted">
        JPEGs are compressed again at this quality.{!files.every(isJpeg) && " Other formats have no quality setting."}
      </p>
      <label className="flex items-center gap-2 text-sm">
        <span className="shrink-0 text-fg-secondary">JPEG quality</span>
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
  const settings = files.some(isJpeg) ? ["Recompress", `JPEG quality ${quality}`] : ["Recompress"];
  return <ImageOutputSummary total={files.length} all folder settings={settings} />;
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

/** One setting for the whole list, so it belongs to that set of images. */
const allImagesScope = ({ savedFiles }: ImagePartProps) => ["ImageRecompressFlow", ...savedFiles.slice().sort()];

export const Settings = withWorkspaceDrafts(RecompressSettings, undefined, allImagesScope);
export const Summary = withWorkspaceDrafts(RecompressSummary, undefined, allImagesScope);
export const Action = withWorkspaceDrafts(RecompressAction, undefined, allImagesScope, ["ImageRecompressFlow."]);
