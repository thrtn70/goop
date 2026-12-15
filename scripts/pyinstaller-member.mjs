#!/usr/bin/env node
// scripts/pyinstaller-member.mjs
//
// Usage: node pyinstaller-member.mjs <program> <member> <output>
//
// Writes one member of the archive PyInstaller appends to a one-file program
// (its CArchive) to OUTPUT, unpacked. collect-sidecar-sources.sh reads the
// native library curl_cffi links this way, to check which curl-impersonate
// and curl the bundled yt-dlp actually carries.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

// The cookie that ends the archive: magic, package length, TOC offset, TOC
// length, Python version and Python library name (struct "!8sIIii64s").
const MAGIC = Buffer.from([0x4d, 0x45, 0x49, 0x0c, 0x0b, 0x0a, 0x0b, 0x0e]);
const COOKIE_SIZE = 88;
// Each TOC entry: entry length, data offset, data length, unpacked length,
// compression flag and type (struct "!IIIIBc"), then the NUL-padded name.
const ENTRY_HEADER = 18;

function damaged() {
  return new Error("has a damaged PyInstaller archive");
}

// The members of PROGRAM's archive named NAME, as { offset, length, unpacked,
// compressed } relative to the whole file.
function entriesNamed(program, name) {
  const at = program.lastIndexOf(MAGIC);
  if (at < 0) throw new Error("carries no PyInstaller archive");
  if (at + COOKIE_SIZE > program.length) throw damaged();
  const packageLength = program.readUInt32BE(at + 8);
  const tocOffset = program.readUInt32BE(at + 12);
  const tocLength = program.readUInt32BE(at + 16);
  const start = at + COOKIE_SIZE - packageLength;
  if (start < 0 || tocOffset + tocLength > packageLength) throw damaged();
  const found = [];
  for (let p = start + tocOffset, end = p + tocLength; p < end; ) {
    if (p + ENTRY_HEADER > end) throw damaged();
    const entryLength = program.readUInt32BE(p);
    if (entryLength < ENTRY_HEADER || p + entryLength > end) throw damaged();
    const entryName = program.toString("utf8", p + ENTRY_HEADER, p + entryLength).replace(/\0+$/, "");
    if (entryName === name) {
      const offset = start + program.readUInt32BE(p + 4);
      const length = program.readUInt32BE(p + 8);
      if (offset + length > at) throw damaged();
      found.push({ offset, length, unpacked: program.readUInt32BE(p + 12), compressed: program[p + 16] !== 0 });
    }
    p += entryLength;
  }
  return found;
}

/** The unpacked bytes of member NAME of the PyInstaller program in PROGRAM. */
export function readMember(program, name) {
  const found = entriesNamed(program, name);
  if (found.length !== 1) throw new Error(found.length ? `has ${name} twice` : `has no ${name}`);
  const [{ offset, length, unpacked, compressed }] = found;
  const data = program.subarray(offset, offset + length);
  let bytes;
  try {
    bytes = compressed ? inflateSync(data) : data;
  } catch {
    throw damaged();
  }
  if (bytes.length !== unpacked) throw damaged();
  return bytes;
}

function main([program, name, output, ...rest]) {
  if (!program || !name || !output || rest.length) {
    console.error("usage: pyinstaller-member.mjs <program> <member> <output>");
    return 2;
  }
  try {
    writeFileSync(output, readMember(readFileSync(program), name));
    return 0;
  } catch (error) {
    console.error(`${program} ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
