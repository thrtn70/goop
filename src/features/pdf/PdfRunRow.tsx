interface PdfRunRowProps {
  label: string;
  busy: boolean;
  disabled: boolean;
  error: string | null;
  onRun: () => void;
}

export default function PdfRunRow({ label, busy, disabled, error, onRun }: PdfRunRowProps) {
  return (
    <div className="mt-2 flex items-center gap-3 border-t border-subtle pt-4">
      <button
        type="button"
        disabled={disabled || busy}
        onClick={onRun}
        className="btn-press rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition duration-fast ease-out enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? "Running..." : label}
      </button>
      {error && <span className="text-xs text-error">{error}</span>}
    </div>
  );
}
