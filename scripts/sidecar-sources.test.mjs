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
import { pyinstallerArchive } from "./fixtures/pyinstaller-archive.mjs";
import { sectionHeading } from "./gallery-dl-notice.mjs";

// scripts/collect-sidecar-sources.sh gathers the complete corresponding source
// of every macOS sidecar into the tar release.yml publishes beside the
// installer. These tests run it against a scratch checkout and a fake Homebrew
// prefix, with every download served from a seeded download cache and curl
// stubbed to fail, so nothing reaches the network.
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const collectorPath = join(scriptsDir, "collect-sidecar-sources.sh");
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

// A gzipped tar of FILES (path -> text) below one TOP folder, laid out the
// way a source release is.
const tarCache = mkdtempSync(join(tmpdir(), "goop-sidecar-tar-"));
process.on("exit", () => rmSync(tarCache, { recursive: true, force: true }));
function sourceTar(top, files) {
  const dir = mkdtempSync(join(tarCache, "src-"));
  for (const [path, body] of Object.entries(files)) write(join(dir, top, path), body);
  run("tar", ["-czf", join(dir, "out.tar.gz"), "-C", dir, top], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  return readFileSync(join(dir, "out.tar.gz"));
}

// Every payload the collector downloads, keyed by a short name. Each is served
// from GOOP_SIDECAR_CACHE under its SHA-256, the way CI restores the cache.
const payload = (body) => ({ body, sha: sha256(body) });

// curl_cffi 0.1 names curl-impersonate 9.9.9 in scripts/build.py, and that
// release's CMakeLists.txt pins curl and zlib by SHA-256.
const IMPERSONATE = "9.9.9";
const nativeLibs = {
  "native-curl": payload("fixture curl source\n"),
  "native-zlib": payload("fixture zlib source\n"),
  "native-build": payload("name: build curl_cffi wheels\n"),
};
const impersonateCmake = ({
  curl = "curl-8_1_0",
  zlib = "1.0",
  extra = "",
} = {}) =>
  [
    'cmake_minimum_required(VERSION 3.20)',
    `set(ZLIB_VERSION "${zlib}")`,
    `set(ZLIB_URL_HASH "SHA256=${nativeLibs["native-zlib"].sha}")`,
    `set(CURL_VERSION "${curl}")`,
    `set(CURL_URL_HASH "SHA256=${nativeLibs["native-curl"].sha}")`,
    'set(ZLIB_URL "https://example.invalid/zlib-${ZLIB_VERSION}.tar.gz")',
    'set(CURL_URL "https://example.invalid/${CURL_VERSION}.tar.gz")',
    extra,
    "",
  ].join("\n");
const impersonateTar = (cmake = impersonateCmake()) =>
  payload(sourceTar("curl-impersonate-c0ffee", { "CMakeLists.txt": cmake, "patches/curl.patch": "fixture patch\n" }));
const nativePayloads = { ...nativeLibs, "curl-impersonate": impersonateTar() };

// yt-dlp-ejs 0.1 bundles two npm packages into the solver yt-dlp_macos
// carries. The solver's header names each, the sdist's package-lock.json pins
// each npm tarball by sha512, and the lock lists that tarball and the
// package's upstream source archive.
const jsPackages = [
  ["astring", "1.0.0"],
  ["meriyah", "2.0.0"],
];
const jsPayloads = Object.fromEntries(
  jsPackages.flatMap(([name, version]) => [
    [`js-${name}`, payload(`fixture ${name} ${version} npm tarball\n`)],
    [`js-source-${name}`, payload(sourceTar(`${name}-${version}`, { "package.json": JSON.stringify({ name, version }) }))],
  ]),
);
const npmUrl = (name, version) => `https://example.invalid/npm/${name}/-/${name}-${version}.tgz`;
const sha512 = (body) => `sha512-${createHash("sha512").update(body).digest("base64")}`;
const ejsLockfile = () =>
  JSON.stringify(
    {
      name: "yt-dlp-ejs",
      lockfileVersion: 3,
      packages: {
        "": { name: "yt-dlp-ejs" },
        ...Object.fromEntries(
          jsPackages.map(([name, version]) => [
            `node_modules/${name}`,
            { version, resolved: npmUrl(name, version), integrity: sha512(jsPayloads[`js-${name}`].body), dev: true },
          ]),
        ),
      },
    },
    null,
    2,
  );
const solverBundle = (packages = jsPackages) =>
  [
    "/*!",
    " * SPDX-License-Identifier: Unlicense",
    " *",
    " * Bundled Dependencies:",
    " *",
    ...packages.flatMap(([name, version]) => [" * ---", ` * Name: ${name}`, ` * Version: ${version}`, " * License: MIT", " *"]),
    " */",
    'var jsc=function(){"use strict"}();',
    "",
  ].join("\n");

const basePayloads = Object.fromEntries([
  ...[
    "tesseract",
    "yt-dlp",
    "gallery-dl",
    "ghostscript",
    "ghostscript-fonts",
    "mupdf",
    "foo",
    "foo-patch",
    "foo-extra",
    "yt-dlp-workflow",
    "pyinstaller",
    "pycryptodomex",
    "mutagen",
    "openssl",
    "sqlite",
    "mpdecimal",
    "zstd",
    "xz",
  ].map((name) => [name, payload(`fixture ${name} payload\n`)]),
  // The two sources the fixture gallery-dl notice quotes.
  ["requests", payload(sourceTar("requests-2.0", { LICENSE: "Apache License\r\n", NOTICE: "Requests\n" }))],
  ...["3.14.6", "3.14.7"].map((version) => [
    `cpython-${version}`,
    payload(sourceTar(`Python-${version}`, { LICENSE: `PSF License ${version}\n` })),
  ]),
  ["curl-cffi", payload(sourceTar("curl_cffi-0.1", { "scripts/build.py": `__version__ = "${IMPERSONATE}"\n` }))],
  [
    "yt-dlp-ejs",
    payload(sourceTar("yt_dlp_ejs-0.1", { "package.json": '{"name":"yt-dlp-ejs"}\n', "package-lock.json": ejsLockfile() })),
  ],
]);

// The Python packages of the fixture lock: set, name, version, file name.
const pythonPackages = [
  ["yt-dlp", "pyinstaller", "6.0", "pyinstaller-6.0.tar.gz"],
  ["yt-dlp", "pycryptodomex", "3.0", "pycryptodomex-3.0.tar.gz"],
  ["yt-dlp", "curl-cffi", "0.1", "curl_cffi-0.1.tar.gz"],
  ["yt-dlp", "mutagen", "1.0", "mutagen-1.0.tar.gz"],
  ["yt-dlp", "yt-dlp-ejs", "0.1", "yt_dlp_ejs-0.1.tar.gz"],
  ["gallery-dl", "requests", "2.0", "requests-2.0.tar.gz"],
];
// Upstream's requirement file pins each yt-dlp package with its hashes, the
// way pip-compile --generate-hashes writes them.
const upstreamRequirements = pythonPackages
  .filter(([set]) => set === "yt-dlp")
  .map(([, name, version]) => `${name}==${version} \\\n    --hash=sha256:${"0".repeat(64)} \\\n    --hash=sha256:${basePayloads[name].sha}\n`)
  .join("");
const payloads = {
  ...basePayloads,
  ...nativePayloads,
  ...jsPayloads,
  "yt-dlp-requirements": payload(upstreamRequirements),
};

// The bundled yt-dlp stand-in: it prints the -v report the test supplies,
// on stderr, and exits 2 the way yt-dlp does without a URL. Behind the script
// sits the PyInstaller archive a one-file build carries, with curl_cffi's
// native module naming the curl-impersonate and curl it links.
const wrapperModule = (release = IMPERSONATE, curl = "8.1.0") =>
  `\0\0libcurl/${curl}-IMPERSONATE BoringSSL zlib/1.0 curl-impersonate/${release}\0\0`;
const SOLVER = "yt_dlp_ejs/yt/solver/lib.min.js";
const ytDlpProgram = (members = { "curl_cffi/_wrapper.abi3t-darwin.so": wrapperModule(), [SOLVER]: solverBundle() }) =>
  Buffer.concat([
    Buffer.from('#!/bin/sh\ncat "$STUB_YT_DLP_REPORT" >&2\nexit 2\n'),
    members ? pyinstallerArchive({ "yt_dlp/__init__.pyc": "fixture", ...members }) : Buffer.alloc(0),
  ]);
const ytDlpStub = ytDlpProgram();
const YT_DLP_COMMIT = `abc1234${"5".repeat(33)}`;
const ytDlpReport = ({
  version = "2026.01.02",
  commit = YT_DLP_COMMIT.slice(0, 9),
  python = "3.14.7",
  openssl = "3.5.7",
  libraries = "Cryptodome-3.0, curl_cffi-0.1, mutagen-1.0, sqlite3-3.50.4, yt_dlp_ejs-0.1",
} = {}) =>
  [
    "[debug] Command-line config: ['-v', '--ignore-config', '--no-update', '--no-cache-dir']",
    `[debug] yt-dlp version stable@${version} from yt-dlp/yt-dlp [${commit}] (darwin_exe)`,
    `[debug] Python ${python} (CPython arm64 64bit) - macOS-15.0-arm64-arm-64bit-Mach-O (OpenSSL ${openssl} 9 Jun 2026)`,
    `[debug] Optional libraries: ${libraries}`,
    "",
  ].join("\n");

// What the bundled gallery-dl reports about the Python frozen into it.
const pythonReport = ({ cpython = "3.14.6", openssl = "3.5.7", xz = "5.2.3" } = {}) =>
  [
    "[gallery-dl][debug] Version 1.0 - Executable (None)",
    ...[
      ["cpython", cpython],
      ["openssl", openssl],
      ["sqlite", "3.50.4"],
      ["mpdecimal", "4.0.1"],
      ["zstd", "1.5.7"],
      ["xz", xz],
    ].map(([name, version]) => `[goop-probe][debug] runtime ${name} ${version}`),
    "",
  ].join("\n");

// The gallery-dl notice, and the map that ties each of its sections to the
// fixture's Requests and Python sources.
const pythonSection = (version) => [
  "Python",
  "PSF-2.0",
  [{ archive: `Python-${version}.tar.xz`, member: `Python-${version}/LICENSE` }],
  `PSF License ${version}\n`,
];
const noticeSectionsFor = (python) => [
  pythonSection(python),
  [
    "requests",
    "Apache-2.0",
    [
      { archive: "requests-2.0.tar.gz", member: "requests-2.0/NOTICE" },
      { archive: "requests-2.0.tar.gz", member: "requests-2.0/LICENSE" },
    ],
    "Requests\n\nApache License\n",
  ],
].map(([name, spdx, texts, body]) => ({ name, spdx, url: `https://example.invalid/${name}`, texts, body }));
const noticeSections = noticeSectionsFor("3.14.6");
// Writes the gallery-dl notice and its map for SECTIONS into fixture F.
const writeNotice = (f, sections) => {
  write(join(f.scripts, "gallery-dl-notice.json"), JSON.stringify(noticeMap(sections), null, 2));
  write(join(f.repo, "src-tauri", "licenses", "gallery-dl-THIRD_PARTY_LICENSES.txt"), galleryNotice(sections));
};
const noticeMap = (sections = noticeSections) => ({
  header: "THIRD-PARTY LICENSES\n",
  sections: sections.map(({ body, ...section }) => ({ ...section, sha256: sha256(body) })),
});
const galleryNotice = (sections = noticeSections) =>
  `THIRD-PARTY LICENSES\n${sections.map((section) => sectionHeading(section) + section.body).join("")}`;

function fixtureLock({ ytDlp = ytDlpStub, impersonate = nativePayloads["curl-impersonate"] } = {}) {
  const line = (...fields) => fields.join(" ");
  return [
    "# fixture lock",
    line("yt-dlp", "binary", "yt-dlp_macos", "2026.01.02", sha256(ytDlp), "https://example.invalid/yt-dlp_macos"),
    "",
    line("yt-dlp", "build", ".github/workflows/build.yml", YT_DLP_COMMIT, payloads["yt-dlp-workflow"].sha,
      "https://example.invalid/build.yml"),
    line("yt-dlp", "build", "bundle/requirements/macos.txt", YT_DLP_COMMIT, payloads["yt-dlp-requirements"].sha,
      "https://example.invalid/macos.txt"),
    ...pythonPackages.map(([set, name, version, file]) =>
      line(set, "package", name, version, payloads[name].sha, `https://example.invalid/${file}`)),
    line("yt-dlp", "native", "curl-impersonate", IMPERSONATE, impersonate.sha,
      "https://example.invalid/curl-impersonate/archive/c0ffee.tar.gz"),
    line("yt-dlp", "native", "curl", "curl-8_1_0", payloads["native-curl"].sha, "https://example.invalid/curl-8_1_0.tar.gz"),
    line("yt-dlp", "native", "zlib", "1.0", payloads["native-zlib"].sha, "https://example.invalid/zlib-1.0.tar.gz"),
    line("yt-dlp", "native-build", ".github/workflows/build-and-test.yaml", "f".repeat(40), payloads["native-build"].sha,
      "https://example.invalid/build-and-test.yaml"),
    ...jsPackages.flatMap(([name, version]) => [
      line("yt-dlp", "js", name, version, payloads[`js-${name}`].sha, npmUrl(name, version)),
      line("yt-dlp", "js-source", name, version, payloads[`js-source-${name}`].sha,
        `https://example.invalid/${name}/archive/refs/tags/v${version}.tar.gz`),
    ]),
    line("python", "runtime", "cpython", "3.14.6", payloads["cpython-3.14.6"].sha, "https://example.invalid/Python-3.14.6.tar.xz"),
    line("python", "runtime", "cpython", "3.14.7", payloads["cpython-3.14.7"].sha, "https://example.invalid/Python-3.14.7.tar.xz"),
    line("python", "runtime", "openssl", "3.5.7", payloads.openssl.sha, "https://example.invalid/openssl-3.5.7.tar.gz"),
    line("python", "runtime", "sqlite", "3.50.4", payloads.sqlite.sha, "https://example.invalid/sqlite-autoconf-3500400.tar.gz"),
    line("python", "runtime", "mpdecimal", "4.0.1", payloads.mpdecimal.sha, "https://example.invalid/mpdecimal-4.0.1.tar.gz"),
    line("python", "runtime", "zstd", "1.5.7", payloads.zstd.sha, "https://dead.invalid/zstd-1.5.7.tar.gz",
      "https://example.invalid/zstd-1.5.7.tar.gz"),
    line("python", "runtime", "xz", "5.2.3", payloads.xz.sha, "https://example.invalid/xz-5.2.3.tar.gz"),
    "",
  ].join("\n");
}

const recipeLine = (...fields) => `#> ${fields.join("\t")}`;

// Real Mach-O files, so the collector can match bundled copies to kegs by
// their build ID (LC_UUID). Each flavour compiles to a different build; the
// "bundled" copy has its install name rewritten the way fetch-sidecars.sh
// rewrites it, which changes its bytes but not its build ID.
const machOCache = process.platform === "darwin" ? mkdtempSync(join(tmpdir(), "goop-sidecar-macho-")) : null;
process.on("exit", () => machOCache && rmSync(machOCache, { recursive: true, force: true }));

function machO(flavour, { kind = "dylib", bundled = false } = {}) {
  const out = join(machOCache, `${flavour}.${kind}${bundled ? ".bundled" : ""}`);
  if (existsSync(out)) return out;
  if (bundled) {
    copyFileSync(machO(flavour, { kind }), out);
    const flag = kind === "dylib" ? ["-id", `@loader_path/${flavour}.dylib`] : ["-add_rpath", "@loader_path"];
    run("install_name_tool", [...flag, out], { stdio: ["ignore", "pipe", "ignore"] });
    return out;
  }
  const source = join(machOCache, `${flavour}.${kind}.c`);
  const symbol = `fixture_${flavour.replace(/[^A-Za-z0-9]/g, "_")}`;
  writeFileSync(
    source,
    kind === "dylib"
      ? `const char *${symbol}(void) { return "${flavour}"; }\n`
      : `#include <stdio.h>\nint main(void) { puts("${flavour}"); return 0; }\n`,
  );
  run("clang", [...(kind === "dylib" ? ["-dynamiclib"] : []), source, "-o", out]);
  return out;
}

function placeMachO(dest, flavour, options) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(machO(flavour, options), dest);
}

