#!/usr/bin/env node
// Ties src-tauri/licenses/gallery-dl-THIRD_PARTY_LICENSES.txt to the pinned
// source archives its texts come from.
//
// gallery-dl-notice.json lists the notice's header and, for each component,
// its heading, the SHA-256 of the text under that heading, and the archive
// members the text is cut from. noticeProblems() checks a notice against
// those digests without any archive. The CLI rebuilds the notice from the
// archives themselves:
//
//   gallery-dl-notice.mjs --check --map M --notice N --sources DIR [--sources DIR ...]
//     fails unless N is, byte for byte, the text M's archives give, and each
//     section has its pinned digest. Each archive must be in exactly one DIR.
//   gallery-dl-notice.mjs --write ...
//     writes N from the archives and pins each section's digest in M, for a
//     version bump. Review the diff of both.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const RULE = "-".repeat(80);
export const EXTRACTS = ["sqlite-blessing", "python-incorporated"];
const SQLITE_START = "The author disclaims copyright";
const SQLITE_END = "share freely";
const PYTHON_START = "Licenses and Acknowledgements for Incorporated Software";
const MAX_MEMBER_BYTES = 64 * 1024 * 1024;

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

export const sectionHeading = ({ name, spdx, url }) => `\n${RULE}\n${name} | ${spdx}\nURL: ${url}\n${RULE}\n`;

// The lines of TEXT, split where Python's str.splitlines() splits them.
const LINE_BREAKS = new Set(["\n", "\r", "\v", "\f", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029"]);
export function pySplitLines(text) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (!LINE_BREAKS.has(text[i])) continue;
    lines.push(text.slice(start, i));
    if (text[i] === "\r" && text[i + 1] === "\n") i += 1;
    start = i + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

// An archive member's bytes as text: UTF-8 (a byte order mark is kept), Unix
// line ends, and exactly one final newline.
export function normalizeMember(bytes, what = "the member") {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${what} is not UTF-8`);
  }
  return `${text.replaceAll("\r\n", "\n").replace(/\n+$/, "")}\n`;
}

// The part of a member's TEXT a section quotes. With no EXTRACT, all of it.
//   sqlite-blessing: sqlite3.h's public-domain blessing, without the comment
//     markers around it.
//   python-incorporated: Doc/license.rst from the licences of the software
//     CPython incorporates to the end.
export function extractText(text, extract) {
  if (extract === undefined) return text;
  const lines = pySplitLines(text);
  if (extract === "sqlite-blessing") {
    const start = lines.findIndex((line) => line.includes(SQLITE_START));
    const end = start === -1 ? -1 : lines.findIndex((line, i) => i >= start && line.includes(SQLITE_END));
    if (end === -1) throw new Error("no SQLite blessing in the member");
    return `${lines
      .slice(start, end + 1)
      .map((line) => (line.startsWith("** ") ? line.slice(3) : line.replace(/^\*+/, "")))
      .join("\n")}\n`;
  }
  if (extract === "python-incorporated") {
    const start = lines.indexOf(PYTHON_START);
    if (start === -1) throw new Error(`no "${PYTHON_START}" heading in the member`);
    return `${lines.slice(start).join("\n").replace(/\n+$/, "")}\n`;
  }
  throw new Error(`unknown extract ${extract}`);
}

// What is wrong with NOTICE against MAP's header, headings, order and pinned
// section digests; empty when nothing is.
export function noticeProblems(map, notice) {
  if (!notice.startsWith(map.header)) return ["the notice does not start with the map's header"];
  const problems = [];
  let pos = map.header.length;
  for (const [i, section] of map.sections.entries()) {
    const heading = sectionHeading(section);
    if (!notice.startsWith(heading, pos)) {
      const where = i === 0 ? "where the header ends" : `after ${map.sections[i - 1].name}'s text`;
      return [...problems, `no heading for ${section.name} ${where}`];
    }
    const start = pos + heading.length;
    const next = map.sections[i + 1];
    const end = next ? notice.indexOf(sectionHeading(next), start) : notice.length;
    if (end === -1) return [...problems, `no heading for ${next.name} after ${section.name}`];
    if (sha256(notice.slice(start, end)) !== section.sha256) {
      problems.push(`${section.name}: the text under its heading is not the pinned text`);
    }
    pos = end;
  }
  return problems;
}

const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;

