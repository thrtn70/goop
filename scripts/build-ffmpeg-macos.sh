#!/usr/bin/env bash
# scripts/build-ffmpeg-macos.sh [--check | --notices]
#
# Build static arm64 ffmpeg and ffprobe from pinned source, for the oldest
# macOS Goop declares, into <repo>/.ffmpeg-deps/.
#
# Why build it: the FFmpeg Goop shipped before came from a third-party
# binary build (osxexperts.net) configured with --enable-gpl and statically
# linked x264 and x265. Distributing it puts the GPL's source obligations on
# Goop, and that builder published neither the library sources nor its build
# scripts. This build keeps every source archive it compiles, verified by
# SHA-256, in .ffmpeg-deps/sources/. That folder plus this script is the
# complete corresponding source of the bundled ffmpeg and ffprobe, and
# release.yml publishes it next to each release's installer.
#
# Only the external libraries Goop asks ffmpeg for are linked: x264, x265
# (8, 10 and 12 bit, as Homebrew builds it), libvpx (VP9), LAME, Opus,
# Vorbis, libwebp and dav1d, plus libass with FreeType, FriBidi and HarfBuzz
# for the subtitles filter. Everything else is either built into FFmpeg or
# an Apple system framework (VideoToolbox, AudioToolbox, Secure Transport
# for https). --disable-autodetect stops configure picking up a Homebrew
# library by accident, and PKG_CONFIG_LIBDIR limits pkg-config to this
# prefix. The result links only /usr/lib and /System libraries, which the
# reuse check below enforces.
#
# macOS deployment target: bundle.macOS.minimumSystemVersion in
# src-tauri/tauri.conf.json (read by scripts/macos-deployment-target.mjs; no
# floor, no build), exported as MACOSX_DEPLOYMENT_TARGET for every compile
# and link. A build is reused only when both executables are linked for the
# floor, load nothing outside the system, every source archive is present
# with its pinned digest, and BUILD-INFO records the same pins, floor and
# script. Anything else is rebuilt. audit.yml caches the prefix, keyed on the
# floor and this script; release.yml builds it every run.
#
# --check reports whether the prefix is reusable (exit 0) or why not
# (exit 1), and never downloads or builds.
#
# --notices prints the licence notice for the libraries in the build, copied
# word for word from the kept source archives. Goop bundles it as
# src-tauri/licenses/ffmpeg-THIRD_PARTY_LICENSES.txt, and fetch-sidecars.sh
# fails when that copy is not what the pinned sources say.
#
# Needs cmake, meson, ninja and pkgconf; fetch-sidecars.sh installs any that
# are missing.
set -euo pipefail

