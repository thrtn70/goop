#!/usr/bin/env bash
# scripts/collect-sidecar-sources.sh
#
# Usage: collect-sidecar-sources.sh <output.tar>
#
# Writes one uncompressed tar (its inputs are already compressed) holding the
# complete corresponding source of every macOS sidecar Goop bundles, the
# recipes and scripts that built them, and Goop's own packaging scripts.
# release.yml publishes it beside the installer as
# Goop_<version>_sidecar-sources.tar, which SIDECAR-SOURCES.txt points to.
#
# Run it after fetch-sidecars.sh, on the machine that ran it: it reads the
# FFmpeg build and the Homebrew kegs that produced src-tauri/bin.
#
#   ffmpeg/       every archive scripts/build-ffmpeg-macos.sh built from, its
#                 BUILD-INFO and the script
#   tesseract/    the pinned tesseract archive and its build script
#   homebrew/<formula>-<version>/
#                 for ghostscript, mupdf-tools and the keg of each bundled
#                 dylib: the recipe the keg was built from, its install
#                 receipt, and the source archive, patches and resources the
#                 recipe names
#   gallery-dl/   the gallery-dl source release, every pinned wheel frozen
#                 into the binary, and the freezer script and lock file
#   yt-dlp/       the yt-dlp source release for the bundled version
#   goop/         Goop's scripts, release workflow and tauri.conf.json
#   SHA256SUMS    a digest for every file above
#
# Every download is checked against a pinned or recipe SHA-256, and anything
# that cannot be matched to its source stops the release.
#
# GOOP_SIDECAR_BIN_DIR and GOOP_HOMEBREW_PREFIX override src-tauri/bin and
# /opt/homebrew (for tests). PYTHON names the interpreter that downloads the
# gallery-dl wheels; GALLERY_DL_PYTHON, the version they are for, defaults to
# that interpreter's.
set -euo pipefail
# Failures inside $(...) stop the script too (bash 4.4+; 3.2 ignores it, and
# every check that matters there calls die).
shopt -s inherit_errexit 2>/dev/null || true

TARGET="aarch64-apple-darwin"
BUNDLE_NAME="goop-sidecar-sources"
# Built from pinned source by build-tesseract-macos.sh, so it maps to that
# build rather than to Homebrew's tesseract keg.
GOOP_BUILT_DYLIBS=" libtesseract.5.dylib "

die() {
  echo "::error::$*" >&2
  exit 1
}

usage() {
  echo "usage: $0 <output.tar>" >&2
  exit 2
}

[ "$#" -eq 1 ] && [ -n "$1" ] || usage
OUT_PARENT="$(dirname "$1")"
[ -d "$OUT_PARENT" ] || die "$OUT_PARENT does not exist"
OUT="$(cd "$OUT_PARENT" && pwd -P)/$(basename "$1")"

REPO_ROOT="$(git rev-parse --show-toplevel)"
SCRIPTS="$REPO_ROOT/scripts"
BIN_DIR="${GOOP_SIDECAR_BIN_DIR:-$REPO_ROOT/src-tauri/bin}"
BREW_PREFIX="$(cd "${GOOP_HOMEBREW_PREFIX:-/opt/homebrew}" && pwd -P)" ||
  die "no Homebrew prefix at ${GOOP_HOMEBREW_PREFIX:-/opt/homebrew}"
BREW="$BREW_PREFIX/bin/brew"
PYTHON="${PYTHON:-python3}"

# shellcheck source=scripts/fetch-with-retry.sh
source "$SCRIPTS/fetch-with-retry.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/$BUNDLE_NAME"
mkdir -p "$STAGE"

# The value of NAME="value" in FILE, which must assign it exactly once.
assignment() {
  local file="$1" name="$2" value
  value="$(sed -n "s/^${name}=\"\([^\"]*\)\"\$/\1/p" "$file")"
  [ -n "$value" ] && [ "$(printf '%s\n' "$value" | wc -l | tr -d ' ')" -eq 1 ] ||
    die "$(basename "$file") does not assign $name exactly once"
  printf '%s\n' "$value"
}

