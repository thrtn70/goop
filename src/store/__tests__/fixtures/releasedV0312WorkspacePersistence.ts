// The draft reader Goop v0.3.12 shipped, copied from the v0.3.12 tag with only
// its storage-key imports pointed at the shared module. Tests save with the
// current writer and read with this copy, so a rollback to v0.3.12 never finds
// a draft it refuses. Do not update it to match later readers.
import { validateVideoOptions, videoDraftSlots } from "@/features/convert/videoOptions";
import { validateAudioOptions } from "@/features/convert/audioOptions";
import { validateImageAlphaPolicy } from "@/features/convert/imageAlphaPolicy";
import { parsePresetBundle, PRESET_BUNDLE_VERSION } from "@/features/presets/io";
import { validBatchStamp } from "@/features/workspace/batchStamp";
import {
  getResponsivenessRecorder,
  type CausalOwner,
  type ResponsivenessRecorder,
} from "@/performance/responsiveness";
import type { RotationDegrees, TrackConvertOptions, TrackDispositionFacts, TrackIdentity, TrackInventory, TrackPresetPolicy, TrackSourceBinding, TrackStreamPolicy, TrackTextFact } from "@/types";
import { consumeNextDraftWriteFailure } from "@/performance/responsivenessBootstrap";
import { DRAFT_STORAGE_KEY, LEGACY_DRAFT_STORAGE_KEY } from "@/store/draftStorageKeys";

export { DRAFT_BACKUP_KEY, DRAFT_STORAGE_KEY, LEGACY_DRAFT_STORAGE_KEY } from "@/store/draftStorageKeys";

export type DraftEntries = Record<string, { value: unknown }>;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
export const DRAFT_ENTRY_LIMIT = 500;
export const DRAFT_BYTE_LIMIT = 512 * 1024;
const TOOLS = new Set(["extract", "convert", "compress", "image", "metadata", "recognize"]);
// The clockwise turns a PDF page card stores; null, no change, is checked
// beside it. Keyed by the union so an added or removed turn fails to compile.
const PAGE_ROTATIONS: ReadonlySet<string> = new Set(Object.keys({ cw90: true, cw180: true, cw270: true } satisfies Record<RotationDegrees, true>));
const SLOTS = new Set<string>([...videoDraftSlots,"ImageOptionsPanel.qualityDraft", "ImageOptionsPanel.widthDraft", "ImageOptionsPanel.heightDraft", "ImageOptionsPanel.appliedQuality", "ImageOptionsPanel.appliedWidth", "ImageOptionsPanel.appliedHeight", "AudioBatchEditor.album", "AudioBatchEditor.albumArtist", "AudioBatchEditor.artist", "AudioBatchEditor.backup", "AudioBatchEditor.comment", "AudioBatchEditor.composer", "AudioBatchEditor.cover", "AudioBatchEditor.disc", "AudioBatchEditor.genre", "AudioBatchEditor.titles", "AudioBatchEditor.tracks", "AudioBatchEditor.year", "AudioTagForm.album", "AudioTagForm.albumArtist", "AudioTagForm.artist", "AudioTagForm.backup", "AudioTagForm.comment", "AudioTagForm.composer", "AudioTagForm.cover", "AudioTagForm.disc", "AudioTagForm.genre", "AudioTagForm.title", "AudioTagForm.track", "AudioTagForm.year", "CompressActionBar.overrideDir", "CompressControls.appliedMode", "CompressControls.lastQuality", "CompressControls.sizeInput", "CompressControls.sizeUnit", "CompressPage.files", "CompressPage.pdfs", "CompressPage.selectedId", "ConvertActionBar.overrideDir", "ConvertPage.files", "ConvertPage.pdfs", "ConvertPage.selectedId", "CropEditor.aspect", "CropEditor.crop", "CropEditor.zoom", "GifOptionsPanel.appliedEnd", "GifOptionsPanel.appliedStart", "GifOptionsPanel.endDraft", "GifOptionsPanel.startDraft", "ImageAppIconFlow.selected", "ImageCropFlow.rect", "ImageOcrFlow.images", "ImageOcrFlow.lang", "ImageOcrFlow.outputKind", "ImagePage.files", "ImagePage.op", "ImageRecompressFlow.quality", "ImageResizeFlow.height", "ImageResizeFlow.mode", "ImageResizeFlow.scale", "ImageResizeFlow.width", "ImageRotateFlow.degrees", "ImageWatermarkFlow.opacity", "ImageWatermarkFlow.position", "ImageWatermarkFlow.text", "ImagesToPdfFlow.images", "MetadataPage.files", "PdfDeleteFlow.pages", "PdfExtractFlow.ranges", "PdfFlow.op", "PdfFlow.quality", "PdfFlow.ranges", "PdfInsertBlankFlow.draft", "PdfInsertBlankFlow.positions", "PdfMetadataForm.author", "PdfMetadataForm.keywords", "PdfMetadataForm.subject", "PdfMetadataForm.title", "PdfOcrFlow.lang", "PdfReorderFlow.pages", "PdfRotateFlow.pages", "PdfSplitEditor.input", "PdfToImagesFlow.dpi", "PdfToImagesFlow.format", "ProbeCard.audioOnly", "ProbeCard.selected", "RecognizePage.input", "RecognizePage.lang", "RecognizePage.outputKind", "TopBar.url", "UrlHero.lastUrl"]);
SLOTS.add("AudioOptionsPanel.savedCustom");
SLOTS.add("AudioOptionsPanel.bitrateDraft");
SLOTS.add("AudioOptionsPanel.appliedBitrate");
SLOTS.add("VideoOptionsPanel.hardwareBitrateDraft");
SLOTS.add("VideoOptionsPanel.savedSoftware");
const LEGACY_VIDEO_SLOTS = new Set([
  "VideoOptionsPanel.crfDraft", "VideoOptionsPanel.bitrateDraft", "VideoOptionsPanel.appliedCrf",
  "VideoOptionsPanel.appliedBitrate", "VideoOptionsPanel.widthDraft", "VideoOptionsPanel.heightDraft",
  "VideoOptionsPanel.appliedWidth", "VideoOptionsPanel.appliedHeight", "VideoOptionsPanel.savedCustom",
]);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string" && item.length <= 4096);
const textBytes = (value: string) => new TextEncoder().encode(value).length;
const exactKeys = (value: Record<string, unknown>, expected: readonly string[]) => {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
};

