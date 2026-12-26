import type { ProbeState } from "@/hooks/useProbe";
import type { BatchState } from "./batchStamp";
import WorkspaceRow from "./WorkspaceRow";
import {
  claimResponsivenessAction,
  expectsResponsivenessAction,
  recordResponsivenessHandlerEnd,
  recordResponsivenessHandlerStart,
} from "@/performance/responsivenessRuntime";

export type SourceRowResponsivenessAction = {
  actionId: number;
  kind: "select" | "remove";
  sourceId: string;
};
export function sourceName(path: string) {
  return path.replace(/\\/g, "/").split("/").pop() || path;
}
export default function SourceRow({
  path,
  sourceId,
  selected,
  state,
  problem,
  edited,
  summary,
  batchState,
  onSelect,
  onRemove,
  onRetry,
  onResponsivenessAction,
}: {
  path: string;
  sourceId?: string;
  selected: boolean;
  state: ProbeState;
  problem: string | null;
  edited?: boolean;
  /** What the row will become, e.g. "→ JPEG · Quality 80". */
  summary?: string | null;
  batchState?: BatchState;
  onSelect: () => void;
  onRemove: () => void;
  onRetry: () => void;
  onResponsivenessAction?: (action: SourceRowResponsivenessAction) => void;
}) {
  const p = state.phase === "ready" ? state.probe : null;
  const metadata = p
    ? [
        p.image_format ?? p.video_codec ?? p.audio_codec,
        p.width && p.height ? `${p.width} × ${p.height}` : null,
        Number(p.file_size)
          ? `${(Number(p.file_size) / 1048576).toFixed(1)} MB`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const runAction = (
    kind: SourceRowResponsivenessAction["kind"],
    trusted: boolean,
    handler: () => void,
  ) => {
    const name = sourceName(path);
    const accessibleName = `${kind === "select" ? "Select" : "Remove"} ${name}`;
    const actionId = sourceId && expectsResponsivenessAction({ eventType: "click", targetRole: "button", accessibleName })
      ? claimResponsivenessAction({
          eventType: "click",
          targetRole: "button",
          accessibleName,
          trusted,
          priorValue: kind === "select" ? String(selected) : "present",
        })
      : null;
    if (actionId !== null) recordResponsivenessHandlerStart(actionId);
    try {
      handler();
    } finally {
      if (actionId !== null) {
        recordResponsivenessHandlerEnd(actionId);
        onResponsivenessAction?.({ actionId, kind, sourceId: sourceId! });
      }
    }
  };
  return (
    <WorkspaceRow
      name={sourceName(path)}
      path={path}
      selected={selected}
      measured={Boolean(sourceId)}
      facts={metadata ??
        (state.phase === "probing"
          ? "Inspecting source…"
          : "Inspection failed")}
      summary={summary && (
        <>
          {batchState && (
            <span className={batchState === "batch"
              ? "shrink-0 rounded-full border border-accent/45 bg-accent-subtle px-1.5 font-semibold text-accent"
              : "shrink-0 rounded-full border bg-surface-2 px-1.5 font-semibold text-fg-secondary"}>
              {batchState === "batch" ? "Batch" : "Edited"}
            </span>
          )}
          <span className="truncate" title={summary}>{summary}</span>
        </>
      )}
      onSelect={(event) => runAction("select", event.nativeEvent.isTrusted, onSelect)}
      onRemove={(event) => runAction("remove", event.nativeEvent.isTrusted, onRemove)}
    >
      {problem && <p className="mt-2 text-xs text-warning">{problem}</p>}
      {edited && (
        <p className="mt-2 text-xs text-fg-secondary">
          Earlier settings queued. Your newer edits are kept here.
        </p>
      )}
      {state.phase === "error" && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 text-xs text-accent underline"
        >
          Try again
        </button>
      )}
    </WorkspaceRow>
  );
}
