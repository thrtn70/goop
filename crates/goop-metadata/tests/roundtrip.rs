//! End-to-end audio metadata round-trip tests over real fixture files.
//! Fixtures are tiny silent clips (mp3/flac/m4a) + a small JPEG.

use goop_core::{AudioTags, CoverArtOp, ExpectedTags, MetadataWriteItem};
use goop_metadata::{audio, check_items, write_item, MetadataError};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Copy a fixture into a fresh temp dir and return (dir, path). The dir is
/// returned so the caller keeps it alive (drop = cleanup).
fn staged(name: &str) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let dst = dir.path().join(name);
    std::fs::copy(fixtures().join(name), &dst).unwrap();
    (dir, dst)
}

fn tags_with(title: &str, artist: &str, album: &str) -> AudioTags {
    AudioTags {
        title: Some(title.into()),
        artist: Some(artist.into()),
        album: Some(album.into()),
        album_artist: Some("AA".into()),
        track: Some("3".into()),
        disc: Some("1".into()),
        year: Some("2026".into()),
        genre: Some("Ambient".into()),
        comment: Some("hi".into()),
        composer: Some("Composer C".into()),
    }
}

/// A save never cancelled.
fn never() -> bool {
    false
}

/// What the editor sends as `expected`: the tags a view shows and the stored
/// text items of the file's tag, as `expectedTags` builds them.
fn view_of(path: &Path) -> ExpectedTags {
    let (shown, _cover, raw) = audio::read_audio(path).unwrap();
    ExpectedTags {
        shown,
        stored: raw.into_iter().filter(|t| t.group == "Tags").collect(),
    }
}

fn item(path: &Path, audio: AudioTags, expected: Option<ExpectedTags>) -> MetadataWriteItem {
    MetadataWriteItem {
        path: path.to_string_lossy().into_owned(),
        audio,
        cover_art: CoverArtOp::Keep,
        expected,
    }
}

fn write(path: &Path, audio: AudioTags, cover_art: CoverArtOp, backup: bool) {
    write_item(
        &MetadataWriteItem {
            cover_art,
            ..item(path, audio, None)
        },
        backup,
        &never,
    )
    .unwrap();
}

fn titled(title: &str) -> AudioTags {
    AudioTags {
        title: Some(title.into()),
        ..Default::default()
    }
}

/// Sets the file's title the way another save would, and returns what a
/// view read right after it carries.
fn retitle(path: &Path, title: &str) -> ExpectedTags {
    write(path, titled(title), CoverArtOp::Keep, false);
    view_of(path)
}