# name|version|archive|url|sha256|licence|licence files. Order is build
# order. The licence files are paths inside the archive's top-level folder;
# --notices copies them into the notice Goop bundles.
SOURCES=(
  "libogg|1.3.6|libogg-1.3.6.tar.gz|https://ftp.osuosl.org/pub/xiph/releases/ogg/libogg-1.3.6.tar.gz|83e6704730683d004d20e21b8f7f55dcb3383cdf84c0daedf30bde175f774638|BSD-3-Clause|COPYING"
  "libvorbis|1.3.7|libvorbis-1.3.7.tar.xz|https://ftp.osuosl.org/pub/xiph/releases/vorbis/libvorbis-1.3.7.tar.xz|b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b|BSD-3-Clause|COPYING"
  "opus|1.6.1|opus-1.6.1.tar.gz|https://ftp.osuosl.org/pub/xiph/releases/opus/opus-1.6.1.tar.gz|6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1|BSD-3-Clause|COPYING"
  "lame|3.100|lame-3.100.tar.gz|https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz|ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e|LGPL-2.0-or-later|COPYING LICENSE"
  "libwebp|1.6.0|libwebp-1.6.0.tar.gz|https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.6.0.tar.gz|e4ab7009bf0629fd11982d4c2aa83964cf244cffba7347ecd39019a9e38c4564|BSD-3-Clause|COPYING PATENTS"
  "x264|b35605ace3ddf7c1a5d67a2eb553f034aef41d55|x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2|https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2|6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224|GPL-2.0-or-later|COPYING"
  "x265|4.3|x265_4.3.tar.gz|https://github.com/Multicorewareinc/x265/releases/download/4.3/x265_4.3.tar.gz|83c53e4c8bbb8f1e33ed59e10a7d621d1d7801ca853910c3eb41f038b8ffb121|GPL-2.0-or-later|COPYING"
  "libvpx|1.17.0|libvpx-1.17.0.tar.gz|https://github.com/webmproject/libvpx/archive/refs/tags/v1.17.0.tar.gz|1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a|BSD-3-Clause|LICENSE PATENTS"
  "dav1d|1.5.5|dav1d-1.5.5.tar.bz2|https://code.videolan.org/videolan/dav1d/-/archive/1.5.5/dav1d-1.5.5.tar.bz2|afc5378daba30eafd11d7b4f0ec863270d7b175f38393a2e1e0ff76f3a45c8b9|BSD-2-Clause|COPYING doc/PATENTS"
  "freetype|2.14.3|freetype-2.14.3.tar.xz|https://downloads.sourceforge.net/project/freetype/freetype2/2.14.3/freetype-2.14.3.tar.xz|36bc4f1cc413335368ee656c42afca65c5a3987e8768cc28cf11ba775e785a5f|FTL OR GPL-2.0-or-later|LICENSE.TXT docs/FTL.TXT"
  "fribidi|1.0.18|fribidi-1.0.18.tar.xz|https://github.com/fribidi/fribidi/releases/download/v1.0.18/fribidi-1.0.18.tar.xz|1de5e8073d035388b71d0b2d452b1da1f8caeea8a7702997b401fe1b6250727f|LGPL-2.1-or-later|COPYING"
  "harfbuzz|15.2.0|harfbuzz-15.2.0.tar.xz|https://github.com/harfbuzz/harfbuzz/releases/download/15.2.0/harfbuzz-15.2.0.tar.xz|e2ec49090744383cdbe7df808c1cedaafba06a97be8dc4211fe546ba585f12cb|MIT|COPYING"
  "libass|0.17.5|libass-0.17.5.tar.xz|https://github.com/libass/libass/releases/download/0.17.5/libass-0.17.5.tar.xz|2dca25c0e0c837ddf00b52011b3f82cac1e4ddd3ad018227806b0c2288864acc|ISC|COPYING"
  "ffmpeg|7.1.6|ffmpeg-7.1.6.tar.xz|https://ffmpeg.org/releases/ffmpeg-7.1.6.tar.xz|d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f|GPL-2.0-or-later|LICENSE.md COPYING.GPLv2 COPYING.LGPLv2.1"
)
FFMPEG_VERSION="7.1.6"
# Encoders, a filter and a protocol Goop's conversion plans and downloads
# depend on. The build fails if any is missing.
REQUIRED_ENCODERS=(libx264 libx265 libvpx-vp9 libmp3lame libopus libvorbis libwebp h264_videotoolbox hevc_videotoolbox aac)

usage() {
  echo "usage: $0 [--check | --notices]" >&2
  exit 2
}

CHECK_ONLY=0
NOTICES_ONLY=0
case "$#:${1:-}" in
  0:) ;;
  1:--check) CHECK_ONLY=1 ;;
  1:--notices) NOTICES_ONLY=1 ;;
  *) usage ;;
esac

REPO_ROOT="$(git rev-parse --show-toplevel)"
PREFIX="${REPO_ROOT}/.ffmpeg-deps"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

MACOS_FLOOR="$(node "${SCRIPT_DIR}/macos-deployment-target.mjs" \
  "${REPO_ROOT}/src-tauri/tauri.conf.json")" || MACOS_FLOOR=""
if [ -z "${MACOS_FLOOR}" ]; then
  echo "[ffmpeg] no usable macOS floor in src-tauri/tauri.conf.json — refusing to build or reuse ffmpeg." >&2
  exit 1
fi
if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "[ffmpeg] this build is Apple Silicon macOS only; Windows bundles an upstream build." >&2
  exit 1
