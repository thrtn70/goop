import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// scripts/collect-sidecar-sources.sh gathers the complete corresponding source
// of every macOS sidecar into the tar release.yml publishes beside the
// installer. These tests run it against a scratch checkout and a fake Homebrew
// prefix, with every download served from a seeded download cache and curl
// stubbed to fail, so nothing reaches the network.
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const collectorPath = join(scriptsDir, "collect-sidecar-sources.sh");
const collector = readFileSync(collectorPath, "utf8");
const fetchSidecars = readFileSync(join(scriptsDir, "fetch-sidecars.sh"), "utf8");
const requirements = readFileSync(join(scriptsDir, "gallery-dl-macos-requirements.txt"), "utf8");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const TARGET = "aarch64-apple-darwin";
// The collector only runs on the macOS release runner, and writes its tar with
// macOS tar's --no-mac-metadata, so the scratch runs need macOS.
const needsMac = process.platform === "darwin" ? {} : { skip: "the collector runs on macOS only" };

// Hooks run with GIT_DIR and friends set; a scratch repo must not inherit them.
function envWithoutGit(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return { ...env, ...extra };
}

function write(path, body, mode) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  if (mode) chmodSync(path, mode);
}

function run(cmd, args, options) {
  const result = spawnSync(cmd, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${cmd} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

// Every payload the collector downloads, keyed by a short name. Each is served
// from GOOP_SIDECAR_CACHE under its SHA-256, the way CI restores the cache.
const payloads = Object.fromEntries(
  [
    "tesseract",
    "yt-dlp",
    "gallery-dl",
    "ghostscript",
    "ghostscript-fonts",
    "mupdf",
    "foo",
    "foo-patch",
    "foo-extra",
  ].map((name) => {
    const body = `fixture ${name} payload\n`;
    return [name, { body, sha: sha256(body) }];
  }),
);

const recipeLine = (...fields) => `#> ${fields.join("\t")}`;

// The stub brew prints the "#> " lines of the recipe it is given, standing in
// for what list-recipe.rb prints for a real one.
const recipes = {
  "ghostscript/1.0": [
    recipeLine("formula", "ghostscript", "1.0"),
    recipeLine("source", "ghostscript", payloads.ghostscript.sha, "https://example.invalid/ghostscript-1.0.tar.xz"),
    recipeLine(
      "resource",
      "fonts",
      payloads["ghostscript-fonts"].sha,
      "https://example.invalid/fonts.tar.gz?viasf=1",
      "https://mirror.invalid/fonts.tar.gz",
    ),
  ],
  "mupdf-tools/2.0": [
    recipeLine("formula", "mupdf-tools", "2.0"),
    recipeLine("source", "mupdf-tools", payloads.mupdf.sha, "https://example.invalid/mupdf-2.0-source.tar.gz"),
  ],
  "foo/3.0": [
    recipeLine("formula", "foo", "3.0"),
    recipeLine("source", "foo", payloads.foo.sha, "https://example.invalid/foo-3.0.tar.gz"),
    recipeLine("patch", "foo", payloads["foo-patch"].sha, "https://example.invalid/fix.patch#frag"),
    recipeLine("resource", "extra", payloads["foo-extra"].sha, "https://example.invalid/extra-1.tar.gz"),
  ],
};

function fixturePins({ omit = [], duplicate = [] } = {}) {
  const pins = {
    YT_DLP_VERSION: "2026.01.02",
    YT_DLP_SOURCE_SHA256: payloads["yt-dlp"].sha,
    GALLERY_DL_VERSION: "v1.0",
    GALLERY_DL_SOURCE_URL: "https://example.invalid/packages/gallery_dl-1.0.tar.gz",
    GALLERY_DL_SOURCE_SHA256: payloads["gallery-dl"].sha,
  };
  const lines = ["#!/usr/bin/env bash"];
  for (const [name, value] of Object.entries(pins)) {
    if (omit.includes(name)) continue;
    lines.push(`${name}="${value}"`);
    if (duplicate.includes(name)) lines.push(`${name}="${value}"`);
  }
  return `${lines.join("\n")}\n`;
}

// A scratch checkout, a fake Homebrew prefix, a seeded download cache and stub
// curl, brew, python and build-ffmpeg-macos.sh. `tweak` edits the fixture
// before the checkout is committed.
function setup(tweak = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "goop-sidecar-sources-"));
  const repo = join(root, "repo");
  const scripts = join(repo, "scripts");
  const brew = join(root, "homebrew");
  const binDir = join(repo, "src-tauri", "bin");
  const cache = join(root, "cache");
  const stub = join(root, "stub");
  const log = join(root, "log");
  mkdirSync(log, { recursive: true });

  mkdirSync(scripts, { recursive: true });
  for (const name of ["collect-sidecar-sources.sh", "fetch-with-retry.sh", "macos-deployment-target.mjs"]) {
    copyFileSync(join(scriptsDir, name), join(scripts, name));
  }
  chmodSync(join(scripts, "collect-sidecar-sources.sh"), 0o755);
  write(
    join(repo, "src-tauri", "tauri.conf.json"),
    JSON.stringify({ bundle: { macOS: { minimumSystemVersion: "15.0" } } }, null, 2),
  );
  write(join(repo, ".github", "workflows", "release.yml"), "name: release\n");
  write(join(scripts, "fetch-sidecars.sh"), fixturePins());
  write(
    join(scripts, "build-tesseract-macos.sh"),
    [
      "#!/usr/bin/env bash",
      'TESSERACT_VERSION="9.9.9"',
      `TESSERACT_SHA256="${payloads.tesseract.sha}"`,
      'TESSERACT_URL="https://example.invalid/tesseract/${TESSERACT_VERSION}.tar.gz"',
      "",
    ].join("\n"),
  );
  write(
    join(scripts, "build-ffmpeg-macos.sh"),
    '#!/bin/sh\n[ "$1" = --check ] || exit 64\nexit "${STUB_FFMPEG_CHECK:-0}"\n',
    0o755,
  );
  write(join(scripts, "build-gallery-dl-macos.sh"), "#!/usr/bin/env bash\n", 0o755);
  write(join(scripts, "gallery-dl-macos-requirements.txt"), "gallery-dl==1.0 \\\n    --hash=sha256:00\n");

  // The FFmpeg build fetch-sidecars.sh leaves behind, and the copies it bundled.
  const deps = join(repo, ".ffmpeg-deps");
  write(join(deps, "bin", "ffmpeg"), "ffmpeg binary\n", 0o755);
  write(join(deps, "bin", "ffprobe"), "ffprobe binary\n", 0o755);
  write(join(deps, "sources", "ffmpeg-7.1.6.tar.xz"), "ffmpeg source\n");
  write(join(deps, "sources", "x264-1.tar.bz2"), "x264 source\n");
  write(join(deps, "BUILD-INFO"), "build info\n");
  write(join(repo, ".gitignore"), "/.ffmpeg-deps\n/src-tauri/bin\n");
  write(join(binDir, `ffmpeg-${TARGET}`), "ffmpeg binary\n", 0o755);
  write(join(binDir, `ffprobe-${TARGET}`), "ffprobe binary\n", 0o755);
  write(join(binDir, "libfoo.1.dylib"), "bundled foo\n");
  write(join(binDir, "libtesseract.5.dylib"), "bundled tesseract\n");

  // The fake Homebrew: kegs with their recipes and receipts, and opt links.
  const keg = (formula, version, libs = []) => {
    const cellar = join(brew, "Cellar", formula, version);
    write(join(cellar, ".brew", `${formula}.rb`), `${(recipes[`${formula}/${version}`] ?? []).join("\n")}\n`);
    write(join(cellar, "INSTALL_RECEIPT.json"), `{"formula":"${formula}"}\n`);
    for (const lib of libs) write(join(cellar, "lib", lib), `${formula} ${lib}\n`);
    mkdirSync(join(brew, "opt"), { recursive: true });
    symlinkSync(join("..", "Cellar", formula, version), join(brew, "opt", formula));
    return cellar;
  };
  keg("ghostscript", "1.0");
  keg("mupdf-tools", "2.0");
  keg("foo", "3.0", ["libfoo.1.dylib"]);
  keg("tesseract", "5.0", ["libtesseract.5.dylib"]);
  write(join(brew, "bin", "brew"), '#!/bin/sh\n[ "$1" = ruby ] || exit 64\nsed -n "s/^#> //p" "$3"\n', 0o755);

  for (const { body, sha } of Object.values(payloads)) write(join(cache, sha), body);

  write(join(stub, "curl"), `#!/bin/sh\necho "$*" >> "${join(log, "curl")}"\nexit 22\n`, 0o755);
  write(
    join(stub, "python3"),
    [
      "#!/bin/sh",
      'if [ "$1" = -c ]; then echo 3.99.1; exit 0; fi',
      `echo "$*" > "${join(log, "pip")}"`,
      'while [ "$#" -gt 0 ]; do [ "$1" = -d ] && dir="$2"; shift; done',
      'mkdir -p "$dir" && echo wheel > "$dir/fixture-1.0-py3-none-any.whl"',
      "",
    ].join("\n"),
    0o755,
  );

  const fixture = { root, repo, scripts, brew, binDir, cache, stub, log, keg };
  tweak(fixture);

  const git = (...args) => run("git", args, { cwd: repo, env: envWithoutGit() });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
  return { ...fixture, head: git("rev-parse", "HEAD").trim() };
}

