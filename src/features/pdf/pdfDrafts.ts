import type { WorkspaceTool } from "@/store/workspaceDrafts";
import type { PdfImageFormat, PdfQuality } from "@/types";
import type { PageState } from "./PdfPageCard";
import type { PdfSourceOperationKind } from "./PdfSourceOperation";

// Merge settings belong to the loaded set, page settings to one PDF and
// operation, and the image operations to neither.
export const SET_SCOPE = "pdf";
export const SOURCE_SCOPE = "pdf-source";
export const IMAGES_SCOPE = "pdf-images";
// The slots the PDF forms own in a set scope older Goop versions shared with the image forms.
export const PDF_SLOTS = ["Pdf"];

export const setScope = (files: readonly string[]) => [SET_SCOPE, ...[...files].sort()];

export const DEFAULT_QUALITY: PdfQuality = "ebook";
export const DEFAULT_IMAGE_FORMAT: PdfImageFormat = "png";
export const DEFAULT_DPI = 150;
export const DEFAULT_LANGUAGE = "eng";

const DEFAULTS: Readonly<Record<string, unknown>> = {
  "PdfFlow.quality": DEFAULT_QUALITY,
  "PdfToImagesFlow.format": DEFAULT_IMAGE_FORMAT,
  "PdfToImagesFlow.dpi": DEFAULT_DPI,
  "PdfOcrFlow.lang": DEFAULT_LANGUAGE,
};

// Each operation's slot prefixes in the scope older Goop versions kept for one PDF.
const OLD_SLOTS: Readonly<Record<PdfSourceOperationKind, readonly string[]>> = {
  split: ["PdfFlow.ranges", "PdfSplitEditor."],
  compress: ["PdfFlow.quality"],
  reorder: ["PdfReorderFlow."],
  delete_pages: ["PdfDeleteFlow."],
  rotate: ["PdfRotateFlow."],
  extract_pages: ["PdfExtractFlow"],
  insert_blank: ["PdfInsertBlankFlow."],
  set_metadata: ["PdfMetadataForm."],
  extract_text: [],
  extract_images: ["PdfToImagesFlow."],
  pdf_ocr: ["PdfOcrFlow."],
};
const OPERATIONS = Object.keys(OLD_SLOTS) as PdfSourceOperationKind[];

/** The old slots that retire with a finished operation: its settings and the old operation choice. */
export const oldSlots = (op: PdfSourceOperationKind) => ["PdfFlow.op", ...OLD_SLOTS[op]];

// Older Goop versions saved a page list as soon as the pages were shown.
const changedPages = (pages: readonly PageState[]) =>
  pages.some((page, index) => page.deleted || page.rotation !== null || page.originalPage !== index + 1);

// Compared by value: older Goop versions also saved defaults nobody chose.
function isUnfinished(slot: string, value: unknown): boolean {
  if (slot in DEFAULTS) return value !== DEFAULTS[slot];
  if (Array.isArray(value)) return slot.endsWith(".pages") ? changedPages(value as PageState[]) : value.length > 0;
  return value !== "" && value !== null && value !== undefined;
}

const startsWith = (parts: readonly string[], prefix: readonly string[]) => prefix.every((part, index) => parts[index] === part);

/**
 * The operations with edits on this PDF that were not queued. Older settings
 * count only for a PDF loaded alone, the only time a form shows them.
 */
export function unfinishedOperations(entries: Readonly<Record<string, { value: unknown }>>, tool: WorkspaceTool, file: string, alone: boolean): PdfSourceOperationKind[] {
  const own = [tool, SOURCE_SCOPE, file];
  const old = [tool, ...setScope([file])];
  const found = new Set<string>();
  for (const [key, { value }] of Object.entries(entries)) {
    const parts = JSON.parse(key) as string[];
    if (!isUnfinished(parts[parts.length - 1], value)) continue;
    if (startsWith(parts, own)) found.add(parts[own.length]);
    if (!alone || !startsWith(parts, old)) continue;
    const rest = parts.slice(old.length);
    const op = OPERATIONS.find(kind => OLD_SLOTS[kind].some(slot => rest[0].startsWith(slot)));
    if (op && !(JSON.stringify([...own, op, ...rest]) in entries)) found.add(op);
  }
  return OPERATIONS.filter(op => found.has(op));
}