// The stub brew prints the "#> " lines of the recipe it is given, standing in
// for what list-recipe.rb prints for a real one. A recipe with a "#! fail"
// line stands in for one that does not load.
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

function fixturePins({ omit = [], duplicate = [], ytDlp = ytDlpStub } = {}) {
  const pins = {
    YT_DLP_VERSION: "2026.01.02",
    YT_DLP_SOURCE_SHA256: payloads["yt-dlp"].sha,
    YT_DLP_MACOS_SHA256: sha256(ytDlp),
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
  for (const name of [
    "collect-sidecar-sources.sh",
    "fetch-with-retry.sh",
    "macos-deployment-target.mjs",
    "pyinstaller-member.mjs",
    "gallery-dl-runtime-report.mjs",
    "check-gallery-dl-runtime.mjs",
    "gallery-dl-notice.mjs",
  ]) {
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
  write(
    join(scripts, "gallery-dl-macos-requirements.txt"),
    "gallery-dl==1.0 \\\n    --hash=sha256:00\nrequests==2.0 \\\n    --hash=sha256:11\n",
  );
  write(join(scripts, "python-sidecar-sources.lock"), fixtureLock());
  write(join(scripts, "gallery-dl-notice.json"), JSON.stringify(noticeMap(), null, 2));
  write(join(repo, "src-tauri", "licenses", "gallery-dl-THIRD_PARTY_LICENSES.txt"), galleryNotice());
  write(join(binDir, `yt-dlp-${TARGET}`), ytDlpStub, 0o755);
  write(join(root, "yt-dlp-report"), ytDlpReport());
  write(join(root, "python-report"), pythonReport());
  // The bundled gallery-dl runs in a scrubbed environment, so its report's
  // path is baked in.
  write(join(binDir, `gallery-dl-${TARGET}`), `#!/bin/sh\ncat "${join(root, "python-report")}" >&2\nexit 0\n`, 0o755);

  // The FFmpeg build fetch-sidecars.sh leaves behind, and the copies it bundled.
  const deps = join(repo, ".ffmpeg-deps");
  write(join(deps, "bin", "ffmpeg"), "ffmpeg binary\n", 0o755);
  write(join(deps, "bin", "ffprobe"), "ffprobe binary\n", 0o755);
  write(join(deps, "sources", "ffmpeg-7.1.6.tar.xz"), "ffmpeg source\n");
  write(join(deps, "sources", "x264-1.tar.bz2"), "x264 source\n");
  write(join(deps, "BUILD-INFO"), "build info\n");
  write(join(repo, ".gitignore"), "/.ffmpeg-deps\n/.tesseract-deps\n/src-tauri/bin\n");
  write(join(binDir, `ffmpeg-${TARGET}`), "ffmpeg binary\n", 0o755);
  write(join(binDir, `ffprobe-${TARGET}`), "ffprobe binary\n", 0o755);

  // The tesseract source build fetch-sidecars.sh leaves behind, and its
  // bundled copies.
  const tess = join(repo, ".tesseract-deps");
  placeMachO(join(tess, "bin", "tesseract"), "goop-tesseract", { kind: "exe" });
  placeMachO(join(tess, "lib", "libtesseract.5.dylib"), "goop-libtesseract");
  placeMachO(join(binDir, `tesseract-${TARGET}`), "goop-tesseract", { kind: "exe", bundled: true });
  placeMachO(join(binDir, "libtesseract.5.dylib"), "goop-libtesseract", { bundled: true });

  // The fake Homebrew: kegs with their recipes, receipts and Mach-O files
  // (path inside the keg -> flavour), and opt links to the newest.
  const keg = (formula, version, files = {}) => {
    const cellar = join(brew, "Cellar", formula, version);
    write(join(cellar, ".brew", `${formula}.rb`), `${(recipes[`${formula}/${version}`] ?? []).join("\n")}\n`);
    write(join(cellar, "INSTALL_RECEIPT.json"), `{"formula":"${formula}"}\n`);
    for (const [path, flavour] of Object.entries(files)) {
      placeMachO(join(cellar, path), flavour, { kind: path.startsWith("bin/") ? "exe" : "dylib" });
    }
    mkdirSync(join(brew, "opt"), { recursive: true });
    rmSync(join(brew, "opt", formula), { force: true });
    symlinkSync(join("..", "Cellar", formula, version), join(brew, "opt", formula));
    return cellar;
  };
  keg("ghostscript", "1.0", { "bin/gs": "gs-1.0" });
  keg("mupdf-tools", "2.0", { "bin/mutool": "mutool-2.0" });
  keg("foo", "3.0", { "lib/libfoo.1.dylib": "foo-3.0" });
  keg("tesseract", "5.0", { "lib/libtesseract.5.dylib": "brew-libtesseract" });
  placeMachO(join(binDir, `gs-${TARGET}`), "gs-1.0", { kind: "exe", bundled: true });
  placeMachO(join(binDir, `mutool-${TARGET}`), "mutool-2.0", { kind: "exe", bundled: true });
  placeMachO(join(binDir, "libfoo.1.dylib"), "foo-3.0", { bundled: true });
  write(
    join(brew, "bin", "brew"),
    [
      "#!/bin/sh",
      '[ "$1" = ruby ] || exit 64',
      'if grep -q "^#! fail" "$3"; then echo "fixture: recipe does not load" >&2; exit 1; fi',
      'sed -n "s/^#> //p" "$3"',
      "",
    ].join("\n"),
    0o755,
  );

  for (const { body, sha } of Object.values(payloads)) write(join(cache, sha), body);

  write(join(stub, "curl"), `#!/bin/sh\necho "$*" >> "${join(log, "curl")}"\nexit 22\n`, 0o755);
  write(
    join(stub, "python3"),
    [
      "#!/bin/sh",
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
      STUB_YT_DLP_REPORT: join(fixture.root, "yt-dlp-report"),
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
    "yt-dlp/build/.github/workflows/build.yml",
    "yt-dlp/build/bundle/requirements/macos.txt",
    "yt-dlp/packages/pyinstaller-6.0.tar.gz",
    "yt-dlp/packages/pycryptodomex-3.0.tar.gz",
    "yt-dlp/packages/curl_cffi-0.1.tar.gz",
    "yt-dlp/packages/mutagen-1.0.tar.gz",
    "yt-dlp/native/curl-impersonate/c0ffee.tar.gz",
    "yt-dlp/native/curl/curl-8_1_0.tar.gz",
    "yt-dlp/native/zlib/zlib-1.0.tar.gz",
    "yt-dlp/native/curl_cffi/.github/workflows/build-and-test.yaml",
    "yt-dlp/native/BUILD.txt",
    "yt-dlp/packages/yt_dlp_ejs-0.1.tar.gz",
    "yt-dlp/js/astring/astring-1.0.0.tgz",
    "yt-dlp/js/astring/v1.0.0.tar.gz",
    "yt-dlp/js/meriyah/meriyah-2.0.0.tgz",
    "yt-dlp/js/meriyah/v2.0.0.tar.gz",
    "gallery-dl/gallery_dl-1.0.tar.gz",
    "gallery-dl/packages/requests-2.0.tar.gz",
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
    "python/Python-3.14.6.tar.xz",
    "python/Python-3.14.7.tar.xz",
    "python/openssl-3.5.7.tar.gz",
    "python/sqlite-autoconf-3500400.tar.gz",
    "python/mpdecimal-4.0.1.tar.gz",
    "python/zstd-1.5.7.tar.gz",
    "python/xz-5.2.3.tar.gz",
    "goop/scripts/collect-sidecar-sources.sh",
    "goop/scripts/python-sidecar-sources.lock",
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
  assert.equal(readFileSync(join(bundle, "yt-dlp/packages/mutagen-1.0.tar.gz"), "utf8"), payloads.mutagen.body);
  assert.equal(readFileSync(join(bundle, "python/zstd-1.5.7.tar.gz"), "utf8"), payloads.zstd.body);
  assert.equal(readFileSync(join(bundle, "yt-dlp/native/zlib/zlib-1.0.tar.gz"), "utf8"), payloads["native-zlib"].body);
  assert.ok(readFileSync(join(bundle, "yt-dlp/js/meriyah/v2.0.0.tar.gz")).equals(payloads["js-source-meriyah"].body));
  const buildNotes = readFileSync(join(bundle, "yt-dlp/native/BUILD.txt"), "utf8");
  assert.match(buildNotes, /^curl-impersonate 9\.9\.9,/);
  assert.match(buildNotes, /unpack\s+curl-impersonate\/c0ffee\.tar\.gz/);
  assert.match(buildNotes, /-DCURL_IMPERSONATE_VERSION=9\.9\.9/);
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

test("each keg is the one the bundled copy was built in, not the newest", needsMac, (t) => {
  // Homebrew upgraded foo after the bundle was made: opt now links 4.0, whose
  // library is another build. The source must still be 3.0's.
  const fixture = setup((f) => f.keg("foo", "4.0", { "lib/libfoo.1.dylib": "foo-4.0" }));
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const result = collect(fixture);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const bundle = extract(result.out);
  const kegs = readdirSync(join(bundle, "homebrew")).sort();
  assert.deepEqual(kegs, ["foo-3.0", "ghostscript-1.0", "mupdf-tools-2.0"]);
  rmSync(dirname(bundle), { recursive: true, force: true });
});

test("the wheels follow the bundled gallery-dl's Python when GALLERY_DL_PYTHON is unset", needsMac, (t) => {
  const fixture = setup((f) => {
    write(join(f.root, "python-report"), pythonReport({ cpython: "3.14.7" }));
    writeNotice(f, noticeSectionsFor("3.14.7"));
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const result = collect(fixture, { GALLERY_DL_PYTHON: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(fixture.log, "pip"), "utf8"), /--python-version 3\.14\.7/);
});

test("the gallery-dl notice must quote the Python the bundled gallery-dl froze, not another one in the lock", needsMac, (t) => {
  const fixture = setup((f) => write(join(f.root, "python-report"), pythonReport({ cpython: "3.14.7" })));
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  expectFailure(
    fixture,
    /Python-3\.14\.6\.tar\.xz is in none of[\s\S]*gallery-dl-THIRD_PARTY_LICENSES\.txt is not the licence texts of gallery-dl's pinned sources/,
    { GALLERY_DL_PYTHON: "" },
  );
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
    tweak: (f) => placeMachO(join(f.binDir, "libmystery.2.dylib"), "mystery"),
    pattern: /libmystery\.2\.dylib matches no installed Homebrew keg's lib\/libmystery\.2\.dylib/,
  },
  {
    name: "a bundled dylib whose keg holds another build",
    tweak: (f) => placeMachO(join(f.binDir, "libfoo.1.dylib"), "foo-local", { bundled: true }),
    pattern: /libfoo\.1\.dylib matches no installed Homebrew keg's lib\/libfoo\.1\.dylib/,
  },
  {
    name: "a bundled dylib two kegs provide",
    tweak: (f) => f.keg("bar", "1.0", { "lib/libfoo.1.dylib": "foo-3.0" }),
    pattern: /libfoo\.1\.dylib matches more than one Homebrew keg: bar\/1\.0 foo\/3\.0/,
  },
  {
    name: "a bundled dylib without a build ID",
    tweak: (f) => write(join(f.binDir, "libfoo.1.dylib"), "not a Mach-O file\n"),
    pattern: /libfoo\.1\.dylib carries no build ID/,
  },
  {
    name: "a missing ghostscript keg",
    tweak: (f) => rmSync(join(f.brew, "Cellar", "ghostscript"), { recursive: true }),
    pattern: /gs-aarch64-apple-darwin matches no installed Homebrew keg's bin\/gs/,
  },
  {
    name: "a missing bundled mutool",
    tweak: (f) => rmSync(join(f.binDir, `mutool-${TARGET}`)),
    pattern: /mutool-aarch64-apple-darwin is missing/,
  },
  {
    name: "a bundled libtesseract from Homebrew instead of Goop's build",
    tweak: (f) => placeMachO(join(f.binDir, "libtesseract.5.dylib"), "brew-libtesseract", { bundled: true }),
    pattern: /libtesseract\.5\.dylib is not the build in .*\.tesseract-deps\/lib\/libtesseract\.5\.dylib/,
  },
  {
    name: "a bundled tesseract that is not Goop's build",
    tweak: (f) => placeMachO(join(f.binDir, `tesseract-${TARGET}`), "other-tesseract", { kind: "exe" }),
    pattern: /tesseract-aarch64-apple-darwin is not the build in .*\.tesseract-deps\/bin\/tesseract/,
  },
  {
    name: "a keg recipe that does not load",
    tweak: (f) =>
      write(join(f.brew, "Cellar", "foo", "3.0", ".brew", "foo.rb"), `#! fail\n${recipes["foo/3.0"].join("\n")}\n`),
    pattern: /cannot read the foo 3\.0 recipe/,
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
    tweak: (f) =>
      write(join(f.stub, "python3"), "#!/bin/sh\nexit 1\n", 0o755),
    pattern: /cannot download the pinned gallery-dl wheels for Python 3\.14\.6/,
  },
  ...pythonFailures(),
];

// The Python sidecars: what the bundled yt-dlp and gallery-dl report must each match a lock line, and every lock line must
// be well formed and agree with the pins.
function pythonFailures() {
  const lock = (f) => join(f.scripts, "python-sidecar-sources.lock");
  const editLock = (edit) => (f) => write(lock(f), edit(fixtureLock()));
  const report = (options) => (f) => write(join(f.root, "yt-dlp-report"), ytDlpReport(options));
  const python = (options) => (f) => write(join(f.root, "python-report"), pythonReport(options));
  // A bundled yt-dlp built otherwise, pinned and locked as the real one.
  const ytDlp = (program) => (f) => {
    write(join(f.binDir, `yt-dlp-${TARGET}`), program, 0o755);
    write(lock(f), fixtureLock({ ytDlp: program }));
    write(join(f.scripts, "fetch-sidecars.sh"), fixturePins({ ytDlp: program }));
  };
  // A curl-impersonate release whose CMakeLists.txt pins otherwise, locked.
  const impersonate = (options) => (f) => {
    const archive = impersonateTar(impersonateCmake(options));
    write(join(f.cache, archive.sha), archive.body);
    write(lock(f), fixtureLock({ impersonate: archive }));
  };
  const nativeFailures = [
    {
      name: "a curl_cffi that names another curl-impersonate release",
      tweak: editLock((text) => text.replace(`native curl-impersonate ${IMPERSONATE}`, "native curl-impersonate 9.9.8")),
      pattern: /curl_cffi 0\.1 links curl-impersonate 9\.9\.9, which python-sidecar-sources\.lock does not list/,
    },
    {
      name: "a native library the release does not pin at that version",
      tweak: editLock((text) => text.replace("native zlib 1.0", "native zlib 1.1")),
      pattern: /yt-dlp native libraries are not the ones curl-impersonate 9\.9\.9's CMakeLists\.txt pins/,
    },
    {
      name: "a native library the lock leaves out",
      tweak: editLock((text) => text.split("\n").filter((line) => !line.includes(" native zlib ")).join("\n")),
      pattern: /yt-dlp native libraries are not the ones/,
    },
    {
      name: "a curl-impersonate release that downloads something unpinned",
      tweak: impersonate({ extra: 'set(BROTLI_URL "https://example.invalid/brotli.tar.gz")' }),
      pattern: /CMakeLists\.txt downloads BROTLI without a SHA-256/,
    },
    {
      name: "a curl_cffi module built against another curl",
      tweak: ytDlp(ytDlpProgram({ "curl_cffi/_wrapper.abi3t-darwin.so": wrapperModule(IMPERSONATE, "8.0.0") })),
      pattern: /curl_cffi module does not identify itself as libcurl\/8\.1\.0-IMPERSONATE/,
    },
    {
      name: "a curl_cffi module from another curl-impersonate",
      tweak: ytDlp(ytDlpProgram({ "curl_cffi/_wrapper.abi3t-darwin.so": wrapperModule("9.9.8") })),
      pattern: /curl_cffi module does not identify itself as curl-impersonate\/9\.9\.9/,
    },
    {
      name: "a yt-dlp without its PyInstaller archive",
      tweak: ytDlp(ytDlpProgram(null)),
      pattern: /cannot read curl_cffi's native module from yt-dlp-aarch64-apple-darwin/,
    },
    {
      name: "a lock without curl_cffi's build workflow",
      tweak: editLock((text) => text.split("\n").filter((line) => !line.includes(" native-build ")).join("\n")),
      pattern: /lists none of the files curl_cffi 0\.1 was built with/,
    },
    {
      name: "native sources for a yt-dlp without curl_cffi",
      tweak: report({ libraries: "Cryptodome-3.0, mutagen-1.0, sqlite3-3.50.4" }),
      pattern: /lists curl_cffi's native sources, but yt-dlp does not bundle curl_cffi/,
    },
  ];
  const withoutLines = (...needles) => (text) =>
    text.split("\n").filter((line) => !needles.some((needle) => line.includes(needle))).join("\n");
  const curlOnly = { "curl_cffi/_wrapper.abi3t-darwin.so": wrapperModule() };
  const jsFailures = [
    {
      name: "a solver package the lock leaves out",
      tweak: editLock(withoutLines(" js meriyah ", " js-source meriyah ")),
      pattern: /yt-dlp's EJS solver bundles astring 1\.0\.0, meriyah 2\.0\.0, but python-sidecar-sources\.lock lists yt-dlp js astring 1\.0\.0/,
    },
    {
      name: "a solver package at another version",
      tweak: ytDlp(ytDlpProgram({ ...curlOnly, [SOLVER]: solverBundle([["astring", "1.0.1"], ["meriyah", "2.0.0"]]) })),
      pattern: /yt-dlp's EJS solver bundles astring 1\.0\.1, meriyah 2\.0\.0, but/,
    },
    {
      name: "a solver package without its upstream source",
      tweak: editLock(withoutLines(" js-source meriyah ")),
      pattern: /yt-dlp js-source lines are not the source of its yt-dlp js packages/,
    },
    {
      name: "a solver package's source archive that is another package's",
      tweak: editLock((text) =>
        text.replace(`js-source astring 1.0.0 ${payloads["js-source-astring"].sha}`, `js-source astring 1.0.0 ${payloads["js-source-meriyah"].sha}`)),
      pattern: /v1\.0\.0\.tar\.gz is not the source of astring 1\.0\.0: its package\.json names meriyah 2\.0\.0/,
    },
    {
      name: "an npm tarball the EJS lockfile does not pin",
      tweak: editLock((text) =>
        text.replace(`js astring 1.0.0 ${payloads["js-astring"].sha}`, `js astring 1.0.0 ${payloads["js-source-astring"].sha}`)),
      pattern: /yt-dlp-ejs 0\.1's package-lock\.json does not pin astring 1\.0\.0 from https:\/\/example\.invalid\/npm\/astring\/-\/astring-1\.0\.0\.tgz with that tarball's sha512/,
    },
    {
      name: "an npm tarball from another URL than the EJS lockfile resolves",
      tweak: editLock((text) => text.replace("npm/meriyah/-/meriyah-2.0.0.tgz", "mirror/meriyah-2.0.0.tgz")),
      pattern: /does not pin meriyah 2\.0\.0 from https:\/\/example\.invalid\/mirror\/meriyah-2\.0\.0\.tgz/,
    },
    {
      name: "solver JavaScript for a lock without yt-dlp-ejs",
      tweak: (f) => {
        editLock(withoutLines(" package yt-dlp-ejs "))(f);
        report({ libraries: "Cryptodome-3.0, curl_cffi-0.1, mutagen-1.0, sqlite3-3.50.4" })(f);
      },
      pattern: /lists the EJS solver's JavaScript packages, but not the yt-dlp-ejs that bundles them/,
    },
    {
      name: "a yt-dlp without the EJS solver",
      tweak: ytDlp(ytDlpProgram(curlOnly)),
      pattern: /cannot read the EJS solver's JavaScript from yt-dlp-aarch64-apple-darwin/,
    },
    {
      name: "an EJS solver that names no bundled packages",
      tweak: ytDlp(ytDlpProgram({ ...curlOnly, [SOLVER]: "var jsc=0;\n" })),
      pattern: /yt-dlp's EJS solver does not name the JavaScript packages it bundles/,
    },
  ];
  // A gallery-dl notice and map edited by EDIT(sections).
  const notice = (edit) => (f) => writeNotice(f, edit(structuredClone(noticeSections)));
  const noticeFailures = [
    {
      name: "a gallery-dl notice that lost a section's text",
      tweak: (f) =>
        write(join(f.repo, "src-tauri", "licenses", "gallery-dl-THIRD_PARTY_LICENSES.txt"), galleryNotice().replace("Requests\n\n", "")),
      pattern: /requests: the text under its heading is not the pinned text[\s\S]*gallery-dl-THIRD_PARTY_LICENSES\.txt is not the licence texts of gallery-dl's pinned sources/,
    },
    {
      name: "a gallery-dl notice whose text its sources do not give",
      tweak: notice((sections) => sections.map((s) => (s.name === "requests" ? { ...s, body: "Requests\n\nApache Licence\n" } : s))),
      pattern: /the notice is not the text the map's archives give/,
    },
    {
      name: "a gallery-dl notice quoting an archive the bundle does not stage",
      tweak: notice((sections) => [...sections, { ...sections[1], name: "idna", texts: [{ archive: "idna-3.0.tar.gz", member: "idna-3.0/LICENSE" }] }]),
      pattern: /idna-3\.0\.tar\.gz is in none of/,
    },
    {
      name: "a gallery-dl notice quoting a member its archive lacks",
      tweak: notice((sections) => sections.map((s) => (s.name === "requests" ? { ...s, texts: [{ archive: "requests-2.0.tar.gz", member: "requests-2.0/COPYING" }] } : s))),
      pattern: /requests-2\.0\.tar\.gz does not hold requests-2\.0\/COPYING/,
    },
  ];
  return [
    ...nativeFailures,
    ...jsFailures,
    ...noticeFailures,
    { name: "a missing Python source lock", tweak: (f) => rmSync(lock(f)), pattern: /python-sidecar-sources\.lock is missing/ },
    {
      name: "a lock line with too few fields",
      tweak: editLock((text) => `${text}yt-dlp package idna 1.0\n`),
      pattern: /line \d+ is not <set> <kind> <name> <version> <sha256> <https url>: yt-dlp package idna 1\.0/,
    },
    {
      name: "a lock line of an unknown kind",
      tweak: editLock((text) => `${text}gallery-dl build x 1 ${"a".repeat(64)} https://example.invalid/x\n`),
      pattern: /is not <set> <kind>/,
    },
    {
      name: "a lock line over plain http",
      tweak: editLock((text) => text.replace("https://example.invalid/mutagen", "http://example.invalid/mutagen")),
      pattern: /is not <set> <kind>.*mutagen/,
    },
    {
      name: "a build path that leaves the folder",
      tweak: editLock((text) => text.replace("bundle/requirements/macos.txt", "bundle/../../macos.txt")),
      pattern: /is not <set> <kind>.*\.\.\/\.\.\/macos\.txt/,
    },
    {
      name: "a lock line listed twice",
      tweak: editLock((text) => `${text}${text.split("\n").find((line) => line.includes(" mutagen "))}\n`),
      pattern: /lists yt-dlp mutagen 1\.0 twice/,
    },
    {
      name: "a lock that describes another yt-dlp binary",
      tweak: editLock((text) => text.replace("yt-dlp_macos 2026.01.02", "yt-dlp_macos 2026.01.01")),
      pattern: /does not describe the pinned yt-dlp_macos 2026\.01\.02/,
    },
    {
      name: "a missing bundled yt-dlp",
      tweak: (f) => rmSync(join(f.binDir, `yt-dlp-${TARGET}`)),
      pattern: /yt-dlp-aarch64-apple-darwin is missing/,
    },
    {
      name: "a bundled yt-dlp that is not the pinned binary",
      tweak: (f) => write(join(f.binDir, `yt-dlp-${TARGET}`), Buffer.concat([ytDlpStub, Buffer.from("# changed\n")]), 0o755),
      pattern: /yt-dlp-aarch64-apple-darwin is not the pinned yt-dlp_macos 2026\.01\.02/,
    },
    {
      name: "a yt-dlp that reports nothing",
      tweak: (f) => write(join(f.root, "yt-dlp-report"), ""),
      pattern: /does not report its version and build commit/,
    },
    { name: "a yt-dlp that reports another version", tweak: report({ version: "2026.01.01" }), pattern: /reports yt-dlp 2026\.01\.01, not 2026\.01\.02/ },
    { name: "a yt-dlp built from another commit", tweak: report({ commit: "def5678" }), pattern: /build files are not from commit def5678/ },
    {
      name: "yt-dlp build files from two commits",
      tweak: editLock((text) => text.replace(`build.yml ${YT_DLP_COMMIT}`, `build.yml abc1234${"6".repeat(33)}`)),
      pattern: /build files are not from commit abc12345/,
    },
    { name: "a yt-dlp on an unlisted Python", tweak: report({ python: "3.13.0" }), pattern: /yt-dlp runs Python 3\.13\.0, which .* does not list as python runtime cpython 3\.13\.0/ },
    { name: "a yt-dlp on an unlisted OpenSSL", tweak: report({ openssl: "3.0.0" }), pattern: /yt-dlp runs OpenSSL 3\.0\.0/ },
    {
      name: "a yt-dlp library the lock does not list",
      tweak: report({ libraries: "Cryptodome-3.0, curl_cffi-0.1, mutagen-1.0, secretstorage-3.3.3, sqlite3-3.50.4" }),
      pattern: /yt-dlp bundles secretstorage 3\.3\.3, which python-sidecar-sources\.lock does not list as yt-dlp package secretstorage 3\.3\.3/,
    },
    {
      name: "a yt-dlp library at another version",
      tweak: report({ libraries: "Cryptodome-3.1, curl_cffi-0.1, mutagen-1.0, sqlite3-3.50.4" }),
      pattern: /yt-dlp bundles Cryptodome 3\.1, .* as yt-dlp package pycryptodomex 3\.1/,
    },
    {
      name: "a yt-dlp on an unlisted SQLite",
      tweak: report({ libraries: "Cryptodome-3.0, curl_cffi-0.1, mutagen-1.0, sqlite3-3.51.0" }),
      pattern: /yt-dlp runs SQLite 3\.51\.0/,
    },
    {
      name: "a yt-dlp library list it cannot read",
      tweak: report({ libraries: "mutagen" }),
      pattern: /cannot read the yt-dlp optional library "mutagen"/,
    },
    {
      name: "a lock without the PyInstaller yt-dlp was frozen with",
      tweak: editLock((text) => text.split("\n").filter((line) => !line.includes(" pyinstaller ")).join("\n")),
      pattern: /does not list the PyInstaller yt-dlp_macos was frozen with/,
    },
    {
      name: "a yt-dlp package upstream's requirements do not pin",
      tweak: editLock((text) =>
        text.replace(`mutagen 1.0 ${payloads.mutagen.sha}`, `mutagen 1.0 ${payloads.requests.sha}`)),
      pattern: /upstream's yt-dlp requirements do not pin mutagen 1\.0 with SHA-256/,
    },
    {
      name: "a lock without upstream's requirement files",
      tweak: editLock((text) => text.split("\n").filter((line) => !line.includes("macos.txt")).join("\n")),
      pattern: /lists none of upstream's bundle\/requirements files/,
    },
    {
      name: "gallery-dl requirements the lock does not list",
      tweak: (f) =>
        write(
          join(f.scripts, "gallery-dl-macos-requirements.txt"),
          "gallery-dl==1.0 \\\n    --hash=sha256:00\nrequests==2.0 \\\n    --hash=sha256:11\nidna==3.0 \\\n    --hash=sha256:22\n",
        ),
      pattern: /gallery-dl-macos-requirements\.txt and python-sidecar-sources\.lock freeze different packages/,
    },
    {
      name: "a bundled gallery-dl that froze another Python",
      tweak: python({ cpython: "3.14.7" }),
      pattern: /gallery-dl-aarch64-apple-darwin froze Python 3\.14\.7, not GALLERY_DL_PYTHON 3\.14\.6/,
    },
    {
      name: "a bundled gallery-dl on an unlisted OpenSSL",
      tweak: python({ openssl: "4.1.0" }),
      pattern: /gallery-dl's frozen Python carries openssl 4\.1\.0/,
    },
    {
      name: "a bundled gallery-dl on an unlisted liblzma",
      tweak: python({ xz: "5.8.3" }),
      pattern: /gallery-dl's frozen Python carries xz 5\.8\.3/,
    },
    {
      name: "no bundled gallery-dl",
      tweak: (f) => rmSync(join(f.binDir, `gallery-dl-${TARGET}`)),
      pattern: /gallery-dl-aarch64-apple-darwin is missing; run fetch-sidecars\.sh first/,
    },
    {
      name: "a bundled gallery-dl that reports no runtime",
      tweak: (f) => write(join(f.binDir, `gallery-dl-${TARGET}`), "#!/bin/sh\nexit 0\n", 0o755),
      pattern: /gallery-dl-aarch64-apple-darwin cannot report the Python runtime frozen into it/,
    },
  ];
}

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
