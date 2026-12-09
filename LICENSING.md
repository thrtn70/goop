# Licensing

Goop is MIT-licensed. Goop-authored Rust, React, Tauri, and shared source ships under MIT. Bundled third-party libraries, assets, and notices retain the licenses identified below.

The installed app carries the GPL-2.0, GPL-3.0, AGPL-3.0 and Apache-2.0 license texts, yt-dlp's `licenses/yt-dlp-THIRD_PARTY_LICENSES.txt`, `licenses/ffmpeg-THIRD_PARTY_LICENSES.txt` with the license of every library in the macOS FFmpeg build, `licenses/gallery-dl-THIRD_PARTY_LICENSES.txt` with the license of every component frozen into the macOS gallery-dl build, and `licenses/SIDECAR-SOURCES.txt`, which names each sidecar's version, license and source, and gives the written offer for GPL and AGPL source. Every release also publishes `Goop_<version>_sidecar-sources.tar`, written by `scripts/collect-sidecar-sources.sh`: the complete source of each macOS sidecar as that release ships it, with the Homebrew recipes and Goop scripts that built it.

Goop bundles several third-party binaries as **sidecars** — separate executables that goop spawns as child processes via `Command::spawn`. Sidecars carry their own licenses; their license terms cover their own binaries, not goop's source or goop's compiled binary. The licensing wall between goop and a sidecar is the `Command::spawn` boundary.

## Sidecars bundled today

