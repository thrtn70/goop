import { open } from "@tauri-apps/plugin-dialog";
import { api, imageAppIcon } from "@/ipc/commands";
import { useWorkspaceDraftState, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import type { IconPlatform } from "@/types";
import ImageAction from "./ImageAction";
import ImageOutputSummary from "./ImageOutputSummary";
import { chosenImageScope, type ImageActionProps, type ImagePartProps } from "./imageParts";

const PLATFORMS: { value: IconPlatform; label: string; short: string; hint: string }[] = [
  {
    value: "macos",
    label: "macOS",
    short: "macOS",
    hint: "icon.icns (16–1024 px in the standard Apple slots)",
  },
  {
    value: "windows",
    label: "Windows",
    short: "Windows",
    hint: "icon.ico (16, 32, 48, 256)",
  },
  {
    value: "web",
    label: "Web / favicon",
    short: "Web",
    hint: "favicon-16.png … favicon-512.png loose files",
  },
];

const everyPlatform = () => new Set(PLATFORMS.map((platform) => platform.value));
const usePlatforms = () => useWorkspaceDraftState<Set<IconPlatform>>("ImageAppIconFlow.selected", everyPlatform);

/** Always in the listed order, whatever order they were picked in. */
const pickedFrom = (selected: Set<IconPlatform>) => PLATFORMS.filter((platform) => selected.has(platform.value));

function toggled(selected: Set<IconPlatform>, platform: IconPlatform): Set<IconPlatform> {
  return new Set(selected.has(platform)
    ? [...selected].filter((other) => other !== platform)
    : [...selected, platform]);
}

/** Tall or wide sources are allowed on purpose; the text says what happens to them. */
function AppIconSettings() {
  const [selected, setSelected] = usePlatforms();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-fg-muted">
        Pick the platforms you need. A square source image gives the best
        result — non-square inputs will be stretched to fit each slot.
      </p>
      <div role="group" aria-label="App icon platforms" className="flex flex-col gap-2">
        {PLATFORMS.map((option) => {
          const active = selected.has(option.value);
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => setSelected((current) => toggled(current, option.value))}
              className={`flex items-start gap-3 rounded-lg border p-3 text-left transition duration-fast ease-out ${
                active
                  ? "border-accent bg-accent-subtle"
                  : "border-subtle bg-surface-1 hover:border-accent/60"
              }`}
            >
              <span
                className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border ${
                  active ? "border-accent bg-accent" : "border-fg-muted"
                }`}
                aria-hidden="true"
              >
                {active && (
                  <svg viewBox="0 0 16 16" className="h-3 w-3 text-accent-fg" aria-hidden="true">
                    <path
                      d="M3 8l3 3 7-7"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </span>
              <span className="min-w-0 break-words">
                <span className="block text-sm font-medium text-fg">{option.label}</span>
                <span className="block text-xs text-fg-muted">{option.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AppIconSummary({ files }: ImagePartProps) {
  const [selected] = usePlatforms();
  const picked = pickedFrom(selected);
  const settings = picked.length > 0
    ? ["App icon", picked.map((platform) => platform.short).join(", ")]
    : ["App icon"];
  return <ImageOutputSummary total={files.length} folder settings={settings} />;
}

function AppIconAction({ file, onDone }: ImageActionProps) {
  const [selected] = usePlatforms();
  const picked = pickedFrom(selected);
  return (
    <ImageAction
      errorSlot="ImageAppIconFlow.error"
      label={picked.length === 0
        ? "Pick at least one platform"
        : `Generate ${picked.length} icon set${picked.length === 1 ? "" : "s"}`}
      ready={picked.length > 0}
      queuedMessage="App icon export queued"
      onDone={onDone}
      run={async () => {
        const folder = await open({ directory: true, title: "Choose output folder for icons" });
        if (typeof folder !== "string") return false;
        await api.image.run(imageAppIcon(file, folder, picked.map((platform) => platform.value)));
        return true;
      }}
    />
  );
}

export const Settings = withWorkspaceDrafts(AppIconSettings, undefined, chosenImageScope);
export const Summary = withWorkspaceDrafts(AppIconSummary, undefined, chosenImageScope);
export const Action = withWorkspaceDrafts(AppIconAction, undefined, chosenImageScope, ["ImageAppIconFlow."]);