function trackTextFact(value: unknown): TrackTextFact {
  if (!object(value) || typeof value.kind !== "string") throw new Error("invalid track text fact");
  if (value.kind === "missing" || value.kind === "malformed") {
    if (!exactKeys(value, ["kind"])) throw new Error("invalid track text fact fields");
    return { kind: value.kind };
  }
  if (value.kind === "value" && exactKeys(value, ["kind", "value"]) && typeof value.value === "string" && textBytes(value.value) <= 512) {
    return { kind: "value", value: value.value };
  }
  throw new Error("invalid track text fact");
}

function trackDisposition(value: unknown): TrackDispositionFacts {
  if (!object(value) || !exactKeys(value, ["default", "forced", "attached_pic", "other", "malformed"]) ||
    ![value.default, value.forced, value.attached_pic].every(item => item === null || typeof item === "boolean") ||
    typeof value.malformed !== "boolean" || !object(value.other)) throw new Error("invalid track disposition");
  const other: Array<[string, boolean]> = [];
  for (const [name, enabled] of Object.entries(value.other)) {
    if (textBytes(name) > 512 || typeof enabled !== "boolean") throw new Error("invalid track disposition fact");
    other.push([name, enabled]);
  }
  return {
    default: value.default as boolean | null,
    forced: value.forced as boolean | null,
    attached_pic: value.attached_pic as boolean | null,
    other: Object.fromEntries(other),
    malformed: value.malformed,
  };
}