| Sidecar | License | Path |
|---|---|---|
| FFmpeg + ffprobe | GPL-2.0-or-later (macOS: built from pinned source by `scripts/build-ffmpeg-macos.sh` with `--enable-gpl`, x264 and x265 linked statically) | `src-tauri/bin/ffmpeg-<triple>[.exe]` |
| yt-dlp | GPL-3.0-or-later (yt-dlp's own code is Unlicense; the PyInstaller-bundled `yt-dlp_macos` executable Goop ships includes GPL-3.0-or-later code) | `src-tauri/bin/yt-dlp-<triple>[.exe]` |
| gallery-dl | GPL-2.0 | `src-tauri/bin/gallery-dl-<triple>[.exe]` |
| Ghostscript (Artifex) | AGPL-3.0 | `src-tauri/bin/gs-<triple>[.exe]` |
| mutool (Artifex MuPDF) | AGPL-3.0 | `src-tauri/bin/mutool-<triple>[.exe]` |
| tesseract OCR | Apache-2.0 | `src-tauri/bin/tesseract-<triple>[.exe]` |

## Statically-linked and staged third-party libraries (v0.2.6+)

Goop's main binary statically links the production libraries below. All compile from source at build time and require no system package on the user's machine — goop ships no runtime codec dylibs or DLLs.

| Library | License | Used for | Notes |
|---|---|---|---|
| libheif | LGPL-3.0 | HEIC / HEIF decode (v0.2.8) | Built static from the pinned v1.23.0 release tarball by `scripts/build-static-heif-deps.sh` on macOS/Linux (every codec except libde265 disabled); via vcpkg's `libheif[core]:x64-windows-static` on Windows. See "Static linking of LGPL libraries" below. |
| libde265 | LGPL-3.0 | HEVC decode (the one codec libheif needs for HEIC) | Same static build path; pinned v1.1.1, checksum-verified. Same LGPL rationale below. |
| libjxl | BSD-3-Clause | JPEG-XL decode + encode (v0.2.6) | Built from vendored source via `jpegxl-rs`'s `vendored` feature → statically linked. Permissive. |
| libhwy | Apache-2.0 | SIMD acceleration (transitive via libjxl) | Permissive. |
| brotli | MIT | Compression (transitive via libjxl) | Permissive. |
| libwebp | BSD-3-Clause | Lossy WebP encode | Statically linked through the exact `webp` 0.3.1 wrapper and `libwebp-sys` 0.9.6; the required copyright and redistribution notice is bundled at `licenses/libwebp-COPYING.txt`. |
| Little CMS | MIT | Explicit JPEG/PNG RGB8 and Gray8 conversion to tagged sRGB | The safe `lcms2` 6.3.0 wrapper and pinned `lcms2-sys` 4.2.0 build the bundled Little CMS 2.20 source statically into the application. Wrapper and native notices are bundled at `licenses/lcms2-LICENSE.txt` and `licenses/littlecms-LICENSE.txt`. |
| Roboto Regular (font file) | Apache-2.0 | Watermark text rasterization (`crates/goop-converter/assets/Roboto-Regular.ttf`, bundled via `include_bytes!`) | Permissive. Embedded font, not linked code — Apache-2.0 allows redistribution as-is. |
| imageproc | MIT | Watermark glyph compositing (`draw_text_mut` on top of the `image` crate's RgbaImage). | Permissive. |
| ab_glyph | Apache-2.0 OR MIT | Font loader for `imageproc`. Reads the bundled Roboto TTF. | Permissive. |
| img-parts | MIT OR Apache-2.0 | JPEG segment + PNG chunk walker for EXIF / ICC preserve / strip (`crates/goop-converter/src/metadata.rs`). | Permissive. |
| icns | MIT | Apple icon container writer for App Icon export (`crates/goop-converter/src/image_app_icon.rs`). | Permissive. |
| ico | MIT | Windows icon container writer for App Icon export. | Permissive. |
| react-easy-crop | MIT | Frontend crop editor (`src/features/image/CropEditor.tsx`). | Permissive. |

### Static linking of LGPL libraries

libheif and libde265 are LGPL-3.0 and statically linked into goop's MIT binary (v0.2.8). LGPL §4 requires that users be able to modify the LGPL components and relink the combined work. Goop satisfies this the way open-source applications do: the entire application source, the pinned library versions, and the exact build scripts (`scripts/build-static-heif-deps.sh`, `.github/workflows/release.yml`) are public — anyone can modify libheif or libde265, rebuild, and relink the complete application from source.

Scope guarantees, enforced by per-PR CI link guards (`audit.yml`):

- **Decode-only.** libde265 (HEVC decode) is the only codec compiled into libheif. There is no x265 and no x264 — no GPL-licensed code anywhere in the link. HEIC *encode* is permanently out of scope on this path for exactly that reason.
- **No host-codec bleed.** The build disables every other libheif backend by flag and blocks discovery of system codecs (`PKG_CONFIG_LIBDIR`, `CMAKE_IGNORE_PREFIX_PATH`); a CI assert fails any build whose binary references a non-system dylib.
- The vendored libheif/libde265 sources are fetched as pinned, checksum-verified release tarballs (macOS/Linux) or built by vcpkg's manifest-locked port (Windows).

**Why this isn't a violation of the MuPDF firewall.** The AGPL firewall is specifically about Artifex / MuPDF-derived code (`gs`, `mutool`). The libraries above are permissive or LGPL (with the §4 compliance route documented above) and contain no AGPL code. The CI check still greps for `mupdf-*` only.

The AGPL-licensed sidecars (Ghostscript and mutool from Artifex) are the strictest. **They are bundled and spawned only as subprocess executables.** The text below documents the rule that keeps the AGPL on their side of the spawn boundary.

## The subprocess-only rule (AGPL sidecars)

For Ghostscript and mutool — and for any future Artifex / MuPDF-derived tool we ship:

1. **No `mupdf-*` Rust crates** in `Cargo.toml` of any workspace member. This includes `mupdf`, `mupdf-rs`, `mupdf-sys`, and any wrapper crate that links the MuPDF library into goop's binary.
2. **No `mupdf.js`** (or any MuPDF / WebAssembly build) loaded into the Tauri WebView. The WebView is goop's app process; loading AGPL code into it pulls AGPL across the boundary.
3. **Sidecars are spawned with `Command::spawn`** through the existing `BinaryResolver` + `PidGuard` plumbing. They communicate via stdin / stdout / stderr / files / exit codes. No IPC mechanism that requires linking (e.g., a Rust FFI binding or a shared-library load) is permitted.

This is the same legal pattern used by everyone who ships Ghostscript or MuPDF inside a non-(A)GPL application. Subprocess invocation is "use", not "linking" — the user can replace the sidecar binary on disk and goop continues to work.

## CI enforcement

Two checks in `.github/workflows/audit.yml` (also mirrored into `release.yml`) fail the build if either rule is broken:

```
# Rust side — fails if any in-process MuPDF crate appears in the workspace dep graph
cargo tree --workspace --prefix none | grep -i mupdf  && exit 1 || true

# Frontend side — fails if MuPDF JS/WASM is imported anywhere user code runs
grep -rE "from ['\"]mupdf|require\\(['\"]mupdf|@mupdf|mupdf\\.js|mupdf\\.wasm" src/ shared/ && exit 1 || true
```

Both checks run on every pull request, every push to main, and every tag build. A PR that introduces a violation cannot be merged.

## What is *not* covered by the AGPL

- Goop's source code (MIT).
- Goop's compiled binary, minus the bundled sidecars (MIT).
- The TypeScript bindings generated by `ts-rs` (MIT, derived from goop's MIT-licensed Rust types).
- Anything in `crates/`, `src/`, `src-tauri/src/`, `shared/`.

## What *is* covered by the AGPL

- The bundled `gs-<triple>[.exe]` binary and any Ghostscript-derived files (its `Resource/`, `lib/`, and `iccprofiles/` trees).
- The bundled `mutool-<triple>[.exe]` binary and any MuPDF-derived files it ships with.
- If a user redistributes goop's installer, they must also offer the corresponding Ghostscript / MuPDF source under AGPL-3.0 terms. Goop's own installer does this through `src-tauri/licenses/SIDECAR-SOURCES.txt`, which links the exact source releases and carries a three-year written offer, and every release publishes the source bundle `Goop_<version>_sidecar-sources.tar` beside the installer.

## If you are adding a new sidecar

1. Check its license.
2. If GPL / AGPL / LGPL family, confirm subprocess-only usage is allowed by that license. (It generally is for GPL / AGPL; LGPL allows dynamic linking too, but goop's pattern is uniformly subprocess.)
3. Update this document with the new row, and add the sidecar's version, license and source to `src-tauri/licenses/SIDECAR-SOURCES.txt` (bundling its license text if it is not there yet).
4. If the new sidecar comes from the MuPDF family, add it to the `cargo tree | grep -i mupdf` check explicitly.
5. Update the Sidecars section in Settings to surface the new binary's version.

## Reporting a licensing concern

Open a GitHub issue tagged `licensing` or email the maintainers. Include the file path, the suspected violation, and what license you believe applies.
