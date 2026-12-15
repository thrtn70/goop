import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// scripts/python-sidecar-sources.lock pins the source of everything frozen
// into the yt-dlp and gallery-dl sidecars. collect-sidecar-sources.sh checks
// it against the bundled programs at release time; these tests keep the real
// lock in step with the pins, the gallery-dl requirements and the Python the
// release freezes gallery-dl with, so a bump that forgets it fails here first.
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(scriptsDir, path), "utf8");
const fetchSidecars = read("fetch-sidecars.sh");
const requirements = read("gallery-dl-macos-requirements.txt");
const release = read("../.github/workflows/release.yml");

const KINDS = new Set([
  "yt-dlp binary",
  "yt-dlp build",
  "yt-dlp package",
  "yt-dlp native",
  "yt-dlp native-build",
  "yt-dlp js",
  "yt-dlp js-source",
  "gallery-dl package",
  "python runtime",
]);
const lock = read("python-sidecar-sources.lock")
  .split("\n")
  .filter((line) => line.trim() && !line.trimStart().startsWith("#"))
  .map((line) => {
    const [set, kind, name, version, sha, url, ...mirrors] = line.trim().split(/\s+/);
    return { line, set, kind, name, version, sha, url, mirrors };
  });
const linesOf = (set, kind) => lock.filter((entry) => entry.set === set && entry.kind === kind);

function realPin(name) {
  const matches = [...fetchSidecars.matchAll(new RegExp(`^${name}="([^"]*)"$`, "gm"))];
  assert.equal(matches.length, 1, `fetch-sidecars.sh must assign ${name} exactly once`);
  return matches[0][1];
}