function mapProblems(map) {
  if (typeof map?.header !== "string" || !Array.isArray(map.sections) || map.sections.length === 0) {
    return ["the map needs a header and at least one section"];
  }
  return map.sections.flatMap((section, i) => {
    const label = typeof section?.name === "string" ? section.name : `section ${i + 1}`;
    const strings = ["name", "spdx", "url", "sha256"].filter((key) => typeof section?.[key] !== "string");
    if (strings.length) return [`${label} has no ${strings.join(", ")}`];
    if (!Array.isArray(section.texts) || section.texts.length === 0) return [`${label} names no texts`];
    return section.texts.flatMap(({ archive, member, extract }) => [
      ...(typeof archive === "string" && FILE_NAME.test(archive) ? [] : [`${label} names archive ${archive}, which is not a file name`]),
      ...(typeof member === "string" && member && !member.split("/").includes("..") ? [] : [`${label} names member ${member}, which is not a path inside its archive`]),
      ...(extract === undefined || EXTRACTS.includes(extract) ? [] : [`${label} uses unknown extract ${extract}`]),
    ]);
  });
}

// Reads archive members from source folders, listing each archive once.
function archiveReader(sourceDirs) {
  const listings = new Map();
  const locate = (archive) => {
    const found = sourceDirs.map((dir) => join(dir, archive)).filter((path) => existsSync(path) && statSync(path).isFile());
    if (found.length === 0) throw new Error(`${archive} is in none of ${sourceDirs.join(", ")}`);
    if (found.length > 1) throw new Error(`${archive} is in more than one of ${sourceDirs.join(", ")}`);
    return found[0];
  };
  return (archive, member) => {
    const path = locate(archive);
    if (!listings.has(path)) {
      listings.set(path, execFileSync("tar", ["-tf", path], { encoding: "utf8", maxBuffer: MAX_MEMBER_BYTES }).split("\n"));
    }
    const count = listings.get(path).filter((entry) => entry === member).length;
    if (count !== 1) throw new Error(`${archive} does not hold ${member}${count > 1 ? " exactly once" : ""}`);
    return execFileSync("tar", ["-xOf", path, member], { maxBuffer: MAX_MEMBER_BYTES });
  };
}

// The notice MAP describes, built from READ(archive, member), and the digest
// of each section's text.
export function buildNotice(map, read) {
  const digests = [];
  const parts = [map.header];
  for (const section of map.sections) {
    const body = section.texts
      .map(({ archive, member, extract }) => extractText(normalizeMember(read(archive, member), `${archive}'s ${member}`), extract))
      .join("\n");
    digests.push(sha256(body));
    parts.push(sectionHeading(section), body);
  }
  return { notice: parts.join(""), digests };
}

const USAGE = "usage: gallery-dl-notice.mjs --check|--write --map FILE --notice FILE --sources DIR [--sources DIR ...]";

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (mode !== "--check" && mode !== "--write") return null;
  const options = { mode, sources: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) return null;
    if (flag === "--sources") options.sources.push(value);
    else if (flag === "--map" || flag === "--notice") options[flag.slice(2)] = value;
    else return null;
  }
  return options.map && options.notice && options.sources.length ? options : null;
}

function main(argv) {
  const options = parseArgs(argv);
  if (!options) {
    console.error(USAGE);
    return 2;
  }
  const map = JSON.parse(readFileSync(options.map, "utf8"));
  const invalid = mapProblems(map);
  if (invalid.length) throw new Error(`${basename(options.map)}: ${invalid.join("; ")}`);

  if (options.mode === "--check") {
    const problems = noticeProblems(map, readFileSync(options.notice, "utf8"));
    if (problems.length) throw new Error(`${basename(options.notice)}: ${problems.join("; ")}`);
  }
  const { notice, digests } = buildNotice(map, archiveReader(options.sources));
  if (options.mode === "--write") {
    const pinned = { ...map, sections: map.sections.map((section, i) => ({ ...section, sha256: digests[i] })) };
    writeFileSync(options.notice, notice);
    writeFileSync(options.map, `${JSON.stringify(pinned, null, 2)}\n`);
    return 0;
  }
  if (readFileSync(options.notice, "utf8") !== notice) {
    throw new Error(`${basename(options.notice)}: the notice is not the text the map's archives give; rebuild it with --write and review the diff`);
  }
  return 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`gallery-dl-notice: ${error.message}`);
    process.exitCode = 1;
  }
}
