import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTRACTS,
  RULE,
  extractText,
  normalizeMember,
  noticeProblems,
  pySplitLines,
  sectionHeading,
} from "./gallery-dl-notice.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const cli = join(scriptsDir, "gallery-dl-notice.mjs");
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const map = JSON.parse(read("scripts/gallery-dl-notice.json"));
const notice = read("src-tauri/licenses/gallery-dl-THIRD_PARTY_LICENSES.txt");
const section = (name) => {
  const found = map.sections.find((s) => s.name === name);
  assert.ok(found, `the map has a ${name} section`);
  return found;
};
// The notice with the text under NAME's heading replaced by BODY.
const withBody = (name, body) => {
  const index = map.sections.findIndex((s) => s.name === name);
  const start = notice.indexOf(sectionHeading(map.sections[index])) + sectionHeading(map.sections[index]).length;
  const next = map.sections[index + 1];
  const end = next ? notice.indexOf(sectionHeading(next), start) : notice.length;
  return notice.slice(0, start) + body + notice.slice(end);
};

test("the checked-in gallery-dl notice is the text its map pins, section by section", () => {
  assert.deepEqual(noticeProblems(map, notice), []);
  assert.ok(map.sections.length >= 20, "the map covers the frozen components");
  assert.ok(notice.startsWith(map.header));
});

test("a notice whose Requests section lost its text fails", () => {
  assert.match(noticeProblems(map, withBody("requests", "")).join("\n"), /requests: the text under its heading is not the pinned text/);
});

