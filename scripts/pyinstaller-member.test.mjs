import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pyinstallerArchive } from "./fixtures/pyinstaller-archive.mjs";
import { readMember } from "./pyinstaller-member.mjs";

// scripts/pyinstaller-member.mjs unpacks one member of the archive PyInstaller
// appends to a one-file program; the source collector reads curl_cffi's
// native library out of the bundled yt-dlp with it.
const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "pyinstaller-member.mjs");
const program = (archive) => Buffer.concat([Buffer.from("\xcf\xfa\xed\xfe program bytes MEI \n", "latin1"), archive]);
const wrapper = Buffer.from("library bytes curl-impersonate/9.9.9 libcurl/8.1.0-IMPERSONATE\n");

test("reads a compressed member", () => {
  const archive = pyinstallerArchive({ "base_library.zip": "zip", "curl_cffi/_wrapper.abi3.so": wrapper });
  assert.deepEqual(readMember(program(archive), "curl_cffi/_wrapper.abi3.so"), wrapper);
});

test("reads a stored member", () => {
  const archive = pyinstallerArchive({ "curl_cffi/_wrapper.abi3.so": wrapper }, { stored: ["curl_cffi/_wrapper.abi3.so"] });
  assert.deepEqual(readMember(program(archive), "curl_cffi/_wrapper.abi3.so"), wrapper);
});

test("matches the whole member name", () => {
  const archive = pyinstallerArchive({ "other/curl_cffi/_wrapper.abi3.so": wrapper });
  assert.throws(() => readMember(program(archive), "curl_cffi/_wrapper.abi3.so"), /has no curl_cffi\/_wrapper\.abi3\.so/);
});

test("refuses a member listed twice", () => {
  const archive = pyinstallerArchive({ a: "x", b: "y" }, { stored: ["a", "b"] });
  const twice = Buffer.from(archive.toString("latin1").replace("bb\0", "ba\0"), "latin1");
  assert.throws(() => readMember(program(twice), "a"), /has a twice/);
});

test("refuses a program with no archive", () => {
  assert.throws(() => readMember(Buffer.from("plain program\n"), "a"), /carries no PyInstaller archive/);
});

test("refuses a damaged archive", () => {
  const archive = pyinstallerArchive({ a: "member bytes" });
  assert.throws(() => readMember(program(archive.subarray(0, archive.length - 10)), "a"), /damaged PyInstaller archive/);
  const tooLong = Buffer.from(archive);
  tooLong.writeUInt32BE(0xffffff, tooLong.length - 80);
  assert.throws(() => readMember(program(tooLong), "a"), /damaged PyInstaller archive/);
  const garbled = Buffer.from(archive);
  garbled[0] ^= 0xff;
  assert.throws(() => readMember(program(garbled), "a"), /damaged PyInstaller archive/);
});

test("the command writes the member and reports failures", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "goop-pyinstaller-member-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "program");
  writeFileSync(bin, program(pyinstallerArchive({ "curl_cffi/_wrapper.abi3.so": wrapper })));
  const out = join(dir, "wrapper");
  const ok = spawnSync(process.execPath, [scriptPath, bin, "curl_cffi/_wrapper.abi3.so", out], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(readFileSync(out), wrapper);

  const missing = spawnSync(process.execPath, [scriptPath, bin, "nope", out], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /program has no nope/);

  const usage = spawnSync(process.execPath, [scriptPath, bin], { encoding: "utf8" });
  assert.equal(usage.status, 2);
});
