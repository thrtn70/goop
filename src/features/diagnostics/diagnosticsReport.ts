import type { HistoryCounts, Job, Settings } from "@/types";
import type { AppVersionInfo } from "@/store/appStore";

export interface DiagnosticsInput {
  readonly versions: AppVersionInfo;
  readonly tesseract: string | null;
  readonly ocrLanguages: number | null;
  readonly settings: Settings | null;
  readonly history: HistoryCounts | null;
  readonly jobs: readonly Job[];
}

const UNAVAILABLE = "unavailable";
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;
const FFMPEG_FIRST_LINE = /^ffmpeg version (\S+)/;
const MACOS = /^macOS \d+(?:\.\d+){0,2}(?: \([0-9A-Za-z]{1,12}\))?$/;
const THEMES = new Set(["dark", "light", "system"]);
const MAX_CONCURRENCY = 16;

function version(value: string | null | undefined): string {
  return value && VERSION.test(value) ? value : UNAVAILABLE;
}

function ffmpegVersion(firstLine: string | null): string {
  const match = firstLine ? FFMPEG_FIRST_LINE.exec(firstLine) : null;
  return version(match?.[1]);
}

function count(value: number | null | undefined): string {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? String(value) : UNAVAILABLE;
}

function concurrency(label: string, value: number): string {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_CONCURRENCY
    ? `${label} ${value} at a time`
    : `${label} ${UNAVAILABLE}`;
}

function onOff(value: boolean): string {
  return value ? "on" : "off";
}

function toolsLine(input: DiagnosticsInput): string {
  const { versions } = input;
  return [
    `yt-dlp ${version(versions.ytDlp)}`,
    `gallery-dl ${version(versions.galleryDl)}`,
    `ffmpeg ${ffmpegVersion(versions.ffmpeg)}`,
    `Ghostscript ${version(versions.ghostscript)}`,
    `mutool ${version(versions.mutool)}`,
    `Tesseract ${version(input.tesseract)}`,
  ].join(" · ");
}

/** Only these settings are ever reported; anything else, including paths, keys and cookies, is left out. */
function settingsLine(settings: Settings | null): string {
  if (!settings) return `Settings: ${UNAVAILABLE}`;
  const theme = THEMES.has(settings.theme) ? settings.theme : UNAVAILABLE;
  return `Settings: ${[
    `theme ${theme}`,
    concurrency("extract", settings.extract_concurrency),
    concurrency("convert", settings.convert_concurrency),
    `hardware acceleration ${onOff(settings.hw_acceleration_enabled)}`,
    `media player ${onOff(settings.media_player_enabled)}`,
    `update checks ${onOff(settings.auto_check_updates)}`,
    `yt-dlp auto-update ${onOff(settings.yt_dlp_auto_update)}`,
    `notifications ${onOff(settings.notifications_enabled)}`,
  ].join(" · ")}`;
}

function historyLine(history: HistoryCounts | null): string {
  if (!history) return `History: ${UNAVAILABLE}`;
  return `History: ${count(history.all)} items (${count(history.extract)} extract, ${count(history.convert)} convert, ${count(history.pdf)} PDF)`;
}

function queueLine(jobs: readonly Job[]): string {
  const of = (state: Job["state"]) => jobs.filter(job => job.state === state).length;
  return `Queue now: ${of("running")} running, ${of("queued")} queued, ${of("paused")} paused`;
}

/**
 * A plain-text report to paste into a bug report. Every value is either a
 * count, an on/off flag, a known keyword or a version that matches a strict
 * pattern, so nothing personal can reach it.
 */
export function buildDiagnosticsReport(input: DiagnosticsInput): string {
  return [
    "Goop diagnostics",
    `Goop ${version(input.versions.goop)} (Apple Silicon)`,
    MACOS.test(input.versions.os) ? input.versions.os : `macOS ${UNAVAILABLE}`,
    toolsLine(input),
    `OCR languages installed: ${count(input.ocrLanguages)}`,
    settingsLine(input.settings),
    historyLine(input.history),
    queueLine(input.jobs),
  ].join("\n");
}
