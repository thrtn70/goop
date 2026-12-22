import type { MetadataView } from "@/types";
import { tagMoveStamp } from "./pendingTagWrites";

/**
 * What the editor flow reads from disk while a tag save is checked. A save
 * sends the values the editor shows; when a newer read of one of its files
 * shows other tags, no tags, or fails, those values are no longer what the
 * user saw last, so the save must not go.
 */
export interface TagReadWatch {
  /** Whether a watched file was read again differently, or its read failed, since the watch began. */
  moved(): boolean;
  stop(): void;
}

interface Watch {
  readonly shown: ReadonlyMap<string, MetadataView>;
  moved: boolean;
}

const watches = new Set<Watch>();
// The move count each view was asked for at, so a check counts every save that moved since.
const stamps = new WeakMap<MetadataView, number>();

// Views come straight from the backend, so their JSON text compares their content.
const text = (view: MetadataView) => JSON.stringify(view, (_key, value: unknown) => (typeof value === "bigint" ? `${value}n` : value));
const sameView = (a: MetadataView, b: MetadataView) => a === b || text(a) === text(b);

/** Watches reads of the files in `views`, the views the editor shows. Call `stop` when done. */
export function watchTagReads(views: readonly MetadataView[]): TagReadWatch {
  const watch: Watch = { shown: new Map(views.map((view) => [view.path, view])), moved: false };
  watches.add(watch);
  return {
    moved: () => watch.moved,
    stop: () => {
      watches.delete(watch);
    },
  };
}

/** The flow read `path` as `view`, asked for when the move count was `asked`. */
export function tagReadArrived(path: string, view: MetadataView, asked: number): void {
  stamps.set(view, asked);
  for (const watch of watches) {
    const shown = watch.shown.get(path);
    if (shown !== undefined && !watch.moved && !sameView(shown, view)) watch.moved = true;
  }
}

/** The flow could not read `paths`. */
export function tagReadFailed(paths: readonly string[]): void {
  for (const watch of watches) {
    if (paths.some((path) => watch.shown.has(path))) watch.moved = true;
  }
}

/**
 * The earliest move count any of `views` was asked for at; the count now for
 * a view the flow never reported.
 */
export function tagReadsSince(views: readonly MetadataView[]): number {
  const now = tagMoveStamp();
  return Math.min(now, ...views.map((view) => stamps.get(view) ?? now));
}

/**
 * The move count each file of `views` was asked for at, by path; the count now
 * for a view the flow never reported, and the earliest for a file shown twice.
 */
export function tagReadStamps(views: readonly MetadataView[]): ReadonlyMap<string, number> {
  const now = tagMoveStamp();
  const found = new Map<string, number>();
  for (const view of views) {
    const stamp = stamps.get(view) ?? now;
    found.set(view.path, Math.min(stamp, found.get(view.path) ?? stamp));
  }
  return found;
}
