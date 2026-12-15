#!/usr/bin/env node
// Prove that a resources folder carries every sidecar license text in full,
// plus the exact SIDECAR-SOURCES.txt and FFmpeg library notice in this
// checkout.
//
// Usage:
//   node scripts/check-bundled-licences.mjs --app <Goop.app>
//
// Exit 0: every file is present and exact. 1: a file is missing or differs.
// 2: usage error.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const LICENCE_TEXTS = Object.freeze({
  "licenses/GPL-2.0.txt": "edaef632cbb643e4e7a221717a6c441a4c1a7c918e6e4d56debc3d8739b233f6",
  "licenses/GPL-3.0.txt": "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986",
  "licenses/AGPL-3.0.txt": "57c8ff33c9c0cfc3ef00e650a1cc910d7ee479a8bc509f6c9209a7c2a11399d6",
  "licenses/Apache-2.0.txt": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  "licenses/yt-dlp-THIRD_PARTY_LICENSES.txt": "472aefe951c7db35e1657c1d13fd337140511ed6f2b329205105ad441c5a02b7",
});

// Notices Goop writes itself, checked against this checkout. fetch-sidecars.sh
// checks the FFmpeg one against the sources the macOS build compiles.
export const CHECKOUT_NOTICES = Object.freeze([
  "licenses/SIDECAR-SOURCES.txt",
  "licenses/ffmpeg-THIRD_PARTY_LICENSES.txt",
  "licenses/gallery-dl-THIRD_PARTY_LICENSES.txt",
]);
const CHECKOUT_RESOURCES = fileURLToPath(new URL("../src-tauri/", import.meta.url));

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export function bundledLicenceProblems(resourcesDir) {
  const notices = Object.fromEntries(CHECKOUT_NOTICES.map((notice) => [notice, sha256(join(CHECKOUT_RESOURCES, notice))]));
  const expected = { ...LICENCE_TEXTS, ...notices };
  return Object.entries(expected).flatMap(([resource, digest]) => {
    const path = join(resourcesDir, resource);
    if (!existsSync(path)) return [`${resource} is missing`];
    const actual = sha256(path);
    return actual === digest ? [] : [`${resource} has SHA-256 ${actual}, expected ${digest}`];
  });
}

function main() {
  let app;
  try {
    ({ values: { app } } = parseArgs({ options: { app: { type: "string" } } }));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (!app) {
    console.error("usage: node scripts/check-bundled-licences.mjs --app <Goop.app>");
    process.exit(2);
  }
  const problems = bundledLicenceProblems(join(resolve(app), "Contents", "Resources"));
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`all ${Object.keys(LICENCE_TEXTS).length + CHECKOUT_NOTICES.length} license files are in the bundle and exact`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