function trackIdentity(value: unknown): TrackIdentity {
  if (!object(value) || !exactKeys(value, ["index", "codec_type", "codec_name", "container_stream_id", "language", "title", "disposition"]) ||
    !Number.isInteger(value.index) || Number(value.index) < 0 || Number(value.index) > 0xffff_ffff ||
    typeof value.codec_type !== "string" || textBytes(value.codec_type) > 512) throw new Error("invalid track identity");
  return {
    index: Number(value.index),
    codec_type: value.codec_type,
    codec_name: trackTextFact(value.codec_name),
    container_stream_id: trackTextFact(value.container_stream_id),
    language: trackTextFact(value.language),
    title: trackTextFact(value.title),
    disposition: trackDisposition(value.disposition),
  };
}

function trackInventory(value: unknown): TrackInventory {
  if (!object(value) || !exactKeys(value, ["version", "streams"]) || value.version !== 1 || !Array.isArray(value.streams) || value.streams.length > 128) throw new Error("invalid track inventory");
  const streams = value.streams.map(trackIdentity);
  if (streams.some((stream, index) => index > 0 && streams[index - 1].index >= stream.index)) throw new Error("track indices must be unique and ordered");
  return { version: 1, streams };
}

function canonicalU64(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) return false;
  try { return BigInt(value) <= 0xffff_ffff_ffff_ffffn; } catch { return false; }
}

function trackSource(value: unknown): TrackSourceBinding {
  if (!object(value) || !exactKeys(value, ["version", "canonical_path", "size_bytes", "modified_unix_ns", "inventory"]) ||
    value.version !== 1 || typeof value.canonical_path !== "string" || !canonicalU64(value.size_bytes) || !canonicalU64(value.modified_unix_ns)) throw new Error("invalid track source binding");
  const source: TrackSourceBinding = {
    version: 1,
    canonical_path: value.canonical_path,
    size_bytes: value.size_bytes,
    modified_unix_ns: value.modified_unix_ns,
    inventory: trackInventory(value.inventory),
  };
  if (new TextEncoder().encode(JSON.stringify(source)).length > 64 * 1024) throw new Error("track source binding is too large");
  return source;
}

export function validateTrackOptions(value: unknown): TrackConvertOptions | null {
  if (value == null) return null;
  if (!object(value) || typeof value.kind !== "string") throw new Error("invalid track options");
  if (value.kind === "video") {
    if (!exactKeys(value, ["kind", "source", "audio", "subtitles"])) throw new Error("invalid video track options");
    const source = trackSource(value.source);
    const ordinaryVideos = source.inventory.streams.filter(stream => stream.codec_type === "video" && stream.disposition.attached_pic !== true);
    if (ordinaryVideos.length !== 1) throw new Error("video track options require exactly one ordinary video stream");
    const policy = (candidate: unknown, family: "audio" | "subtitle"): TrackStreamPolicy => {
      if (!object(candidate) || typeof candidate.kind !== "string") throw new Error("invalid video track policy");
      if (candidate.kind === "keep_all" || candidate.kind === "none") {
        if (!exactKeys(candidate, ["kind"])) throw new Error("invalid video track policy fields");
        return { kind: candidate.kind };
      }
      if (candidate.kind !== "choose" || !exactKeys(candidate, ["kind", "stream_indices"]) || !Array.isArray(candidate.stream_indices) || candidate.stream_indices.length === 0 ||
        candidate.stream_indices.some(index => !Number.isInteger(index) || Number(index) < 0 || Number(index) > 0xffff_ffff)) throw new Error("invalid video track choice");
      const indices = candidate.stream_indices.map(Number);
      if (new Set(indices).size !== indices.length) throw new Error("duplicate video track choice");
      const selected = source.inventory.streams.filter(stream => stream.codec_type === family && indices.includes(stream.index)).map(stream => stream.index);
      if (selected.length !== indices.length || selected.some((index, position) => index !== indices[position])) throw new Error("video track choice must name its family in source order");
      return { kind: "choose", stream_indices: indices };
    };
    return { kind: "video", source, audio: policy(value.audio, "audio"), subtitles: policy(value.subtitles, "subtitle") };
  }
  if (!exactKeys(value, ["kind", "source", "stream_index"]) || value.kind !== "audio" ||
    !Number.isInteger(value.stream_index) || Number(value.stream_index) < 0 || Number(value.stream_index) > 0xffff_ffff) throw new Error("invalid track options");
  const source = trackSource(value.source);
  const selected = source.inventory.streams.find(stream => stream.index === value.stream_index);
  if (!selected || selected.codec_type !== "audio") throw new Error("selected track is not an audio stream in the source inventory");
  return { kind: "audio", source, stream_index: Number(value.stream_index) };
}

