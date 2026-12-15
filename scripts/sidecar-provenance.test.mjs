import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const script = readFileSync(new URL("./fetch-sidecars.sh", import.meta.url), "utf8");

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
  assert.match(script, /^MACOS_GHOSTSCRIPT_VERSION="10\.08\.0"$/m);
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

// 2026-12-04: osxexperts.net replaced its ffmpeg 7 arm64 zips with 9.1 and
// the pinned URLs stopped resolving, so a fresh release fetch failed. The
// archived snapshots serve the same bytes, held by the unchanged digests.
test("macOS ffmpeg and ffprobe come from fixed archive snapshots with the reviewed digests", () => {
  const pinned = (snapshot, file, digest) =>
    `    fetch_verified "https://web.archive.org/web/${snapshot}id_/https://www.osxexperts.net/${file}.zip" \\\n` +
    `      "${digest}" \\\n` +
    `      /tmp/${file}.zip\n`;
  assert.ok(
    script.includes(
      pinned("20260527053502", "ffmpeg7arm", "563111a239fe70d2e5c84a5382204a7d0bf0a332385a92a44baff36d313e27f2"),
    ),
  );
  assert.ok(
    script.includes(
      pinned("20240417234054", "ffprobe7arm", "e5ae34ee2f0b3594892a695fd733646904bbc7eb40af3b359ed91538ddcb5513"),
    ),
  );
  assert.doesNotMatch(script, /fetch_verified "https:\/\/osxexperts\.net\//);
});

test("the Windows fetch unpacks ffmpeg with the runner's 7-Zip, not unzip", () => {
  const start = script.indexOf("\n  x86_64-pc-windows-msvc)\n");
  assert.notEqual(start, -1, "missing the Windows target");
  const end = script.indexOf("\n    ;;\n", start);
  const windows = script
    .slice(start, end)
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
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