fn title_of(path: &Path) -> Option<String> {
    audio::read_audio(path).unwrap().0.title
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn refused_file(result: Result<(), MetadataError>) -> String {
    match result {
        Err(MetadataError::Changed { file }) => file,
        other => panic!("expected the save to be refused, got {other:?}"),
    }
}

#[test]
fn mp3_tag_round_trip() {
    let (_dir, p) = staged("silent.mp3");
    write(&p, tags_with("T", "A", "Al"), CoverArtOp::Keep, false);
    let (tags, _cover, _raw) = audio::read_audio(&p).unwrap();
    assert_eq!(tags.title.as_deref(), Some("T"));
    assert_eq!(tags.artist.as_deref(), Some("A"));
    assert_eq!(tags.album.as_deref(), Some("Al"));
    assert_eq!(tags.album_artist.as_deref(), Some("AA"));
    assert_eq!(tags.track.as_deref(), Some("3"));
    assert_eq!(tags.disc.as_deref(), Some("1"));
    assert_eq!(tags.year.as_deref(), Some("2026"));
    assert_eq!(tags.genre.as_deref(), Some("Ambient"));
    assert_eq!(tags.composer.as_deref(), Some("Composer C"));
}

#[test]
fn flac_tag_round_trip() {
    let (_dir, p) = staged("silent.flac");
    write(&p, tags_with("FT", "FA", "FAl"), CoverArtOp::Keep, false);
    let (tags, _cover, _raw) = audio::read_audio(&p).unwrap();
    assert_eq!(tags.title.as_deref(), Some("FT"));
    assert_eq!(tags.artist.as_deref(), Some("FA"));
    assert_eq!(tags.album.as_deref(), Some("FAl"));
}

#[test]
fn m4a_tag_round_trip() {
    let (_dir, p) = staged("silent.m4a");
    write(&p, tags_with("MT", "MA", "MAl"), CoverArtOp::Keep, false);
    let (tags, _cover, _raw) = audio::read_audio(&p).unwrap();
    assert_eq!(tags.title.as_deref(), Some("MT"));
    assert_eq!(tags.artist.as_deref(), Some("MA"));
    assert_eq!(tags.album.as_deref(), Some("MAl"));
}

#[test]
fn empty_string_clears_field() {
    let (_dir, p) = staged("silent.mp3");
    write(&p, tags_with("T", "A", "Al"), CoverArtOp::Keep, false);
    // Now clear the title only; leave the rest untouched.
    let clear_title = AudioTags {
        title: Some(String::new()),
        ..Default::default()
    };
    write(&p, clear_title, CoverArtOp::Keep, false);
    let (tags, _cover, _raw) = audio::read_audio(&p).unwrap();
    assert_eq!(tags.title, None, "empty string should clear the title");
    assert_eq!(
        tags.artist.as_deref(),
        Some("A"),
        "None must leave artist alone"
    );
}

#[test]
fn cover_art_replace_then_remove() {
    let (_dir, p) = staged("silent.mp3");
    let cover = fixtures().join("red.jpg");

    write(
        &p,
        AudioTags::default(),
        CoverArtOp::Replace {
            source_path: cover.to_string_lossy().into_owned(),
        },
        false,
    );
    let (_t, embedded, _raw) = audio::read_audio(&p).unwrap();
    let embedded = embedded.expect("cover art should be present after replace");
    assert!(!embedded.base64.is_empty());
    assert!(
        embedded.mime_type.contains("jp"),
        "expected a jpeg mime, got {}",
        embedded.mime_type
    );

    write(&p, AudioTags::default(), CoverArtOp::Remove, false);
    let (_t, after_remove, _raw) = audio::read_audio(&p).unwrap();
    assert!(
        after_remove.is_none(),
        "cover art should be gone after remove"
    );
}

#[test]
fn in_place_write_leaves_no_litter_without_backup() {
    let (dir, p) = staged("silent.mp3");
    write(&p, tags_with("T", "A", "Al"), CoverArtOp::Keep, false);
    let entries: Vec<String> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        entries,
        vec!["silent.mp3".to_string()],
        "only the original file should remain: {entries:?}"
    );
}

#[test]
fn backup_flag_writes_bak_copy() {
    let (dir, p) = staged("silent.mp3");
    write(&p, tags_with("T", "A", "Al"), CoverArtOp::Keep, true);
    let bak = dir.path().join("silent.mp3.bak");
    assert!(bak.is_file(), "a .bak copy should exist when backup=true");
}

#[test]
fn image_without_exif_reads_empty_not_error() {
    let red = fixtures().join("red.jpg");
    let raw = goop_metadata::image::read_image(&red).unwrap();
    // The synthetic JPEG has no EXIF; a viewer should get an empty list, not
    // an error.
    assert!(raw.is_empty() || raw.iter().all(|t| t.group != "Error"));
}

#[test]
fn a_save_from_the_current_tags_writes() {
    for name in ["silent.mp3", "silent.flac", "silent.m4a"] {
        let (_dir, p) = staged(name);
        let shown = retitle(&p, "Shown");
        write_item(
            &item(&p, tags_with("Mine", "A", "Al"), Some(shown)),
            false,
            &never,
        )
        .unwrap();
        assert_eq!(title_of(&p).as_deref(), Some("Mine"), "{name}");
    }
}

#[test]
fn a_save_from_older_tags_is_refused_and_leaves_the_file_alone() {
    let (dir, p) = staged("silent.mp3");
    let shown = retitle(&p, "Shown");
    retitle(&p, "Newer");
    let before = std::fs::read(&p).unwrap();

    let result = write_item(&item(&p, titled("Mine"), Some(shown)), true, &never);

    assert_eq!(refused_file(result), "silent.mp3");
    assert_eq!(
        std::fs::read(&p).unwrap(),
        before,
        "the file's bytes changed"
    );
    assert_eq!(
        names_in(dir.path()),
        vec!["silent.mp3".to_string()],
        "no temp file or backup may be left"
    );
}

