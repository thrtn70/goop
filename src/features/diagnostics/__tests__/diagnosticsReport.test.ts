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

const job = (state: Job["state"]) =>
  ({ id: "x", kind: "extract", state, payload: { url: "https://private.example/watch?v=SENTINEL_URL" }, result: null }) as unknown as Job;
const failed = {
  id: "y",
  kind: "convert",
  state: { error: { message: "Couldn't convert SENTINEL_FILE.mov", detail: "/Users/someone/SENTINEL_DETAIL" } },
  payload: {},
  result: null,
} as unknown as Job;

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
  jobs: [job("running"), job("running"), job("queued"), job("paused"), job("done"), failed],
};

describe("buildDiagnosticsReport", () => {
  it("lists versions, platform, chosen settings and counts", () => {
    expect(buildDiagnosticsReport(input)).toBe(
      [
        "Goop diagnostics",
        "Goop 0.3.10",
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
    for (const secret of ["/Users", "someone", "secret-project", "tb_SECRET", "firefox", "{title}", "0.3.9", "http", "list", "SENTINEL", "private.example"]) {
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
    expect(text).toContain("\nPlatform unavailable\n");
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

  it("keeps only each tool's real version numbers", () => {
    const text = buildDiagnosticsReport({
      ...input,
      versions: {
        ...input.versions,
        goop: "0.3.10",
        ytDlp: "2026.10.26.private-build",
        galleryDl: "secret_project",
        ffmpeg: "ffmpeg version 8.0-acme-internal Copyright (c) 2000-2025",
        ghostscript: "id_rsa",
        mutool: "1.28.6",
      },
      tesseract: "tb_ABC123",
    });
    expect(text).toContain("yt-dlp 2026.10.26 ·");
    expect(text).toContain("gallery-dl unavailable");
    expect(text).toContain("ffmpeg 8.0 ·");
    expect(text).toContain("Ghostscript unavailable");
    expect(text).toContain("Tesseract unavailable");
    for (const leak of ["private-build", "secret_project", "acme", "id_rsa", "tb_ABC"]) expect(text).not.toContain(leak);
  });

  it("names only a recognized platform and never claims a chip", () => {
    const windows = buildDiagnosticsReport({ ...input, versions: { ...input.versions, os: "Windows 10.0" } });
    expect(windows.split("\n")[2]).toBe("Windows");
    expect(windows).not.toContain("Apple Silicon");
    expect(windows).not.toContain("macOS");
    const odd = buildDiagnosticsReport({ ...input, versions: { ...input.versions, os: "my-hostname.local" } });
    expect(odd.split("\n")[2]).toBe("Platform unavailable");
  });

  it("keeps the Windows Tesseract build number", () => {
    const text = buildDiagnosticsReport({ ...input, tesseract: "5.5.0.20241111" });
    expect(text).toContain("Tesseract 5.5.0.20241111");
  });
});
