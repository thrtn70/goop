#!/usr/bin/env bash
# Pre-push quality gate: format, lint, test, typecheck.
# Any failure blocks the push. Set FORCE_FAIL=1 for the test harness to simulate failure.
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

if [[ "${FORCE_FAIL:-0}" == "1" ]]; then
  echo "FORCE_FAIL=1: simulating failure"
  exit 1
fi

# Preflight: required tools must be present, else fail closed (never fail open).
for tool in cargo npm node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "[goop] required tool '$tool' not found — cannot run quality gate; blocking push." >&2
    exit 1
  fi
done

echo "[goop] Running pre-push quality gate..."

fail=0

run_step() {
  local name="$1"; shift
  echo "  → $name"
  if "$@"; then
    echo "  ✓ $name"
  else
    echo "  ✗ $name"
    fail=1
  fi
}

run_step "cargo fmt --check" cargo fmt --all --check
run_step "cargo clippy"      cargo clippy --workspace --all-targets -- -D warnings
run_step "cargo clippy (converter feature off)" cargo clippy -p goop-converter --all-targets --no-default-features -- -D warnings
run_step "cargo test"        cargo test --workspace --quiet
run_step "cargo test (converter feature off)" cargo test -p goop-converter --no-default-features --quiet
run_step "tsc typecheck"     npm run --silent typecheck
# Covers src/ AND site/ — the landing page is otherwise deployed by
# pages.yml without a single check running against it.
run_step "eslint"            npm run --silent lint
run_step "lint scope"        node --test scripts/lint-ignores.test.mjs
run_step "Node minimum"      node --test scripts/node-engines.test.mjs
run_step "vitest"            npm run --silent test
run_step "npm audit gate"    node --test scripts/npm-audit-gate.test.mjs
run_step "startup fonts"     node --test scripts/startup-fonts.test.mjs
run_step "desktop preview"   node --test scripts/desktop-preview.test.mjs
run_step "video hardware contracts" node --test scripts/video-hardware-contract.test.mjs
run_step "PERF-02 contracts" node --test scripts/responsiveness-baseline.test.mjs
run_step "release workflow"  node --test scripts/release-workflow.test.mjs
run_step "HEIC stack floor"  node --test scripts/heif-deps.test.mjs
run_step "gallery-dl runtime check" node --test scripts/check-gallery-dl-runtime.test.mjs
run_step "gallery-dl runtime report" node --test scripts/gallery-dl-runtime-report.test.mjs
run_step "yt-dlp runtime check" node --test scripts/check-yt-dlp-runtime.test.mjs
run_step "sidecar provenance" node --test scripts/sidecar-provenance.test.mjs
run_step "sidecar licences" node --test scripts/sidecar-licences.test.mjs
run_step "gallery-dl notice" node --test scripts/gallery-dl-notice.test.mjs
run_step "sidecar download cache" node --test scripts/sidecar-download-cache.test.mjs
run_step "download helper" ./scripts/fetch-with-retry.test.sh
run_step "tesseract build"   node --test scripts/tesseract-build.test.mjs
run_step "ffmpeg build"      node --test scripts/ffmpeg-build.test.mjs
run_step "sidecar sources"   node --test scripts/sidecar-sources.test.mjs
run_step "recipe lister"     node --test scripts/sidecar-recipe-lister.test.mjs
run_step "Python sidecar sources" node --test scripts/python-sidecar-sources.test.mjs
run_step "PyInstaller member" node --test scripts/pyinstaller-member.test.mjs

if [[ "$(uname -s)" == "Darwin" ]]; then
  run_step "macOS baselines" node --test --test-concurrency=1 scripts/performance-baseline.test.mjs scripts/startup-baseline.test.mjs
fi

if [[ "$fail" != "0" ]]; then
  echo "[goop] Pre-push gate blocked push. Fix issues above."
  exit 1
fi

echo "[goop] Pre-push gate: all clear."
