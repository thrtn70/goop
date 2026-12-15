import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// scripts/collect-sidecar-sources.sh embeds a Ruby recipe lister that names
// the source, external patches and resources of the recipe a Homebrew keg
// was built from. These tests read it out of the collector and, where
// Homebrew is installed, run it with the real Homebrew.
const scriptsDir = dirname(fileURLToPath(import.meta.url));
const collector = readFileSync(join(scriptsDir, "collect-sidecar-sources.sh"), "utf8");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("the recipe lister refuses what it cannot vouch for", () => {
  const lister = collector.match(/<<'RUBY'\n([\s\S]*?)\nRUBY\n/)?.[1];
  assert.ok(lister, "the collector embeds its recipe lister");
  assert.match(lister, /unless formula\.pkg_version\.to_s == keg_version/, "the recipe must be for the keg's version");
  assert.match(lister, /abort\([^\n]*has no SHA-256"\) if sum\.nil\?/, "every download must carry a checksum");
  assert.match(lister, /formula\.stable or abort/, "a recipe without a stable source is refused");
  assert.match(lister, /patches\.select\(&:external\?\)/, "external patches are collected");
  assert.match(lister, /next if resource\.name\.match\?\(\/\\Atest\\b\/\)/, "only test resources are skipped");
  assert.doesNotMatch(lister, /Formulary\.factory/, "Homebrew's current recipe never stands in for the keg's");
});

// The lister run by the real Homebrew, on recipes written the way Homebrew
// writes them into a keg's .brew directory.
const brewPath = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find((path) => existsSync(path));
const needsBrew = process.platform !== "darwin" || !brewPath ? { skip: "needs Homebrew on macOS" } : {};

function runLister(recipe, version) {
  const dir = mkdtempSync(join(tmpdir(), "goop-recipe-lister-"));
  try {
    const lister = collector.match(/<<'RUBY'\n([\s\S]*?)\nRUBY\n/)[1];
    writeFileSync(join(dir, "list-recipe.rb"), `${lister}\n`);
    writeFileSync(join(dir, "goopfixture.rb"), recipe);
    return spawnSync(brewPath, ["ruby", join(dir, "list-recipe.rb"), join(dir, "goopfixture.rb"), version], {
      encoding: "utf8",
      env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_ENV_HINTS: "1" },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const digest = (label) => sha256(`recipe ${label}\n`);
const fixtureRecipe = ({ patchSha = `sha256 "${digest("patch")}"`, body = "" } = {}) => `class Goopfixture < Formula
  desc "Fixture library"
  homepage "https://example.invalid"
  url "https://example.invalid/goopfixture-1.2.tar.gz"
  mirror "https://mirror.invalid/goopfixture-1.2.tar.gz"
  sha256 "${digest("source")}"
  license "MIT"

  resource "extra" do
    url "https://example.invalid/extra-1.tar.gz"
    sha256 "${digest("extra")}"
  end

  resource "testdata" do
    url "https://example.invalid/testdata.tar.gz"
    sha256 "${digest("testdata")}"
  end

  resource "test-suite" do
    url "https://example.invalid/test-suite.tar.gz"
    sha256 "${digest("test-suite")}"
  end

  patch do
    url "https://example.invalid/fix.patch"
    ${patchSha}
  end
${body}
  def install
    system "true"
  end
end
`;

test("the real Homebrew lists a keg recipe's source, external patches and resources", needsBrew, () => {
  const result = runLister(fixtureRecipe(), "1.2");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    ["formula", "goopfixture", "1.2"].join("\t"),
    ["source", "goopfixture", digest("source"), "https://example.invalid/goopfixture-1.2.tar.gz",
      "https://mirror.invalid/goopfixture-1.2.tar.gz"].join("\t"),
    ["patch", "goopfixture", digest("patch"), "https://example.invalid/fix.patch"].join("\t"),
    ["resource", "extra", digest("extra"), "https://example.invalid/extra-1.tar.gz"].join("\t"),
    ["resource", "testdata", digest("testdata"), "https://example.invalid/testdata.tar.gz"].join("\t"),
  ]);
});

// A refused recipe exits non-zero, which stops the collector; one that does
// not load lists nothing at all.
for (const { name, recipe, version = "1.2", pattern } of [
  { name: "a recipe that does not load", recipe: fixtureRecipe({ body: "  no_such_dsl_method 1\n" }), pattern: /does not load/ },
  { name: "a recipe that is not Ruby", recipe: "class Goopfixture < Formula\n  url (\n", pattern: /does not load/ },
  { name: "a recipe for another version", recipe: fixtureRecipe(), version: "1.3", pattern: /the recipe is for 1\.2, the keg is 1\.3/ },
  { name: "a patch without a checksum", recipe: fixtureRecipe({ patchSha: "" }), pattern: /patch goopfixture has no SHA-256/ },
]) {
  test(`the real Homebrew refuses ${name}`, needsBrew, () => {
    const result = runLister(recipe, version);
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, pattern);
    if (/does not load/.test(pattern.source)) assert.equal(result.stdout, "", "nothing is listed for an unloadable recipe");
  });
}

// libb2 0.98.1's recipe as its keg keeps it in .brew: historical metadata
// (no_autobump! with a reason current Homebrew only accepts from an
// installed keg) and an external libtool patch. Only the class name differs.
const libb2Recipe = readFileSync(join(scriptsDir, "fixtures", "libb2-0.98.1.rb"), "utf8").replace("class Libb2 <", "class Goopfixture <");

test("the real Homebrew lists a keg recipe written with historical metadata", needsBrew, () => {
  const result = runLister(libb2Recipe, "0.98.1");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    ["formula", "goopfixture", "0.98.1"].join("\t"),
    ["source", "goopfixture", "53626fddce753c454a3fea581cbbc7fe9bbcf0bc70416d48fdbbf5d87ef6c72e",
      "https://github.com/BLAKE2/libb2/releases/download/v0.98.1/libb2-0.98.1.tar.gz"].join("\t"),
    ["patch", "goopfixture", "35acd6aebc19843f1a2b3a63e880baceb0f5278ab1ace661e57a502d9d78c93c",
      "https://raw.githubusercontent.com/Homebrew/formula-patches/03cf8088210822aa2c1ab544ed58ea04c897d9c4/libtool/configure-big_sur.diff"].join("\t"),
  ]);
});

test("the recipe lister loads a keg recipe as installed metadata", () => {
  const lister = collector.match(/<<'RUBY'\n([\s\S]*?)\nRUBY\n/)[1];
  assert.match(lister, /Formulary\.from_contents\(name, path, path\.read, from_metadata: true\)/);
});