pin() {
  assignment "$SCRIPTS/fetch-sidecars.sh" "$1"
}

# fetch_verified, trying each mirror in turn.
fetch_any() {
  local sha="$1" dest="$2" url
  shift 2
  mkdir -p "$(dirname "$dest")"
  for url in "$@"; do
    fetch_verified "$url" "$sha" "$dest" && return 0
  done
  die "no source for $(basename "$dest") matched SHA-256 $sha (tried: $*)"
}

# The last path segment of a URL, without its query or fragment.
url_basename() {
  local name="${1%%[?#]*}"
  name="${name##*/}"
  [ -n "$name" ] || die "cannot name the download from $1"
  printf '%s\n' "$name"
}

collect_ffmpeg() {
  local prefix="$REPO_ROOT/.ffmpeg-deps" name
  "$SCRIPTS/build-ffmpeg-macos.sh" --check >/dev/null ||
    die "the FFmpeg build in .ffmpeg-deps is not the one this checkout makes; run fetch-sidecars.sh first"
  for name in ffmpeg ffprobe; do
    cmp -s "$prefix/bin/$name" "$BIN_DIR/$name-$TARGET" ||
      die "$BIN_DIR/$name-$TARGET is not the binary in .ffmpeg-deps"
  done
  mkdir -p "$STAGE/ffmpeg"
  cp "$prefix/sources/"* "$prefix/BUILD-INFO" "$SCRIPTS/build-ffmpeg-macos.sh" "$STAGE/ffmpeg/"
}

collect_tesseract() {
  local script="$SCRIPTS/build-tesseract-macos.sh" version sha url
  version="$(assignment "$script" TESSERACT_VERSION)"
  sha="$(assignment "$script" TESSERACT_SHA256)"
  url="$(assignment "$script" TESSERACT_URL)"
  # shellcheck disable=SC2016 # the literal reference the script interpolates
  url="${url//'${TESSERACT_VERSION}'/$version}"
  fetch_any "$sha" "$STAGE/tesseract/tesseract-$version.tar.gz" "$url"
  cp "$script" "$STAGE/tesseract/"
}

collect_yt_dlp() {
  local version
  version="$(pin YT_DLP_VERSION)"
  fetch_any "$(pin YT_DLP_SOURCE_SHA256)" "$STAGE/yt-dlp/yt-dlp-$version.tar.gz" \
    "https://github.com/yt-dlp/yt-dlp/releases/download/$version/yt-dlp.tar.gz"
}

collect_gallery_dl() {
  local version url requirements="$SCRIPTS/gallery-dl-macos-requirements.txt" python_version floor
  version="$(pin GALLERY_DL_VERSION)"
  version="${version#v}"
  grep -qx "gallery-dl==$version \\\\" "$requirements" ||
    die "gallery-dl-macos-requirements.txt does not freeze gallery-dl $version"
  url="$(pin GALLERY_DL_SOURCE_URL)"
  [ "$(url_basename "$url")" = "gallery_dl-$version.tar.gz" ] ||
    die "GALLERY_DL_SOURCE_URL is not the gallery-dl $version source release"
  fetch_any "$(pin GALLERY_DL_SOURCE_SHA256)" "$STAGE/gallery-dl/gallery_dl-$version.tar.gz" "$url"
  python_version="${GALLERY_DL_PYTHON:-$("$PYTHON" -c 'import platform; print(platform.python_version())')}"
  floor="$(node "$SCRIPTS/macos-deployment-target.mjs")" || die "no usable macOS floor in tauri.conf.json"
  mkdir -p "$STAGE/gallery-dl/wheels"
  "$PYTHON" -m pip download --quiet --no-deps --only-binary=:all: --require-hashes \
    --platform "macosx_${floor//./_}_arm64" --implementation cp --python-version "$python_version" \
    -d "$STAGE/gallery-dl/wheels" -r "$requirements" ||
    die "cannot download the pinned gallery-dl wheels for Python $python_version"
  cp "$SCRIPTS/build-gallery-dl-macos.sh" "$requirements" "$STAGE/gallery-dl/"
}

