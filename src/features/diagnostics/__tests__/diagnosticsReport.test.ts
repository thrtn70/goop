import { describe, expect, it } from "vitest";
import type { Job, Settings } from "@/types";
import { buildDiagnosticsReport, type DiagnosticsInput } from "../diagnosticsReport";

const settings = {
  output_dir: "/Users/someone/Movies/Goop",
  output_dir_extract: "/Users/someone/Downloads/secret-project",
  theme: "dark",
  yt_dlp_last_update_ms: 1n,
  extract_concurrency: 3,
  convert_concurrency: 2,
  auto_check_updates: true,
  yt_dlp_auto_update: false,
  dismissed_update_version: "0.3.9",
  history_view_mode: "list",
  queue_sidebar_width: 320,
  hw_acceleration_enabled: true,
  cookies_from_browser: "firefox:someone-profile",
  has_seen_onboarding: true,
  notifications_enabled: true,
  media_player_enabled: false,
  extract_naming_scheme: "{title}",
  default_metadata_policy: "preserve",
  torbox_api_key: "tb_SECRET_KEY_123",
} as unknown as Settings;

const job = (state: Job["state"]) => ({ id: "x", kind: "convert", state }) as unknown as Job;

const input: DiagnosticsInput = {
  versions: {
    goop: "0.3.10",
    ytDlp: "2026.10.26",
    galleryDl: "1.32.19",
    ffmpeg: "ffmpeg version 8.0 Copyright (c) 2000-2025 the FFmpeg developers",
    ghostscript: "10.08.0",
    mutool: "1.28.6",
    os: "macOS 15.6 (24G84)",
  },
  tesseract: "5.5.4",
  ocrLanguages: 3,
  settings,
  history: { all: 412, extract: 310, convert: 95, pdf: 7 },
  jobs: [job("running"), job("running"), job("queued"), job("paused"), job("done")],
};

describe("buildDiagnosticsReport", () => {
  it("lists versions, platform, chosen settings and counts", () => {
    expect(buildDiagnosticsReport(input)).toBe(
      [
        "Goop diagnostics",
        "Goop 0.3.10 (Apple Silicon)",
        "macOS 15.6 (24G84)",
        "yt-dlp 2026.10.26 · gallery-dl 1.32.19 · ffmpeg 8.0 · Ghostscript 10.08.0 · mutool 1.28.6 · Tesseract 5.5.4",
        "OCR languages installed: 3",
        "Settings: theme dark · extract 3 at a time · convert 2 at a time · hardware acceleration on · media player off · update checks on · yt-dlp auto-update off · notifications on",
        "History: 412 items (310 extract, 95 convert, 7 PDF)",
        "Queue now: 2 running, 1 queued, 1 paused",
      ].join("\n"),
    );
  });

  it("never includes paths, keys, cookies, names or URLs", () => {
    const text = buildDiagnosticsReport(input);
    for (const secret of ["/Users", "someone", "secret-project", "tb_SECRET", "firefox", "{title}", "0.3.9", "http", "list"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("shows unavailable for missing or odd values instead of passing them through", () => {
    const text = buildDiagnosticsReport({
      ...input,
      versions: {
        ...input.versions,
        ytDlp: null,
        ffmpeg: "ffmpeg version /opt/homebrew/Cellar/ffmpeg built here",
        mutool: "error: /Users/someone/bin/mutool: not found",
        os: "Darwin /Users/someone",
      },
      tesseract: null,
      ocrLanguages: null,
      settings: null,
      history: null,
    });
    expect(text).toContain("yt-dlp unavailable");
    expect(text).toContain("ffmpeg unavailable");
    expect(text).toContain("mutool unavailable");
    expect(text).toContain("Tesseract unavailable");
    expect(text).toContain("\nmacOS unavailable\n");
    expect(text).toContain("OCR languages installed: unavailable");
    expect(text).toContain("Settings: unavailable");
    expect(text).toContain("History: unavailable");
    expect(text).not.toContain("/opt");
    expect(text).not.toContain("someone");
  });

  it("does not pass through an unexpected theme or out-of-range numbers", () => {
    const text = buildDiagnosticsReport({
      ...input,
      settings: { ...settings, theme: "/Users/someone" as Settings["theme"], extract_concurrency: 1e9 },
    });
    expect(text).toContain("theme unavailable");
    expect(text).toContain("extract unavailable");
    expect(text).not.toContain("someone");
  });
});