function validateVideoTrackPolicyDraft(value: unknown): void {
  if (value == null) return;
  if (!object(value) || !exactKeys(value, ["source", "audio", "subtitles"])) throw new Error("invalid video track policy draft");
  const withKind = { kind: "video", source: value.source, audio: value.audio, subtitles: value.subtitles };
  const allowEmpty = (candidate: unknown) => object(candidate) && exactKeys(candidate, ["kind", "stream_indices"]) && candidate.kind === "choose" && Array.isArray(candidate.stream_indices) && candidate.stream_indices.length === 0;
  if (allowEmpty(value.audio) || allowEmpty(value.subtitles)) {
    const replacement = (candidate: unknown) => allowEmpty(candidate) ? { kind: "none" } : candidate;
    validateTrackOptions({ ...withKind, audio: replacement(value.audio), subtitles: replacement(value.subtitles) });
  } else {
    validateTrackOptions(withKind);
  }
}

export function cloneTrackOptions(value: TrackConvertOptions | null | undefined): TrackConvertOptions | null {
  return validateTrackOptions(value);
}

function validateTrackPolicy(value: unknown): TrackPresetPolicy | null {
  if (value == null) return null;
  if (!object(value) || typeof value.kind !== "string") throw new Error("invalid pending track policy");
  if (value.kind === "audio") {
    if (!exactKeys(value, ["kind", "selection"]) || !object(value.selection) || !exactKeys(value.selection, ["kind"]) || value.selection.kind !== "choose_per_file") throw new Error("invalid pending audio policy");
    return { kind: "audio", selection: { kind: "choose_per_file" } };
  }
  if (value.kind !== "video" || !exactKeys(value, ["kind", "audio", "subtitles"])) throw new Error("invalid pending video policy");
  const stream = (candidate: unknown) => {
    if (!object(candidate) || !exactKeys(candidate, ["kind"]) || !["keep_all", "choose_per_file", "none"].includes(String(candidate.kind))) throw new Error("invalid pending video stream policy");
    return { kind: candidate.kind as "keep_all" | "choose_per_file" | "none" };
  };
  return { kind: "video", audio: stream(value.audio), subtitles: stream(value.subtitles) };
}

