import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CheckError } from "./check-gallery-dl-runtime.mjs";
import { RUNTIME_PROBE, parseRuntime } from "./gallery-dl-runtime-report.mjs";

// scripts/gallery-dl-runtime-report.mjs asks a frozen gallery-dl which Python
// runtime and libraries it carries, so the source bundle is checked against
// the shipped binary rather than the collector's own Python.
const reporter = fileURLToPath(new URL("./gallery-dl-runtime-report.mjs", import.meta.url));
const line = (name, version) => `[goop-probe][debug] runtime ${name} ${version}`;
const FULL = [
  "[gallery-dl][debug] Version 1.32.19 - Executable (None)",
  line("cpython", "3.14.6"),
  line("openssl", "3.5.7"),
  line("sqlite", "3.50.4"),
  line("mpdecimal", "4.0.1"),
  line("zstd", "1.5.7"),
  line("xz", "5.2.3"),
  "[gallery-dl][debug] Python 3.14.6 - macOS-15.0-arm64-arm-64bit-Mach-O",
];

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "goop-gallery-runtime-report-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A stand-in for the frozen binary that prints LINES on stderr and keeps the
// probe module it was handed.
function fakeBinary(dir, lines, exitCode = 0) {
  const path = join(dir, "gallery-dl");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `for arg in "$@"; do case "$arg" in globals=*) cp "\${arg#globals=}" '${join(dir, "probe.py")}' ;; esac; done`,
      "cat >&2 <<'EOF'",
      ...lines,
      "EOF",
      `exit ${exitCode}`,
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
  return path;
}

const runReporter = (...args) => spawnSync(process.execPath, [reporter, ...args], { encoding: "utf8" });

test("prints each component the binary reports, cpython first", () => {
  withDir((dir) => {
    const result = runReporter(fakeBinary(dir, [FULL[0], ...FULL.slice(2), FULL[1]]));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "cpython 3.14.6\nopenssl 3.5.7\nsqlite 3.50.4\nmpdecimal 4.0.1\nzstd 1.5.7\nxz 5.2.3\n");
    assert.equal(readFileSync(join(dir, "probe.py"), "utf8"), RUNTIME_PROBE, "the binary was handed the runtime probe");
  });
});

test("leaves out a component the binary does not carry", () => {
  assert.deepEqual(parseRuntime([line("cpython", "3.14.6"), line("openssl", "3.5.7")].join("\n")), [
    ["cpython", "3.14.6"],
    ["openssl", "3.5.7"],
  ]);
});

test("the probe is valid Python that reports the running interpreter", () => {
  withDir((dir) => {
    const probe = join(dir, "probe.py");
    writeFileSync(probe, RUNTIME_PROBE);
    const result = spawnSync("python3", ["-I", probe], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const version = spawnSync("python3", ["-I", "-c", "import platform; print(platform.python_version())"], {
      encoding: "utf8",
    }).stdout.trim();
    const runtime = parseRuntime(result.stderr);
    assert.deepEqual(runtime[0], ["cpython", version]);
    const names = runtime.map(([name]) => name);
    assert.ok(names.includes("openssl"), "the host Python links OpenSSL");
    assert.ok(names.includes("xz"), "the host Python links liblzma");
  });
});

test("fails when the binary does not report its Python", () => {
  withDir((dir) => {
    const result = runReporter(fakeBinary(dir, [FULL[0], FULL[2]]));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /did not report its Python runtime/);
    assert.equal(result.stdout, "");
  });
});

test("fails when the binary exits with an error", () => {
  withDir((dir) => {
    const result = runReporter(fakeBinary(dir, FULL, 3));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /exited with status 3/);
  });
});

test("rejects reports it cannot trust", () => {
  for (const [lines, pattern] of [
    [[line("cpython", "3.14.6"), line("cpython", "3.14.7")], /cpython version more than once/],
    [[line("cpython", "3.14.6"), line("libfoo", "1.0")], /unknown runtime component "libfoo"/],
    [[line("cpython", "3.14.6"), line("openssl", "3.5.7-dev")], /reported openssl as "3\.5\.7-dev"/],
  ]) {
    assert.throws(() => parseRuntime(lines.join("\n")), (error) => error instanceof CheckError && pattern.test(error.message));
  }
});

test("usage errors exit 2", () => {
  for (const args of [[], ["a", "b"], ["a", "--timeout-ms", "0"], ["--bogus"]]) {
    const result = runReporter(...args);
    assert.equal(result.status, 2, `${JSON.stringify(args)}: ${result.stderr}`);
    assert.match(result.stderr, /usage:/);
  }
});
