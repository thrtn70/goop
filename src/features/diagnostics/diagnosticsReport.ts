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
// Each tool's real version shape. Only the matched numbers are reported, so a
// private build suffix or a stray word never reaches the report.
const SEMVER = /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})(?![\d.])/;
const DATED = /^(\d{4}\.\d{2}\.\d{2})(?![\d])/;
const FFMPEG = /^ffmpeg version n?(\d{1,3}(?:\.\d{1,3}){0,2})(?![\d.])/;
const MACOS = /^macOS \d+(?:\.\d+){0,2}(?: \([0-9A-Za-z]{1,12}\))?$/;
// Windows has no native version source; the browser's "Windows NT 10.0" also
// covers Windows 11, so only the name is reported.
const WINDOWS = /^Windows(?: \d+(?:\.\d+){0,3})?$/;
// The pinned Windows Tesseract reports a dated build: 5.5.0.20241111.
const TESSERACT = /^v?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:\.\d{8})?)(?![\d.])/;
const THEMES = new Set(["dark", "light", "system"]);
const MAX_CONCURRENCY = 16;

function matched(pattern: RegExp, value: string | null | undefined): string {
  return (value ? pattern.exec(value)?.[1] : undefined) ?? UNAVAILABLE;
}

function platform(os: string): string {
  if (MACOS.test(os)) return os;
  return WINDOWS.test(os) ? "Windows" : `Platform ${UNAVAILABLE}`;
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
    `yt-dlp ${matched(DATED, versions.ytDlp)}`,
    `gallery-dl ${matched(SEMVER, versions.galleryDl)}`,
    `ffmpeg ${matched(FFMPEG, versions.ffmpeg)}`,
    `Ghostscript ${matched(SEMVER, versions.ghostscript)}`,
    `mutool ${matched(SEMVER, versions.mutool)}`,
    `Tesseract ${matched(TESSERACT, input.tesseract)}`,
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
    `Goop ${matched(SEMVER, input.versions.goop)}`,
    platform(input.versions.os),
    toolsLine(input),
    `OCR languages installed: ${count(input.ocrLanguages)}`,
    settingsLine(input.settings),
    historyLine(input.history),
    queueLine(input.jobs),
  ].join("\n");
}
