import { useCallback, useRef, useState, type ReactNode } from "react";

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

function NameList({ names }: { names: readonly string[] }) {
  return names.map((name, i) => (
    <li key={`${i}:${name}`} className="break-all">{name}</li>
  ));
}

/** Always mounted so VoiceOver hears each new note. */
function NoteStatus({ note, children }: { note: DropNoteEntry | null; children?: ReactNode }) {
  return (
    <div role="status" aria-label="Dropped files" className="text-xs text-fg-secondary">
      {note && (
        <div key={note.seq} className="mt-1 flex flex-col gap-1">
          <p className="font-medium text-fg">{note.title}</p>
          {note.detail && <p>{note.detail}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

/** A short note for a fixed place above a list. The names open on request, in a box that scrolls. */
export function CompactDropNote({ note }: { note: DropNoteEntry | null }) {
  return (
    <div className={note ? "pb-3" : undefined}>
      <NoteStatus note={note} />
      {note && note.names.length > 0 && (
        <details key={note.seq} className="mt-1 text-xs text-fg-secondary">
          <summary className="w-fit cursor-pointer text-fg-muted hover:text-fg">
            {note.names.length === 1 ? "File name" : "File names"}
          </summary>
          {/* Focusable, or the keyboard couldn't scroll it. */}
          <ul
            tabIndex={0}
            aria-label="Skipped files"
            className="mt-1 flex max-h-32 flex-col gap-0.5 overflow-auto rounded bg-surface-1 p-2 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-accent"
          >
            <NameList names={note.names} />
          </ul>
        </details>
      )}
    </div>
  );
}

function DropNote({ note, expandable = false }: { note: DropNoteEntry | null; expandable?: boolean }) {
  const rest = note?.names.slice(MAX_LISTED_NAMES) ?? [];
  return (
    <>
      <NoteStatus note={note}>
        {note && note.names.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            <NameList names={note.names.slice(0, MAX_LISTED_NAMES)} />
            {rest.length > 0 && !expandable && <li>and {rest.length} more</li>}
          </ul>
        )}
      </NoteStatus>
      {note && expandable && rest.length > 0 && (
        <details key={note.seq} className="text-xs text-fg-secondary">
          <summary className="cursor-pointer text-fg-muted hover:text-fg">
            {`${rest.length} more skipped ${rest.length === 1 ? "file" : "files"}`}
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            <NameList names={rest} />
          </ul>
        </details>
      )}
    </>
  );
}

export default DropNote;