function bounded(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (value == null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= 65536;
  if (Array.isArray(value)) return value.length <= 1000 && value.every(item => bounded(item, depth + 1));
  if (!object(value)) return false;
  return Object.keys(value).length <= 1000 && Object.entries(value).every(([key, item]) => !["__proto__", "prototype", "constructor"].includes(key) && bounded(item, depth + 1));
}

function validFiles(value: unknown, compress: boolean, allowHardware: boolean): boolean {
  if (!Array.isArray(value)) return false;
  return value.every(file => {
    if (!object(file) || typeof file.path !== "string" || !file.path || typeof file.sourceDir !== "string" || (file.id != null && typeof file.id !== "string") || (file.revision != null && (!Number.isSafeInteger(file.revision) || Number(file.revision) < 0))) return false;
    try {
      parsePresetBundle(JSON.stringify({version:PRESET_BUNDLE_VERSION, presets:[{name:"Draft", target:file.target,
        quality_preset:file.qualityPreset, resolution_cap:file.resolutionCap,
        compress_mode:compress ? file.mode : null, gif_options:file.gifOptions,
        metadata_policy:file.metadataPolicy, image_color_policy:file.imageColorPolicy,
        image_alpha_policy:null,
        subtitle:file.subtitle, image_options:file.imageOptions}]}));
      // Drafts retain hidden Automatic quality and temporarily incompatible targets.
      // Validate explicit shape independently; submission performs strict admission.
      validateImageAlphaPolicy(file.imageAlphaPolicy);
      validateAudioOptions(file.audioOptions);
      const videoOptions = validateVideoOptions(file.videoOptions);
      if (!allowHardware && videoOptions?.kind === "hardware_encode") throw new Error("hardware drafts require v2");
      validateTrackOptions(file.trackOptions);
      validateTrackPolicy(file.pendingTrackPolicy);
      validateVideoTrackPolicyDraft(file.videoTrackPolicyDraft);
      if (file.videoTrackOptionsEnabled !== undefined && typeof file.videoTrackOptionsEnabled !== "boolean") throw new Error("invalid video track opt-in marker");
      return !compress || file.mode != null;
    } catch { return false; }
  });
}

function validSlot(slot: string, value: unknown, allowHardware: boolean): boolean {
  if (slot === "AudioOptionsPanel.savedCustom") {
    try { const options = validateAudioOptions(value); return options === null || options.kind === "encode"; } catch { return false; }
  }
  if (slot === "VideoOptionsPanel.savedCustom") {
    try { const options = validateVideoOptions(value); return options === null || options.kind === "encode"; } catch { return false; }
  }
  if (slot === "VideoOptionsPanel.savedSoftware") {
    try { const options = validateVideoOptions(value); return options === null || options.kind === "encode"; } catch { return false; }
  }
  if (slot === "ConvertPage.files") return validFiles(value, false, allowHardware);
  if (slot === "CompressPage.files") return validFiles(value, true, allowHardware);
  if (["ImagePage.files", "MetadataPage.files", "ConvertPage.pdfs", "CompressPage.pdfs", "ImagesToPdfFlow.images", "ImageOcrFlow.images"].includes(slot)) return strings(value);
  if (slot === "ImageAppIconFlow.selected") return object(value) && strings(value.set) && value.set.every(platform => ["macos", "windows", "web"].includes(platform));
  if (slot.endsWith(".pages")) return Array.isArray(value) && value.every(page => object(page) && Number.isSafeInteger(page.originalPage) && typeof page.deleted === "boolean" && (page.rotation === null || (typeof page.rotation === "string" && PAGE_ROTATIONS.has(page.rotation))));
  if (slot.endsWith(".ranges")) return Array.isArray(value) && value.every(range => object(range) && Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && Number(range.start) >= 1 && Number(range.end) >= Number(range.start));
  if (slot === "PdfInsertBlankFlow.positions") return Array.isArray(value) && value.every(position => Number.isSafeInteger(position) && position >= 0);
  if (slot.endsWith(".cover")) return object(value) && ["keep", "remove", "replace"].includes(String(value.kind)) && (value.kind !== "replace" || typeof value.source_path === "string");
  if (["AudioBatchEditor.titles", "AudioBatchEditor.tracks"].includes(slot)) return object(value) && Object.values(value).every(item => typeof item === "string");
  if (slot === "CropEditor.crop" || slot === "ImageCropFlow.rect") {
    if (slot === "ImageCropFlow.rect" && value === null) return true;
    return object(value) && (slot === "CropEditor.crop" ? ["x", "y"] : ["x", "y", "width", "height"]).every(field => typeof value[field] === "number" && Number.isFinite(value[field]));
  }
  if (["ProbeCard.audioOnly", "AudioBatchEditor.backup", "AudioTagForm.backup"].includes(slot)) return typeof value === "boolean";
  if (["CompressControls.lastQuality", "CropEditor.zoom", "ImageRecompressFlow.quality", "ImageResizeFlow.height", "ImageResizeFlow.scale", "ImageResizeFlow.width", "ImageWatermarkFlow.opacity", "PdfToImagesFlow.dpi"].includes(slot)) return typeof value === "number" && Number.isFinite(value);
  if (["ConvertPage.selectedId", "CompressPage.selectedId", "ConvertActionBar.overrideDir", "CompressActionBar.overrideDir", "ProbeCard.selected", "RecognizePage.input", "UrlHero.lastUrl"].includes(slot)) return value === null || typeof value === "string";
  return typeof value === "string";
}

function normalizeSlotValue(slot: string, value: unknown): unknown {
  if (!["ConvertPage.files", "CompressPage.files"].includes(slot) || !Array.isArray(value)) return value;
  return value.map((file) => {
    if (!object(file)) return file;
    const imageTarget = ["png", "jpeg", "webp", "bmp", "tiff", "avif", "jpeg_xl"].includes(String(file.target));
    // A batch stamp only labels the row, so a malformed one is dropped
    // rather than protecting the whole draft store over it.
    const { batch, ...unstamped } = file;
    const normalized = {
      ...("batch" in file && !validBatchStamp(batch) ? unstamped : file),
      ...(imageTarget && file.metadataPolicy == null ? { metadataPolicy: "preserve" } : {}),
      ...(imageTarget && file.imageColorPolicy == null ? { imageColorPolicy: "preserve" } : {}),
    };
    if (slot !== "CompressPage.files" || !object(file.mode) || file.mode.kind !== "target_size_bytes") {
      return normalized;
    }
    return {
      ...normalized,
      mode: { kind: "target_size_bytes", value: BigInt(file.mode.value as number) },
    };
  });
}

// How runtime values are stored: bigints as safe numbers, sets as {set}.
function storedValue(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new Error("Draft number is too large");
    return number;
  }
  if (value instanceof Set) return {set:[...value]};
  return value;
}

