import { isUntouchedDraft, type getWorkspaceDraftEntries, type WorkspaceTool } from "@/store/workspaceDrafts";
import type { PdfImageFormat, PdfQuality } from "@/types";
import type { PageState } from "./PdfPageCard";
import type { PdfSourceOperationKind } from "./PdfSourceOperation";

// Merge settings belong to the loaded set, page settings to one PDF and
// operation, and the image operations to neither.
export const SET_SCOPE = "pdf";
export const SOURCE_SCOPE = "pdf-source";
export const IMAGES_SCOPE = "pdf-images";
// The only draft Merge owns: older Goop versions kept a lone PDF's settings in the same scope.
export const MERGE_SLOTS = ["PdfFlow.op"];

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
export const OLD_SLOTS: Readonly<Record<PdfSourceOperationKind, readonly string[]>> = {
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

// Older Goop versions saved a page list as soon as the pages were shown.
const changedPages = (pages: readonly PageState[]) =>
  pages.some((page, index) => page.deleted || page.rotation !== null || page.originalPage !== index + 1);

// Compared by value: older Goop versions also saved defaults nobody chose.
function isUnfinished(slot: string, value: unknown): boolean {
  // The last valid ranges outlive cleared text, and the text is saved beside them.
  if (slot.endsWith(".ranges")) return false;
  if (slot in DEFAULTS) return value !== DEFAULTS[slot];
  if (Array.isArray(value)) return slot.endsWith(".pages") ? changedPages(value as PageState[]) : value.length > 0;
  if (typeof value === "string") return value.trim() !== "";
  return value !== null && value !== undefined;
}

const startsWith = (parts: readonly string[], prefix: readonly string[]) => prefix.every((part, index) => parts[index] === part);

type DraftEntries = ReturnType<typeof getWorkspaceDraftEntries>;

/** The settings older Goop versions kept for one PDF, each with the copy its operation's form uses now. */
function oldSettings(entries: DraftEntries, tool: WorkspaceTool, file: string) {
  const old = [tool, ...setScope([file])];
  return Object.entries(entries).flatMap(([key, { value }]) => {
    const parts = JSON.parse(key) as string[];
    if (!startsWith(parts, old) || !isUnfinished(parts[parts.length - 1], value)) return [];
    const rest = parts.slice(old.length);
    const op = OPERATIONS.find(kind => OLD_SLOTS[kind].some(slot => rest[0].startsWith(slot)));
    const copy = op && entries[JSON.stringify([tool, SOURCE_SCOPE, file, op, ...rest])];
    return op ? [{ op, value, copy: copy && !isUntouchedDraft(copy) ? copy : undefined }] : [];
  });
}

/**
 * The operations with edits on this PDF that were not queued. Older settings
 * count only for a PDF loaded alone, the only time a form shows them.
 */
export function unfinishedOperations(entries: DraftEntries, tool: WorkspaceTool, file: string, alone: boolean): PdfSourceOperationKind[] {
  const own = [tool, SOURCE_SCOPE, file];
  const found = new Set<string>();
  for (const [key, { value }] of Object.entries(entries)) {
    const parts = JSON.parse(key) as string[];
    if (startsWith(parts, own) && isUnfinished(parts[parts.length - 1], value)) found.add(parts[own.length]);
  }
  if (alone) oldSettings(entries, tool, file).filter(({ copy }) => !copy).forEach(({ op }) => found.add(op));
  return OPERATIONS.filter(op => found.has(op));
}

/** Whether a newer edit on this PDF replaces an older setting, which would come back without it. */
export const hidesOldSettings = (entries: DraftEntries, tool: WorkspaceTool, file: string) =>
  oldSettings(entries, tool, file).some(({ copy }) => copy !== undefined);

/** Whether the submitted settings are the older ones, which would otherwise come back once the PDF is alone. */
export const submittedOldSettings = (submitted: DraftEntries, tool: WorkspaceTool, file: string, op: PdfSourceOperationKind) =>
  oldSettings(submitted, tool, file).filter(setting => setting.op === op)
    .every(({ value, copy }) => copy !== undefined && JSON.stringify(copy.value) === JSON.stringify(value));