fi

field() { cut -d'|' -f"$2" <<<"$1"; }

# write_notices prints the licence notice for the build from the archives in
# ${PREFIX}/sources. An archive that is missing, differs from its pin or lacks
# a listed licence file stops it.
write_notices() {
  local entry archive top file
  cat <<EOF
Licences of the libraries in Goop's ffmpeg and ffprobe for macOS

Goop builds ffmpeg and ffprobe ${FFMPEG_VERSION} from source with
scripts/build-ffmpeg-macos.sh, configured with --enable-gpl, and links the
libraries below into both programs statically. The programs as a whole are
therefore licensed under the GNU General Public License, version 2 or later
(GPL-2.0.txt in this folder). Each library's own licence follows, copied from
its source release. Every source archive is published with each Goop release;
see SIDECAR-SOURCES.txt.
EOF
  for entry in "${SOURCES[@]}"; do
    archive="${PREFIX}/sources/$(field "${entry}" 3)"
    if [ ! -f "${archive}" ]; then
      echo "[ffmpeg] ${archive} is missing; run scripts/build-ffmpeg-macos.sh first." >&2
      return 1
    fi
    if [ "$(shasum -a 256 "${archive}" | awk '{print $1}')" != "$(field "${entry}" 5)" ]; then
      echo "[ffmpeg] ${archive} does not match its pin; run scripts/build-ffmpeg-macos.sh first." >&2
      return 1
    fi
    # sed reads the whole listing, so tar is never cut off by SIGPIPE.
    top="$(tar -tf "${archive}" | sed -n '1s|/.*||p')"
    if [ -z "${top}" ]; then
      echo "[ffmpeg] cannot list ${archive}." >&2
      return 1
    fi
    printf '\n\n==== %s %s (%s) ====\n' "$(field "${entry}" 1)" "$(field "${entry}" 2)" "$(field "${entry}" 6)"
    for file in $(field "${entry}" 7); do
      printf '\n---- %s ----\n\n' "${file}"
      if ! tar -xOf "${archive}" "${top}/${file}"; then
        echo "[ffmpeg] ${archive} has no ${top}/${file}." >&2
        return 1
      fi
    done
  done
}

if [ "${NOTICES_ONLY}" -eq 1 ]; then
  write_notices
  exit
fi

SCRIPT_SHA256="$(shasum -a 256 "${BASH_SOURCE[0]}" | awk '{print $1}')"
BUILD_INFO="$(printf '%s\n' "${SOURCES[@]}" | cut -d'|' -f1,2,5)
macos ${MACOS_FLOOR}
script ${SCRIPT_SHA256}"

BINARIES=(bin/ffmpeg bin/ffprobe)

# The build record: what the build was made from, then the SHA-256 of each
# program. It is written only after both programs pass validate_programs, so
# a record vouches for exactly the programs that passed.
record() {
  local file
  printf '%s\n' "${BUILD_INFO}"
  for file in "${BINARIES[@]}"; do
    printf '%s %s\n' "${file#bin/}" "$(shasum -a 256 "${PREFIX}/${file}" | awk '{print $1}')"
  done
}

# is_program: PATH is a regular file that can be run, not a link to one.
# fetch-sidecars.sh copies the programs, and a directory or link copies as
# something other than what was checked.
is_program() {
  [ -f "$1" ] && [ -x "$1" ] && [ ! -L "$1" ]
}

