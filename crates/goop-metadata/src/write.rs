//! Crash-safe, in-place metadata writing.
//!
//! The natural tagging workflow edits files in your library directly, but a
//! mid-write crash must never corrupt the original. Strategy: copy the source
//! into a temp file *in the same directory* (so the final rename stays on one
//! filesystem and is atomic), let `lofty` edit the temp, optionally stash a
//! `.bak`, then atomically rename the temp over the original. No `_original`
//! litter, no half-written files.
//!
//! A save also carries what its edit started from: the tags the editor showed
//! and every value stored in the file's tag. The writer reads the copy and
//! refuses to write when a field it would set no longer holds either, so an
//! edit made from an older read never replaces a newer tag.

use crate::{audio, MetadataError};
use goop_core::{AudioTags, CoverArtOp, ExpectedTags, RawTag};
use lofty::prelude::ItemKey;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

/// Held from the copy to the rename, so checking a file and writing it are one
/// step for every tag save in this process, whatever path spelling led there.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Write audio tags + cover-art changes to `path` in place, crash-safely.
/// With `expected`, the write is refused with [`MetadataError::Changed`] when
/// the file no longer holds what the edit started from in a field `tags`
/// sets. `cancelled` is asked once the lock is held; a yes ends the save with
/// [`MetadataError::Cancelled`] before anything is copied.
pub fn write_audio_in_place(
    path: &Path,
    tags: &AudioTags,
    expected: Option<&ExpectedTags>,
    cover_art: &CoverArtOp,
    backup: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), MetadataError> {
    ensure_file(path)?;
    // A panic in another save leaves no state behind the lock, so a poisoned
    // lock is still safe to take.
    let _one_save = WRITE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    // Another save may have held the lock for a while; a job cancelled
    // meanwhile stops here, before anything is copied or written.
    if cancelled() {
        return Err(MetadataError::Cancelled);
    }

    // Temp must share the target's directory so `persist` is a same-filesystem
    // (atomic) rename rather than a cross-device copy.
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    // Keep the original's extension on the temp: lofty determines the audio
    // format partly from the path extension, so an extensionless temp would
    // fail with "No format could be determined".
    let suffix = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let tmp = tempfile::Builder::new()
        .prefix(".goop-meta-")
        .suffix(&suffix)
        .tempfile_in(parent)
        .map_err(MetadataError::Io)?;

    // Seed the temp with the original's bytes, check them, then edit the
    // temp's tags. Checking the copy checks exactly the bytes the write
    // starts from. A refusal drops the temp and leaves the original alone.
    std::fs::copy(path, tmp.path()).map_err(MetadataError::Io)?;
    if let Some(expected) = expected {
        ensure_unchanged(path, tmp.path(), tags, expected)?;
    }
    audio::write_tags(tmp.path(), tags, cover_art)?;

    // Carry the original's permissions onto the temp so the rename doesn't
    // silently tighten them (tempfiles are created 0600). Best-effort: a
    // filesystem that rejects the chmod shouldn't fail the whole write.
    if let Ok(meta) = std::fs::metadata(path) {
        if let Err(e) = std::fs::set_permissions(tmp.path(), meta.permissions()) {
            tracing::warn!(error = %e, path = %path.display(), "could not preserve permissions on metadata temp file");
        }
    }

    if backup {
        // Preserve the *earliest* backup: if a `.bak` already exists from a
        // prior edit, keep it (it reflects the true pre-goop original) rather
        // than clobbering it with an already-tagged copy.
        let bak = backup_path(path);
        if !bak.exists() {
            std::fs::copy(path, &bak).map_err(MetadataError::Io)?;
        }
    }

    tmp.persist(path).map_err(|e| MetadataError::Io(e.error))?;
    Ok(())
}

/// Refuses `path` when the tags read from `source` (the file itself or a byte
/// copy of it) no longer hold `expected` in a field `writes` sets. Outside the
/// write lock this is only an early check; [`write_audio_in_place`] checks
/// again under it.
pub(crate) fn ensure_unchanged(
    path: &Path,
    source: &Path,
    writes: &AudioTags,
    expected: &ExpectedTags,
) -> Result<(), MetadataError> {
    let (current, _cover, raw) = audio::read_audio(source)?;
    let changed = changed_fields(writes, expected, &current, &raw);
    if changed.is_empty() {
        return Ok(());
    }
    let file = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());
    tracing::info!(file = %file, fields = ?changed, "tag save refused: the file changed after it was read");
    Err(MetadataError::Changed { file })
}