# "formula/version" of the Cellar keg an /opt/homebrew/opt path resolves into.
keg_of() {
  local real rel
  real="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
  [ -L "$real" ] && real="$(readlink -f "$real")"
  case "$real" in
    "$BREW_PREFIX/Cellar/"*/*/*) ;;
    *) die "$1 is not inside a Homebrew keg" ;;
  esac
  rel="${real#"$BREW_PREFIX/Cellar/"}"
  printf '%s/%s\n' "${rel%%/*}" "$(printf '%s\n' "$rel" | cut -d/ -f2)"
}

# Every keg the bundle carries code from, one "formula/version" per line.
bundled_kegs() {
  local formula lib base match kegs
  for formula in ghostscript mupdf-tools; do
    [ -e "$BREW_PREFIX/opt/$formula" ] || die "Homebrew has no $formula"
    keg_of "$BREW_PREFIX/opt/$formula/."
  done
  for lib in "$BIN_DIR"/*.dylib; do
    [ -e "$lib" ] || die "no bundled dylibs in $BIN_DIR; run fetch-sidecars.sh first"
    base="$(basename "$lib")"
    case "$GOOP_BUILT_DYLIBS" in *" $base "*) continue ;; esac
    kegs=""
    for match in "$BREW_PREFIX"/opt/*/lib/"$base"; do
      [ -e "$match" ] || continue
      kegs="$kegs$(keg_of "$match")"$'\n'
    done
    kegs="$(printf '%s' "$kegs" | sort -u)"
    [ -n "$kegs" ] || die "$base matches no Homebrew keg"
    [ "$(printf '%s\n' "$kegs" | wc -l | tr -d ' ')" -eq 1 ] ||
      die "$base matches more than one Homebrew keg: $(printf '%s' "$kegs" | tr '\n' ' ')"
    printf '%s\n' "$kegs"
  done
}

# Lists a keg recipe's source, external patches and resources as
#   kind<TAB>name<TAB>sha256<TAB>url[<TAB>mirror...]
# after a "formula<TAB>name<TAB>version" line. A recipe written for an older
# Homebrew may no longer load; Homebrew's current recipe stands in for it only
# when it is for the same version. Test-only resources are never built into
# anything and are left out.
write_recipe_lister() {
  cat > "$WORK/list-recipe.rb" <<'RUBY'
path = Pathname(ARGV.fetch(0))
keg_version = ARGV.fetch(1)
name = path.basename(".rb").to_s
formula = begin
  Formulary.from_contents(name, path, path.read)
rescue StandardError, ScriptError => e
  warn "#{name}: the keg recipe does not load under this Homebrew (#{e.message.lines.first&.strip}); " \
       "using Homebrew's current recipe if it is for #{keg_version}"
  Formulary.factory(name)
end
abort("#{name}: the recipe is for #{formula.pkg_version}, the keg is #{keg_version}") \
  unless formula.pkg_version.to_s == keg_version
stable = formula.stable or abort("#{name}: the recipe has no stable source")
emit = lambda do |kind, item, downloadable|
  sum = downloadable.checksum
  abort("#{name}: #{kind} #{item} has no SHA-256") if sum.nil?
  urls = [downloadable.url, *downloadable.mirrors]
  puts [kind, item, sum.to_s, *urls].join("\t")
end
puts ["formula", formula.name, keg_version].join("\t")
emit.call("source", formula.name, stable)
stable.patches.select(&:external?).each { |patch| emit.call("patch", formula.name, patch.resource) }
stable.resources.each_value do |resource|
  next if resource.name.match?(/\Atest\b/)
  emit.call("resource", resource.name, resource)
  resource.patches.select(&:external?).each { |patch| emit.call("patch", resource.name, patch.resource) }
end
RUBY
}

