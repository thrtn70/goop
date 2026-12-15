import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The FFmpeg Goop bundles on macOS is built from pinned source by
// scripts/build-ffmpeg-macos.sh, which keeps every archive it compiled so
// release.yml can publish them beside the installer. These tests cover the
// pins, the script's refusal, reuse and rebuild decisions, the shape of the
// build, and the way fetch-sidecars.sh wires it in.
const buildScriptPath = new URL("./build-ffmpeg-macos.sh", import.meta.url);
const buildScript = readFileSync(buildScriptPath, "utf8");
const fetchSidecars = readFileSync(new URL("./fetch-sidecars.sh", import.meta.url), "utf8");
const declaredFloor = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"))
  .bundle.macOS.minimumSystemVersion;

const sourcesBlock = buildScript.match(/^SOURCES=\(\n([\s\S]*?)\n\)$/m);
const pins = (sourcesBlock?.[1] ?? "")
  .split("\n")
  .map((line) => line.trim().replace(/^"|"$/g, ""))
  .map((line) => {
    const [name, version, archive, url, sha256, licence, files, ...extra] = line.split("|");
    return { name, version, archive, url, sha256, licence, files, extra };
  });

// Hooks run with GIT_DIR and friends set; a scratch repo must not inherit them.
function envWithoutGit(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return { ...env, ...extra };
}

