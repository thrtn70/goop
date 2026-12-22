import { useId } from "react";

export function basename(p: string): string {
  return p.replace(/\\/g, "/").split("/").pop() ?? p;
}

/** Shown under a field whose typed value is too long to keep as a draft. */
export const DRAFT_TOO_LONG_NOTE = "Too long to keep as a draft. Save now or it is lost when Goop closes.";

/** The note under a too-long field, linked from the field by `id`. */
export function DraftTooLongNote({ id }: { id: string }) {
  return (
    <p id={id} className="text-xs text-warning">
      {DRAFT_TOO_LONG_NOTE}
    </p>
  );
}

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  inputMode?: "text" | "numeric";
  disabled?: boolean;
  /** The value is too long to keep as a draft, so a note says so. */
  draftTooLong?: boolean;
}

/** Labeled text input matching the PDF metadata form styling. */
export function TextField({ label, value, onChange, placeholder, inputMode, disabled, draftTooLong }: TextFieldProps) {
  const id = useId();
  const noteId = `${id}-draft`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs uppercase tracking-wide text-fg-muted">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode={inputMode}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-describedby={draftTooLong ? noteId : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md bg-surface-2 px-3 py-2 text-sm text-fg transition duration-fast ease-out focus:outline-hidden focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
      />
      {draftTooLong && <DraftTooLongNote id={noteId} />}
    </div>
  );
}
