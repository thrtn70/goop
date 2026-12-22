export interface TagConflict {
  id: string;
  label: string;
  yours: string;
  current: string;
  older: readonly string[];
  /** What the file stores for the field now, when it says more than the shown text. */
  storedAs?: readonly string[];
}

interface TagConflictNoticeProps {
  conflicts: readonly TagConflict[];
  onKeep: () => void;
  onUseCurrent: () => void;
  onUseOlder: () => void;
}

const quoted = (value: string) => (value === "" ? "(blank)" : `“${value}”`);

const storedText = (conflict: TagConflict) =>
  conflict.storedAs && conflict.storedAs.length > 0 ? `, stored as ${conflict.storedAs.map(quoted).join(", ")}` : "";

/**
 * Unsaved edits whose file has changed since they were typed, or which an
 * older Goop saved without the value they replaced, or whose file now stores
 * different text under the same shown value. Nothing saves until the user
 * keeps them or takes the file's current tags; typing does not settle them.
 */
export default function TagConflictNotice({ conflicts, onKeep, onUseCurrent, onUseOlder }: TagConflictNoticeProps) {
  if (conflicts.length === 0) return null;
  const hasOlder = conflicts.some((conflict) => conflict.older.length > 0);
  return (
    <div
      role="region"
      aria-label="Edits that differ from the file"
      className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm text-fg"
    >
      <p className="font-semibold">These unsaved edits differ from the file&rsquo;s current tags.</p>
      <ul className="flex flex-col gap-1 text-xs">
        {conflicts.map((conflict) => (
          <li key={conflict.id}>
            {`${conflict.label}: yours ${quoted(conflict.yours)}, ${conflict.older.length > 0 ? `from an older Goop ${conflict.older.map(quoted).join(", ")}, ` : ""}file now ${quoted(conflict.current)}${storedText(conflict)}`}
          </li>
        ))}
      </ul>
      {conflicts.some(conflict => conflict.older.length > 1) && (
        <p className="text-xs">Choosing the older Goop uses the last older edit shown for each field.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onKeep}
          className="btn-press rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg transition duration-fast ease-out hover:bg-accent-hover"
        >
          Keep my edits
        </button>
        <button
          type="button"
          onClick={onUseCurrent}
          className="btn-press rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-fg transition duration-fast ease-out hover:bg-surface-3"
        >
          Use current tags
        </button>
        {hasOlder && (
          <button
            type="button"
            onClick={onUseOlder}
            className="btn-press rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-fg transition duration-fast ease-out hover:bg-surface-3"
          >
            Use the older Goop&rsquo;s edits
          </button>
        )}
      </div>
    </div>
  );
}