test("every lock line is a known kind with a SHA-256 and https sources", () => {
  assert.ok(lock.length > 0, "the lock lists something");
  const seen = new Set();
  for (const { line, set, kind, name, version, sha, url, mirrors } of lock) {
    assert.ok(KINDS.has(`${set} ${kind}`), `unknown kind: ${line}`);
    assert.ok(name && version, `missing name or version: ${line}`);
    assert.match(sha ?? "", /^[0-9a-f]{64}$/, `not a lowercase SHA-256: ${line}`);
    for (const source of [url, ...mirrors]) assert.match(source ?? "", /^https:\/\//, `not an https source: ${line}`);
    assert.doesNotMatch(name, /(^|\/)\.\.(\/|$)|^\//, `a name that leaves its folder: ${line}`);
    const key = `${set} ${kind} ${name} ${version}`;
    assert.ok(!seen.has(key), `listed twice: ${line}`);
    seen.add(key);
  }
});

test("the yt-dlp binary line is the pinned upstream binary", () => {
  const binaries = linesOf("yt-dlp", "binary");
  assert.equal(binaries.length, 1);
  const [{ name, version, sha }] = binaries;
  assert.deepEqual([name, version, sha], ["yt-dlp_macos", realPin("YT_DLP_VERSION"), realPin("YT_DLP_MACOS_SHA256")]);
});

test("the yt-dlp build files come from one commit and include its macOS build inputs", () => {
  const builds = linesOf("yt-dlp", "build");
  const commits = new Set(builds.map(({ version }) => version));
  assert.equal(commits.size, 1, "one commit");
  assert.match([...commits][0], /^[0-9a-f]{40}$/, "a full commit hash");
  const paths = builds.map(({ name }) => name);
  for (const path of [
    ".github/workflows/build.yml",
    "bundle/pyinstaller.py",
    "bundle/requirements/pip.txt",
    "bundle/requirements/macos.txt",
  ]) {
    assert.ok(paths.includes(path), `${path} is listed`);
  }
  for (const { name, version, url } of builds) {
    assert.equal(url, `https://raw.githubusercontent.com/yt-dlp/yt-dlp/${version}/${name}`, `${name} is fetched at its commit`);
  }
});

test("the yt-dlp packages include the freezer and the libraries yt-dlp reports", () => {
  const names = linesOf("yt-dlp", "package").map(({ name }) => name);
  for (const name of ["pyinstaller", "pycryptodomex", "mutagen", "curl-cffi", "brotli", "websockets", "certifi"]) {
    assert.ok(names.includes(name), `${name} is listed`);
  }
});

test("curl_cffi's native engine is one curl-impersonate release, its pinned libraries and its wheel build", () => {
  const curlCffi = linesOf("yt-dlp", "package").filter(({ name }) => name === "curl-cffi");
  assert.equal(curlCffi.length, 1, "one curl_cffi");
  const native = linesOf("yt-dlp", "native");
  const releases = native.filter(({ name }) => name === "curl-impersonate");
  assert.equal(releases.length, 1, "one curl-impersonate release");
  assert.match(releases[0].url, /^https:\/\/github\.com\/lexiforest\/curl-impersonate\/archive\/[0-9a-f]{40}\.tar\.gz$/,
    "curl-impersonate is fetched at its release commit");
  for (const name of ["curl", "boringssl", "nghttp2", "ngtcp2", "nghttp3", "cares", "brotli", "zlib", "zstd"]) {
    assert.ok(native.some((entry) => entry.name === name), `${name} is listed`);
  }
  const builds = linesOf("yt-dlp", "native-build");
  assert.ok(builds.length > 0, "curl_cffi's wheel build workflow is listed");
  for (const { name, version, url } of builds) {
    assert.match(version, /^[0-9a-f]{40}$/, `${name} is pinned to a commit`);
    assert.equal(url, `https://raw.githubusercontent.com/lexiforest/curl_cffi/${version}/${name}`, `${name} is fetched at its commit`);
  }
});

test("the gallery-dl packages are exactly its requirements but gallery-dl", () => {
  const pinned = [...requirements.matchAll(/^([A-Za-z0-9_.-]+)==([^\s;\\]+)/gm)]
    .map(([, name, version]) => `${name} ${version}`)
    .filter((pair) => !pair.startsWith("gallery-dl "))
    .sort();
  const listed = linesOf("gallery-dl", "package").map(({ name, version }) => `${name} ${version}`).sort();
  assert.deepEqual(listed, pinned);
});

test("the Python the release freezes gallery-dl with, and its libraries, are listed", () => {
  const setupPython = release.match(/id: python\n(?:.*\n)*?\s+with: \{ python-version: "([^"]+)" \}/)?.[1];
  assert.ok(setupPython, "release.yml pins the setup-python version");
  const runtime = linesOf("python", "runtime");
  assert.ok(
    runtime.some(({ name, version }) => name === "cpython" && version === setupPython),
    `CPython ${setupPython} is listed`,
  );
  for (const name of ["openssl", "sqlite", "mpdecimal", "xz", "zstd"]) {
    assert.ok(runtime.some((entry) => entry.name === name), `${name} is listed`);
  }
});

test("the yt-dlp solver's JavaScript packages come with their npm tarball and source", () => {
  // yt-dlp-ejs bundles npm packages into the solver yt-dlp_macos carries;
  // the collector matches them to the solver's own header at release time.
  const ejs = linesOf("yt-dlp", "package").filter(({ name }) => name === "yt-dlp-ejs");
  assert.equal(ejs.length, 1, "the lock lists the one yt-dlp-ejs the binary bundles");
  const pairs = (kind) => linesOf("yt-dlp", kind).map(({ name, version }) => `${name} ${version}`).sort();
  assert.deepEqual(pairs("js"), ["astring 1.9.0", "meriyah 6.1.4"]);
  assert.deepEqual(pairs("js-source"), pairs("js"), "every npm tarball has its upstream source archive");
  for (const { name, version, url } of linesOf("yt-dlp", "js")) {
    assert.equal(url, `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, `${name} is npm's tarball`);
  }
  for (const { name, version, url } of linesOf("yt-dlp", "js-source")) {
    assert.match(url, new RegExp(`^https://github\\.com/[^/]+/${name}/archive/refs/tags/v${version.replaceAll(".", "\\.")}\\.tar\\.gz$`),
      `${name}'s source is its release tag`);
  }
});