# prefix_report prints one line for each way the programs and kept sources
# fall short of this checkout's pins and floor, and nothing when they do not.
prefix_report() {
  local file minos entry archive digest
  for file in "${BINARIES[@]}"; do
    if [ ! -e "${PREFIX}/${file}" ] && [ ! -L "${PREFIX}/${file}" ]; then
      echo "${file}: missing"
    elif ! is_program "${PREFIX}/${file}"; then
      echo "${file}: not a regular executable file"
    fi
  done
  for entry in "${SOURCES[@]}"; do
    archive="$(field "${entry}" 3)"
    if [ ! -f "${PREFIX}/sources/${archive}" ]; then
      echo "sources/${archive}: missing"
    else
      digest="$(shasum -a 256 "${PREFIX}/sources/${archive}" | awk '{print $1}')"
      [ "${digest}" = "$(field "${entry}" 5)" ] || echo "sources/${archive}: SHA-256 ${digest}"
    fi
  done
  for file in "${BINARIES[@]}"; do
    is_program "${PREFIX}/${file}" || continue
    minos="$(otool -l "${PREFIX}/${file}" | awk '
      $1 == "cmd" { cmd = $2 }
      cmd == "LC_BUILD_VERSION" && $1 == "minos" { print $2; exit }
    ')" || return 1
    if ! awk -v a="${minos}" -v b="${MACOS_FLOOR}" '
      function norm(v) { while (v ~ /\.0$/) sub(/\.0$/, "", v); return v "" }
      BEGIN { exit !(a != "" && norm(a) == norm(b)) }'; then
      echo "${file}: minos ${minos:-none}, not the ${MACOS_FLOOR} floor"
    fi
    otool -L "${PREFIX}/${file}" | tail -n +2 | awk '{print $1}' \
      | grep -vE '^(/usr/lib/|/System/Library/)' | sed "s|^|${file}: links |" || true
  done
}

# validate_programs prints one line for each way ffmpeg and ffprobe are not
# the programs Goop needs, and nothing when they are.
validate_programs() {
  local name reported encoders encoder filters protocols
  for name in ffmpeg ffprobe; do
    reported="$("${PREFIX}/bin/${name}" -hide_banner -version 2>&1 | awk 'NR == 1 { print $1, $2, $3 }' || true)"
    [ "${reported}" = "${name} version ${FFMPEG_VERSION}" ] ||
      echo "bin/${name}: reports '${reported}', not ${name} version ${FFMPEG_VERSION}"
  done
  # Captured before grep -q reads them: grep -q stops at its first match, and
  # under pipefail the SIGPIPE that cuts ffmpeg off would fail the check.
  encoders="$("${PREFIX}/bin/ffmpeg" -hide_banner -encoders 2>/dev/null || true)"
  for encoder in "${REQUIRED_ENCODERS[@]}"; do
    grep -qw -- "${encoder}" <<<"${encoders}" || echo "bin/ffmpeg: lacks the ${encoder} encoder"
  done
  filters="$("${PREFIX}/bin/ffmpeg" -hide_banner -filters 2>/dev/null || true)"
  grep -qw subtitles <<<"${filters}" || echo "bin/ffmpeg: lacks the subtitles filter"
  protocols="$("${PREFIX}/bin/ffmpeg" -hide_banner -protocols 2>/dev/null || true)"
  grep -qw https <<<"${protocols}" || echo "bin/ffmpeg: lacks the https protocol"
}

# stale_report prints one line for each reason the prefix cannot be reused,
# and nothing when it can. The programs are run only once the record vouches
# for exactly these files.
stale_report() {
  local file whole=1
  prefix_report || return 1
  for file in "${BINARIES[@]}"; do
    is_program "${PREFIX}/${file}" || whole=0
  done
  if [ ! -f "${PREFIX}/BUILD-INFO" ]; then
    echo "BUILD-INFO: missing"
  elif [ "${whole}" -eq 1 ] && [ "$(cat "${PREFIX}/BUILD-INFO")" != "$(record)" ]; then
    echo "BUILD-INFO: built from other pins, floor or script, or the programs changed since"
  elif [ "${whole}" -eq 1 ]; then
    validate_programs
  fi
}

show_report() {
  awk 'NR <= 20 { print "  " $0 } END { if (NR > 20) print "  ... and " NR - 20 " more" }' <<<"$1" >&2
}

stale="$(stale_report)" || {
  echo "[ffmpeg] otool could not read ${PREFIX}; fix the toolchain, or delete ${PREFIX} to rebuild." >&2
  exit 1
}
if [ -z "${stale}" ]; then
  echo "[ffmpeg] ${PREFIX} holds ffmpeg ${FFMPEG_VERSION} built for macOS ${MACOS_FLOOR} — reusing it."
  exit 0
