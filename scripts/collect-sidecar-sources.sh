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
#                 for the keg each bundled gs, mutool and dylib was copied
#                 from, found by its build ID (LC_UUID): the recipe the keg
#                 was built from, its install receipt, and the source
#                 archive, patches and resources the recipe names
#   gallery-dl/   the gallery-dl source release, the source release of every
#                 other package the freezer installs (packages/), the pinned
#                 wheels it installed (wheels/, build inputs), and the
#                 freezer script and requirements file
#   yt-dlp/       the yt-dlp source release for the bundled version,
#                 upstream's build workflow and requirement files at the
#                 commit the binary reports (build/), and the source release
#                 of every package those files pin (packages/)
#   python/       the CPython releases frozen into both programs, and the
#                 OpenSSL, SQLite, mpdecimal, xz and zstd releases built
#                 into them
#   goop/         Goop's scripts, release workflow and tauri.conf.json
#   SHA256SUMS    a digest for every file above
#
# Every download is checked against a pinned or recipe SHA-256, and anything
# that cannot be matched to its source stops the release. The Python pieces
# are pinned in python-sidecar-sources.lock; the bundled yt-dlp's own report
# of its Python, OpenSSL and libraries, and the gallery-dl interpreter's, must
# each match a lock line.
#
# GOOP_SIDECAR_BIN_DIR and GOOP_HOMEBREW_PREFIX override src-tauri/bin and
# /opt/homebrew (for tests). PYTHON names the interpreter that froze
# gallery-dl (it reports its runtime and downloads the wheels); when
# GALLERY_DL_PYTHON is set, that interpreter must be that version.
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

# The build IDs (LC_UUID) of a Mach-O file, one per architecture, sorted.
# The linker derives each from the code it wrote, and install_name_tool and
# codesign leave it alone, so a bundled copy keeps its original's.
macho_uuids() {
  otool -l "$1" 2>/dev/null | awk '$1 == "uuid" { print $2 }' | LC_ALL=C sort -u
}

# Dies unless BUNDLED has the build ID of ORIGINAL.
same_build() {
  local bundled="$1" original="$2" ids
  ids="$(macho_uuids "$bundled")"
  [ -n "$ids" ] || die "$(basename "$bundled") carries no build ID (LC_UUID)"
  [ -f "$original" ] && [ "$(macho_uuids "$original")" = "$ids" ] ||
    die "$(basename "$bundled") is not the build in $original"
}

collect_tesseract() {
  local script="$SCRIPTS/build-tesseract-macos.sh" version sha url
  local prefix="$REPO_ROOT/.tesseract-deps" lib
  # The bundled tesseract and its library must be this checkout's source
  # build, the one the archive below is the source of.
  same_build "$BIN_DIR/tesseract-$TARGET" "$prefix/bin/tesseract"
  for lib in $GOOP_BUILT_DYLIBS; do
    same_build "$BIN_DIR/$lib" "$prefix/lib/$lib"
  done
  version="$(assignment "$script" TESSERACT_VERSION)"
  sha="$(assignment "$script" TESSERACT_SHA256)"
  url="$(assignment "$script" TESSERACT_URL)"
  # shellcheck disable=SC2016 # the literal reference the script interpolates
  url="${url//'${TESSERACT_VERSION}'/$version}"
  fetch_any "$sha" "$STAGE/tesseract/tesseract-$version.tar.gz" "$url"
  cp "$script" "$STAGE/tesseract/"
}

# python-sidecar-sources.lock: every line, validated once. Fields:
# set kind name version sha256 url [mirror...]
LOCK="$SCRIPTS/python-sidecar-sources.lock"

