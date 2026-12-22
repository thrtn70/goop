import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const script = readFileSync(new URL("./fetch-sidecars.sh", import.meta.url), "utf8");

function windowsFetch() {
  const start = script.indexOf("\n  x86_64-pc-windows-msvc)\n");
  assert.notEqual(start, -1, "missing the Windows target");
  const end = script.indexOf("\n    ;;\n", start);
  return script
    .slice(start, end)
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

test("macOS Homebrew sidecars fail closed on installation and version drift", () => {
  assert.doesNotMatch(script, /brew" install --quiet (?:ghostscript|mupdf-tools|tesseract) \|\| true/);
  for (const variable of [
    "MACOS_GHOSTSCRIPT_VERSION",
    "MACOS_MUPDF_VERSION",
    "MACOS_TESSERACT_VERSION",
  ]) {
    assert.match(script, new RegExp(`^${variable}="[0-9.]+"$`, "m"));
  }
  assert.match(script, /Ghostscript version drift/);
  assert.match(script, /MuPDF version drift/);
  assert.match(script, /Tesseract version drift/);
  assert.match(script, /^MACOS_GHOSTSCRIPT_VERSION="10\.08\.1"$/m);
  assert.match(script, /^MACOS_MUPDF_VERSION="1\.28\.7"$/m);
  assert.match(script, /^MACOS_TESSERACT_VERSION="5\.5\.5"$/m);
});

test("macOS Homebrew sidecars preserve the reviewed runner formula set", () => {
  assert.doesNotMatch(script, /"\$GS_BREW" update/);
  assert.doesNotMatch(script, /"\$GS_BREW" upgrade/);
  assert.match(script, /if ! "\$GS_BREW" list --versions "\$formula"/);
  assert.match(script, /"\$GS_BREW" install --quiet "\$formula"/);
  for (const formula of ["ghostscript", "mupdf-tools", "tesseract"]) {
    assert.match(script, new RegExp(`ensure_reviewed_brew_formula ${formula}`));
  }
});

// 2026.08.19's frozen binaries carry certifi 2026.07.22, which still trusts
// the compromised "emSign ECC Root CA - G3"; 2026.10.21's carry 2026.10.19,
// which still trusts "emSign Root CA - C1" and "emSign ECC Root CA - C3".
// check-yt-dlp-runtime.mjs proves each fetched binary clears the floors; this
// records the reviewed pin.
test("yt-dlp is pinned to a release whose binaries carry the patched certifi and urllib3", () => {
  assert.match(script, /^YT_DLP_VERSION="2026\.10\.26"$/m);
  for (const asset of ["WINDOWS", "MACOS", "PORTABLE"]) {
    assert.match(script, new RegExp(`^YT_DLP_${asset}_SHA256="[0-9a-f]{64}"$`, "m"));
  }
});

test("Ghostscript resources are replaced on every run", () => {
  assert.doesNotMatch(script, /if \[ ! -d "\$OUT_DIR\/gs-resources\/Resource" \]/);
  assert.match(
    script,
    /rm -rf "\$OUT_DIR\/gs-resources"\n\s+GS_SHARE="\$GS_PREFIX\/share\/ghostscript"/,
  );
});

test("the Windows fetch unpacks ffmpeg with the runner's 7-Zip, not unzip", () => {
  const windows = windowsFetch();
  assert.doesNotMatch(windows, /\bunzip\b/, "windows-latest does not ship unzip");
  assert.match(windows, /^ {4}"\$SEVENZIP" x \/tmp\/ffmpeg\.zip -o\/tmp\/ffmpeg_extract -y > \/dev\/null$/m);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    assert.match(windows, new RegExp(`cp /tmp/ffmpeg_extract/\\*/bin/${tool}\\.exe "\\$OUT_DIR/${tool}-\\$TARGET\\.exe"`));
  }
  assert.match(windows, /^ {4}rm -rf \/tmp\/ffmpeg\.zip \/tmp\/ffmpeg_extract$/m);
  assert.ok(
    windows.indexOf('SEVENZIP="/c/Program Files/7-Zip/7z.exe"') < windows.indexOf('"$SEVENZIP" x /tmp/ffmpeg.zip'),
    "7-Zip must be located before ffmpeg is unpacked",
  );
});

test("the Windows ffmpeg comes from a fixed archive snapshot, not the rolling gyan.dev folder", () => {
  // gyan.dev keeps only current builds under /packages, so a pinned old
  // version there starts returning 404 once a newer release ships.
  assert.doesNotMatch(script, /fetch_verified \\?\s*"https:\/\/www\.gyan\.dev\/ffmpeg\/builds\/packages\//);
  assert.match(
    script,
    /^ {6}"https:\/\/web\.archive\.org\/web\/20261112084538id_\/https:\/\/www\.gyan\.dev\/ffmpeg\/builds\/packages\/ffmpeg-8\.1\.2-essentials_build\.zip" \\\n {6}"db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec" \\$/m,
  );
});

test("the Windows Ghostscript is the reviewed Artifex release, the version macOS pins", () => {
  const windows = windowsFetch();
  const macosPin = script.match(/^MACOS_GHOSTSCRIPT_VERSION="([0-9.]+)"$/m)?.[1];
  const windowsPin = windows.match(/^ {4}GS_VER_NODOT="([0-9]+)"$/m)?.[1];
  assert.ok(macosPin, "missing the macOS Ghostscript pin");
  assert.equal(windowsPin, macosPin.replaceAll(".", ""), "macOS and Windows must pin the same Ghostscript");
  assert.match(
    windows,
    /^ {4}fetch_verified \\\n {6}"https:\/\/github\.com\/ArtifexSoftware\/ghostpdl-downloads\/releases\/download\/gs\$\{GS_VER_NODOT\}\/gs\$\{GS_VER_NODOT\}w64\.exe" \\\n {6}"e661bfbbbbbd3935a5b6f26dd5e5856e3b1434288178a1132be1cdd5fc28adb8" \\\n {6}\/tmp\/gs\.exe$/m,
  );
});
