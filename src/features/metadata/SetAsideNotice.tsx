export interface KeptText {
  id: string;
  label: string;
  text: string;
  /** False while the field can't be typed in. */
  canUse: boolean;
  onUse: () => void;
  onDiscard: () => void;
}

interface SetAsideNoticeProps {
  texts: readonly KeptText[];
  busy: boolean;
}

const quoted = (value: string) => (value === "" ? "(blank)" : `“${value}”`);

/**
 * Values an older Goop saved that this Goop could not place. Nothing uses or
 * sends one until the user chooses it, and the list never blocks Save.
 */
export default function SetAsideNotice({ texts, busy }: SetAsideNoticeProps) {
  if (texts.length === 0) return null;
  return (
    <div
      role="region"
      aria-label="Kept from an older Goop"
      className="flex flex-col gap-2 rounded-md border border-subtle bg-surface-1 p-3 text-sm text-fg"
    >
      <p className="text-xs text-fg-muted">
        An older Goop saved these values. They stay unused unless you choose one, and saving clears them.
      </p>
      <ul className="flex flex-col gap-1.5 text-xs">
        {texts.map((kept) => {
          const shown = quoted(kept.text);
          return (
            <li key={kept.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words">{`${kept.label}: ${shown}`}</span>
              <button
                type="button"
                aria-label={`Use ${shown} for ${kept.label}`}
                disabled={busy || !kept.canUse}
                onClick={kept.onUse}
                className="btn-press rounded-md bg-surface-2 px-2 py-1 text-xs font-semibold text-fg transition duration-fast ease-out enabled:hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Use
              </button>
              <button
                type="button"
                aria-label={`Discard ${shown} for ${kept.label}`}
                disabled={busy}
                onClick={kept.onDiscard}
                className="btn-press rounded-md px-2 py-1 text-xs text-fg-muted transition duration-fast ease-out enabled:hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
              >
                Discard
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
