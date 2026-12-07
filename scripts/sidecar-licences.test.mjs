import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const config = JSON.parse(read("src-tauri/tauri.conf.json"));
const fetchScript = read("scripts/fetch-sidecars.sh");
const pin = (name) => fetchScript.match(new RegExp(`^${name}="([^"]+)"$`, "m"))?.[1];

test("desktop bundle carries the license texts the bundled sidecars require", () => {
  const texts = [
    ["licenses/GPL-2.0.txt", /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/],
    ["licenses/AGPL-3.0.txt", /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/],
    ["licenses/Apache-2.0.txt", /Apache License\s+Version 2\.0, January 2004/],
    ["licenses/SIDECAR-SOURCES.txt", /source code/i],
  ];
  for (const [resource, heading] of texts) {
    assert.equal(config.bundle.resources[resource], resource);
    assert.match(read(`src-tauri/${resource}`), heading);
  }
});

test("the sidecar source notice names each copyleft sidecar at its pinned version", () => {
  const notice = read("src-tauri/licenses/SIDECAR-SOURCES.txt");
  assert.match(notice, /FFmpeg and ffprobe 7\.0[\s\S]*GPL-2\.0-or-later/);
  assert.match(notice, /--enable-gpl/);
  assert.ok(notice.includes("https://ffmpeg.org/releases/ffmpeg-7.0.tar.xz"));
  assert.ok(notice.includes(`gallery-dl ${pin("GALLERY_DL_VERSION").replace(/^v/, "")}`));
  assert.ok(notice.includes(`Ghostscript ${pin("MACOS_GHOSTSCRIPT_VERSION")}`));
  assert.ok(notice.includes(`MuPDF mutool ${pin("MACOS_MUPDF_VERSION")}`));
  assert.ok(notice.includes(`Tesseract ${pin("MACOS_TESSERACT_VERSION")}`));
  assert.match(notice, /three years/);
});

test("LICENSING.md lists the bundled FFmpeg build as GPL, not LGPL", () => {
  const licensing = read("LICENSING.md");
  assert.match(licensing, /^\| FFmpeg \+ ffprobe \| GPL-2\.0-or-later /m);
  assert.doesNotMatch(licensing, /FFmpeg[^\n]*LGPL/);
  assert.doesNotMatch(licensing, /linking to the Artifex source repositories from the GitHub Release page/);
  assert.match(licensing, /SIDECAR-SOURCES\.txt/);
});