export type DraftLimitCounts = { entries: number; bytes: number };
class DraftLimitError extends Error {
  constructor(readonly counts: DraftLimitCounts) { super("Draft storage limit reached"); }
}

function encodeDraftEntriesWithSize(entries: DraftEntries): { raw: string; encodedBytes: number } {
  const raw = JSON.stringify({version:2, entries}, storedValue);
  const encodedBytes = new TextEncoder().encode(raw).length;
  const count = Object.keys(entries).length;
  if (raw.length > DRAFT_BYTE_LIMIT || encodedBytes > DRAFT_BYTE_LIMIT || count > DRAFT_ENTRY_LIMIT) throw new DraftLimitError({ entries: count, bytes: encodedBytes });
  return { raw, encodedBytes };
}

export function encodeDraftEntries(entries: DraftEntries): string {
  return encodeDraftEntriesWithSize(entries).raw;
}

// "oversized" saves exceed the limits every reader applies, so no part of one
// can be read here, recovery included.
export type DraftProtectionReason = "malformed" | "future" | "oversized" | "read_error";
export type DraftLoadOutcome =
  | { kind: "ready"; entries: DraftEntries }
  | { kind: "migration_pending"; entries: DraftEntries; legacy_raw: string }
  | { kind: "protected"; reason: DraftProtectionReason };
export type DraftReadOutcome =
  | { kind: "v2"; entries: DraftEntries }
  | { kind: "legacy"; entries: DraftEntries; legacy_raw: string }
  | { kind: "empty" }
  | { kind: "protected"; reason: DraftProtectionReason };

class DraftDecodeError extends Error {
  constructor(readonly reason: Exclude<DraftProtectionReason, "read_error">) { super(reason); }
}

/** Whether a strict read keeps one stored entry. The writer applies the same test. */
function admissible(key: string, entry: Record<string, unknown>, version: 1 | 2): boolean {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { return false; }
  if (!strings(parts) || parts.length < 2 || parts.length > 20 || !TOOLS.has(parts[0])) return false;
  const slot = parts[parts.length - 1];
  const allowed = version === 1 && slot.startsWith("VideoOptionsPanel.")
    ? LEGACY_VIDEO_SLOTS.has(slot)
    : SLOTS.has(slot);
  return allowed && bounded(entry.value) && validSlot(slot, entry.value, version === 2);
}

// Entries are replaced, never mutated, so a verdict holds while its object lives.
const admissions = new WeakMap<object, { key: string; admitted: boolean }>();

/**
 * Splits entries into those a strict read would keep and the keys of those it
 * would refuse. Saving only the first part means one oversized or unknown
 * draft is not restored after a restart, instead of every draft being refused.
 */
