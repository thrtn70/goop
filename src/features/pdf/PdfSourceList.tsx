import { X } from "lucide-react";
import { displayNames } from "./pdfNames";

interface PdfSourceListProps {
  files: string[];
  selected: string;
  onSelect: (path: string) => void;
  onRemove: (path: string) => void;
}

export default function PdfSourceList({ files, selected, onSelect, onRemove }: PdfSourceListProps) {
  const names = displayNames(files);
  return (
    <ul aria-label="Loaded PDFs" className="flex flex-col gap-1 text-sm">
      {files.map(path => (
        <li
          key={path}
          className={`flex items-center gap-3 rounded-md border px-3 py-2 transition duration-fast ease-out ${
            path === selected ? "border-accent bg-accent-subtle" : "border-subtle bg-surface-1 hover:border-accent/60"
          }`}
        >
          <button
            type="button"
            aria-pressed={path === selected}
            title={path}
            onClick={() => onSelect(path)}
            className="min-w-0 flex-1 truncate text-left text-fg"
          >
            {names.get(path)}
          </button>
          <button
            type="button"
            onClick={() => onRemove(path)}
            aria-label={`Remove ${names.get(path)}`}
            className="inline-flex items-center justify-center text-fg-muted transition duration-fast ease-out hover:text-error"
          >
            <X size={14} strokeWidth={2.5} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
