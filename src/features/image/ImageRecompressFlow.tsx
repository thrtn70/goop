import { open } from "@tauri-apps/plugin-dialog";
import { api, imageRecompress } from "@/ipc/commands";
import { clearWorkspaceDrafts, useWorkspaceDraftState, useWorkspaceScope, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import ImageAction from "./ImageAction";
import { canRecompress, displayNames, extensionOf, imageCount } from "./imageNames";
import ImageOutputSummary from "./ImageOutputSummary";
import type { ImageActionProps, ImagePartProps } from "./imageParts";

const DEFAULT_QUALITY = 75;

const useQuality = () => useWorkspaceDraftState<number>("ImageRecompressFlow.quality", DEFAULT_QUALITY);

const isJpeg = (path: string) => ["jpg", "jpeg"].includes(extensionOf(path));

function LeftOutImages({ files }: { files: string[] }) {
  const names = displayNames(files);
  const leftOut = files.filter((path) => !canRecompress(path));
  if (leftOut.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-fg-secondary">
      <p className="font-medium text-fg">
        {`${imageCount(leftOut.length)} can't be recompressed and ${leftOut.length === 1 ? "stays" : "stay"} in the list:`}
      </p>
      {/* Focusable, or the keyboard couldn't scroll it. */}
      <ul
        tabIndex={0}
        aria-label="Images Recompress leaves out"
        className="flex max-h-32 flex-col gap-0.5 overflow-auto rounded bg-surface-1 p-2 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-accent"
      >
        {leftOut.map((path) => <li key={path} className="break-all">{names.get(path)}</li>)}
      </ul>
    </div>
  );
}

function QualitySetting({ files }: { files: string[] }) {
  const [quality, setQuality] = useQuality();
  if (files.length === 0) return null;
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

function RecompressSettings({ files }: ImagePartProps) {
  return (
    <div className="flex flex-col gap-4">
      <LeftOutImages files={files} />
      <QualitySetting files={files.filter(canRecompress)} />
    </div>
  );
}

function RecompressSummary({ files }: ImagePartProps) {
  const [quality] = useQuality();
  const settings = files.some(isJpeg) ? ["Recompress", `JPEG quality ${quality}`] : ["Recompress"];
  return <ImageOutputSummary total={files.length} included={files.filter(canRecompress).length} folder settings={settings} />;
}

interface RecompressStartProps {
  included: string[];
  quality: number;
  onDone: () => void;
}

function RecompressStart({ included, quality, onDone }: RecompressStartProps) {
  return (
    <ImageAction
      errorSlot="ImageRecompressFlow.error"
      label={`Recompress ${imageCount(included.length)}`}
      ready={included.length > 0}
      queuedMessage="Image recompress queued"
      onDone={onDone}
      run={async () => {
        const folder = await open({ directory: true, title: "Choose output folder" });
        if (typeof folder !== "string") return false;
        await api.image.run(imageRecompress(included, folder, quality));
        return true;
      }}
    />
  );
}

/** A start belongs to the images it sends, so removing one it leaves out can't hide how it went. */
const Start = withWorkspaceDrafts(RecompressStart, "image", ({ included }) => ["ImageRecompressFlow.start", ...included.slice().sort()]);

function RecompressAction({ files, onStarted }: ImagePartProps & { onStarted: () => void }) {
  const [quality] = useQuality();
  const { tool, path } = useWorkspaceScope();
  const finish = () => {
    clearWorkspaceDrafts(tool, path, ["ImageRecompressFlow."]);
    onStarted();
  };
  return <Start included={files.filter(canRecompress)} quality={quality} onDone={finish} />;
}

/** One setting for the whole list, so it belongs to that set of images. */
const allImagesScope = ({ savedFiles }: ImagePartProps) => ["ImageRecompressFlow", ...savedFiles.slice().sort()];

export const Settings = withWorkspaceDrafts(RecompressSettings, undefined, allImagesScope);
export const Summary = withWorkspaceDrafts(RecompressSummary, undefined, allImagesScope);

const ScopedAction = withWorkspaceDrafts(RecompressAction, undefined, allImagesScope);

export function Action({ onDone, ...parts }: ImageActionProps) {
  return <ScopedAction {...parts} onStarted={onDone} />;
}
