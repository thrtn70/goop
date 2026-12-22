//! Metadata-editor types shared across the Rust crates and the TS frontend.
//!
//! Engine split (decided after the Phase-0 spike proved exiftool cannot write
//! MP3/FLAC tags): audio tag read/write + cover art is pure-Rust via `lofty`;
//! the read-only "universal viewer" for image/video/PDF is `kamadak-exif`,
//! the already-bundled `ffprobe`, and `lopdf`. exiftool is deferred to a later
//! release for *writing* image/video EXIF/GPS/date.
//!
//! These types live in `goop-core` (not the `goop-metadata` engine crate)
//! because `scripts/generate-bindings.sh` only runs ts-rs export over
//! `goop-core`/`goop-tauri` — mirroring how `PdfMetadata`/`ImageOperation`
//! are defined here and consumed by `goop-pdf`/`goop-converter`.

use crate::GoopError;
use serde::{Deserialize, Serialize};
use std::path::Path;
use ts_rs::TS;

/// Which metadata "family" a file belongs to. Drives both engine routing
/// (which reader/writer to call) and which UI form the frontend shows.
/// Detected by file extension; `Other` is the catch-all for anything we
/// don't have a dedicated reader for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
#[serde(rename_all = "snake_case")]
pub enum MetadataDomain {
    Audio,
    Image,
    Video,
    Pdf,
    Other,
}

impl MetadataDomain {
    /// Classify a path by its extension (case-insensitive). Pure string work —
    /// no filesystem access, so it's safe to call before a file exists.
    pub fn detect(path: &Path) -> Self {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "mp3" | "m4a" | "m4b" | "aac" | "flac" | "ogg" | "oga" | "opus" | "wav" | "aiff"
            | "aif" | "aifc" | "wv" | "ape" | "mpc" | "spx" => Self::Audio,
            "jpg" | "jpeg" | "jpe" | "tif" | "tiff" | "heic" | "heif" | "png" | "webp" | "dng"
            | "cr2" | "cr3" | "nef" | "arw" | "raf" | "orf" | "rw2" => Self::Image,
            "mp4" | "mov" | "m4v" | "mkv" | "webm" | "avi" | "wmv" | "flv" | "mpg" | "mpeg"
            | "mts" | "m2ts" => Self::Video,
            "pdf" => Self::Pdf,
            _ => Self::Other,
        }
    }
}

/// A single raw tag as surfaced in the universal read-only viewer. `group`
/// buckets related tags (e.g. `EXIF`, `GPS`, `Format`, `Stream:0`, `Audio`,
/// `PDF`); `tag` is the human-readable field name; `value` is the rendered
/// string. The frontend groups by `group` for display.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
pub struct RawTag {
    pub group: String,
    pub tag: String,
    pub value: String,
}

/// Editable audio tag fields. Mirrors `PdfMetadata`'s convention: `None` =
/// "leave existing value untouched", `Some("")` = "clear this field",
/// `Some(s)` = "set to s". `track`/`disc`/`year` are carried as strings for a
/// uniform clear/untouch semantics; the writer parses them to numbers.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
pub struct AudioTags {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track: Option<String>,
    pub disc: Option<String>,
    pub year: Option<String>,
    pub genre: Option<String>,
    pub comment: Option<String>,
    pub composer: Option<String>,
}

impl AudioTags {
    /// True when every field is `None` — i.e. a write would be a no-op for
    /// tags (cover-art ops are tracked separately).
    pub fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.artist.is_none()
            && self.album.is_none()
            && self.album_artist.is_none()
            && self.track.is_none()
            && self.disc.is_none()
            && self.year.is_none()
            && self.genre.is_none()
            && self.comment.is_none()
            && self.composer.is_none()
    }
}

/// Embedded cover art as surfaced to the UI. `base64` is the raw image bytes
/// base64-encoded (no data-URL prefix); the frontend builds
/// `data:{mime_type};base64,{base64}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
pub struct CoverArt {
    pub mime_type: String,
    pub base64: String,
}

/// What to do with a file's embedded cover art on write. `Keep` leaves it
/// untouched; `Replace` embeds the image at `source_path` as the front cover;
/// `Remove` strips all embedded pictures.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CoverArtOp {
    #[default]
    Keep,
    Replace {
        source_path: String,
    },
    Remove,
}

/// The result of reading one file's metadata. `audio`/`cover_art` are
/// populated only for the `Audio` domain; `raw` is the universal grouped
/// key/value list and is populated for every readable domain (it also backs
/// the "all tags" expander for audio).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
pub struct MetadataView {
    pub path: String,
    pub domain: MetadataDomain,
    pub audio: Option<AudioTags>,
    pub cover_art: Option<CoverArt>,
    pub raw: Vec<RawTag>,
}