test("any edit to a section's text, the header, the order or the end fails", () => {
  const requests = section("requests");
  const body = notice.slice(notice.indexOf(sectionHeading(requests)) + sectionHeading(requests).length);
  const cases = [
    ["one changed word", withBody("requests", body.replace("Apache License", "Apache Licence").split(sectionHeading(section("urllib3")))[0]), /requests: the text under its heading/],
    ["a changed header", notice.replace("THIRD-PARTY LICENSES", "THIRD PARTY LICENSES"), /does not start with the map's header/],
    ["a missing section", notice.replace(sectionHeading(section("zstd")), ""), /no heading for zstd/],
    ["text after the last section", `${notice}\nextra\n`, /PyInstaller bootloader and runtime: the text under its heading/],
    ["text before the first heading", notice.replace(sectionHeading(map.sections[0]), `extra\n${sectionHeading(map.sections[0])}`), /no heading for Python where the header ends/],
  ];
  for (const [what, edited, pattern] of cases) {
    assert.match(noticeProblems(map, edited).join("\n"), pattern, what);
  }
  const swapped = structuredClone(map);
  [swapped.sections[2], swapped.sections[3]] = [swapped.sections[3], swapped.sections[2]];
  assert.notDeepEqual(noticeProblems(swapped, notice), [], "sections out of order");
});

test("every archive the map reads is a gallery-dl package or Python runtime source the lock pins", () => {
  const pinned = new Set(
    read("scripts/python-sidecar-sources.lock")
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(([set, kind]) => (set === "gallery-dl" && kind === "package") || (set === "python" && kind === "runtime"))
      .map((fields) => fields[5].replace(/[?#].*$/, "").split("/").pop()),
  );
  for (const { name, texts } of map.sections) {
    assert.ok(texts.length > 0, `${name} names at least one text`);
    for (const { archive, member, extract } of texts) {
      assert.ok(pinned.has(archive), `${name} reads ${archive}, which the lock pins`);
      const top = archive.replace(/\.tar\.(gz|xz)$/, "");
      assert.ok(member.startsWith(`${top}/`) && !member.split("/").includes(".."), `${name} reads ${member} inside ${top}/`);
      assert.ok(extract === undefined || EXTRACTS.includes(extract), `${name} uses a known extract`);
    }
    assert.match(section(name).sha256, /^[0-9a-f]{64}$/);
  }
});

test("a member is read as UTF-8 with Unix line ends and one final newline", () => {
  assert.equal(normalizeMember(Buffer.from("a\r\nb\n\n\n")), "a\nb\n");
  assert.equal(normalizeMember(Buffer.from("a")), "a\n");
  assert.equal(normalizeMember(Buffer.from("﻿a\n")), "﻿a\n", "a byte order mark is kept");
  assert.throws(() => normalizeMember(Buffer.from([0x61, 0xff])), /UTF-8/);
});

test("lines split where Python's str.splitlines splits them", () => {
  assert.deepEqual(pySplitLines("a\nb\rc\r\nd\u2028e\f"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(pySplitLines("a\n\nb"), ["a", "", "b"]);
  assert.deepEqual(pySplitLines(""), []);
});

test("the SQLite blessing is cut from its comment block", () => {
  const header = [
    "/*",
    "** 2001-09-15",
    "**",
    "** The author disclaims copyright to this source code.  In place of",
    "** a legal notice, here is a blessing:",
    "**",
    "**    May you share freely, never taking more than you give.",
    "**",
    "*/",
    "",
  ].join("\n");
  assert.equal(
    extractText(header, "sqlite-blessing"),
    "The author disclaims copyright to this source code.  In place of\na legal notice, here is a blessing:\n\n   May you share freely, never taking more than you give.\n",
  );
  assert.throws(() => extractText("no blessing\n", "sqlite-blessing"), /SQLite blessing/);
});

test("Python's incorporated-software licences run from their heading to the end", () => {
  const rst = "Intro\n\nLicenses and Acknowledgements for Incorporated Software\n=====\n\nText\n";
  assert.equal(extractText(rst, "python-incorporated"), "Licenses and Acknowledgements for Incorporated Software\n=====\n\nText\n");
  assert.throws(() => extractText("Intro\n", "python-incorporated"), /Incorporated Software/);
  assert.throws(() => extractText("x\n", "something-else"), /unknown extract/);
  assert.equal(extractText("as is\n", undefined), "as is\n");
});

// A two-archive source set, its map, and a runner for the CLI.
function cliFixture() {
  const root = mkdtempSync(join(tmpdir(), "goop-gallery-dl-notice-"));
  const tars = (dir, top, files) => {
    const src = mkdtempSync(join(root, "src-"));
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(src, top, path)), { recursive: true });
      writeFileSync(join(src, top, path), body);
    }
    mkdirSync(dir, { recursive: true });
    execFileSync("tar", ["-czf", join(dir, `${top}.tar.gz`), "-C", src, top], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  };
  const packages = join(root, "packages");
  const python = join(root, "python");
  tars(packages, "requests-2.0", { LICENSE: "Apache License\r\nVersion 2.0\n\n", NOTICE: "Requests\n" });
  tars(python, "Python-3.0", { LICENSE: "PSF\n", "Doc/license.rst": "Intro\nLicenses and Acknowledgements for Incorporated Software\nzlib\n" });
  const fixtureMap = {
    header: "THIRD-PARTY LICENSES\n",
    sections: [
      { name: "Python", spdx: "PSF-2.0", url: "https://example.invalid/python", sha256: "0".repeat(64), texts: [
        { archive: "Python-3.0.tar.gz", member: "Python-3.0/LICENSE" },
        { archive: "Python-3.0.tar.gz", member: "Python-3.0/Doc/license.rst", extract: "python-incorporated" },
      ] },
      { name: "requests", spdx: "Apache-2.0", url: "https://example.invalid/requests", sha256: "0".repeat(64), texts: [
        { archive: "requests-2.0.tar.gz", member: "requests-2.0/NOTICE" },
        { archive: "requests-2.0.tar.gz", member: "requests-2.0/LICENSE" },
      ] },
    ],
  };
  const mapPath = join(root, "map.json");
  const noticePath = join(root, "notice.txt");
  writeFileSync(mapPath, `${JSON.stringify(fixtureMap, null, 2)}\n`);
  const run = (mode, { sources = [packages, python], map: m = mapPath } = {}) =>
    spawnSync(process.execPath, [cli, mode, "--map", m, "--notice", noticePath, ...sources.flatMap((s) => ["--sources", s])], { encoding: "utf8" });
  return { root, packages, python, mapPath, noticePath, run, tars };
}

test("--write builds the notice from the archives and pins each section; --check rebuilds it", (t) => {
  const f = cliFixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const written = f.run("--write");
  assert.equal(written.status, 0, written.stderr);
  const built = readFileSync(f.noticePath, "utf8");
  assert.equal(
    built,
    [
      "THIRD-PARTY LICENSES\n",
      `\n${RULE}\nPython | PSF-2.0\nURL: https://example.invalid/python\n${RULE}\n`,
      "PSF\n\nLicenses and Acknowledgements for Incorporated Software\nzlib\n",
      `\n${RULE}\nrequests | Apache-2.0\nURL: https://example.invalid/requests\n${RULE}\n`,
      "Requests\n\nApache License\nVersion 2.0\n",
    ].join(""),
  );
  const pinnedMap = JSON.parse(readFileSync(f.mapPath, "utf8"));
  assert.deepEqual(noticeProblems(pinnedMap, built), []);
  assert.ok(pinnedMap.sections.every((s) => s.sha256 !== "0".repeat(64)));

  const checked = f.run("--check");
  assert.equal(checked.status, 0, checked.stderr);
});

test("--check fails on an edited notice, changed sources, and archives it cannot pin down", (t) => {
  const f = cliFixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  assert.equal(f.run("--write").status, 0);
  const good = readFileSync(f.noticePath, "utf8");
  const expectFail = (what, pattern, options) => {
    const result = f.run("--check", options);
    assert.notEqual(result.status, 0, `${what} fails`);
    assert.match(result.stderr, pattern, what);
  };

  writeFileSync(f.noticePath, good.replace("Requests\n", ""));
  expectFail("a notice missing text", /requests: the text under its heading is not the pinned text/);
  writeFileSync(f.noticePath, good);

  expectFail("an archive in no source folder", /requests-2\.0\.tar\.gz is in none of/, { sources: [f.python] });
  expectFail("an archive in two source folders", /requests-2\.0\.tar\.gz is in more than one of/, { sources: [f.packages, f.packages, f.python] });

  f.tars(f.packages, "requests-2.0", { LICENSE: "Apache License\nVersion 2.1\n", NOTICE: "Requests\n" });
  expectFail("a source whose licence changed", /the notice is not the text the map's archives give/);

  f.tars(f.packages, "requests-2.0", { LICENSE: "Apache License\r\nVersion 2.0\n\n" });
  expectFail("a member the archive lacks", /requests-2\.0\.tar\.gz does not hold requests-2\.0\/NOTICE/);

  const bad = JSON.parse(readFileSync(f.mapPath, "utf8"));
  bad.sections[1].texts[0].archive = "../requests-2.0.tar.gz";
  writeFileSync(f.mapPath, JSON.stringify(bad));
  expectFail("an archive path", /names archive \.\.\/requests-2\.0\.tar\.gz, which is not a file name/);
});

test("the CLI explains its usage", () => {
  const result = spawnSync(process.execPath, [cli], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: .*--check\|--write/);
});