fi
echo "[ffmpeg] ${PREFIX} cannot be reused:" >&2
show_report "${stale}"
[ "${CHECK_ONLY}" -eq 0 ] || exit 1

for tool in cmake meson ninja pkg-config; do
  command -v "${tool}" >/dev/null || { echo "[ffmpeg] ${tool} not found; run: brew install ${tool/pkg-config/pkgconf}" >&2; exit 1; }
done

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
LOG="${WORK}/build.log"

# shellcheck disable=SC1091
source "${SCRIPT_DIR}/fetch-with-retry.sh"

# Every archive is fetched and verified before the old prefix goes, so a
# dropped connection costs nothing.
mkdir -p "${WORK}/sources"
for entry in "${SOURCES[@]}"; do
  archive="$(field "${entry}" 3)"
  echo "[ffmpeg] $(field "${entry}" 1) $(field "${entry}" 2): download + verify..."
  fetch_verified "$(field "${entry}" 4)" "$(field "${entry}" 5)" "${WORK}/sources/${archive}"
done

rm -rf "${PREFIX}"
mkdir -p "${PREFIX}"
cp -R "${WORK}/sources" "${PREFIX}/sources"

export MACOSX_DEPLOYMENT_TARGET="${MACOS_FLOOR}"
export PKG_CONFIG_LIBDIR="${PREFIX}/lib/pkgconfig"
unset PKG_CONFIG_PATH
export CPPFLAGS="-I${PREFIX}/include"
export LDFLAGS="-L${PREFIX}/lib"
JOBS="$(sysctl -n hw.ncpu)"

run() {
  "$@" >>"${LOG}" 2>&1 || {
    echo "[ffmpeg] failed: $*" >&2
    tail -n 60 "${LOG}" >&2
    exit 1
  }
}