/// What the editor read from a file before the edit: the tags it showed and
/// every text item stored in the file's primary tag (the view's `raw` entries
/// in the `Tags` group, in file order). A write replaces every stored value of
/// the keys it sets, so the writer compares both before writing.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
pub struct ExpectedTags {
    pub shown: AudioTags,
    pub stored: Vec<RawTag>,
}

/// One file's write request inside a batch. `audio` carries the field-level
/// changes (None=untouched); `cover_art` the picture op.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
pub struct MetadataWriteItem {
    pub path: String,
    pub audio: AudioTags,
    pub cover_art: CoverArtOp,
    /// What the editor read before `audio` was edited. The writer refuses the
    /// whole save when the file no longer holds it for a field `audio` writes,
    /// so an edit made from an older read never replaces a newer tag. None in
    /// `write` payloads queued before the check existed; those are written as
    /// before.
    #[serde(default)]
    pub expected: Option<ExpectedTags>,
}

/// Queue payload for a metadata write. A batch "Apply" enqueues a single job
/// carrying every selected file; the worker writes each in turn and emits
/// N/total progress. Tagged like `PdfOperation`/`ImageOperation` so adding
/// future ops (e.g. image EXIF write) stays additive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../shared/types/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MetadataOperation {
    /// A save queued without a read to check against, as Goop 0.3.12 queues
    /// it. Kept so those jobs still run here.
    Write {
        items: Vec<MetadataWriteItem>,
        backup: bool,
    },
    /// A save whose every item carries `expected`. Its own kind, so a Goop
    /// that can't check the read refuses the job instead of writing it.
    CheckedWrite {
        items: Vec<MetadataWriteItem>,
        backup: bool,
    },
}

