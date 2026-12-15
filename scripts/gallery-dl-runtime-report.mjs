#!/usr/bin/env node
// scripts/gallery-dl-runtime-report.mjs
//
// Usage: node gallery-dl-runtime-report.mjs <gallery-dl binary> [--timeout-ms <n>]
//
// Prints the Python runtime frozen into a gallery-dl binary, and the native
// libraries built into it, one "name version" line each, in the names
// python-sidecar-sources.lock uses: cpython, then openssl, sqlite, mpdecimal,
// zstd and xz for each one the binary carries. collect-sidecar-sources.sh checks
// these against the lock, so the source bundle describes what Goop ships and
// not the Python on the machine that runs the collector.
//
// The binary reports from inside its frozen interpreter: a probe module goes
// in through gallery-dl's "globals" option, the way check-gallery-dl-runtime.mjs
// asks it for certifi. A module the freezer left out fails to import and is
// left out of the report.
//
// Exit 0: reported. 1: the binary could not report. 2: usage error.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CheckError, runGalleryDl } from "./check-gallery-dl-runtime.mjs";

const DEFAULT_TIMEOUT_MS = 30_000;
export const RUNTIME_PROBE = [
  "import platform",
  "import sys",
  "",
  "",
  "def report(name, version):",
  '    print(f"[goop-probe][debug] runtime {name} {version}", file=sys.stderr)',
  "",
  "",
  'report("cpython", platform.python_version())',
  "try:",
  "    import ssl",
  '    report("openssl", ssl.OPENSSL_VERSION.split()[1])',
  "except ImportError:",
  "    pass",
  "try:",
  "    import sqlite3",
  '    report("sqlite", sqlite3.sqlite_version)',
  "except ImportError:",
  "    pass",
  "try:",
  "    import _decimal",
  '    report("mpdecimal", _decimal.__libmpdec_version__)',
  "except ImportError:",
  "    pass",
  "try:",
  "    from compression import zstd",
  '    report("zstd", ".".join(map(str, zstd.zstd_version_info)))',
  "except ImportError:",
  "    pass",
  "# The lzma module does not say which liblzma it uses; liblzma does.",
  "try:",
  "    import ctypes",
  "    import _lzma",
  "",
  "    lzma_version = ctypes.CDLL(_lzma.__file__).lzma_version_string",
  "    lzma_version.restype = ctypes.c_char_p",
  '    report("xz", lzma_version().decode())',
  "except (ImportError, OSError, AttributeError):",
  "    pass",
  "",
].join("\n");
const RUNTIME_LINE = /^\[goop-probe\]\[debug\] runtime (\S+) (\S+)$/;
const NAMES = new Set(["cpython", "openssl", "sqlite", "mpdecimal", "zstd", "xz"]);

// The "name version" pairs in gallery-dl's STDERR, cpython first.
export function parseRuntime(stderr) {
  const found = new Map();
  for (const line of stderr.split(/\r?\n/)) {
    const match = RUNTIME_LINE.exec(line);
    if (!match) continue;
    const [, name, version] = match;
    if (!NAMES.has(name)) throw new CheckError(`gallery-dl reported an unknown runtime component "${name}"`);
    if (found.has(name)) throw new CheckError(`gallery-dl reported its ${name} version more than once`);
    if (!/^\d+(?:\.\d+)+$/.test(version)) throw new CheckError(`gallery-dl reported ${name} as "${version}"`);
    found.set(name, version);
  }
  if (!found.has("cpython")) {
    throw new CheckError("gallery-dl did not report its Python runtime; does it still honour the globals option?");
  }
  return [["cpython", found.get("cpython")], ...[...found].filter(([name]) => name !== "cpython")];
}

function parseOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { "timeout-ms": { type: "string" } },
    strict: true,
    allowPositionals: true,
  });
  if (positionals.length !== 1 || !positionals[0]) throw new Error("expected one gallery-dl binary");
  const timeoutMs = values["timeout-ms"] === undefined ? DEFAULT_TIMEOUT_MS : Number(values["timeout-ms"]);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error("--timeout-ms must be a positive integer");
  return { binary: positionals[0], timeoutMs };
}

function main(argv) {
  let options;
  try {
    options = parseOptions(argv);
  } catch (error) {
    console.error(`usage: gallery-dl-runtime-report.mjs <gallery-dl binary> [--timeout-ms <n>]\n${error.message}`);
    return 2;
  }
  try {
    const runtime = parseRuntime(runGalleryDl(options.binary, options.timeoutMs, RUNTIME_PROBE));
    process.stdout.write(runtime.map(([name, version]) => `${name} ${version}\n`).join(""));
    return 0;
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