export function admitDraftEntries(entries: DraftEntries): { admitted: DraftEntries; skipped: string[] } {
  const admitted: DraftEntries = {};
  const skipped: string[] = [];
  for (const [key, entry] of Object.entries(entries)) {
    let verdict = admissions.get(entry);
    if (verdict?.key !== key) {
      let stored: unknown;
      try { stored = JSON.parse(JSON.stringify(entry, storedValue)); } catch { stored = null; }
      verdict = { key, admitted: object(stored) && admissible(key, stored, 2) };
      admissions.set(entry, verdict);
    }
    if (verdict.admitted) admitted[key] = entry;
    else skipped.push(key);
  }
  return { admitted, skipped };
}

// A save too large to parse is judged by the version leading its first few
// characters, where every writer puts it; one without may be newer. No writer
// here produces one at a known version, and none of it could be recovered.
const LEADING_VERSION_CHARS = 64;
const LEADING_VERSION = /^\s*\{\s*"version"\s*:\s*(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*[,}]/;
function oversizedReason(raw: string, version: 1 | 2): DraftDecodeError["reason"] {
  const match = LEADING_VERSION.exec(raw.slice(0, LEADING_VERSION_CHARS));
  return match !== null && Number(match[1]) <= version ? "oversized" : "future";
}

function decodeDraftEnvelope(raw: string, version: 1 | 2, strict: boolean): DraftEntries {
  if (raw.length > DRAFT_BYTE_LIMIT || new TextEncoder().encode(raw).length > DRAFT_BYTE_LIMIT) throw new DraftDecodeError(oversizedReason(raw, version));
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new DraftDecodeError("malformed"); }
  if (!object(data) || typeof data.version !== "number") throw new DraftDecodeError("malformed");
  if (data.version > version) throw new DraftDecodeError("future");
  if (!object(data.entries)) throw new DraftDecodeError("malformed");
  // Before the version match: recovery decodes at the save's own version, where
  // this limit applies too.
  if (Object.keys(data.entries).length > DRAFT_ENTRY_LIMIT) throw new DraftDecodeError("oversized");
  if (data.version !== version) throw new DraftDecodeError("malformed");
  const entries: DraftEntries = {};
  for (const [key, entry] of Object.entries(data.entries)) {
    if (!object(entry) || !admissible(key, entry, version)) {
      if (strict) throw new DraftDecodeError("malformed");
      continue;
    }
    const parts = JSON.parse(key) as string[];
    const slot = parts[parts.length - 1];
    const value = slot === "ImageAppIconFlow.selected"
      ? new Set((entry.value as {set:string[]}).set)
      : normalizeSlotValue(slot, entry.value);
    if (version === 1 && slot === "VideoOptionsPanel.savedCustom") {
      const migrated = [...parts];
      migrated[migrated.length - 1] = "VideoOptionsPanel.savedSoftware";
      entries[JSON.stringify(migrated)] = { value };
    } else {
      entries[key] = { value };
    }
  }
  return entries;
}

export function decodeDraftEntries(raw: string): DraftEntries {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!object(parsed) || (parsed.version !== 1 && parsed.version !== 2)) return {};
    return decodeDraftEnvelope(raw, parsed.version, false);
  } catch { return {}; }
}

/** Read and validate protected storage without performing a write. */
export function readDraftEntriesOutcome(storage: Storage): DraftReadOutcome {
  let current: string | null;
  try { current = storage.getItem(DRAFT_STORAGE_KEY); } catch { return { kind: "protected", reason: "read_error" }; }
  if (current !== null) {
    try { return { kind: "v2", entries: decodeDraftEnvelope(current, 2, true) }; }
    catch (error) { return { kind: "protected", reason: error instanceof DraftDecodeError ? error.reason : "malformed" }; }
  }
  let legacyRaw: string | null;
  try { legacyRaw = storage.getItem(LEGACY_DRAFT_STORAGE_KEY); } catch { return { kind: "protected", reason: "read_error" }; }
  if (legacyRaw === null) return { kind: "empty" };
  try { return { kind: "legacy", entries: decodeDraftEnvelope(legacyRaw, 1, false), legacy_raw: legacyRaw }; }
  catch (error) { return { kind: "protected", reason: error instanceof DraftDecodeError ? error.reason : "malformed" }; }
}