read_lock() {
  [ -f "$LOCK" ] || die "python-sidecar-sources.lock is missing"
  awk '
    /^[[:space:]]*(#|$)/ { next }
    {
      combo = $1 " " $2
      if (NF < 6 || $5 !~ /^[0-9a-f]{64}$/ || $6 !~ /^https:\/\// ||
          (combo != "yt-dlp binary" && combo != "yt-dlp build" && combo != "yt-dlp package" &&
           combo != "gallery-dl package" && combo != "python runtime") ||
          $3 !~ /^[A-Za-z0-9_.][A-Za-z0-9_.\/-]*$/ || $3 ~ /(^|\/)\.\.(\/|$)/) {
        printf "python-sidecar-sources.lock line %d is not <set> <kind> <name> <version> <sha256> <https url>: %s\n", NR, $0 > "/dev/stderr"
        bad = 1
      }
      if (seen[$1 " " $2 " " $3 " " $4]++) {
        printf "python-sidecar-sources.lock lists %s %s %s twice\n", $1, $3, $4 > "/dev/stderr"
        bad = 1
      }
      print
    }
    END { exit bad }
  ' "$LOCK" > "$WORK/lock" || die "python-sidecar-sources.lock is malformed"
}

# The "name version" pairs the lock lists for SET and KIND, sorted.
lock_pairs() {
  awk -v set="$1" -v kind="$2" '$1 == set && $2 == kind { print $3, $4 }' "$WORK/lock" | LC_ALL=C sort
}

# Dies unless the lock lists NAME at VERSION for SET and KIND.
lock_has() {
  local set="$1" kind="$2" name="$3" version="$4" what="$5"
  awk -v s="$set" -v k="$kind" -v n="$name" -v v="$version" \
    '$1 == s && $2 == k && $3 == n && $4 == v { found = 1 } END { exit !found }' "$WORK/lock" ||
    die "$what, which python-sidecar-sources.lock does not list as $set $kind $name $version"
}

# Downloads every lock line of SET and KIND into DIR. A build line keeps its
# upstream path; everything else is named after its URL.
fetch_lock() {
  local set="$1" kind="$2" dir="$3" name sha url mirrors dest
  while read -r _ _ name _ sha url mirrors; do
    if [ "$kind" = build ]; then dest="$dir/$name"; else dest="$dir/$(url_basename "$url")"; fi
    [ ! -e "$dest" ] || die "two $set downloads are both named ${dest#"$dir"/}"
    # shellcheck disable=SC2086 # mirrors are whitespace-separated URLs
    fetch_any "$sha" "$dest" "$url" $mirrors
  done < <(awk -v s="$set" -v k="$kind" '$1 == s && $2 == k' "$WORK/lock")
}

# The SHA-256 hashes FILE pins for NAME==VERSION (a pip requirements file
# written with --generate-hashes).
requirement_hashes() {
  awk -v want="$2==$3" '
    /^[^[:space:]#]/ { split($1, f, /[ ;\\]/); pinned = (f[1] == want) }
    pinned { while (match($0, /--hash=sha256:[0-9a-f]+/)) { print substr($0, RSTART + 14, RLENGTH - 14); $0 = substr($0, RSTART + RLENGTH) } }
  ' "$1"
}

# yt-dlp's -v report: the version, build commit, Python, OpenSSL and every
# optional library the frozen interpreter actually imported. It exits 2 with
# no URL; the report is what matters. HOME and the cache stay in scratch.
yt_dlp_report() {
  mkdir -p "$WORK/yt-dlp-home"
  # shellcheck disable=SC2069 # keep stderr (the report), drop stdout
  HOME="$WORK/yt-dlp-home" XDG_CACHE_HOME="$WORK/yt-dlp-home" TMPDIR="$WORK/yt-dlp-home" \
    "$1" -v --ignore-config --no-update --no-cache-dir 2>&1 >/dev/null || true
}

collect_yt_dlp() {
  local version bin="$BIN_DIR/yt-dlp-$TARGET" report line commit commits python openssl libs lib name libversion
  local dir="$STAGE/yt-dlp" package pversion sha reqs
  version="$(pin YT_DLP_VERSION)"
  fetch_any "$(pin YT_DLP_SOURCE_SHA256)" "$dir/yt-dlp-$version.tar.gz" \
    "https://github.com/yt-dlp/yt-dlp/releases/download/$version/yt-dlp.tar.gz"

  # The lock describes the pinned upstream binary, and that is what is bundled.
  [ "$(awk '$1 == "yt-dlp" && $2 == "binary" { print $3, $4, $5 }' "$WORK/lock")" = \
    "yt-dlp_macos $version $(pin YT_DLP_MACOS_SHA256)" ] ||
    die "python-sidecar-sources.lock does not describe the pinned yt-dlp_macos $version"
  [ -f "$bin" ] || die "$(basename "$bin") is missing; run fetch-sidecars.sh first"
  [ "$(shasum -a 256 "$bin" | cut -d' ' -f1)" = "$(pin YT_DLP_MACOS_SHA256)" ] ||
    die "$(basename "$bin") is not the pinned yt-dlp_macos $version"

  report="$(yt_dlp_report "$bin")"
  line="$(printf '%s\n' "$report" | grep -m1 '^\[debug\] yt-dlp version ' || true)"
  [[ "$line" =~ @([^ ]+)\ .*\[([0-9a-f]{7,40})\] ]] ||
    die "$(basename "$bin") does not report its version and build commit"
  [ "${BASH_REMATCH[1]}" = "$version" ] || die "$(basename "$bin") reports yt-dlp ${BASH_REMATCH[1]}, not $version"
  commit="${BASH_REMATCH[2]}"
  # Its build files all come from the one commit it reports (abbreviated):
  # the distinct commits must be a single full hash starting with it.
  commits="$(awk '$1 == "yt-dlp" && $2 == "build" { print $4 }' "$WORK/lock" | LC_ALL=C sort -u)"
  [[ "$commits" =~ ^[0-9a-f]{40}$ ]] && [ "${commits:0:${#commit}}" = "$commit" ] ||
    die "python-sidecar-sources.lock's yt-dlp build files are not from commit $commit, which yt-dlp $version was built from"

  line="$(printf '%s\n' "$report" | grep -m1 '^\[debug\] Python ' || true)"
  [[ "$line" =~ ^\[debug\]\ Python\ ([0-9.]+)\ .*\(OpenSSL\ ([0-9][0-9.]*[0-9]) ]] ||
    die "$(basename "$bin") does not report its Python and OpenSSL"
  python="${BASH_REMATCH[1]}"
  openssl="${BASH_REMATCH[2]}"
  lock_has python runtime cpython "$python" "yt-dlp runs Python $python"
  lock_has python runtime openssl "$openssl" "yt-dlp runs OpenSSL $openssl"

  line="$(printf '%s\n' "$report" | grep -m1 '^\[debug\] Optional libraries: ' || true)"
  [ -n "$line" ] || die "$(basename "$bin") does not report its optional libraries"
  IFS=',' read -r -a libs <<< "${line#*: }"
  for lib in "${libs[@]}"; do
    lib="${lib# }"
    [[ "$lib" =~ ^([A-Za-z0-9_]+)-([0-9][0-9A-Za-z.]*)$ ]] ||
      die "cannot read the yt-dlp optional library \"$lib\""
    name="${BASH_REMATCH[1]}"
    libversion="${BASH_REMATCH[2]}"
    case "$name" in
      sqlite3) lock_has python runtime sqlite "$libversion" "yt-dlp runs SQLite $libversion" ;;
      Cryptodome) lock_has yt-dlp package pycryptodomex "$libversion" "yt-dlp bundles Cryptodome $libversion" ;;
      *)
        package="$(printf '%s' "$name" | tr 'A-Z_' 'a-z-')"
        lock_has yt-dlp package "$package" "$libversion" "yt-dlp bundles $name $libversion"
        ;;
    esac
  done
  # The bootloader that unpacks it is PyInstaller's.
  lock_pairs yt-dlp package | grep -q '^pyinstaller ' ||
    die "python-sidecar-sources.lock does not list the PyInstaller yt-dlp_macos was frozen with"

  # Upstream's build files, then every package they pin, each checked against
  # the hashes those files list.
  fetch_lock yt-dlp build "$dir/build"
  reqs=("$dir/build/bundle/requirements/"*.txt)
  [ -f "${reqs[0]}" ] || die "python-sidecar-sources.lock lists none of upstream's bundle/requirements files"
  cat "${reqs[@]}" > "$WORK/yt-dlp-requirements"
  while read -r package pversion sha; do
    requirement_hashes "$WORK/yt-dlp-requirements" "$package" "$pversion" | grep -qx "$sha" ||
      die "upstream's yt-dlp requirements do not pin $package $pversion with SHA-256 $sha"
  done < <(awk '$1 == "yt-dlp" && $2 == "package" { print $3, $4, $5 }' "$WORK/lock")
  fetch_lock yt-dlp package "$dir/packages"
}

