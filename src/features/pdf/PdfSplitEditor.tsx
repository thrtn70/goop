import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import { useEffect, useMemo } from "react";
import type { PageRange } from "@/types";

interface PdfSplitEditorProps {
  totalPages: number;
  ranges: PageRange[];
  onChange: (ranges: PageRange[]) => void;
  /** Whether the text as typed now is a valid set of ranges for this file. */
  onValidityChange?: (valid: boolean) => void;
}

/**
 * Pure-frontend mirror of the backend range parser — keeps the input
 * responsive without a round-trip per keystroke. The backend validates
 * again before actually splitting (don't trust the UI with destructive
 * operations).
 */
export function parseRanges(input: string, totalPages: number): {
  ranges: PageRange[];
  error: string | null;
} {
  const trimmed = input.trim();
  if (!trimmed) return { ranges: [], error: "Enter a range (e.g. 1-3, 7-10)" };
  if (totalPages === 0) return { ranges: [], error: "Document has no pages" };
  const out: PageRange[] = [];
  for (const segment of trimmed.split(",")) {
    const seg = segment.trim();
    if (!seg) return { ranges: [], error: "Extra comma in range" };
    // The whole segment must be one page or one start-end pair.
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(seg);
    const start = match ? Number(match[1]) : NaN;
    const end = match ? Number(match[2] ?? match[1]) : NaN;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
      return { ranges: [], error: `"${seg}" isn't a valid range` };
    }
    if (end < start) return { ranges: [], error: `"${seg}" has end before start` };
    if (end > totalPages) {
      return { ranges: [], error: `"${seg}" goes past page ${totalPages}` };
    }
    out.push({ start, end });
  }
  return { ranges: out, error: null };
}

const sameRanges = (a: PageRange[], b: PageRange[]) =>
  a.length === b.length && a.every((range, index) => range.start === b[index].start && range.end === b[index].end);

export default function PdfSplitEditor({
  totalPages,
  ranges: parentRanges,
  onChange,
  onValidityChange,
}: PdfSplitEditorProps) {
  const [input, setInput] = useWorkspaceDraftState("PdfSplitEditor.input", "");
  const { ranges, error } = useMemo(() => parseRanges(input, totalPages), [input, totalPages]);

  // The parent keeps the last valid ranges, so it also needs to know whether
  // the text as typed now is valid; invalid text must not submit old ranges.
  // Kept out of saved drafts: it is derived from the text and the page count.
  useEffect(() => {
    onValidityChange?.(!error);
  }, [error, onValidityChange]);

  // Keep the parent in sync whenever parsing succeeds. Reopening the form reads
  // the same ranges again; reporting them would count as an edit.
  useMemoEffect(() => {
    if (!error && !sameRanges(ranges, parentRanges)) onChange(ranges);
  }, [input, error, ranges, onChange]);

  const preview =
    ranges.length === 1
      ? "1 file"
      : ranges.length > 1
        ? `${ranges.length} files`
        : "";

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="pdf-split-pages" className="text-xs text-fg-muted">
        Page ranges
      </label>
      <input
        id="pdf-split-pages"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder={`e.g. 1-3, 7-10  (this PDF has ${totalPages} pages)`}
        className="rounded-md bg-surface-2 px-3 py-1.5 text-sm text-fg transition duration-fast ease-out focus:outline-hidden focus:ring-2 focus:ring-accent"
        aria-invalid={error ? true : false}
        aria-describedby="pdf-split-pages-help"
      />
      <span id="pdf-split-pages-help" className="text-xs">
        {error ? (
          <span className="text-error">{error}</span>
        ) : preview ? (
          <span className="text-fg-muted">Will produce {preview}.</span>
        ) : null}
      </span>
    </div>
  );
}

// Tiny helper — like useEffect but resets dependency-comparison for the
// case where the effect body owns the reference (avoids an unstable
// `onChange` prop causing an infinite loop).
function useMemoEffect(cb: () => void, deps: unknown[]): void {
  useEffect(() => {
    cb();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
