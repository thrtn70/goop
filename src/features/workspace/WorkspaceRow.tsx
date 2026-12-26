import { useId, type MouseEventHandler, type ReactNode } from "react";
import { File, X } from "lucide-react";

/** One source in a workspace list: select it, read its facts, remove it. */
export default function WorkspaceRow({
  name,
  path,
  selected,
  facts,
  summary,
  children,
  measured = false,
  onSelect,
  onRemove,
}: {
  /** Shown, and used in both button names. */
  name: string;
  path: string;
  selected: boolean;
  facts: ReactNode;
  /** What the source will become, on its own line under the facts. */
  summary?: ReactNode;
  /** Notices and extra actions under the row. */
  children?: ReactNode;
  /** Takes part in the responsiveness measurements. */
  measured?: boolean;
  onSelect: MouseEventHandler<HTMLButtonElement>;
  onRemove: MouseEventHandler<HTMLButtonElement>;
}) {
  // The select button's aria-label replaces its content, so the facts and
  // summary are attached as its description instead.
  const factsId = useId();
  const summaryId = useId();
  const buttonProps = (label: string) => ({
    "aria-label": label,
    "data-responsiveness-role": measured ? "button" : undefined,
    "data-responsiveness-name": measured ? label : undefined,
  });
  return (
    <li className={`border-b border-subtle px-3 py-3 ${selected ? "bg-accent-subtle" : "hover:bg-surface-1"}`}>
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          {...buttonProps(`Select ${name}`)}
          aria-pressed={selected}
          aria-describedby={summary ? `${factsId} ${summaryId}` : factsId}
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-3 rounded text-left focus-visible:outline-accent"
        >
          <File size={24} aria-hidden="true" className="shrink-0 text-fg-secondary" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-fg" title={path}>{name}</span>
            <span id={factsId} className="block text-xs text-fg-secondary">{facts}</span>
            {summary && (
              <span id={summaryId} className="mt-1 flex min-w-0 items-center gap-2 text-xs text-fg-secondary">{summary}</span>
            )}
          </span>
        </button>
        <button
          type="button"
          {...buttonProps(`Remove ${name}`)}
          onClick={onRemove}
          className="rounded p-2 text-fg-secondary hover:text-error"
        >
          <X size={16} aria-hidden="true" />
          <span className="sr-only">Remove</span>
        </button>
      </div>
      {children}
    </li>
  );
}