#[test]
fn a_refusal_reads_as_the_sentence_without_a_prefix() {
    let (_dir, p) = staged("silent.flac");
    let shown = retitle(&p, "Shown");
    retitle(&p, "Newer");
    let error = write_item(&item(&p, titled("Mine"), Some(shown)), false, &never).unwrap_err();
    let goop: goop_core::GoopError = error.into();
    assert_eq!(
        goop.user_message(),
        "The tags in silent.flac changed after you opened it, so Goop didn't save over them. \
         Open it again and redo your edit."
    );
}

#[test]
fn a_change_to_a_field_the_save_does_not_write_still_saves() {
    let (_dir, p) = staged("silent.mp3");
    let shown = retitle(&p, "Shown");
    write(
        &p,
        AudioTags {
            artist: Some("Someone else".into()),
            ..Default::default()
        },
        CoverArtOp::Keep,
        false,
    );
    write_item(&item(&p, titled("Mine"), Some(shown)), false, &never).unwrap();
    let (tags, _, _) = audio::read_audio(&p).unwrap();
    assert_eq!(tags.title.as_deref(), Some("Mine"));
    assert_eq!(tags.artist.as_deref(), Some("Someone else"));
}

#[test]
fn keep_my_edits_saves_over_the_newer_value_it_was_shown() {
    let (_dir, p) = staged("silent.mp3");
    retitle(&p, "Shown");
    let newer = retitle(&p, "Newer");
    write_item(&item(&p, titled("Mine"), Some(newer)), false, &never).unwrap();
    assert_eq!(title_of(&p).as_deref(), Some("Mine"));
}

#[test]
fn an_empty_value_the_user_saw_matches_a_missing_tag() {
    let (_dir, p) = staged("silent.mp3");
    let mut shown = view_of(&p);
    assert_eq!(shown.shown.genre, None, "the fixture has no genre");
    shown.shown.genre = Some(String::new());
    let writes = AudioTags {
        genre: Some("Jazz".into()),
        ..Default::default()
    };
    write_item(&item(&p, writes, Some(shown)), false, &never).unwrap();
    assert_eq!(
        audio::read_audio(&p).unwrap().0.genre.as_deref(),
        Some("Jazz")
    );
}

#[test]
fn a_save_queued_before_the_check_writes_as_before() {
    let (_dir, p) = staged("silent.mp3");
    retitle(&p, "Shown");
    retitle(&p, "Newer");
    write_item(&item(&p, titled("Mine"), None), false, &never).unwrap();
    assert_eq!(title_of(&p).as_deref(), Some("Mine"));
}

#[test]
fn two_saves_from_one_view_write_once() {
    for round in 0..8 {
        let (_dir, p) = staged("silent.mp3");
        let shown = retitle(&p, "Shown");
        let start = Arc::new(Barrier::new(2));
        let saves: Vec<_> = ["First", "Second"]
            .into_iter()
            .map(|title| {
                let start = Arc::clone(&start);
                let save = item(&p, titled(title), Some(shown.clone()));
                std::thread::spawn(move || {
                    start.wait();
                    write_item(&save, false, &never)
                })
            })
            .collect();
        let results: Vec<_> = saves.into_iter().map(|t| t.join().unwrap()).collect();
        let written = results.iter().filter(|r| r.is_ok()).count();
        let refused = results
            .iter()
            .filter(|r| matches!(r, Err(MetadataError::Changed { .. })))
            .count();
        assert_eq!((written, refused), (1, 1), "round {round}: {results:?}");
        let title = title_of(&p).unwrap();
        assert!(
            title == "First" || title == "Second",
            "round {round}: {title}"
        );
    }
}

#[test]
fn check_items_refuses_a_batch_before_any_file_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a.mp3");
    let b = dir.path().join("b.flac");
    std::fs::copy(fixtures().join("silent.mp3"), &a).unwrap();
    std::fs::copy(fixtures().join("silent.flac"), &b).unwrap();
    let shown_a = retitle(&a, "A shown");
    let shown_b = retitle(&b, "B shown");
    let batch = [
        item(&a, titled("A mine"), Some(shown_a)),
        item(&b, titled("B mine"), Some(shown_b)),
    ];
    check_items(&batch).unwrap();

    retitle(&b, "B newer");
    let before = (std::fs::read(&a).unwrap(), std::fs::read(&b).unwrap());
    assert_eq!(refused_file(check_items(&batch)), "b.flac");
    assert_eq!(
        (std::fs::read(&a).unwrap(), std::fs::read(&b).unwrap()),
        before,
        "the check must not write"
    );
    assert_eq!(
        names_in(dir.path()),
        vec!["a.mp3".to_string(), "b.flac".to_string()]
    );
}