impl MetadataOperation {
    /// The items and backup choice of either kind, refusing a checked save
    /// with an item that lacks the read it was edited from.
    pub fn into_batch(self) -> Result<(Vec<MetadataWriteItem>, bool), GoopError> {
        match self {
            Self::Write { items, backup } => Ok((items, backup)),
            Self::CheckedWrite { items, backup } => {
                if items.iter().any(|item| item.expected.is_none()) {
                    return Err(GoopError::Queue(
                        "bad metadata payload: a checked save is missing the tags it was edited from"
                            .into(),
                    ));
                }
                Ok((items, backup))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    #[test]
    fn detects_domains_by_extension_case_insensitively() {
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.MP3")),
            MetadataDomain::Audio
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.flac")),
            MetadataDomain::Audio
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.m4a")),
            MetadataDomain::Audio
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.JPG")),
            MetadataDomain::Image
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.heic")),
            MetadataDomain::Image
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.mp4")),
            MetadataDomain::Video
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.pdf")),
            MetadataDomain::Pdf
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("a.txt")),
            MetadataDomain::Other
        );
        assert_eq!(
            MetadataDomain::detect(&PathBuf::from("noext")),
            MetadataDomain::Other
        );
    }

    #[test]
    fn audio_tags_is_empty_only_when_all_none() {
        assert!(AudioTags::default().is_empty());
        let with_title = AudioTags {
            title: Some("x".into()),
            ..Default::default()
        };
        assert!(!with_title.is_empty());
        let cleared = AudioTags {
            artist: Some(String::new()),
            ..Default::default()
        };
        assert!(!cleared.is_empty());
    }

    #[test]
    fn write_op_serializes_with_snake_case_kind() {
        let op = MetadataOperation::Write {
            items: vec![MetadataWriteItem {
                path: "/a.mp3".into(),
                audio: AudioTags {
                    title: Some("T".into()),
                    artist: None,
                    album: Some(String::new()),
                    ..Default::default()
                },
                cover_art: CoverArtOp::Replace {
                    source_path: "/cover.jpg".into(),
                },
                expected: None,
            }],
            backup: true,
        };
        let v = serde_json::to_value(&op).unwrap();
        assert_eq!(v["kind"], json!("write"));
        assert_eq!(v["items"][0]["audio"]["title"], json!("T"));
        assert_eq!(v["items"][0]["audio"]["artist"], json!(null));
        assert_eq!(v["items"][0]["audio"]["album"], json!(""));
        assert_eq!(v["items"][0]["cover_art"]["kind"], json!("replace"));
        assert_eq!(
            v["items"][0]["cover_art"]["source_path"],
            json!("/cover.jpg")
        );
        assert_eq!(v["items"][0]["expected"], json!(null));
        assert_eq!(v["backup"], json!(true));
        let back: MetadataOperation = serde_json::from_value(v).unwrap();
        assert_eq!(back, op);
    }

    #[test]
    fn write_item_queued_before_the_check_reads_without_expected() {
        let v = json!({
            "kind": "write",
            "items": [{ "path": "/a.mp3", "audio": { "title": "T" }, "cover_art": { "kind": "keep" } }],
            "backup": false,
        });
        let op: MetadataOperation = serde_json::from_value(v).unwrap();
        let (items, backup) = op.into_batch().unwrap();
        assert!(!backup);
        assert_eq!(items[0].expected, None);
        assert_eq!(items[0].audio.title.as_deref(), Some("T"));
    }

    fn checked_item() -> MetadataWriteItem {
        MetadataWriteItem {
            path: "/a.flac".into(),
            audio: AudioTags {
                year: Some("2025".into()),
                ..Default::default()
            },
            cover_art: CoverArtOp::Keep,
            expected: Some(ExpectedTags {
                shown: AudioTags {
                    year: Some("2024".into()),
                    ..Default::default()
                },
                stored: vec![RawTag {
                    group: "Tags".into(),
                    tag: "RecordingDate".into(),
                    value: "2024-12-31".into(),
                }],
            }),
        }
    }

    fn unchecked_item() -> MetadataWriteItem {
        MetadataWriteItem {
            expected: None,
            ..checked_item()
        }
    }

    #[test]
    fn checked_write_is_its_own_kind_and_carries_the_stored_values() {
        let op = MetadataOperation::CheckedWrite {
            items: vec![checked_item()],
            backup: true,
        };
        let v = serde_json::to_value(&op).unwrap();
        assert_eq!(v["kind"], json!("checked_write"));
        assert_eq!(v["items"][0]["expected"]["shown"]["year"], json!("2024"));
        assert_eq!(
            v["items"][0]["expected"]["stored"][0],
            json!({ "group": "Tags", "tag": "RecordingDate", "value": "2024-12-31" })
        );
        let back: MetadataOperation = serde_json::from_value(v).unwrap();
        assert_eq!(back, op);
    }

    /// The payload type of the released 0.3.12 (`f95e1ce`): one variant, and
    /// items without `expected`.
    #[derive(Debug, Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    #[allow(dead_code)]
    enum ReleasedOperation {
        Write {
            items: Vec<ReleasedItem>,
            backup: bool,
        },
    }

    #[derive(Debug, Deserialize)]
    #[allow(dead_code)]
    struct ReleasedItem {
        path: String,
        audio: AudioTags,
        cover_art: CoverArtOp,
    }

    #[test]
    fn the_released_decoder_refuses_a_checked_save_and_reads_a_legacy_one() {
        let checked = serde_json::to_value(MetadataOperation::CheckedWrite {
            items: vec![checked_item()],
            backup: false,
        })
        .unwrap();
        let refused = serde_json::from_value::<ReleasedOperation>(checked).unwrap_err();
        assert!(refused.to_string().contains("checked_write"), "{refused}");
        let legacy = serde_json::to_value(MetadataOperation::Write {
            items: vec![unchecked_item()],
            backup: false,
        })
        .unwrap();
        serde_json::from_value::<ReleasedOperation>(legacy).unwrap();
    }

    #[test]
    fn into_batch_reads_both_kinds() {
        let legacy = MetadataOperation::Write {
            items: vec![unchecked_item()],
            backup: true,
        };
        assert_eq!(legacy.into_batch().unwrap(), (vec![unchecked_item()], true));
        let checked = MetadataOperation::CheckedWrite {
            items: vec![checked_item()],
            backup: false,
        };
        assert_eq!(checked.into_batch().unwrap(), (vec![checked_item()], false));
    }

    #[test]
    fn a_checked_save_with_an_item_missing_its_read_is_a_bad_payload() {
        let op = MetadataOperation::CheckedWrite {
            items: vec![checked_item(), unchecked_item()],
            backup: false,
        };
        match op.into_batch() {
            Err(GoopError::Queue(message)) => {
                assert!(message.starts_with("bad metadata payload"), "{message}")
            }
            other => panic!("expected a bad payload, got {other:?}"),
        }
    }

    #[test]
    fn a_save_queued_with_the_round_13_expected_shape_does_not_decode() {
        let v = json!({
            "kind": "write",
            "items": [{
                "path": "/a.mp3",
                "audio": { "title": "T" },
                "cover_art": { "kind": "keep" },
                "expected": { "title": "Shown" },
            }],
            "backup": false,
        });
        assert!(serde_json::from_value::<MetadataOperation>(v).is_err());
    }

    #[test]
    fn cover_art_op_keep_is_default_and_round_trips() {
        assert_eq!(CoverArtOp::default(), CoverArtOp::Keep);
        let v = serde_json::to_value(CoverArtOp::Remove).unwrap();
        assert_eq!(v["kind"], json!("remove"));
        let back: CoverArtOp = serde_json::from_value(v).unwrap();
        assert_eq!(back, CoverArtOp::Remove);
    }
}