function collect(fixture, extraEnv = {}, out = join(fixture.root, "out", "sources.tar")) {
  mkdirSync(dirname(out), { recursive: true });
  const result = spawnSync(join(fixture.scripts, "collect-sidecar-sources.sh"), [out], {
    cwd: fixture.repo,
    encoding: "utf8",
    env: envWithoutGit({
      PATH: `${fixture.stub}:${process.env.PATH}`,
      GOOP_HOMEBREW_PREFIX: fixture.brew,
      GOOP_SIDECAR_CACHE: fixture.cache,
      GALLERY_DL_PYTHON: "3.14.6",
      ...extraEnv,
    }),
  });
  return { ...result, out };
}

function expectFailure(fixture, pattern, extraEnv) {
  const result = collect(fixture, extraEnv);
  assert.equal(result.status, 1, `expected failure, got ${result.status}:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, pattern);
  assert.equal(existsSync(result.out), false, "a failed run must not leave a tar behind");
}

function extract(tar) {
  const dir = mkdtempSync(join(tmpdir(), "goop-sidecar-sources-out-"));
  run("tar", ["-xf", tar, "-C", dir]);
  return join(dir, "goop-sidecar-sources");
}

function listFiles(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(join(dir, entry.name), rel) : [rel];
  });
}

test("collects every sidecar source into one verified tar without the network", needsMac, (t) => {
  const fixture = setup();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const result = collect(fixture);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(existsSync(join(fixture.log, "curl")), false, "every payload should come from the cache");

  const bundle = extract(result.out);
  const files = listFiles(bundle).sort();
  for (const expected of [
    "README.txt",
    "SHA256SUMS",
    "ffmpeg/BUILD-INFO",
    "ffmpeg/build-ffmpeg-macos.sh",
    "ffmpeg/ffmpeg-7.1.6.tar.xz",
    "ffmpeg/x264-1.tar.bz2",
    "tesseract/tesseract-9.9.9.tar.gz",
    "tesseract/build-tesseract-macos.sh",
    "yt-dlp/yt-dlp-2026.01.02.tar.gz",
    "gallery-dl/gallery_dl-1.0.tar.gz",
    "gallery-dl/build-gallery-dl-macos.sh",
    "gallery-dl/gallery-dl-macos-requirements.txt",
    "gallery-dl/wheels/fixture-1.0-py3-none-any.whl",
    "homebrew/ghostscript-1.0/ghostscript.rb",
    "homebrew/ghostscript-1.0/INSTALL_RECEIPT.json",
    "homebrew/ghostscript-1.0/ghostscript-1.0.tar.xz",
    "homebrew/ghostscript-1.0/resources/fonts/fonts.tar.gz",
    "homebrew/mupdf-tools-2.0/mupdf-2.0-source.tar.gz",
    "homebrew/foo-3.0/foo-3.0.tar.gz",
    "homebrew/foo-3.0/patches/fix.patch",
    "homebrew/foo-3.0/resources/extra/extra-1.tar.gz",
    "goop/scripts/collect-sidecar-sources.sh",
    "goop/.github/workflows/release.yml",
    "goop/src-tauri/tauri.conf.json",
  ]) {
    assert.ok(files.includes(expected), `${expected} is missing from:\n${files.join("\n")}`);
  }
  assert.equal(
    files.some((file) => file.startsWith("homebrew/tesseract")),
    false,
    "Goop builds its own libtesseract, so Homebrew's keg is not its source",
  );
  assert.equal(
    files.some((file) => basename(file).startsWith("._")),
    false,
    "no AppleDouble files",
  );
  assert.equal(readFileSync(join(bundle, "homebrew/foo-3.0/foo-3.0.tar.gz"), "utf8"), payloads.foo.body);
  assert.match(readFileSync(join(bundle, "README.txt"), "utf8"), new RegExp(fixture.head));

  const sums = readFileSync(join(bundle, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.equal(sums.length, files.length - 1, "every file but SHA256SUMS has a digest");
  run("shasum", ["-a", "256", "-c", "SHA256SUMS"], { cwd: bundle });

  const pip = readFileSync(join(fixture.log, "pip"), "utf8");
  for (const arg of [
    "-m pip download",
    "--no-deps",
    "--only-binary=:all:",
    "--require-hashes",
    "--platform macosx_15_0_arm64",
    "--implementation cp",
    "--python-version 3.14.6",
  ]) {
    assert.ok(pip.includes(arg), `pip was not given ${arg}: ${pip}`);
  }
  rmSync(dirname(bundle), { recursive: true, force: true });
});

test("the wheels are for the running interpreter when GALLERY_DL_PYTHON is unset", needsMac, (t) => {
  const fixture = setup();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const result = collect(fixture, { GALLERY_DL_PYTHON: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(fixture.log, "pip"), "utf8"), /--python-version 3\.99\.1/);
});

test("usage errors exit 2", () => {
  for (const args of [[], ["a.tar", "b.tar"], [""]]) {
    const result = spawnSync(collectorPath, args, { encoding: "utf8" });
    assert.equal(result.status, 2, `${JSON.stringify(args)}: ${result.stderr}`);
    assert.match(result.stderr, /usage:/);
  }
});

const failures = [
  {
    name: "an FFmpeg build this checkout would not make",
    env: { STUB_FFMPEG_CHECK: "1" },
    pattern: /not the one this checkout makes/,
  },
  {
    name: "a bundled ffprobe that is not the built one",
    tweak: (f) => write(join(f.binDir, `ffprobe-${TARGET}`), "some other ffprobe\n"),
    pattern: /ffprobe-aarch64-apple-darwin is not the binary in \.ffmpeg-deps/,
  },
  {
    name: "a bundled dylib no keg provides",
    tweak: (f) => write(join(f.binDir, "libmystery.2.dylib"), "?\n"),
    pattern: /libmystery\.2\.dylib matches no Homebrew keg/,
  },
  {
    name: "a bundled dylib two kegs provide",
    tweak: (f) => f.keg("bar", "1.0", ["libfoo.1.dylib"]),
    pattern: /libfoo\.1\.dylib matches more than one Homebrew keg/,
  },
  {
    name: "a missing ghostscript keg",
    tweak: (f) => rmSync(join(f.brew, "opt", "ghostscript")),
    pattern: /Homebrew has no ghostscript/,
  },
  {
    name: "a keg without its recipe",
    tweak: (f) => rmSync(join(f.brew, "Cellar", "foo", "3.0", ".brew"), { recursive: true }),
    pattern: /foo 3\.0 keeps no recipe/,
  },
  {
    name: "a recipe for another version",
    tweak: (f) =>
      write(
        join(f.brew, "Cellar", "foo", "3.0", ".brew", "foo.rb"),
        `${recipes["foo/3.0"].join("\n").replace("formula\tfoo\t3.0", "formula\tfoo\t9.9")}\n`,
      ),
    pattern: /the foo 3\.0 recipe describes something else/,
  },
  {
    name: "a recipe with two sources",
    tweak: (f) =>
      write(
        join(f.brew, "Cellar", "foo", "3.0", ".brew", "foo.rb"),
        `${[...recipes["foo/3.0"], recipeLine("source", "foo", payloads.foo.sha, "https://example.invalid/b.tar.gz")].join("\n")}\n`,
      ),
    pattern: /does not name exactly one source/,
  },
  {
    name: "two downloads with one name",
    tweak: (f) =>
      write(
        join(f.brew, "Cellar", "foo", "3.0", ".brew", "foo.rb"),
        `${[...recipes["foo/3.0"], recipeLine("patch", "foo", payloads["foo-extra"].sha, "https://example.invalid/fix.patch")].join("\n")}\n`,
      ),
    pattern: /two downloads are both named fix\.patch/,
  },
  {
    name: "a cached payload that does not match its pin",
    tweak: (f) => write(join(f.cache, payloads["foo-patch"].sha), "tampered\n"),
    pattern: /no source for fix\.patch matched SHA-256/,
  },
  {
    name: "a payload neither cached nor downloadable",
    tweak: (f) => rmSync(join(f.cache, payloads.tesseract.sha)),
    pattern: /no source for tesseract-9\.9\.9\.tar\.gz matched/,
  },
  {
    name: "a lock file that does not freeze the pinned gallery-dl",
    tweak: (f) => write(join(f.scripts, "gallery-dl-macos-requirements.txt"), "gallery-dl==0.9 \\\n"),
    pattern: /does not freeze gallery-dl 1\.0/,
  },
  {
    name: "a gallery-dl source URL for another release",
    tweak: (f) =>
      write(
        join(f.scripts, "fetch-sidecars.sh"),
        fixturePins().replace("gallery_dl-1.0.tar.gz", "gallery_dl-0.9.tar.gz"),
      ),
    pattern: /GALLERY_DL_SOURCE_URL is not the gallery-dl 1\.0 source release/,
  },
  {
    name: "a missing source pin",
    tweak: (f) => write(join(f.scripts, "fetch-sidecars.sh"), fixturePins({ omit: ["YT_DLP_SOURCE_SHA256"] })),
    pattern: /does not assign YT_DLP_SOURCE_SHA256 exactly once/,
  },
  {
    name: "a source pin assigned twice",
    tweak: (f) =>
      write(join(f.scripts, "fetch-sidecars.sh"), fixturePins({ duplicate: ["GALLERY_DL_SOURCE_SHA256"] })),
    pattern: /does not assign GALLERY_DL_SOURCE_SHA256 exactly once/,
  },
  {
    name: "a wheel download that fails",
    tweak: (f) => write(join(f.stub, "python3"), '#!/bin/sh\n[ "$1" = -c ] && { echo 3.14.6; exit 0; }\nexit 1\n', 0o755),
    pattern: /cannot download the pinned gallery-dl wheels for Python 3\.14\.6/,
  },
];

for (const { name, tweak, env, pattern } of failures) {
  test(`stops on ${name}`, needsMac, (t) => {
    const fixture = setup(tweak);
    t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
    expectFailure(fixture, pattern, env);
  });
}

// The pins the real release uses must describe the bundled versions.
function realPin(name) {
  const matches = [...fetchSidecars.matchAll(new RegExp(`^${name}="([^"]*)"$`, "gm"))];
  assert.equal(matches.length, 1, `fetch-sidecars.sh must assign ${name} exactly once`);
  return matches[0][1];
}