#[test]
fn check_items_passes_items_without_expected() {
    let (_dir, p) = staged("silent.mp3");
    retitle(&p, "Newer");
    check_items(&[item(&p, titled("Mine"), None)]).unwrap();
}

fn year(text: &str) -> AudioTags {
    AudioTags {
        year: Some(text.into()),
        ..Default::default()
    }
}

fn artist(text: &str) -> AudioTags {
    AudioTags {
        artist: Some(text.into()),
        ..Default::default()
    }
}

/// Asserts `save` is refused by the batch check and by the writer, and that
/// neither touched the folder.
fn assert_refused(dir: &Path, path: &Path, save: &MetadataWriteItem) {
    let before = std::fs::read(path).unwrap();
    let names = names_in(dir);
    refused_file(check_items(std::slice::from_ref(save)));
    refused_file(write_item(save, true, &never));
    assert_eq!(
        std::fs::read(path).unwrap(),
        before,
        "the file's bytes changed"
    );
    assert_eq!(names_in(dir), names, "no temp file or backup may be left");
}

#[test]
fn a_full_date_saved_over_the_year_it_was_read_from_writes_and_a_stale_year_is_refused() {
    for name in ["silent.flac", "silent.mp3", "silent.m4a"] {
        let (dir, p) = staged(name);
        write(&p, year("2024"), CoverArtOp::Keep, false);
        let first = view_of(&p);
        assert_eq!(first.shown.year.as_deref(), Some("2024"), "{name}");

        write_item(
            &item(&p, year("2024-12-31"), Some(first.clone())),
            false,
            &never,
        )
        .unwrap();
        let stored: Vec<String> = view_of(&p).stored.into_iter().map(|t| t.value).collect();
        assert!(
            stored.iter().any(|v| v == "2024-12-31"),
            "{name}: {stored:?}"
        );

        // The shown year is still 2024, but the full date is newer.
        assert_refused(dir.path(), &p, &item(&p, year("2025"), Some(first)));
    }
}

#[test]
fn a_newer_date_the_view_could_not_show_is_refused() {
    let (dir, p) = staged("silent.flac");
    write(&p, year(""), CoverArtOp::Keep, false);
    let first = view_of(&p);
    write(&p, year("unknown"), CoverArtOp::Keep, false);
    assert_eq!(view_of(&p).shown.year, None, "the reader can't show it");
    assert_refused(dir.path(), &p, &item(&p, year("2025"), Some(first)));
}

#[test]
fn a_second_artist_added_after_the_read_is_refused() {
    use lofty::config::WriteOptions;
    use lofty::file::TaggedFileExt;
    use lofty::prelude::TagExt;
    use lofty::tag::{ItemKey, ItemValue, TagItem};

    let (dir, p) = staged("silent.flac");
    write(&p, artist("A"), CoverArtOp::Keep, false);
    let first = view_of(&p);
    let mut file = lofty::read_from_path(&p).unwrap();
    let tag = file.primary_tag_mut().unwrap();
    tag.push(TagItem::new(
        ItemKey::TrackArtist,
        ItemValue::Text("Guest".into()),
    ));
    tag.save_to_path(&p, WriteOptions::default()).unwrap();
    assert_eq!(view_of(&p).shown.artist.as_deref(), Some("A"));

    assert_refused(dir.path(), &p, &item(&p, artist("B"), Some(first.clone())));

    // A save that doesn't write the artist still goes, and keeps both.
    write_item(&item(&p, titled("Mine"), Some(first)), false, &never).unwrap();
    let after = view_of(&p);
    assert_eq!(after.shown.title.as_deref(), Some("Mine"));
    let artists: Vec<String> = after
        .stored
        .into_iter()
        .filter(|t| t.tag == "TrackArtist")
        .map(|t| t.value)
        .collect();
    assert_eq!(artists, vec!["A".to_string(), "Guest".to_string()]);
}