/// The same refusal as `write_audio_in_place` for a path that isn't a file.
pub(crate) fn ensure_file(path: &Path) -> Result<(), MetadataError> {
    if path.is_file() {
        Ok(())
    } else {
        Err(MetadataError::Unsupported(format!(
            "not a file: {}",
            path.display()
        )))
    }
}

/// One editable field: its name in logs, its value in [`AudioTags`], and the
/// tag keys `audio::write_tags` replaces or removes when it writes the field.
pub(crate) struct Field {
    pub(crate) name: &'static str,
    value: fn(&AudioTags) -> &Option<String>,
    pub(crate) keys: &'static [ItemKey],
}

pub(crate) const FIELDS: [Field; 10] = [
    Field {
        name: "title",
        value: |t| &t.title,
        keys: &[ItemKey::TrackTitle],
    },
    Field {
        name: "artist",
        value: |t| &t.artist,
        keys: &[ItemKey::TrackArtist],
    },
    Field {
        name: "album",
        value: |t| &t.album,
        keys: &[ItemKey::AlbumTitle],
    },
    Field {
        name: "album_artist",
        value: |t| &t.album_artist,
        keys: &[ItemKey::AlbumArtist],
    },
    Field {
        name: "track",
        value: |t| &t.track,
        keys: &[ItemKey::TrackNumber],
    },
    Field {
        name: "disc",
        value: |t| &t.disc,
        keys: &[ItemKey::DiscNumber],
    },
    Field {
        name: "year",
        value: |t| &t.year,
        keys: &[ItemKey::RecordingDate, ItemKey::Year],
    },
    Field {
        name: "genre",
        value: |t| &t.genre,
        keys: &[ItemKey::Genre],
    },
    Field {
        name: "comment",
        value: |t| &t.comment,
        keys: &[ItemKey::Comment],
    },
    Field {
        name: "composer",
        value: |t| &t.composer,
        keys: &[ItemKey::Composer],
    },
];

/// The names the reader gives these keys in a view's raw `Tags` entries.
pub(crate) fn key_names(keys: &[ItemKey]) -> Vec<String> {
    keys.iter().map(audio::key_name).collect()
}

/// The non-empty stored values among `names`, in file order, from a raw tag
/// listing. Entries outside the `Tags` group aren't stored tag values.
fn stored_values<'a>(raw: &'a [RawTag], names: &[String]) -> Vec<(&'a str, &'a str)> {
    raw.iter()
        .filter(|t| t.group == audio::TAGS_GROUP && !t.value.is_empty())
        .filter(|t| names.contains(&t.tag))
        .map(|t| (t.tag.as_str(), t.value.as_str()))
        .collect()
}

/// The fields `writes` sets whose value in the file is not the one the edit
/// started from: either the shown value (`current` against `expected.shown`,
/// an absent value counting as empty) or the stored values of the keys the
/// write replaces (`current_raw` against `expected.stored`).
pub(crate) fn changed_fields(
    writes: &AudioTags,
    expected: &ExpectedTags,
    current: &AudioTags,
    current_raw: &[RawTag],
) -> Vec<&'static str> {
    let text = |value: &Option<String>| value.as_deref().unwrap_or("").to_owned();
    FIELDS
        .iter()
        .filter(|field| (field.value)(writes).is_some())
        .filter(|field| {
            let names = key_names(field.keys);
            text((field.value)(&expected.shown)) != text((field.value)(current))
                || stored_values(&expected.stored, &names) != stored_values(current_raw, &names)
        })
        .map(|field| field.name)
        .collect()
}

