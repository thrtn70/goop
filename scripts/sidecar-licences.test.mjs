import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LICENCE_TEXTS, bundledLicenceProblems } from "./check-bundled-licences.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const config = JSON.parse(read("src-tauri/tauri.conf.json"));
const fetchScript = read("scripts/fetch-sidecars.sh");
const notice = read("src-tauri/licenses/SIDECAR-SOURCES.txt");
const licensing = read("LICENSING.md");
const pin = (name) => {
  const value = fetchScript.match(new RegExp(`^${name}="([^"]+)"$`, "m"))?.[1];
  assert.ok(value, `fetch-sidecars.sh pins ${name}`);
  return value;
};
const entry = (heading) => {
  const lines = notice.split("\n");
  const start = lines.findIndex(line => line.startsWith(heading));
  assert.notEqual(start, -1, `SIDECAR-SOURCES.txt has an entry starting "${heading}"`);
  const end = lines.findIndex((line, i) => i > start && !line.startsWith("  "));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
};

test("the desktop bundle maps every license text and the source notice", () => {
  for (const resource of [...Object.keys(LICENCE_TEXTS), "licenses/SIDECAR-SOURCES.txt"]) {
    assert.equal(config.bundle.resources[resource], resource);
  }
});

test("each bundled license text is the complete official text", () => {
  assert.deepEqual(bundledLicenceProblems(fileURLToPath(new URL("../src-tauri/", import.meta.url))), []);
});

test("a truncated or missing license file in a packaged app is reported", () => {
  const app = mkdtempSync(join(tmpdir(), "goop-licences-"));
  try {
    const resources = join(app, "Contents", "Resources");
    cpSync(fileURLToPath(new URL("../src-tauri/licenses", import.meta.url)), join(resources, "licenses"), { recursive: true });
    assert.deepEqual(bundledLicenceProblems(resources), []);
    writeFileSync(join(resources, "licenses", "GPL-2.0.txt"), "GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991\n");
    rmSync(join(resources, "licenses", "SIDECAR-SOURCES.txt"));
    const problems = bundledLicenceProblems(resources);
    assert.equal(problems.length, 2);
    assert.match(problems.join("\n"), /GPL-2\.0\.txt/);
    assert.match(problems.join("\n"), /SIDECAR-SOURCES\.txt/);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test("the FFmpeg entry names the exact pinned archives the macOS build ships", () => {
  const archives = [...fetchScript.matchAll(/fetch_verified "(https:\/\/web\.archive\.org\/[^"]*osxexperts\.net\/(ffmpeg|ffprobe)(\d+)arm\.zip)" \\\n\s+"([0-9a-f]{64})"/g)];
  assert.deepEqual(archives.map(match => match[2]), ["ffmpeg", "ffprobe"]);
  const ffmpeg = entry("FFmpeg and ffprobe ");
  for (const [, url, , major, sha] of archives) {
    assert.match(ffmpeg, new RegExp(`^FFmpeg and ffprobe ${major}\\.`));
    assert.ok(ffmpeg.includes(url), `FFmpeg entry names ${url}`);
    assert.ok(ffmpeg.includes(sha), `FFmpeg entry names SHA-256 ${sha}`);
    assert.match(ffmpeg, new RegExp(`https://ffmpeg\\.org/releases/ffmpeg-${major}\\.[\\d.]+\\.tar\\.xz`));
  }
  assert.match(ffmpeg, /GPL-2\.0-or-later/);
  assert.match(ffmpeg, /--enable-gpl/);
});

test("the gallery-dl entry matches the version macOS actually builds", () => {
  const built = read("scripts/gallery-dl-macos-requirements.txt").match(/^gallery-dl==([\d.]+) /m)?.[1];
  assert.ok(built, "gallery-dl-macos-requirements.txt pins gallery-dl");
  assert.equal(pin("GALLERY_DL_VERSION").replace(/^v/, ""), built);
  assert.match(entry(`gallery-dl ${built}`), new RegExp(`/gallery_dl-${built.replaceAll(".", "\\.")}\\.tar\\.gz$`, "m"));
});

test("the Ghostscript, MuPDF and Tesseract entries link the source of the pinned version", () => {
  const gs = pin("MACOS_GHOSTSCRIPT_VERSION");
  assert.ok(entry(`Ghostscript ${gs}`).includes(
    `https://github.com/ArtifexSoftware/ghostpdl-downloads/releases/download/gs${gs.replaceAll(".", "")}/ghostpdl-${gs}.tar.xz`));
  const mupdf = pin("MACOS_MUPDF_VERSION");
  assert.ok(entry(`MuPDF mutool ${mupdf}`).includes(`https://mupdf.com/downloads/archive/mupdf-${mupdf}-source.tar.gz`));
  const tesseract = pin("MACOS_TESSERACT_VERSION");
  assert.ok(entry(`Tesseract ${tesseract}`).includes(
    `https://github.com/tesseract-ocr/tesseract/archive/refs/tags/${tesseract}.tar.gz`));
});

test("the shipped yt-dlp_macos executable is listed as GPL-3.0-or-later with its third-party notices", () => {
  assert.match(fetchScript, /\/releases\/download\/\$\{YT_DLP_VERSION\}\/yt-dlp_macos"/);
  const version = pin("YT_DLP_VERSION");
  const ytDlp = entry(`yt-dlp ${version}`);
  assert.match(ytDlp, /yt-dlp_macos/);
  assert.match(ytDlp, /GPL-3\.0-or-later/);
  assert.match(ytDlp, /yt-dlp-THIRD_PARTY_LICENSES\.txt/);
  assert.ok(ytDlp.includes(`https://github.com/yt-dlp/yt-dlp/archive/refs/tags/${version}.tar.gz`));
  assert.doesNotMatch(notice, /needs no notice/);
  assert.match(licensing, /^\| yt-dlp \| GPL-3\.0-or-later /m);
});

test("LICENSING.md lists the bundled FFmpeg build as GPL, not LGPL", () => {
  assert.match(licensing, /^\| FFmpeg \+ ffprobe \| GPL-2\.0-or-later /m);
  assert.doesNotMatch(licensing, /FFmpeg[^\n]*LGPL/);
  assert.doesNotMatch(licensing, /linking to the Artifex source repositories from the GitHub Release page/);
  assert.match(licensing, /SIDECAR-SOURCES\.txt/);
});

test("anyone can use the written offer's contact without repository permissions", () => {
  assert.match(notice, /three years/);
  assert.doesNotMatch(notice, /labell?ed/i);
  assert.match(notice, /https:\/\/github\.com\/thrtn70\/goop\/issues\/new/);
});