collect_keg() {
  local formula="${1%%/*}" version="${1#*/}" keg dir listing header kind item sha dest
  local -a urls
  keg="$BREW_PREFIX/Cellar/$formula/$version"
  dir="$STAGE/homebrew/$formula-$version"
  [ -f "$keg/.brew/$formula.rb" ] || die "$formula $version keeps no recipe in $keg/.brew"
  [ -f "$keg/INSTALL_RECEIPT.json" ] || die "$formula $version has no install receipt"
  mkdir -p "$dir"
  cp "$keg/.brew/$formula.rb" "$keg/INSTALL_RECEIPT.json" "$dir/"
  listing="$("$BREW" ruby "$WORK/list-recipe.rb" "$keg/.brew/$formula.rb" "$version")" ||
    die "cannot read the $formula $version recipe"
  header="$(printf '%s\n' "$listing" | sed -n 1p)"
  [ "$header" = "formula	$formula	$version" ] ||
    die "the $formula $version recipe describes something else: $header"
  [ "$(printf '%s\n' "$listing" | grep -c '^source	')" -eq 1 ] ||
    die "the $formula $version recipe does not name exactly one source"
  while IFS=$'\t' read -r kind item sha urls_line; do
    [ "$kind" = formula ] && continue
    IFS=$'\t' read -r -a urls <<< "$urls_line"
    [ "${#urls[@]}" -gt 0 ] || die "$formula $version: $kind $item has no URL"
    case "$kind" in
      source) dest="$dir/$(url_basename "${urls[0]}")" ;;
      patch) dest="$dir/patches/$(url_basename "${urls[0]}")" ;;
      resource) dest="$dir/resources/$item/$(url_basename "${urls[0]}")" ;;
      *) die "$formula $version: unknown recipe entry $kind" ;;
    esac
    [ ! -e "$dest" ] || die "$formula $version: two downloads are both named $(basename "$dest")"
    fetch_any "$sha" "$dest" "${urls[@]}"
  done <<< "$listing"
}

collect_homebrew() {
  local keg kegs
  [ -x "$BREW" ] || die "no Homebrew at $BREW"
  write_recipe_lister
  kegs="$(bundled_kegs)"
  kegs="$(printf '%s\n' "$kegs" | sort -u)"
  while IFS= read -r keg; do
    collect_keg "$keg"
  done <<< "$kegs"
}

collect_goop() {
  mkdir -p "$STAGE/goop"
  git -C "$REPO_ROOT" archive --format=tar HEAD \
    scripts .github/workflows/release.yml src-tauri/tauri.conf.json |
    tar -xf - -C "$STAGE/goop"
}

write_readme() {
  cat > "$STAGE/README.txt" <<EOF
Complete corresponding source for the command-line tools bundled with Goop
for macOS (Apple Silicon), built from Goop commit $(git -C "$REPO_ROOT" rev-parse HEAD).

ffmpeg/      FFmpeg and ffprobe: every source archive they were built from,
             the build script, and BUILD-INFO with each archive's SHA-256.
tesseract/   Tesseract OCR: its source release and build script.
homebrew/    Ghostscript, MuPDF's mutool, and every library bundled with the
             tools above, as built by Homebrew: the exact recipe each was
             built from, its install receipt, and the source archives,
             patches and resources that recipe names.
gallery-dl/  gallery-dl: its source release, every package frozen into the
             binary, and the script and lock file that froze it.
yt-dlp/      yt-dlp: the source release of the bundled version. The bundled
             binary is upstream's own macOS build.
goop/        Goop's scripts and release workflow that fetch, build and
             bundle these tools.

SHA256SUMS lists a digest for every file here. The licence of each tool is
in Goop.app/Contents/Resources/licenses/.
EOF
}

write_checksums() {
  (
    cd "$STAGE"
    find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256
  ) > "$WORK/SHA256SUMS"
  mv "$WORK/SHA256SUMS" "$STAGE/SHA256SUMS"
}

collect_ffmpeg
collect_tesseract
collect_yt_dlp
collect_gallery_dl
collect_homebrew
collect_goop
write_readme
write_checksums

rm -f "$OUT"
COPYFILE_DISABLE=1 tar --no-mac-metadata -cf "$OUT" -C "$WORK" "$BUNDLE_NAME"
echo "wrote $OUT ($(du -h "$OUT" | cut -f1 | tr -d ' '))"