function stubCommand(root, name, script) {
  writeFileSync(join(root, "stub", name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(root, "stub", name), 0o755);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// A real tar archive holding the given files under one top-level folder, as a
// source release does.
function tarball(top, files) {
  const dir = mkdtempSync(join(tmpdir(), "goop-ffmpeg-tar-"));
  try {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(dir, top, path, ".."), { recursive: true });
      writeFileSync(join(dir, top, path), body);
    }
    const made = spawnSync("tar", ["-czf", "out.tar.gz", top], { cwd: dir, encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    return readFileSync(join(dir, "out.tar.gz"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Two small stand-in archives replace the real pins in the scratch copy of the
// script, so a reusable prefix can be built without the real sources.
const fixtureArchives = [
  {
    name: "libfixture",
    version: "1.0",
    archive: "libfixture-1.0.tar.gz",
    licence: "MIT",
    files: "COPYING doc/PATENTS",
    body: tarball("libfixture-1.0", {
      "COPYING": "libfixture licence text\n",
      "doc/PATENTS": "libfixture patent grant\n",
      "src/fixture.c": "int fixture;\n",
    }),
  },
  {
    name: "ffmpeg",
    version: "7.1.6",
    archive: "ffmpeg-7.1.6.tar.xz",
    licence: "GPL-2.0-or-later",
    files: "COPYING.GPLv2",
    body: tarball("ffmpeg-7.1.6", { "COPYING.GPLv2": "fixture GPL text\n", "configure": "#!/bin/sh\n" }),
  },
].map((entry) => ({ ...entry, url: `https://example.invalid/${entry.archive}`, sha256: sha256(entry.body) }));

function fixtureScript(entries = fixtureArchives) {
  const lines = entries.map(
    (e) => `  "${e.name}|${e.version}|${e.archive}|${e.url}|${e.sha256}|${e.licence}|${e.files}"`,
  );
  return buildScript.replace(/^SOURCES=\(\n[\s\S]*?\n\)$/m, `SOURCES=(\n${lines.join("\n")}\n)`);
}

// A scratch repo holding the build script, its helpers and the given
// tauri.conf.json. `curl` logs and fails, so any download shows up in
// `downloaded` and nothing reaches the network. The build tools the script
// looks for before it downloads are stand-ins too: fetch-sidecars.sh installs
// the real ones right before a build, so the host may not have them, and the
// failed download stops a rebuild before any of them would run.
function populateRepo(root, config, entries) {
  for (const directory of ["scripts", "src-tauri", "stub"]) mkdirSync(join(root, directory));
  for (const name of ["fetch-with-retry.sh", "macos-deployment-target.mjs"]) {
    copyFileSync(new URL(`./${name}`, import.meta.url), join(root, "scripts", name));
  }
  writeFileSync(join(root, "scripts", "build-ffmpeg-macos.sh"), fixtureScript(entries));
  writeFileSync(join(root, "src-tauri", "tauri.conf.json"), JSON.stringify(config));
  stubCommand(root, "curl", `echo "$*" >> '${join(root, "curl.log")}'\nexit 22`);
  for (const tool of ["cmake", "meson", "ninja", "pkg-config"]) {
    stubCommand(root, tool, `echo "stand-in ${tool} must not run" >&2\nexit 97`);
  }
  const init = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8", env: envWithoutGit() });
  assert.equal(init.status, 0, init.stderr);
}

function runBuild(root, args = []) {
  const result = spawnSync("bash", ["scripts/build-ffmpeg-macos.sh", ...args], {
    cwd: root,
    encoding: "utf8",
    env: envWithoutGit({ PATH: `${join(root, "stub")}:${process.env.PATH}`, GOOP_SIDECAR_CACHE: "" }),
  });
  return { status: result.status, log: result.stdout + result.stderr, downloaded: existsSync(join(root, "curl.log")) };
}

function withRepo(config, body, entries = fixtureArchives) {
  // Resolved, as `git rev-parse --show-toplevel` resolves it: /var is a
  // symlink on macOS, and the prefix path is compared byte for byte.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "goop-ffmpeg-")));
  try {
    populateRepo(root, config, entries);
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const declaring = (floor) => ({ bundle: { macOS: { minimumSystemVersion: floor } } });

// What the script records about a build it made, one fact per line, ending
// with the SHA-256 of each program in the prefix.
function buildInfo(root, { floor = declaredFloor } = {}) {
  const scriptSha = sha256(readFileSync(join(root, "scripts", "build-ffmpeg-macos.sh")));
  const sources = fixtureArchives.map((e) => `${e.name}|${e.version}|${e.sha256}`);
  const programs = ["ffmpeg", "ffprobe"].map((name) => {
    const path = join(root, ".ffmpeg-deps", "bin", name);
    return `${name} ${existsSync(path) ? sha256(readFileSync(path)) : "none"}`;
  });
  return [...sources, `macos ${floor}`, `script ${scriptSha}`, ...programs].join("\n") + "\n";
}

const requiredEncoders = buildScript.match(/^REQUIRED_ENCODERS=\((.*)\)$/m)[1].split(" ");

// A stand-in program that answers -version, -encoders, -filters and
// -protocols the way the named FFmpeg program does.
function fixtureProgram(name, { version = "7.1.6", encoders = requiredEncoders, linked = false } = {}) {
  const quote = (text) => JSON.stringify(text);
  const listing = encoders.map((encoder) => ` V....D ${encoder}  fixture\n`).join("");
  return `#include <stdio.h>
#include <string.h>
${linked ? "int fixture_probe(void);" : ""}
int main(int argc, char **argv) {
  ${linked ? "fixture_probe();" : ""}
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "-version")) printf("%s version %s Copyright (c) fixture\\n", ${quote(name)}, ${quote(version)});
    if (!strcmp(argv[i], "-encoders")) fputs(${quote(listing)}, stdout);
    if (!strcmp(argv[i], "-filters")) puts(" ... subtitles  V->V  Render text subtitles");
    if (!strcmp(argv[i], "-protocols")) puts("Input:\\n  https");
  }
  return 0;
}
`;
}

// A prefix shaped like a finished build: an ffmpeg and an ffprobe linked for
// the given macOS, the kept source archives, and the build record.
function populatePrefix(
  root,
  {
    ffmpegMinos = declaredFloor,
    ffprobeMinos = declaredFloor,
    info,
    linksDylib = false,
    sources = fixtureArchives,
    programs = {},
    afterRecord = () => {},
  } = {},
) {
  const prefix = join(root, ".ffmpeg-deps");
  for (const directory of ["bin", "lib", "sources"]) mkdirSync(join(prefix, directory), { recursive: true });
  writeFileSync(join(root, "lib.c"), "int fixture_probe(void) { return 0; }\n");
  const clang = (args) => {
    const run = spawnSync("clang", args, { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  };
  const dylib = join(prefix, "lib", "libfixture.dylib");
  if (linksDylib) clang(["-dynamiclib", `-mmacosx-version-min=${declaredFloor}`, "-install_name", dylib, "lib.c", "-o", dylib]);
  const link = (name, minos) => {
    const source = join(root, `${name}.c`);
    writeFileSync(source, fixtureProgram(programs[name] ?? name, { ...programs.options, linked: linksDylib }));
    clang([`-mmacosx-version-min=${minos}`, source, ...(linksDylib ? [dylib] : []), "-o", join(prefix, "bin", name)]);
  };
  link("ffmpeg", ffmpegMinos);
  link("ffprobe", ffprobeMinos);
  for (const entry of sources) writeFileSync(join(prefix, "sources", entry.archive), entry.body);
  const record = info === undefined ? buildInfo(root) : info;
  if (record !== null) writeFileSync(join(prefix, "BUILD-INFO"), record);
  afterRecord(prefix);
  return prefix;
}

const needsMacTools =
  process.platform === "darwin" && process.arch === "arm64"
    ? {}
    : { skip: "builds real arm64 Mach-O fixtures with clang and reads them with otool" };

test("every FFmpeg source is pinned to an https URL and a SHA-256 digest", () => {
  assert.ok(pins.length >= 10, "the SOURCES array was not found or is too short");
  const names = new Set();
  for (const pin of pins) {
    assert.match(pin.name ?? "", /^[a-z0-9]+$/, JSON.stringify(pin));
    assert.ok(!names.has(pin.name), `${pin.name} is pinned twice`);
    names.add(pin.name);
    assert.match(pin.version ?? "", /^[0-9a-f.]+$/, `${pin.name} version`);
    assert.match(pin.archive ?? "", /^[A-Za-z0-9._-]+\.tar\.(gz|xz|bz2)$/, `${pin.name} archive name`);
    assert.ok(pin.archive.includes(pin.version), `${pin.name}: the archive name carries the version`);
    assert.match(pin.url ?? "", /^https:\/\/[^\s|]+$/, `${pin.name} url`);
    assert.ok(pin.url.includes(pin.version), `${pin.name}: the URL names the pinned version, not a moving one`);
    assert.match(pin.sha256 ?? "", /^[0-9a-f]{64}$/, `${pin.name} sha256`);
    // The licence and the files in the release that state it, which
    // --notices copies into the bundled notice.
    assert.match(pin.licence ?? "", /^[A-Za-z0-9.+-]+( (OR|AND) [A-Za-z0-9.+-]+)*$/, `${pin.name} licence`);
    assert.ok((pin.files ?? "").length > 0, `${pin.name} names no licence file`);
    for (const file of pin.files.split(" ")) {
      assert.match(file, /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/, `${pin.name} licence file ${file}`);
      assert.doesNotMatch(file, /(^|\/)\.\.?(\/|$)/, `${pin.name} licence file ${file} leaves the archive`);
    }
    assert.deepEqual(pin.extra, [], `${pin.name} has extra fields`);
  }
  // Every library the programs statically link is GPL-compatible; FFmpeg
  // itself is configured with --enable-gpl.
  assert.equal(pins.at(-1).licence, "GPL-2.0-or-later");
  // FFmpeg itself is built last, after every library it links.
  assert.equal(pins.at(-1).name, "ffmpeg");
  assert.equal(buildScript.match(/^FFMPEG_VERSION="([^"]+)"$/m)?.[1], pins.at(-1).version);
});

test("FFmpeg links exactly the pinned external libraries, under the GPL and never nonfree", () => {
  const configure = buildScript.match(/^unpack ffmpeg\nrun \.\/configure [\s\S]*?--enable-static$/m)?.[0];
  assert.ok(configure, "missing the FFmpeg configure call");
  assert.match(configure, /--enable-gpl\b/);
  assert.doesNotMatch(configure, /--enable-(nonfree|version3)\b/, "nonfree is undistributable; version3 changes the licence");
  // Nothing found on the build machine is linked by accident.
  assert.match(configure, /--disable-autodetect\b/);
  assert.match(buildScript, /^export PKG_CONFIG_LIBDIR="\$\{PREFIX\}\/lib\/pkgconfig"$/m);
  assert.match(buildScript, /^unset PKG_CONFIG_PATH$/m);
  const libraries = {
    libx264: "x264",
    libx265: "x265",
    libvpx: "libvpx",
    libmp3lame: "lame",
    libopus: "opus",
    libvorbis: "libvorbis",
    libwebp: "libwebp",
    libdav1d: "dav1d",
    libass: "libass",
    libfreetype: "freetype",
    libharfbuzz: "harfbuzz",
    libfribidi: "fribidi",
  };
  const enabled = [...configure.matchAll(/--enable-(lib[a-z0-9]+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(enabled, Object.keys(libraries).sort());
  const pinned = new Set(pins.map((pin) => pin.name));
  for (const [flag, source] of Object.entries(libraries)) assert.ok(pinned.has(source), `${flag} has no pinned source`);
  for (const pin of pins) {
    assert.match(buildScript, new RegExp(`^unpack ${pin.name}$`, "m"), `${pin.name} is pinned but never built`);
  }
});

test("FFmpeg is built for the floor and checked after it is built", () => {
  assert.match(buildScript, /^export MACOSX_DEPLOYMENT_TARGET="\$\{MACOS_FLOOR\}"$/m);
  const install = buildScript.lastIndexOf("run make install");
  assert.notEqual(install, -1);
  const after = buildScript.slice(install);
  const checked = after.indexOf('stale="$(prefix_report)"');
  const validated = after.indexOf('problems="$(validate_programs)"');
  const recorded = after.indexOf('record > "${PREFIX}/BUILD-INFO.partial"');
  assert.ok(checked !== -1 && validated !== -1, "the finished build is checked like a reused one");
  assert.ok(recorded > validated && recorded > checked, "the build record is written only after the checks pass");
  assert.match(after, /^mv "\$\{PREFIX\}\/BUILD-INFO\.partial" "\$\{PREFIX\}\/BUILD-INFO"$/m);
  assert.doesNotMatch(buildScript.slice(0, install), /> "\$\{PREFIX\}\/BUILD-INFO/, "no record is written before the build is checked");
  for (const encoder of ["libx264", "libx265", "libvpx-vp9", "libmp3lame", "libopus", "libvorbis", "libwebp"]) {
    assert.match(buildScript, new RegExp(`^REQUIRED_ENCODERS=\\(.*\\b${encoder}\\b`, "m"), `${encoder} is not required`);
  }
  const validation = buildScript.slice(buildScript.indexOf("validate_programs() {"), buildScript.indexOf("stale_report() {"));
  assert.match(validation, /for name in ffmpeg ffprobe; do/, "both programs report who they are");
  assert.match(validation, /-version/, "the programs must report the pinned version");
  assert.match(validation, /grep -qw subtitles/, "the subtitles filter Goop burns subtitles with");
  assert.match(validation, /grep -qw https/, "the https protocol");
  // Under pipefail, grep -q exiting at its first match cuts ffmpeg off with
  // SIGPIPE and fails the pipeline, so a present feature reads as missing.
  assert.doesNotMatch(buildScript, /bin\/ffmpeg"[^\n]*\|\s*grep -q/, "capture ffmpeg's output before grep -q reads it");
  const stale = buildScript.slice(buildScript.indexOf("stale_report() {"));
  assert.match(stale, /validate_programs/, "a reused build is validated too");
});

test("libvpx is configured for macOS, not iOS", () => {
  // libvpx reads a bare arm64-darwin-gcc target as iPhone; only its
  // darwinNN targets build for macOS, and those leave the minimum to
  // MACOSX_DEPLOYMENT_TARGET.
  const targets = [...buildScript.matchAll(/--target=(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(targets, ["arm64-darwin24-gcc"]);
});

test("the source archives are fetched and verified before the old build is discarded", () => {
  const discard = buildScript.indexOf('\nrm -rf "${PREFIX}"\n');
  assert.notEqual(discard, -1);
  const fetched = buildScript.indexOf('fetch_verified "$(field "${entry}" 4)" "$(field "${entry}" 5)"');
  assert.ok(fetched !== -1 && fetched < discard, "every source is fetched and verified first");
  for (const tool of ["cmake", "meson", "ninja", "pkg-config"]) {
    assert.match(buildScript.slice(0, discard), new RegExp(`\\b${tool}\\b`), `${tool} is looked for first`);
  }
  assert.ok(discard < buildScript.indexOf("\nunpack libogg\n"), "nothing is built before the discard");
  // The verified archives are what gets published, so they are kept.
  assert.match(buildScript.slice(discard), /^cp -R "\$\{WORK\}\/sources" "\$\{PREFIX\}\/sources"$/m);
});

test("the FFmpeg build stops before it downloads or reuses anything when no floor is declared", () => {
  for (const config of [{ version: "0.3.6" }, declaring("")]) {
    withRepo(config, (root) => {
      const run = runBuild(root);
      assert.notEqual(run.status, 0, run.log);
      assert.match(run.log, /minimumSystemVersion|macOS floor/);
      assert.equal(run.downloaded, false, run.log);
      assert.equal(existsSync(join(root, ".ffmpeg-deps")), false);
    });
  }
});

test("the FFmpeg build runs on Apple Silicon macOS only", () => {
  withRepo(declaring(declaredFloor), (root) => {
    stubCommand(root, "uname", "echo Linux");
    for (const args of [[], ["--check"]]) {
      const run = runBuild(root, args);
      assert.notEqual(run.status, 0, run.log);
      assert.match(run.log, /macOS only/);
      assert.equal(run.downloaded, false, run.log);
    }
  });
});

test("the FFmpeg build rejects arguments it does not know", () => {
  withRepo(declaring(declaredFloor), (root) => {
    const run = runBuild(root, ["--force"]);
    assert.equal(run.status, 2, run.log);
    assert.match(run.log, /usage/i);
    assert.equal(run.downloaded, false, run.log);
  });
});

test("an FFmpeg build for the floor, with its sources, is reused", needsMacTools, () => {
  withRepo(declaring(declaredFloor), (root) => {
    populatePrefix(root);
    const check = runBuild(root, ["--check"]);
    assert.equal(check.status, 0, check.log);
    const run = runBuild(root);
    assert.equal(run.status, 0, run.log);
    assert.match(run.log, /reusing it/);
    assert.equal(run.downloaded, false, run.log);
  });
});

test("an FFmpeg build that is not the one this checkout would make is rebuilt", needsMacTools, async (t) => {
  // The first macOS after the floor. 15 was followed by 26, and clang
  // rewrites a target of 16 through 25 to 26.0 with only a warning.
  const major = Number(declaredFloor.split(".")[0]);
  const newer = `${major === 15 ? 26 : major + 1}.0`;
  const altered = fixtureArchives.map((e, i) => (i === 0 ? { ...e, body: "altered source\n" } : e));
  const stale = (name, prefixOptions, pattern, absent = null) =>
    t.test(name, () => {
      withRepo(declaring(declaredFloor), (root) => {
        const prefix = populatePrefix(root, typeof prefixOptions === "function" ? prefixOptions(root) : prefixOptions);
        const check = runBuild(root, ["--check"]);
        assert.equal(check.status, 1, check.log);
        assert.match(check.log, pattern);
        if (absent) assert.doesNotMatch(check.log, absent);
        assert.equal(check.downloaded, false, "--check never downloads");
        const run = runBuild(root);
        assert.doesNotMatch(run.log, /reusing it/);
        assert.match(run.log, pattern);
        assert.equal(run.downloaded, true, run.log);
        // The stub download fails, so the rebuild stops there, and a failed
        // download must not cost the developer the build they already had.
        assert.notEqual(run.status, 0, run.log);
        assert.equal(existsSync(join(prefix, "bin", "ffmpeg")), true);
      });
    });
  const minos = (version) => new RegExp(`minos ${version.replace(".", "\\.")}`);
  await stale(`ffmpeg built for macOS ${newer}`, { ffmpegMinos: newer }, minos(newer));
  await stale(`ffprobe built for macOS ${newer}`, { ffprobeMinos: newer }, minos(newer));
  await stale("ffprobe built for macOS 13.0", { ffprobeMinos: "13.0" }, minos("13.0"));
  await stale("built for another floor", (root) => ({ info: buildInfo(root, { floor: "13.3" }) }), /BUILD-INFO: built from other/);
  await stale("no record of what it was built for", { info: null }, /BUILD-INFO: missing/);
  await stale("a source archive is missing", { sources: fixtureArchives.slice(1) }, /sources\/libfixture-1\.0\.tar\.gz: missing/);
  await stale("a source archive does not match its pin", { sources: altered }, /sources\/libfixture-1\.0\.tar\.gz: SHA-256/);
  await stale("ffmpeg loads a library outside the system", { linksDylib: true }, /bin\/ffmpeg: links .*libfixture\.dylib/);
  await stale("ffprobe in both slots", { programs: { ffmpeg: "ffprobe" } }, /bin\/ffmpeg: reports 'ffprobe version 7\.1\.6'/);
  await stale("ffmpeg in both slots", { programs: { ffprobe: "ffmpeg" } }, /bin\/ffprobe: reports 'ffmpeg version 7\.1\.6'/);
  await stale("programs of another FFmpeg version", { programs: { options: { version: "7.0" } } }, /bin\/ffmpeg: reports 'ffmpeg version 7\.0'/);
  await stale(
    "a program without a required encoder",
    { programs: { options: { encoders: requiredEncoders.filter((e) => e !== "libx265") } } },
    /bin\/ffmpeg: lacks the libx265 encoder/,
  );
  await stale(
    "a program replaced after the record",
    { afterRecord: (prefix) => copyFileSync(join(prefix, "bin", "ffprobe"), join(prefix, "bin", "ffmpeg")) },
    /BUILD-INFO: built from other pins, floor or script, or the programs changed since/,
    // A program the record does not vouch for is not run.
    /reports 'ffprobe version/,
  );
  const replace = (name, make) => ({
    afterRecord: (prefix) => {
      rmSync(join(prefix, "bin", name));
      make(join(prefix, "bin", name), prefix);
    },
  });
  await stale(
    "a directory in place of ffmpeg",
    replace("ffmpeg", (path) => mkdirSync(path)),
    /bin\/ffmpeg: not a regular executable file/,
  );
  await stale(
    "an ffmpeg that cannot be run",
    { afterRecord: (prefix) => chmodSync(join(prefix, "bin", "ffmpeg"), 0o644) },
    /bin\/ffmpeg: not a regular executable file/,
  );
  await stale(
    "a symbolic link in place of ffprobe",
    replace("ffprobe", (path, prefix) => {
      copyFileSync(join(prefix, "bin", "ffmpeg"), join(prefix, "ffprobe-elsewhere"));
      symlinkSync(join(prefix, "ffprobe-elsewhere"), path);
    }),
    /bin\/ffprobe: not a regular executable file/,
  );
});

test("otool that cannot run fails the FFmpeg build and keeps the prefix", needsMacTools, () => {
  withRepo(declaring(declaredFloor), (root) => {
    const prefix = populatePrefix(root);
    stubCommand(root, "otool", "echo 'otool: unusable toolchain' >&2\nexit 69");
    const run = runBuild(root);
    assert.notEqual(run.status, 0, run.log);
    assert.match(run.log, /otool/);
    assert.doesNotMatch(run.log, /reusing it/);
    assert.equal(run.downloaded, false, run.log);
    assert.equal(existsSync(join(prefix, "bin", "ffmpeg")), true);
  });
});

// The notice --notices prints for the given archives, as the script should
// print it.
function expectedNotices(entries) {
  return entries
    .map((e) => {
      const files = e.files.split(" ").map((file) => `\n---- ${file} ----\n\n${noticeText(e, file)}`);
      return `\n\n==== ${e.name} ${e.version} (${e.licence}) ====\n${files.join("")}`;
    })
    .join("");
}

const fixtureTexts = {
  "libfixture/COPYING": "libfixture licence text\n",
  "libfixture/doc/PATENTS": "libfixture patent grant\n",
  "ffmpeg/COPYING.GPLv2": "fixture GPL text\n",
};
const noticeText = (entry, file) => fixtureTexts[`${entry.name}/${file}`];

function writeSources(root, entries) {
  const sources = join(root, ".ffmpeg-deps", "sources");
  mkdirSync(sources, { recursive: true });
  for (const entry of entries) writeFileSync(join(sources, entry.archive), entry.body);
}

test("--notices copies each library's licence files from the kept archives", needsMacTools, () => {
  withRepo(declaring(declaredFloor), (root) => {
    writeSources(root, fixtureArchives);
    const run = spawnSync("bash", ["scripts/build-ffmpeg-macos.sh", "--notices"], {
      cwd: root,
      encoding: "utf8",
      env: envWithoutGit({ PATH: `${join(root, "stub")}:${process.env.PATH}`, GOOP_SIDECAR_CACHE: "" }),
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    assert.equal(existsSync(join(root, "curl.log")), false, "--notices never downloads");
    assert.match(run.stdout, /^Licences of the libraries in Goop's ffmpeg and ffprobe for macOS\n/);
    assert.match(run.stdout, /ffmpeg and ffprobe 7\.1\.6 from source/);
    assert.match(run.stdout, /GNU General Public License, version 2 or later/);
    const body = run.stdout.slice(run.stdout.indexOf("\n\n==== "));
    assert.equal(body, expectedNotices(fixtureArchives));
  });
});

test("--notices fails without a usable source archive", needsMacTools, async (t) => {
  const missingFile = fixtureArchives.map((e, i) => (i === 0 ? { ...e, files: "COPYING NOTICE" } : e));
  const cases = [
    ["an archive is missing", fixtureArchives, fixtureArchives.slice(1), /libfixture-1\.0\.tar\.gz is missing/],
    [
      "an archive differs from its pin",
      fixtureArchives,
      fixtureArchives.map((e, i) => (i === 0 ? { ...e, body: "altered\n" } : e)),
      /libfixture-1\.0\.tar\.gz does not match its pin/,
    ],
    ["an archive lacks a listed licence file", missingFile, missingFile, /has no libfixture-1\.0\/NOTICE/],
  ];
  for (const [name, pinned, kept, pattern] of cases) {
    await t.test(name, () => {
      withRepo(
        declaring(declaredFloor),
        (root) => {
          writeSources(root, kept);
          const run = runBuild(root, ["--notices"]);
          assert.notEqual(run.status, 0, run.log);
          assert.match(run.log, pattern);
          assert.equal(run.downloaded, false, run.log);
        },
        pinned,
      );
    });
  }
});

test("the bundled FFmpeg notice covers every pinned source in build order", () => {
  const bundled = readFileSync(new URL("../src-tauri/licenses/ffmpeg-THIRD_PARTY_LICENSES.txt", import.meta.url), "utf8");
  const sections = [...bundled.matchAll(/^==== (\S+) (\S+) \((.+)\) ====$/gm)].map((m) => m.slice(1, 4));
  assert.deepEqual(
    sections,
    pins.map((pin) => [pin.name, pin.version, pin.licence]),
    "regenerate it: scripts/build-ffmpeg-macos.sh --notices > src-tauri/licenses/ffmpeg-THIRD_PARTY_LICENSES.txt",
  );
  const files = [...bundled.matchAll(/^---- (\S+) ----$/gm)].map((m) => m[1]);
  assert.deepEqual(files, pins.flatMap((pin) => pin.files.split(" ")));
  assert.ok(bundled.includes(`ffmpeg and ffprobe ${pins.at(-1).version} from source`));
});

test("fetch-sidecars.sh refuses to bundle FFmpeg when its notice is out of date", () => {
  const macos = fetchSidecars.slice(fetchSidecars.indexOf("  aarch64-apple-darwin)"));
  const build = macos.indexOf('/scripts/build-ffmpeg-macos.sh"\n');
  const notices = macos.indexOf('/scripts/build-ffmpeg-macos.sh" --notices >');
  const compare = macos.search(/cmp -s "\$FFMPEG_NOTICES" "\$\(git rev-parse --show-toplevel\)\/src-tauri\/licenses\/ffmpeg-THIRD_PARTY_LICENSES\.txt"/);
  const copy = macos.indexOf('cp "$FFMPEG_PREFIX/bin/$name" "$OUT_DIR/$name-$TARGET"');
  assert.ok(build !== -1 && build < notices, "the notice is printed after the build");
  assert.ok(notices < compare && compare < copy, "the notice is compared before the programs are bundled");
  assert.match(macos.slice(compare, copy), /build-ffmpeg-macos\.sh --notices > src-tauri\/licenses\/ffmpeg-THIRD_PARTY_LICENSES\.txt/,
    "the failure says how to refresh the notice");
});

test("fetch-sidecars.sh bundles this FFmpeg build and downloads no prebuilt macOS FFmpeg", () => {
  const macos = fetchSidecars.slice(fetchSidecars.indexOf("  aarch64-apple-darwin)"));
  const build = macos.indexOf('/scripts/build-ffmpeg-macos.sh"');
  assert.notEqual(build, -1, "the build script is not run");
  assert.match(macos, /^ {4}FFMPEG_PREFIX="\$\(git rev-parse --show-toplevel\)\/\.ffmpeg-deps"$/m);
  const copy = macos.indexOf('cp "$FFMPEG_PREFIX/bin/$name" "$OUT_DIR/$name-$TARGET"');
  assert.ok(copy > build, "the build is copied after it is made");
  assert.match(macos, /^ {4}for name in ffmpeg ffprobe; do$/m);
  assert.doesNotMatch(fetchSidecars, /osxexperts/i, "no third-party macOS FFmpeg");
  for (const tool of ["cmake", "meson", "ninja", "pkgconf"]) {
    const install = macos.match(/^ {4}for formula in ([a-z ]+); do\n {6}ensure_reviewed_brew_formula "\$formula"\n {4}done\n {4}"\$\(git rev-parse --show-toplevel\)\/scripts\/build-ffmpeg-macos\.sh"$/m);
    assert.ok(install, "the build tools are installed right before the build");
    assert.ok(install[1].split(" ").includes(tool), `${tool} is not installed`);
  }
});

test("the FFmpeg build directory is ignored", () => {
  const ignore = readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
  assert.match(ignore, /^\/\.ffmpeg-deps$/m);
});