/// `song.mp3` -> `song.mp3.bak`. Suffix-append (not extension-replace) so the
/// original extension stays visible in the backup name.
fn backup_path(path: &Path) -> PathBuf {
    let mut name: OsString = path.as_os_str().to_os_string();
    name.push(".bak");
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use goop_core::RawTag;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    fn tags(title: &str, artist: Option<&str>) -> AudioTags {
        AudioTags {
            title: Some(title.into()),
            artist: artist.map(Into::into),
            ..Default::default()
        }
    }

    fn stored(pairs: &[(&str, &str)]) -> Vec<RawTag> {
        pairs
            .iter()
            .map(|(tag, value)| RawTag {
                group: "Tags".into(),
                tag: (*tag).into(),
                value: (*value).into(),
            })
            .collect()
    }

    fn read(shown: AudioTags, pairs: &[(&str, &str)]) -> ExpectedTags {
        ExpectedTags {
            shown,
            stored: stored(pairs),
        }
    }

    /// The shown tags only, for the checks that don't involve stored values.
    fn shown(tags: AudioTags) -> ExpectedTags {
        read(tags, &[])
    }

    #[test]
    fn only_written_fields_are_compared() {
        let writes = AudioTags {
            title: Some("Mine".into()),
            ..Default::default()
        };
        // The artist changed on disk, but the save doesn't write it.
        let changed = changed_fields(
            &writes,
            &read(tags("Disk", Some("Old")), &[("TrackArtist", "Old")]),
            &tags("Disk", Some("New")),
            &stored(&[("TrackArtist", "New"), ("TrackArtist", "Guest")]),
        );
        assert!(changed.is_empty(), "{changed:?}");
    }

    #[test]
    fn a_written_field_that_changed_is_named() {
        let writes = AudioTags {
            title: Some("Mine".into()),
            artist: Some("Me".into()),
            ..Default::default()
        };
        let changed = changed_fields(
            &writes,
            &shown(tags("Disk", Some("A"))),
            &tags("Newer", Some("A")),
            &[],
        );
        assert_eq!(changed, vec!["title"]);
    }

    #[test]
    fn an_absent_value_equals_an_empty_one() {
        let writes = AudioTags {
            genre: Some("Jazz".into()),
            comment: Some(String::new()),
            ..Default::default()
        };
        let expected = shown(AudioTags {
            genre: Some(String::new()),
            ..Default::default()
        });
        let current = AudioTags {
            comment: Some(String::new()),
            ..Default::default()
        };
        assert!(changed_fields(&writes, &expected, &current, &[]).is_empty());
        let filled = AudioTags {
            genre: Some("Rock".into()),
            ..Default::default()
        };
        assert_eq!(
            changed_fields(&writes, &expected, &filled, &[]),
            vec!["genre"]
        );
    }

    #[test]
    fn every_field_is_checked() {
        let all = AudioTags {
            title: Some("1".into()),
            artist: Some("2".into()),
            album: Some("3".into()),
            album_artist: Some("4".into()),
            track: Some("5".into()),
            disc: Some("6".into()),
            year: Some("7".into()),
            genre: Some("8".into()),
            comment: Some("9".into()),
            composer: Some("10".into()),
        };
        let changed = changed_fields(&all, &shown(AudioTags::default()), &all, &[]);
        assert_eq!(
            changed,
            vec![
                "title",
                "artist",
                "album",
                "album_artist",
                "track",
                "disc",
                "year",
                "genre",
                "comment",
                "composer"
            ]
        );
    }

    #[test]
    fn each_field_compares_the_keys_its_write_replaces() {
        let names: Vec<(&str, Vec<String>)> = FIELDS
            .iter()
            .map(|field| (field.name, key_names(field.keys)))
            .collect();
        let expected: Vec<(&str, Vec<String>)> = [
            ("title", vec!["TrackTitle"]),
            ("artist", vec!["TrackArtist"]),
            ("album", vec!["AlbumTitle"]),
            ("album_artist", vec!["AlbumArtist"]),
            ("track", vec!["TrackNumber"]),
            ("disc", vec!["DiscNumber"]),
            ("year", vec!["RecordingDate", "Year"]),
            ("genre", vec!["Genre"]),
            ("comment", vec!["Comment"]),
            ("composer", vec!["Composer"]),
        ]
        .into_iter()
        .map(|(name, keys)| (name, keys.into_iter().map(String::from).collect()))
        .collect();
        assert_eq!(names, expected);
    }

    #[test]
    fn the_editors_compare_the_same_keys_per_field() {
        let shared: std::collections::BTreeMap<String, Vec<String>> = serde_json::from_str(
            include_str!("../../../src/features/metadata/storedTagKeys.json"),
        )
        .expect("stored tag keys file");
        let fields: std::collections::BTreeMap<String, Vec<String>> = FIELDS
            .iter()
            .map(|field| (field.name.to_owned(), key_names(field.keys)))
            .collect();
        assert_eq!(shared, fields);
    }

    #[test]
    fn a_written_field_compares_every_stored_value() {
        let year = AudioTags {
            year: Some("2025".into()),
            ..Default::default()
        };
        let shown_year = AudioTags {
            year: Some("2024".into()),
            ..Default::default()
        };
        // The shown year is still 2024, but the stored date is now longer.
        let first = read(shown_year.clone(), &[("RecordingDate", "2024")]);
        assert_eq!(
            changed_fields(
                &year,
                &first,
                &shown_year,
                &stored(&[("RecordingDate", "2024-12-31")])
            ),
            vec!["year"]
        );
        // A date the view couldn't show was added.
        assert_eq!(
            changed_fields(
                &year,
                &shown(AudioTags::default()),
                &AudioTags::default(),
                &stored(&[("RecordingDate", "unknown")])
            ),
            vec!["year"]
        );
        // A second artist was added behind the first.
        let artist = AudioTags {
            artist: Some("B".into()),
            ..Default::default()
        };
        let one = tags("T", Some("A"));
        assert_eq!(
            changed_fields(
                &artist,
                &read(one.clone(), &[("TrackArtist", "A")]),
                &one,
                &stored(&[("TrackArtist", "A"), ("TrackArtist", "Guest")])
            ),
            vec!["artist"]
        );
        // Nothing changed: the save goes.
        assert!(changed_fields(
            &year,
            &first,
            &shown_year,
            &stored(&[("RecordingDate", "2024")])
        )
        .is_empty());
    }

    #[test]
    fn stored_values_drop_empty_ones_keep_order_and_skip_other_groups() {
        let artist = AudioTags {
            artist: Some("B".into()),
            ..Default::default()
        };
        let none = AudioTags::default();
        // An empty stored value equals no value.
        assert!(changed_fields(
            &artist,
            &read(none.clone(), &[("TrackArtist", "")]),
            &none,
            &[]
        )
        .is_empty());
        // The same values in another order differ.
        assert_eq!(
            changed_fields(
                &artist,
                &read(
                    none.clone(),
                    &[("TrackArtist", "A"), ("TrackArtist", "Guest")]
                ),
                &none,
                &stored(&[("TrackArtist", "Guest"), ("TrackArtist", "A")])
            ),
            vec!["artist"]
        );
        // Entries outside the tag group aren't stored tag values.
        let elsewhere = RawTag {
            group: "Audio".into(),
            tag: "TrackArtist".into(),
            value: "Not a tag".into(),
        };
        assert!(changed_fields(&artist, &shown(none.clone()), &none, &[elsewhere]).is_empty());
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// Starts a save of `title` to `path` while this thread holds the lock,
    /// waits until the writer is queued behind it, sets `cancel` as asked,
    /// then lets it go. Returns the writer's result.
    fn save_behind_the_lock(path: &Path, cancel: bool) -> Result<(), MetadataError> {
        let cancelled = Arc::new(AtomicBool::new(false));
        let held = WRITE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        let (started, waiting) = mpsc::channel();
        let writer = {
            let path = path.to_path_buf();
            let cancelled = Arc::clone(&cancelled);
            std::thread::spawn(move || {
                started.send(()).unwrap();
                let asked = move || cancelled.load(Ordering::SeqCst);
                write_audio_in_place(
                    &path,
                    &tags("Applied", None),
                    None,
                    &CoverArtOp::Keep,
                    true,
                    &asked,
                )
            })
        };
        waiting.recv().unwrap();
        // Give the writer time to reach the lock and wait on it.
        std::thread::sleep(Duration::from_millis(150));
        cancelled.store(cancel, Ordering::SeqCst);
        drop(held);
        writer.join().unwrap()
    }

    #[test]
    fn a_save_cancelled_while_it_waits_for_the_lock_leaves_the_file_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.flac");
        std::fs::copy(fixture("silent.flac"), &path).unwrap();
        let before = std::fs::read(&path).unwrap();

        let result = save_behind_the_lock(&path, true);

        assert!(
            matches!(result, Err(MetadataError::Cancelled)),
            "{result:?}"
        );
        assert_eq!(std::fs::read(&path).unwrap(), before, "the file changed");
        assert_eq!(
            names_in(dir.path()),
            vec!["a.flac".to_string()],
            "no temp file or backup may be left"
        );
    }

    #[test]
    fn a_save_waiting_for_the_lock_without_a_cancel_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.flac");
        std::fs::copy(fixture("silent.flac"), &path).unwrap();

        save_behind_the_lock(&path, false).unwrap();

        let title = audio::read_audio(&path).unwrap().0.title;
        assert_eq!(title.as_deref(), Some("Applied"));
    }

    #[test]
    fn a_cancel_reads_as_a_cancelled_job() {
        let goop: goop_core::GoopError = MetadataError::Cancelled.into();
        assert!(matches!(goop, goop_core::GoopError::Cancelled), "{goop:?}");
    }

    #[test]
    fn backup_path_appends_suffix() {
        assert_eq!(
            backup_path(Path::new("/music/song.mp3")),
            PathBuf::from("/music/song.mp3.bak")
        );
    }
}