export function loadDraftEntriesOutcome(storage: Storage): DraftLoadOutcome {
  const read = readDraftEntriesOutcome(storage);
  if (read.kind === "protected") return read;
  if (read.kind === "v2") return { kind: "ready", entries: read.entries };
  if (read.kind === "empty") return { kind: "ready", entries: {} };
  if (saveDraftEntries(storage, read.entries)) return { kind: "ready", entries: read.entries };
  return { kind: "migration_pending", entries: read.entries, legacy_raw: read.legacy_raw };
}

export function loadBrowserDraftEntriesOutcome(): DraftLoadOutcome {
  if (typeof window === "undefined") return { kind: "ready", entries: {} };
  try { return loadDraftEntriesOutcome(window.localStorage); }
  catch { return { kind: "protected", reason: "read_error" }; }
}
export function loadBrowserDraftEntries(): DraftEntries {
  const outcome = loadBrowserDraftEntriesOutcome();
  return outcome.kind === "protected" ? {} : outcome.entries;
}
export function loadDraftEntries(storage: Storage): DraftEntries {
  const outcome = loadDraftEntriesOutcome(storage);
  return outcome.kind === "protected" ? {} : outcome.entries;
}

export type DraftPersistenceResult =
  | { ok: true; encoded_bytes: number }
  | { ok: false; phase: "encode"; limit?: DraftLimitCounts }
  | { ok: false; phase: "write" };

function closeFailedPersistence(
  recorder: ResponsivenessRecorder,
  owner: CausalOwner | null,
  spanId: number | null,
) {
  if (spanId !== null) recorder.cancelSpan(spanId);
  if (owner !== null) recorder.cancelSetup(owner);
}

/**
 * One authoritative persistence attempt:
 *
 * encode -> write -> structured outcome -> boolean compatibility wrapper
 *    |         |             |
 *    +---------+-------------+-- recorder evidence never changes the result
 */
export function persistDraftEntries(
  storage: Storage,
  entries: DraftEntries,
  recorder: ResponsivenessRecorder,
): DraftPersistenceResult {
  const owner = recorder.startSetup("workspace_drafts");
  const encodeSpan = owner === null ? null : recorder.startSpan({
    owner,
    kind: "draft_encode",
    subjectId: "workspace_drafts",
  });
  let encoded: { raw: string; encodedBytes: number };
  try {
    encoded = encodeDraftEntriesWithSize(admitDraftEntries(entries).admitted);
  } catch (error) {
    closeFailedPersistence(recorder, owner, encodeSpan);
    return error instanceof DraftLimitError
      ? { ok: false, phase: "encode", limit: error.counts }
      : { ok: false, phase: "encode" };
  }
  if (encodeSpan !== null) recorder.endSpan(encodeSpan);

  const writeSpan = owner === null ? null : recorder.startSpan({
    owner,
    kind: "storage_write",
    subjectId: "workspace_drafts",
  });
  try {
    if (consumeNextDraftWriteFailure()) throw new Error("injected draft write failure");
    storage.setItem(DRAFT_STORAGE_KEY, encoded.raw);
  } catch {
    closeFailedPersistence(recorder, owner, writeSpan);
    return { ok: false, phase: "write" };
  }
  if (writeSpan !== null) recorder.endSpan(writeSpan);
  if (owner !== null) recorder.settleSetup(owner);
  return { ok: true, encoded_bytes: encoded.encodedBytes };
}

export function saveDraftEntries(storage: Storage, entries: DraftEntries): boolean {
  return persistDraftEntries(storage, entries, getResponsivenessRecorder()).ok;
}

/** Why the last save did or did not reach storage: a retry can help a refused write, never a save over the limit. */
export type DraftSaveOutcome = { kind: "ok" } | { kind: "write_failed" } | ({ kind: "full" } & DraftLimitCounts);
export function saveDraftEntriesOutcome(storage: Storage, entries: DraftEntries): DraftSaveOutcome {
  const result = persistDraftEntries(storage, entries, getResponsivenessRecorder());
  if (result.ok) return { kind: "ok" };
  return result.phase === "encode" && result.limit ? { kind: "full", ...result.limit } : { kind: "write_failed" };
}