test("the real source pins match the bundled versions", () => {
  const galleryDl = realPin("GALLERY_DL_VERSION").replace(/^v/, "");
  assert.equal(basename(new URL(realPin("GALLERY_DL_SOURCE_URL")).pathname), `gallery_dl-${galleryDl}.tar.gz`);
  assert.ok(
    requirements.split("\n").includes(`gallery-dl==${galleryDl} \\`),
    "the gallery-dl lock file freezes the pinned version",
  );
  for (const name of ["GALLERY_DL_SOURCE_SHA256", "YT_DLP_SOURCE_SHA256"]) {
    assert.match(realPin(name), /^[0-9a-f]{64}$/, `${name} is a lowercase SHA-256`);
  }
  assert.match(realPin("YT_DLP_VERSION"), /^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/);
});

test("the recipe lister refuses what it cannot vouch for", () => {
  const lister = collector.match(/<<'RUBY'\n([\s\S]*?)\nRUBY\n/)?.[1];
  assert.ok(lister, "the collector embeds its recipe lister");
  assert.match(lister, /unless formula\.pkg_version\.to_s == keg_version/, "the recipe must be for the keg's version");
  assert.match(lister, /abort\([^\n]*has no SHA-256"\) if sum\.nil\?/, "every download must carry a checksum");
  assert.match(lister, /formula\.stable or abort/, "a recipe without a stable source is refused");
  assert.match(lister, /patches\.select\(&:external\?\)/, "external patches are collected");
  assert.match(lister, /next if resource\.name\.match\?\(\/\\Atest\\b\/\)/, "only test resources are skipped");
});