# The Python that froze gallery-dl, as name/version lines the lock uses.
python_report() {
  "$PYTHON" -I -c '
import decimal, platform, sqlite3, ssl
print("cpython", platform.python_version())
print("openssl", ssl.OPENSSL_VERSION.split()[1])
print("sqlite", sqlite3.sqlite_version)
print("mpdecimal", decimal.__libmpdec_version__)
try:
    from compression import zstd
    print("zstd", ".".join(map(str, zstd.zstd_version_info)))
except ImportError:
    pass
'
}

collect_gallery_dl() {
  local version url requirements="$SCRIPTS/gallery-dl-macos-requirements.txt" python_version floor
  local report name component
  version="$(pin GALLERY_DL_VERSION)"
  version="${version#v}"
  grep -qx "gallery-dl==$version \\\\" "$requirements" ||
    die "gallery-dl-macos-requirements.txt does not freeze gallery-dl $version"
  url="$(pin GALLERY_DL_SOURCE_URL)"
  [ "$(url_basename "$url")" = "gallery_dl-$version.tar.gz" ] ||
    die "GALLERY_DL_SOURCE_URL is not the gallery-dl $version source release"
  fetch_any "$(pin GALLERY_DL_SOURCE_SHA256)" "$STAGE/gallery-dl/gallery_dl-$version.tar.gz" "$url"

  # Every package the freezer installs has its source release in the lock.
  [ "$(sed -n 's/^\([A-Za-z0-9_.-]*\)==\([^ ;\\]*\).*/\1 \2/p' "$requirements" |
    grep -v '^gallery-dl ' | LC_ALL=C sort)" = "$(lock_pairs gallery-dl package)" ] ||
    die "gallery-dl-macos-requirements.txt and python-sidecar-sources.lock freeze different packages"

  # The interpreter here is the one fetch-sidecars.sh froze gallery-dl with;
  # its runtime and libraries go into the binary.
  report="$(python_report)" || die "$PYTHON cannot report its runtime"
  python_version="$(printf '%s\n' "$report" | awk '$1 == "cpython" { print $2 }')"
  [ -n "$python_version" ] || die "$PYTHON does not report its version"
  [ -z "${GALLERY_DL_PYTHON:-}" ] || [ "$GALLERY_DL_PYTHON" = "$python_version" ] ||
    die "$PYTHON is Python $python_version, not GALLERY_DL_PYTHON $GALLERY_DL_PYTHON"
  while read -r name component; do
    lock_has python runtime "$name" "$component" "gallery-dl's Python carries $name $component"
  done <<< "$report"
  fetch_lock gallery-dl package "$STAGE/gallery-dl/packages"

  floor="$(node "$SCRIPTS/macos-deployment-target.mjs")" || die "no usable macOS floor in tauri.conf.json"
  mkdir -p "$STAGE/gallery-dl/wheels"
  "$PYTHON" -m pip download --quiet --no-deps --only-binary=:all: --require-hashes \
    --platform "macosx_${floor//./_}_arm64" --implementation cp --python-version "$python_version" \
    -d "$STAGE/gallery-dl/wheels" -r "$requirements" ||
    die "cannot download the pinned gallery-dl wheels for Python $python_version"
  cp "$SCRIPTS/build-gallery-dl-macos.sh" "$requirements" "$STAGE/gallery-dl/"
}

