import { useCallback, useRef, useState } from "react";

const MAX_LISTED_NAMES = 10;

export interface DropNoteContent {
  readonly title: string;
  readonly detail?: string;
  readonly names: readonly string[];
}

interface DropNoteEntry extends DropNoteContent {
  /** Distinct per note, so a repeated one is announced again. */
  readonly seq: number;
}

export function useDropNote() {
  const [note, setNote] = useState<DropNoteEntry | null>(null);
  const seq = useRef(0);
  const showNote = useCallback((content: DropNoteContent | null) => {
    setNote(content ? { ...content, seq: ++seq.current } : null);
  }, []);
  return [note, showNote] as const;
}

export function skippedNote(names: readonly string[], reader: string): DropNoteContent | null {
  if (names.length === 0) return null;
  return { title: `Skipped ${names.length} ${names.length === 1 ? "file" : "files"} ${reader} can't read`, names };
}

function DropNote({ note }: { note: DropNoteEntry | null }) {
  return (
    // Always mounted so VoiceOver hears each new note.
    <div role="status" aria-label="Dropped files" className="text-xs text-fg-secondary">
      {note && (
        <div key={note.seq} className="mt-1 flex flex-col gap-1">
          <p className="font-medium text-fg">{note.title}</p>
          {note.detail && <p>{note.detail}</p>}
          {note.names.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {note.names.slice(0, MAX_LISTED_NAMES).map((name, i) => (
                <li key={`${i}:${name}`} className="break-all">{name}</li>
              ))}
              {note.names.length > MAX_LISTED_NAMES && (
                <li>and {note.names.length - MAX_LISTED_NAMES} more</li>
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export default DropNote;
