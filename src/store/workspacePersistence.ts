import { validateVideoOptions, videoDraftSlots } from "@/features/convert/videoOptions";
import { validateAudioOptions } from "@/features/convert/audioOptions";
import { validateImageAlphaPolicy } from "@/features/convert/imageAlphaPolicy";
import { parsePresetBundle, PRESET_BUNDLE_VERSION } from "@/features/presets/io";
import { validBatchStamp } from "@/features/workspace/batchStamp";
import { AUDIO_TAG_KEYS, storableTagEdits, validTagEdits } from "@/features/metadata/tagEdits";
import { storableSetAside, validSetAside } from "@/features/metadata/setAside";
import {
  getResponsivenessRecorder,
  type CausalOwner,
  type ResponsivenessRecorder,
} from "@/performance/responsiveness";
import type { RotationDegrees, TrackConvertOptions, TrackDispositionFacts, TrackIdentity, TrackInventory, TrackPresetPolicy, TrackSourceBinding, TrackStreamPolicy, TrackTextFact } from "@/types";
import { consumeNextDraftWriteFailure } from "@/performance/responsivenessBootstrap";
import { isDraftHash, pairStatus, type DraftPair } from "./draftPair";
import { DRAFT_STORAGE_KEY, LEGACY_DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "./draftStorageKeys";
import { editPathAllowed, legacyTagSaveOwed, legacyTagValues, mayHoldLegacyTagDrafts, reconcileTagDrafts, type LegacyAbsorbed } from "./legacyTagDrafts";
import { planTagSave, tagSaveEnvelope, TAG_EDIT_VERSION, type PlannedTagSave } from "./tagSaveText";

export { DRAFT_BACKUP_KEY, DRAFT_STORAGE_KEY, LEGACY_DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "./draftStorageKeys";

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

/** Most items in a list or keys in a record of a shared draft; Goop 0.3.12 refuses more. */
const SHARED_ITEM_LIMIT = 1000;

function bounded(value: unknown, itemLimit: number, depth = 0): boolean {
  if (depth > 16) return false;
  if (value == null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= 65536;
  if (Array.isArray(value)) return value.length <= itemLimit && value.every(item => bounded(item, itemLimit, depth + 1));
  if (!object(value)) return false;
  return Object.keys(value).length <= itemLimit && Object.entries(value).every(([key, item]) => !["__proto__", "prototype", "constructor"].includes(key) && bounded(item, itemLimit, depth + 1));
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
  // Older Goop versions saved every per-track value; forms now migrate and retire these.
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

type EncodedDrafts = {
  shared: string; sharedBytes: number; editsJson: string; hasEdits: boolean; count: number;
  /** The older Goop's values the shared text still holds; none once memory holds no older slot. */
  kept: Record<string, string>;
};

/**
 * Encodes the shared drafts and the tag edits apart, each in its own envelope.
 * The limits apply to both together, as they are one save.
 */
function encodeDraftParts(entries: DraftEntries): EncodedDrafts {
  const shared: DraftEntries = {};
  const edits: DraftEntries = {};
  for (const [key, entry] of Object.entries(entries)) (tagSaveSlot(key) === null ? shared : edits)[key] = entry;
  const hasEdits = Object.keys(edits).length > 0;
  // The released writer always emits compact JSON. Even a Clear that restores
  // the same entries must break the pair when an older Goop rewrites them.
  const sharedRaw = JSON.stringify({version:2, entries: shared}, storedValue) + (hasEdits ? "\n" : "");
  const editsJson = JSON.stringify(edits, storedValue);
  const editsRaw = tagSaveEnvelope(editsJson);
  const sharedBytes = textBytes(sharedRaw);
  const length = sharedRaw.length + (hasEdits ? editsRaw.length : 0);
  const encodedBytes = sharedBytes + (hasEdits ? textBytes(editsRaw) : 0);
  const count = Object.keys(entries).length;
  if (length > DRAFT_BYTE_LIMIT || encodedBytes > DRAFT_BYTE_LIMIT || count > DRAFT_ENTRY_LIMIT) throw new DraftLimitError({ entries: count, bytes: encodedBytes });
  return { shared: sharedRaw, sharedBytes, editsJson, hasEdits, count, kept: legacyTagValues(shared) };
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
  // The load took in older tag values no tag save holds, and saving them
  // failed: memory holds their only copy, so the next save writes them.
  | { kind: "save_pending"; entries: DraftEntries }
  // Both saves together are over a limit: every readable draft is kept, and
  // nothing is written until the user frees room.
  | { kind: "full"; entries: DraftEntries; limit: DraftLimitCounts }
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
  return allowed && bounded(entry.value, SHARED_ITEM_LIMIT) && validSlot(slot, entry.value, version === 2);
}

// How the tag save checks one slot's value, and the part of the value an
// editor holds that a draft keeps, or null when a save keeps none of it.
type TagSaveSlot = {
  readonly valid: (value: unknown) => boolean;
  readonly storable: (value: unknown) => Readonly<Record<string, unknown>> | null;
};
// Edits are kept or dropped one by one, each trimmed to what a draft reads back.
const editsSlot = (keyAllowed: (key: string) => boolean): TagSaveSlot => ({
  valid: value => validTagEdits(value, keyAllowed),
  storable: value => object(value) ? storableTagEdits(value, keyAllowed) : null,
});
const setAsideSlot = (keyAllowed: (key: string) => boolean): TagSaveSlot => ({
  valid: value => validSetAside(value, keyAllowed),
  storable: value => validSetAside(value, keyAllowed) ? storableSetAside(value) : null,
});
const audioTagKey = (key: string) => AUDIO_TAG_KEYS.includes(key);

// Audio tag edits, and the older values a load set aside, are saved under their
// own key, in their own envelope. Goop 0.3.12 refuses every saved draft when
// one has a slot it does not know, so the drafts it reads must never hold these.
const TAG_SAVE_SLOTS = new Map<string, TagSaveSlot>([
  ["AudioTagForm.edits", editsSlot(audioTagKey)],
  ["AudioBatchEditor.titleEdits", editsSlot(editPathAllowed)],
  ["AudioBatchEditor.trackEdits", editsSlot(editPathAllowed)],
  ["AudioTagForm.setAside", setAsideSlot(audioTagKey)],
  ["AudioBatchEditor.titlesSetAside", setAsideSlot(editPathAllowed)],
  ["AudioBatchEditor.tracksSetAside", setAsideSlot(editPathAllowed)],
]);

/** The tag save slot a key names, or null for any other draft. */
function tagSaveSlot(key: string): TagSaveSlot | null {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { return null; }
  if (!strings(parts) || parts.length < 2 || parts.length > 20 || parts[0] !== "metadata") return null;
  return TAG_SAVE_SLOTS.get(parts[parts.length - 1]) ?? null;
}

export function mergeRestoredDrafts(saved: DraftEntries, live: DraftEntries): DraftEntries {
  const merged = { ...saved };
  let changed = false;
  for (const [key, entry] of Object.entries(live)) {
    if (!Object.hasOwn(saved, key)) {
      merged[key] = entry;
      changed = true;
      continue;
    }
    const restored = saved[key].value;
    if (tagSaveSlot(key) === null || !object(restored) || !object(entry.value)) continue;
    if (Object.keys(entry.value).some(field => !Object.hasOwn(restored, field))) {
      merged[key] = { value: { ...entry.value, ...restored } };
      changed = true;
    }
  }
  return changed ? merged : saved;
}

/**
 * Whether a strict read of the tag save keeps one entry. Only this Goop reads
 * the tag save, so its maps have no item limit: older drafts, set-aside texts
 * and merged track paths may pass 1,000, and the save's byte limit bounds them.
 */
function admissibleEdit(key: string, entry: Record<string, unknown>): boolean {
  const slot = tagSaveSlot(key);
  return slot !== null && bounded(entry.value, Infinity) && slot.valid(entry.value);
}

type DraftEntry = DraftEntries[string];
// What a save keeps of one entry: the entry itself, the storable part of a tag
// save map, "empty" when such a map has nothing left to keep, or null when a
// strict read would refuse it. A tag save map is trimmed before that read.
type Admission = DraftEntry | "empty" | null;

function admitEntry(key: string, entry: DraftEntry): Admission {
  let stored: unknown;
  try { stored = JSON.parse(JSON.stringify(entry, storedValue)); } catch { return null; }
  if (!object(stored)) return null;
  const slot = tagSaveSlot(key);
  if (slot === null) return admissible(key, stored, 2) ? entry : null;
  const value = slot.storable(stored.value);
  if (value === null) return null;
  if (Object.keys(value).length === 0) return "empty";
  return admissibleEdit(key, { value }) ? { value } : null;
}

// Entries are replaced, never mutated, so a verdict holds while its object lives.
const admissions = new WeakMap<object, { key: string; admission: Admission }>();

/**
 * Splits entries into what a strict read would keep and the keys of those it
 * would refuse. Saving only the first part means one oversized or unknown
 * draft is not restored after a restart, instead of every draft being refused.
 * An edit map keeps or drops each edit on its own: one of another shape, for a
 * key its form doesn't have, or with a value too long to store is dropped, and
 * a kept one forgets a replaced value or stored record a draft would not read
 * back, so its form asks about it again after a restart. The map is left out
 * when no edit is left, and skipped only when it is not a map; the form shows
 * which values a restart would lose.
 */
export function admitDraftEntries(entries: DraftEntries): { admitted: DraftEntries; skipped: string[] } {
  const admitted: DraftEntries = {};
  const skipped: string[] = [];
  for (const [key, entry] of Object.entries(entries)) {
    let verdict = admissions.get(entry);
    if (verdict?.key !== key) {
      verdict = { key, admission: admitEntry(key, entry) };
      admissions.set(entry, verdict);
    }
    if (verdict.admission === null) skipped.push(key);
    else if (verdict.admission !== "empty") admitted[key] = verdict.admission;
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

type EntryAdmission = (key: string, entry: Record<string, unknown>) => boolean;

type DraftEnvelope = Record<string, unknown> & { entries: Record<string, unknown> };

// One stored save's top level, checked at its expected version.
function parseDraftEnvelope(raw: string, version: 1 | 2): DraftEnvelope {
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
  return data as DraftEnvelope;
}

function decodeDraftEnvelope(
  raw: string,
  version: 1 | 2,
  strict: boolean,
  admit: EntryAdmission = (key, entry) => admissible(key, entry, version),
): DraftEntries {
  return decodeEnvelopeEntries(parseDraftEnvelope(raw, version).entries, version, strict, admit);
}

function decodeEnvelopeEntries(
  stored: Record<string, unknown>,
  version: 1 | 2,
  strict: boolean,
  admit: EntryAdmission,
): DraftEntries {
  const entries: DraftEntries = {};
  for (const [key, entry] of Object.entries(stored)) {
    if (!object(entry) || !admit(key, entry)) {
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

// The tag save: its edits, the shared save it was written with, and the older
// Goop's values it took in from that shared save.
type TagSave = { entries: DraftEntries; pair: DraftPair | undefined; absorbed: LegacyAbsorbed };
const NO_TAG_SAVE: TagSave = { entries: {}, pair: undefined, absorbed: {} };

// undefined when absent, null when present in another form.
function storedPair(value: unknown): DraftPair | undefined | null {
  if (value === undefined) return undefined;
  return object(value) && exactKeys(value, ["before", "after"]) && isDraftHash(value.before, true) && isDraftHash(value.after, true)
    ? { before: value.before, after: value.after }
    : null;
}

function storedAbsorbed(value: unknown): LegacyAbsorbed | null {
  if (value === undefined) return {};
  return object(value) && Object.entries(value).every(([key, hash]) => isDraftHash(key) && isDraftHash(hash))
    ? value as LegacyAbsorbed
    : null;
}

/** A strict read refuses a pair or a taken-in record of another form; recovery drops it. */
function decodeTagSave(raw: string, strict: boolean): TagSave {
  const data = parseDraftEnvelope(raw, TAG_EDIT_VERSION);
  const entries = decodeEnvelopeEntries(data.entries, TAG_EDIT_VERSION, strict, admissibleEdit);
  const pair = storedPair(data.pair);
  const absorbed = storedAbsorbed(data.absorbed);
  if (strict && (pair === null || absorbed === null)) throw new DraftDecodeError("malformed");
  return { entries, pair: pair ?? undefined, absorbed: absorbed ?? {} };
}

function decodeSharedDrafts(raw: string): DraftEntries {
  const parsed: unknown = JSON.parse(raw);
  if (!object(parsed) || (parsed.version !== 1 && parsed.version !== 2)) return {};
  return decodeDraftEnvelope(raw, parsed.version, false);
}

/**
 * The entries Goop 0.3.12 could restore from one shared save stored under a key
 * it reads at `keyVersion`: its load keeps them, or its recovery offers them.
 * Recovery skips each entry it can't use, so so does this. Empty when it reads
 * none: a newer, oversized or unparseable save.
 */
export function decodeReplayableDrafts(raw: string, keyVersion: 1 | 2): DraftEntries {
  try {
    if (raw.length > DRAFT_BYTE_LIMIT) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!object(parsed) || (parsed.version !== 1 && parsed.version !== 2) || parsed.version > keyVersion) return {};
    return decodeDraftEnvelope(raw, parsed.version, false);
  } catch { return {}; }
}

function readableOr<T>(decode: () => T, fallback: T): T {
  try { return decode(); } catch { return fallback; }
}

// Every readable entry of a backup holding each saved part by its storage key.
function decodeDraftParts(parts: Record<string, unknown>): DraftEntries {
  const current = parts[DRAFT_STORAGE_KEY];
  const shared = current ?? parts[LEGACY_DRAFT_STORAGE_KEY];
  const edits = parts[TAG_EDIT_STORAGE_KEY];
  const tagSave = typeof edits === "string" ? readableOr(() => decodeTagSave(edits, false), NO_TAG_SAVE) : NO_TAG_SAVE;
  return reconcileTagDrafts({
    entries: { ...(typeof shared === "string" ? readableOr(() => decodeSharedDrafts(shared), {}) : {}), ...tagSave.entries },
    status: pairStatus(typeof current === "string" ? current : null, tagSave.pair),
    absorbed: tagSave.absorbed,
  });
}

/** Every entry of a saved copy that can still be read, skipping the rest. */
export function decodeDraftEntries(raw: string): DraftEntries {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (object(parsed) && object(parsed.parts)) return decodeDraftParts(parsed.parts);
    return reconcileTagDrafts({ entries: decodeSharedDrafts(raw), status: "foreign", absorbed: {} });
  } catch { return {}; }
}

/**
 * The saved drafts as one string, for a backup recovery can read back: the
 * shared drafts alone while no edits are saved, else each part by its key.
 */
export function readSavedDraftsRaw(storage: Storage): string | null {
  const current = storage.getItem(DRAFT_STORAGE_KEY);
  const sharedKey = current === null ? LEGACY_DRAFT_STORAGE_KEY : DRAFT_STORAGE_KEY;
  const shared = current ?? storage.getItem(LEGACY_DRAFT_STORAGE_KEY);
  const edits = storage.getItem(TAG_EDIT_STORAGE_KEY);
  if (edits === null) return shared;
  return JSON.stringify({ parts: { ...(shared === null ? {} : { [sharedKey]: shared }), [TAG_EDIT_STORAGE_KEY]: edits } });
}

const READ_FAILED = Symbol("read failed");
function readKey(storage: Storage, key: string): string | null | typeof READ_FAILED {
  try { return storage.getItem(key); } catch { return READ_FAILED; }
}

type PartRead<T> = { kind: "empty" } | { kind: "readable"; part: T } | { kind: "protected"; reason: DraftProtectionReason };
const READ_ERROR: PartRead<never> = { kind: "protected", reason: "read_error" };

function decodedPart<T>(decode: () => T): PartRead<T> {
  try { return { kind: "readable", part: decode() }; }
  catch (error) { return { kind: "protected", reason: error instanceof DraftDecodeError ? error.reason : "malformed" }; }
}

// The shared drafts: the current save, else an older Goop's legacy one.
type SharedPart = { entries: DraftEntries; current: string | null; legacyRaw: string | null };

function readSharedPart(storage: Storage): PartRead<SharedPart> {
  const current = readKey(storage, DRAFT_STORAGE_KEY);
  if (current === READ_FAILED) return READ_ERROR;
  if (current !== null) return decodedPart(() => ({ entries: decodeDraftEnvelope(current, 2, true), current, legacyRaw: null }));
  const legacyRaw = readKey(storage, LEGACY_DRAFT_STORAGE_KEY);
  if (legacyRaw === READ_FAILED) return READ_ERROR;
  if (legacyRaw === null) return { kind: "empty" };
  return decodedPart(() => ({ entries: decodeDraftEnvelope(legacyRaw, 1, false), current: null, legacyRaw }));
}

function readTagPart(raw: ReturnType<typeof readKey>): PartRead<TagSave> {
  if (raw === READ_FAILED) return READ_ERROR;
  return raw === null ? { kind: "empty" } : decodedPart(() => decodeTagSave(raw, true));
}

export type DraftKeyClass = "empty" | "readable" | DraftProtectionReason;
const keyClass = (read: PartRead<unknown>): DraftKeyClass => read.kind === "protected" ? read.reason : read.kind;

/** How each save reads now. Both are always read, whatever the other holds. */
export function classifySavedDrafts(storage: Storage): { shared: DraftKeyClass; tag: DraftKeyClass } {
  return { shared: keyClass(readSharedPart(storage)), tag: keyClass(readTagPart(readKey(storage, TAG_EDIT_STORAGE_KEY))) };
}

// A newer Goop's save or a refused read outranks a save this Goop cannot
// parse: replacing either could lose drafts another reader still holds.
const HARD_REFUSALS: ReadonlySet<DraftProtectionReason> = new Set(["future", "read_error"]);
function refusal(...reads: readonly PartRead<unknown>[]): DraftProtectionReason | null {
  const reasons = reads.flatMap(read => read.kind === "protected" ? [read.reason] : []);
  return reasons.find(reason => HARD_REFUSALS.has(reason)) ?? reasons[0] ?? null;
}

// The writer's own measure, so a load over a limit says so before any save.
export function combinedLimit(entries: DraftEntries, current: string | null = null, hasSide = false): DraftLimitCounts | null {
  try {
    const encoded = encodeDraftParts(admitDraftEntries(entries).admitted);
    const planned = planDraftWrite(encoded, current, hasSide);
    return planned.fits ? null : { entries: encoded.count, bytes: planned.bytes };
  } catch (error) {
    if (error instanceof DraftLimitError) return error.counts;
    throw error;
  }
}

/**
 * What a load reads, and whether it is over a limit. `owed` says the shared
 * drafts still hold an older Goop's tag slot or the tag save still records
 * older values, so the caller must save: a new value has no other copy, and
 * the shared drafts must lose every older slot.
 */
export function readSavedDrafts(storage: Storage): { read: DraftReadOutcome; limit: DraftLimitCounts | null; owed: boolean } {
  const shared = readSharedPart(storage);
  const rawTag = readKey(storage, TAG_EDIT_STORAGE_KEY);
  const tag = readTagPart(rawTag);
  const reason = refusal(shared, tag);
  if (reason !== null) return { read: { kind: "protected", reason }, limit: null, owed: false };
  const sharedPart = shared.kind === "readable" ? shared.part : null;
  const tagSave = tag.kind === "readable" ? tag.part : NO_TAG_SAVE;
  const merged = { ...sharedPart?.entries, ...tagSave.entries };
  const count = Object.keys(merged).length;
  const current = sharedPart?.current ?? null;
  const bytes = textBytes(current ?? sharedPart?.legacyRaw ?? "") + (typeof rawTag === "string" ? textBytes(rawTag) : 0);
  const entries = reconcileTagDrafts({
    entries: merged,
    status: pairStatus(sharedPart?.current ?? null, tagSave.pair),
    absorbed: tagSave.absorbed,
  });
  const limit = count > DRAFT_ENTRY_LIMIT || bytes > DRAFT_BYTE_LIMIT
    ? { entries: count, bytes }
    : combinedLimit(entries, current, tag.kind === "readable");
  const owed = legacyTagSaveOwed(merged, tagSave.absorbed);
  if (sharedPart?.legacyRaw) return { read: { kind: "legacy", entries, legacy_raw: sharedPart.legacyRaw }, limit, owed };
  if (sharedPart === null && Object.keys(entries).length === 0) return { read: { kind: "empty" }, limit, owed };
  return { read: { kind: "v2", entries }, limit, owed };
}

/**
 * Read and validate protected storage without performing a write. Both saves
 * are read as strictly as each other, and either one refused protects both.
 */
export function readDraftEntriesOutcome(storage: Storage): DraftReadOutcome {
  return readSavedDrafts(storage).read;
}

/**
 * Load the saved drafts. The only writes are the ones a load owes: moving an
 * older format forward, and saving older tag values it took in or set aside,
 * so a later older session cannot replace their only copy, which also removes
 * the older slots from the shared drafts.
 */
export function loadDraftEntriesOutcome(storage: Storage): DraftLoadOutcome {
  const { read, limit, owed } = readSavedDrafts(storage);
  if (read.kind === "protected") return read;
  const entries = read.kind === "empty" ? {} : read.entries;
  if (limit !== null) return { kind: "full", entries, limit };
  if (read.kind === "legacy") {
    if (saveDraftEntries(storage, entries)) return { kind: "ready", entries };
    return { kind: "migration_pending", entries, legacy_raw: read.legacy_raw };
  }
  if (!owed || saveDraftEntries(storage, entries)) return { kind: "ready", entries };
  return { kind: "save_pending", entries };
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

// The older Goop's tag values a stored shared text holds, which this save's edits take in.
function absorbedFrom(current: string | null): Record<string, string> {
  if (current === null || !mayHoldLegacyTagDrafts(current)) return {};
  return legacyTagValues(readableOr(() => decodeSharedDrafts(current), {}));
}

function planDraftWrite(encoded: EncodedDrafts, current: string | null, hasSide: boolean): PlannedTagSave {
  return planTagSave({
    shared: encoded.shared,
    sharedBytes: encoded.sharedBytes,
    current,
    entriesJson: encoded.editsJson,
    needed: encoded.hasEdits || hasSide,
    absorbed: absorbedFrom(current),
    kept: encoded.kept,
    byteLimit: DRAFT_BYTE_LIMIT,
  });
}

function refuseFuture(raw: string | null, version: 1 | 2) {
  if (raw === null) return;
  try {
    parseDraftEnvelope(raw, version);
  } catch (error) {
    if (!(error instanceof DraftDecodeError) || error.reason === "future") throw error;
  }
}

function writeDraftParts(storage: Storage, encoded: EncodedDrafts): PlannedTagSave {
  const current = storage.getItem(DRAFT_STORAGE_KEY);
  const side = storage.getItem(TAG_EDIT_STORAGE_KEY);
  if (current === null) refuseFuture(storage.getItem(LEGACY_DRAFT_STORAGE_KEY), 1);
  else refuseFuture(current, 2);
  refuseFuture(side, TAG_EDIT_VERSION);
  const planned = planDraftWrite(encoded, current, side !== null);
  if (!planned.fits) return planned;
  if (planned.text !== null) storage.setItem(TAG_EDIT_STORAGE_KEY, planned.text);
  storage.setItem(DRAFT_STORAGE_KEY, encoded.shared);
  if (planned.finished !== null) storage.setItem(TAG_EDIT_STORAGE_KEY, planned.finished);
  return planned;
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
  let encoded: EncodedDrafts;
  try {
    encoded = encodeDraftParts(admitDraftEntries(entries).admitted);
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
  let written: PlannedTagSave;
  try {
    if (consumeNextDraftWriteFailure()) throw new Error("injected draft write failure");
    written = writeDraftParts(storage, encoded);
  } catch {
    closeFailedPersistence(recorder, owner, writeSpan);
    return { ok: false, phase: "write" };
  }
  if (!written.fits) {
    closeFailedPersistence(recorder, owner, writeSpan);
    return { ok: false, phase: "encode", limit: { entries: encoded.count, bytes: written.bytes } };
  }
  if (writeSpan !== null) recorder.endSpan(writeSpan);
  if (owner !== null) recorder.settleSetup(owner);
  return { ok: true, encoded_bytes: written.bytes };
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