# The source of the Python runtimes and the libraries built into them.
collect_python() {
  fetch_lock python runtime "$STAGE/python"
}

# "formula/version" of the one installed keg whose PATH (a path inside the
# keg, such as lib/libfoo.1.dylib) has the build ID of the bundled file.
# Every installed version is searched, not just the linked one, so a keg
# upgraded after the bundle was made cannot stand in for the one it came from.
keg_by_build() {
  local bundled="$1" path="$2" ids candidate real rel kegs=""
  [ -f "$bundled" ] || die "$bundled is missing; run fetch-sidecars.sh first"
  ids="$(macho_uuids "$bundled")"
  [ -n "$ids" ] || die "$(basename "$bundled") carries no build ID (LC_UUID)"
  for candidate in "$BREW_PREFIX"/Cellar/*/*/"$path"; do
    [ -f "$candidate" ] || continue
    [ "$(macho_uuids "$candidate")" = "$ids" ] || continue
    real="$(readlink -f "$candidate")"
    case "$real" in
      "$BREW_PREFIX/Cellar/"*/*/*) ;;
      *) die "$candidate resolves outside the Homebrew Cellar" ;;
    esac
    rel="${real#"$BREW_PREFIX/Cellar/"}"
    kegs="$kegs${rel%%/*}/$(printf '%s\n' "$rel" | cut -d/ -f2)"$'\n'
  done
  kegs="$(printf '%s' "$kegs" | LC_ALL=C sort -u)"
  [ -n "$kegs" ] || die "$(basename "$bundled") matches no installed Homebrew keg's $path"
  [ "$(printf '%s\n' "$kegs" | wc -l | tr -d ' ')" -eq 1 ] ||
    die "$(basename "$bundled") matches more than one Homebrew keg: $(printf '%s' "$kegs" | tr '\n' ' ')"
  printf '%s\n' "$kegs"
}

# Every keg the bundle carries code from, one "formula/version" per line.
bundled_kegs() {
  local lib base
  keg_by_build "$BIN_DIR/gs-$TARGET" bin/gs
  keg_by_build "$BIN_DIR/mutool-$TARGET" bin/mutool
  for lib in "$BIN_DIR"/*.dylib; do
    [ -e "$lib" ] || die "no bundled dylibs in $BIN_DIR; run fetch-sidecars.sh first"
    base="$(basename "$lib")"
    case "$GOOP_BUILT_DYLIBS" in *" $base "*) continue ;; esac
    keg_by_build "$lib" "lib/$base"
  done
}

# Lists a keg recipe's source, external patches and resources as
#   kind<TAB>name<TAB>sha256<TAB>url[<TAB>mirror...]
# after a "formula<TAB>name<TAB>version" line. Only the keg's own recipe
# counts: one that no longer loads under this Homebrew stops the release
# rather than letting Homebrew's current recipe, which may name other
# patches or resources, stand in for it. Test-only resources are never built
# into anything and are left out.
write_recipe_lister() {
  cat > "$WORK/list-recipe.rb" <<'RUBY'
path = Pathname(ARGV.fetch(0))
keg_version = ARGV.fetch(1)
name = path.basename(".rb").to_s
formula = begin
  Formulary.from_contents(name, path, path.read)
rescue StandardError, ScriptError => e
  abort("#{name}: the keg recipe does not load under this Homebrew (#{e.message.lines.first&.strip})")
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
             patches and resources that recipe names. Each is the keg whose
             files carry the bundled copy's build ID.
gallery-dl/  gallery-dl: its source release, the source release of every
             other package its build installed (packages/), the exact
             wheels that build installed (wheels/), and the script and
             requirements file that froze it.
yt-dlp/      yt-dlp: the source release of the bundled version. The bundled
             binary is upstream's own macOS build: build/ holds upstream's
             build workflow, freezing script and requirement files at the
             commit it was built from, and packages/ the source release of
             every package those files pin.
python/      The CPython releases frozen into gallery-dl and yt-dlp, and the
             OpenSSL, SQLite, mpdecimal, xz and zstd releases built into
             those Python runtimes.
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
read_lock
collect_yt_dlp
collect_gallery_dl
collect_python
collect_homebrew
collect_goop
write_readme
write_checksums

rm -f "$OUT"
COPYFILE_DISABLE=1 tar --no-mac-metadata -cf "$OUT" -C "$WORK" "$BUNDLE_NAME"
echo "wrote $OUT ($(du -h "$OUT" | cut -f1 | tr -d ' '))"