# unpack <name> extracts the pinned archive into its own folder and changes
# into its single top-level directory.
unpack() {
  local entry archive
  for entry in "${SOURCES[@]}"; do
    [ "$(field "${entry}" 1)" = "$1" ] && archive="$(field "${entry}" 3)"
  done
  mkdir -p "${WORK}/build/$1"
  tar -xf "${PREFIX}/sources/${archive}" -C "${WORK}/build/$1"
  cd "${WORK}/build/$1"/*/
  echo "[ffmpeg] building $1..."
}

autotools_static() {
  run ./configure --prefix="${PREFIX}" --libdir="${PREFIX}/lib" \
    --disable-shared --enable-static --disable-dependency-tracking "$@"
  run make -j"${JOBS}"
  run make install
}

meson_static() {
  run meson setup _build --prefix="${PREFIX}" --libdir=lib --buildtype=release \
    --default-library=static "$@"
  run ninja -C _build
  run ninja -C _build install
}

unpack libogg
autotools_static

unpack libvorbis
# configure.ac predates arm64 Macs and adds a flag current clang rejects.
sed -i '' 's/ -force_cpusubtype_ALL//' configure
autotools_static --disable-docs --disable-examples

unpack opus
autotools_static --disable-doc --disable-extra-programs

unpack lame
autotools_static --disable-frontend --disable-gtktest

unpack libwebp
autotools_static --enable-libwebpmux --disable-libwebpdemux --disable-libwebpdecoder \
  --disable-png --disable-jpeg --disable-tiff --disable-gif --disable-gl --disable-sdl --disable-wic

unpack x264
run ./configure --prefix="${PREFIX}" --enable-static --enable-pic --disable-cli \
  --disable-lavf --disable-swscale --disable-ffms --disable-gpac --disable-lsmash
run make -j"${JOBS}"
run make install

# x265: Homebrew's multilib recipe. The 10 and 12 bit encoders are built
# without the C API and linked into the 8 bit library, so one libx265 serves
# every bit depth the old build offered.
unpack x265
X265_ARGS=(-DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="${PREFIX}"
  -DCMAKE_OSX_DEPLOYMENT_TARGET="${MACOS_FLOOR}"
  -DENABLE_SHARED=OFF -DENABLE_CLI=OFF)
run cmake -S source -B 10bit "${X265_ARGS[@]}" -DHIGH_BIT_DEPTH=ON -DEXPORT_C_API=OFF -DENABLE_HDR10_PLUS=ON
run cmake --build 10bit -j "${JOBS}"
run cmake -S source -B 12bit "${X265_ARGS[@]}" -DHIGH_BIT_DEPTH=ON -DEXPORT_C_API=OFF -DMAIN12=ON
run cmake --build 12bit -j "${JOBS}"
mkdir -p 8bit
cp 10bit/libx265.a 8bit/libx265_main10.a
cp 12bit/libx265.a 8bit/libx265_main12.a
run cmake -S source -B 8bit "${X265_ARGS[@]}" -DLINKED_10BIT=ON -DLINKED_12BIT=ON \
  -DEXTRA_LINK_FLAGS=-L. "-DEXTRA_LIB=x265_main10.a;x265_main12.a"
run cmake --build 8bit -j "${JOBS}"
mv 8bit/libx265.a 8bit/libx265_main.a
run libtool -static -o 8bit/libx265.a 8bit/libx265_main.a 8bit/libx265_main10.a 8bit/libx265_main12.a
run cmake --install 8bit

# A bare arm64-darwin-gcc target means iOS to libvpx. Its darwin20-25 targets
# build for macOS and only add -arch, so MACOSX_DEPLOYMENT_TARGET still sets
# the minimum (and stale_report checks it).
unpack libvpx
run ./configure --prefix="${PREFIX}" --target=arm64-darwin24-gcc --disable-shared --enable-static \
  --enable-pic --enable-vp9-highbitdepth --disable-examples --disable-tools --disable-docs --disable-unit-tests
run make -j"${JOBS}"
run make install

unpack dav1d
meson_static -Denable_tools=false -Denable_tests=false

# FreeType for libass only: system fonts are TrueType and OpenType, so the
# optional compressed-font and PNG-glyph support stays out.
unpack freetype
autotools_static --without-zlib --without-bzip2 --without-png --without-harfbuzz --without-brotli

unpack fribidi
meson_static -Ddocs=false -Dbin=false -Dtests=false

unpack harfbuzz
meson_static -Dfreetype=enabled -Dglib=disabled -Dgobject=disabled -Dcairo=disabled \
  -Dicu=disabled -Dgraphite2=disabled -Dtests=disabled -Ddocs=disabled -Dutilities=disabled

# libass finds fonts through Core Text, the system font provider.
unpack libass
autotools_static --disable-fontconfig --disable-libunibreak --enable-coretext

unpack ffmpeg
run ./configure --prefix="${PREFIX}" --cc=clang --arch=arm64 --enable-gpl \
  --pkg-config-flags=--static --disable-autodetect \
  --enable-pthreads --enable-zlib --enable-bzlib --enable-iconv \
  --enable-videotoolbox --enable-audiotoolbox --enable-securetransport \
  --enable-libx264 --enable-libx265 --enable-libvpx --enable-libmp3lame \
  --enable-libopus --enable-libvorbis --enable-libwebp --enable-libdav1d \
  --enable-libass --enable-libfreetype --enable-libharfbuzz --enable-libfribidi \
  --disable-ffplay --disable-doc --disable-debug --disable-shared --enable-static
run make -j"${JOBS}"
run make install
cd "${REPO_ROOT}"

stale="$(prefix_report)" || {
  echo "[ffmpeg] otool could not read the build in ${PREFIX}" >&2
  exit 1
}
problems="$(validate_programs)"
if [ -n "${stale}${problems}" ]; then
  echo "[ffmpeg] the build just made is not what was asked for:" >&2
  show_report "$(printf '%s\n%s\n' "${stale}" "${problems}" | sed '/^$/d')"
  exit 1
fi
record > "${PREFIX}/BUILD-INFO.partial"
mv "${PREFIX}/BUILD-INFO.partial" "${PREFIX}/BUILD-INFO"
echo "[ffmpeg] ffmpeg ${FFMPEG_VERSION} built for macOS ${MACOS_FLOOR} at ${PREFIX}."
