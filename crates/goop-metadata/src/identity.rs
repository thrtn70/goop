//! Whether two path strings name one file on disk.
//!
//! A case-only folder rename, a symlink or a hard link gives one file several
//! spellings. The tag editor holds a save while an older draft or a queued save
//! targets the same file, so it compares files, not strings.
//!
//! The tag writer replaces a file through a temp file, which gives it a new
//! identity on every save. Every path is therefore read twice; when anything
//! changed between the two reads, the comparison starts over.

use crate::MetadataError;
use serde::Serialize;
use std::path::Path;

/// Most paths accepted on either side of one comparison.
pub const PATH_LIMIT: usize = 4096;
/// Times the two reads may disagree before every answer is `Uncertain`.
const ATTEMPTS: usize = 3;

/// Whether a candidate path is the same file as any target path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileMatch {
    /// Every target was read, and the candidate names a different file than
    /// each of them.
    None,
    /// The candidate's string equals a target's, or both name one file.
    Same,
    /// A target could not be read, so the candidate may still be one of the
    /// targets, or the candidate failed with an error other than not existing.
    /// A missing candidate is `Uncertain` too while a target is unreadable: an
    /// offline folder hides both, and its old spellings may come back.
    Uncertain,
    /// Every target was read and the candidate does not exist. A folder link
    /// that comes back may make it one of the targets again.
    Missing,
}

/// What reading one path gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved<I> {
    Found(I),
    Missing,
    Failed,
}

/// Answers for already-read paths. `Same` wins over `Uncertain`.
pub fn decide<I: Eq>(
    targets: &[String],
    candidates: &[String],
    target_ids: &[Resolved<I>],
    candidate_ids: &[Resolved<I>],
) -> Vec<FileMatch> {
    let unreadable_target = target_ids
        .iter()
        .any(|id| !matches!(id, Resolved::Found(_)));
    candidates
        .iter()
        .zip(candidate_ids)
        .map(|(candidate, id)| {
            if targets.contains(candidate) {
                return FileMatch::Same;
            }
            match id {
                Resolved::Missing if unreadable_target => FileMatch::Uncertain,
                Resolved::Missing => FileMatch::Missing,
                Resolved::Failed => FileMatch::Uncertain,
                Resolved::Found(file) => {
                    if target_ids
                        .iter()
                        .any(|target| matches!(target, Resolved::Found(t) if t == file))
                    {
                        FileMatch::Same
                    } else if unreadable_target {
                        FileMatch::Uncertain
                    } else {
                        FileMatch::None
                    }
                }
            }
        })
        .collect()
}

/// Compares with `resolve`, reading every path twice per attempt.
pub fn same_files_with<I, F>(
    targets: &[String],
    candidates: &[String],
    mut resolve: F,
) -> Vec<FileMatch>
where
    I: Eq,
    F: FnMut(&Path) -> Resolved<I>,
{
    if candidates.is_empty() {
        return Vec::new();
    }
    let mut read_all = |paths: &[String]| {
        paths
            .iter()
            .map(|path| resolve(Path::new(path)))
            .collect::<Vec<_>>()
    };
    for _ in 0..ATTEMPTS {
        let first = (read_all(targets), read_all(candidates));
        let second = (read_all(targets), read_all(candidates));
        if first == second {
            return decide(targets, candidates, &second.0, &second.1);
        }
    }
    vec![FileMatch::Uncertain; candidates.len()]
}

/// Answers, in candidate order, whether each candidate is the same file on
/// disk as any target.
pub fn same_files(
    targets: &[String],
    candidates: &[String],
) -> Result<Vec<FileMatch>, MetadataError> {
    if targets.len() > PATH_LIMIT || candidates.len() > PATH_LIMIT {
        return Err(MetadataError::InvalidValue(format!(
            "at most {PATH_LIMIT} paths on each side of a file comparison"
        )));
    }
    Ok(same_files_with(targets, candidates, resolve))
}

/// Only a path that does not exist is missing. A path running through a file
/// (`NotADirectory`) may be a folder link replaced for a moment, so its old
/// spellings stay unknown instead of becoming other files.
fn missing(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::NotFound
}

/// The device and inode the path leads to, following symlinks.
#[cfg(unix)]
fn resolve(path: &Path) -> Resolved<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    match std::fs::metadata(path) {
        Ok(found) => Resolved::Found((found.dev(), found.ino())),
        Err(error) if missing(&error) => Resolved::Missing,
        Err(_) => Resolved::Failed,
    }
}

/// A hash of the volume serial number and file index the path leads to.
///
/// The handle is closed at once, so the check never holds a file open while
/// the tag writer replaces it. Two files sharing a hash would answer `Same`,
/// which only holds a save.
#[cfg(windows)]
fn resolve(path: &Path) -> Resolved<u64> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    match same_file::Handle::from_path(path) {
        Ok(found) => {
            let mut hasher = DefaultHasher::new();
            found.hash(&mut hasher);
            Resolved::Found(hasher.finish())
        }
        Err(error) if missing(&error) => Resolved::Missing,
        Err(_) => Resolved::Failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::fs;
    use std::path::PathBuf;

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn file(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, b"tags").unwrap();
        path
    }

    fn compare(targets: &[&Path], candidates: &[&Path]) -> Vec<FileMatch> {
        let targets: Vec<String> = targets.iter().map(|path| text(path)).collect();
        let candidates: Vec<String> = candidates.iter().map(|path| text(path)).collect();
        same_files(&targets, &candidates).unwrap()
    }

    #[test]
    fn equal_strings_are_the_same_file_without_reading_them() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone.flac");
        assert_eq!(compare(&[&gone], &[&gone]), vec![FileMatch::Same]);
    }

    #[test]
    fn a_hard_link_is_the_same_file() {
        let dir = tempfile::tempdir().unwrap();
        let original = file(dir.path(), "a.flac");
        let link = dir.path().join("b.flac");
        fs::hard_link(&original, &link).unwrap();
        assert_eq!(compare(&[&original], &[&link]), vec![FileMatch::Same]);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_folder_is_the_same_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Album")).unwrap();
        let original = file(&dir.path().join("Album"), "a.flac");
        std::os::unix::fs::symlink(dir.path().join("Album"), dir.path().join("Linked")).unwrap();
        let linked = dir.path().join("Linked").join("a.flac");
        assert_eq!(compare(&[&linked], &[&original]), vec![FileMatch::Same]);
    }

    #[test]
    fn a_case_only_folder_alias_is_the_same_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Album")).unwrap();
        let original = file(&dir.path().join("Album"), "a.flac");
        let alias = dir.path().join("album").join("a.flac");
        if !alias.exists() {
            eprintln!("skipped: {} tells letter case apart", dir.path().display());
            return;
        }
        assert_eq!(compare(&[&alias], &[&original]), vec![FileMatch::Same]);
        assert_eq!(compare(&[&original], &[&alias]), vec![FileMatch::Same]);
    }

    #[test]
    fn different_files_are_not_the_same() {
        let dir = tempfile::tempdir().unwrap();
        let a = file(dir.path(), "a.flac");
        let b = file(dir.path(), "b.flac");
        assert_eq!(compare(&[&a], &[&b]), vec![FileMatch::None]);
    }

    #[test]
    fn a_missing_candidate_is_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let a = file(dir.path(), "a.flac");
        let gone = dir.path().join("gone.flac");
        assert_eq!(compare(&[&a], &[&gone]), vec![FileMatch::Missing]);
    }

    #[test]
    fn missing_is_sent_as_missing() {
        assert_eq!(
            serde_json::to_string(&FileMatch::Missing).unwrap(),
            "\"missing\""
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_path_through_a_file_is_uncertain() {
        let dir = tempfile::tempdir().unwrap();
        let a = file(dir.path(), "a.flac");
        let under_file = a.join("inner.flac");
        assert_eq!(compare(&[&a], &[&under_file]), vec![FileMatch::Uncertain]);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_link_replaced_by_a_file_leaves_its_spellings_uncertain() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Album")).unwrap();
        file(&dir.path().join("Album"), "a.flac");
        let link = dir.path().join("Linked");
        std::os::unix::fs::symlink(dir.path().join("Album"), &link).unwrap();
        let real = dir.path().join("Album").join("a.flac");
        let linked = link.join("a.flac");
        assert_eq!(compare(&[&real], &[&linked]), vec![FileMatch::Same]);
        fs::remove_file(&link).unwrap();
        fs::write(&link, b"not a folder").unwrap();
        assert_eq!(compare(&[&real], &[&linked]), vec![FileMatch::Uncertain]);
        assert_eq!(compare(&[&linked], &[&real]), vec![FileMatch::Uncertain]);
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(dir.path().join("Album"), &link).unwrap();
        assert_eq!(compare(&[&real], &[&linked]), vec![FileMatch::Same]);
    }

    #[test]
    fn a_missing_target_leaves_an_existing_candidate_uncertain() {
        let dir = tempfile::tempdir().unwrap();
        let a = file(dir.path(), "a.flac");
        let gone = dir.path().join("gone.flac");
        assert_eq!(
            compare(&[&gone], &[&a, &gone]),
            vec![FileMatch::Uncertain, FileMatch::Same]
        );
    }

    #[test]
    fn same_wins_over_an_unreadable_target() {
        let dir = tempfile::tempdir().unwrap();
        let a = file(dir.path(), "a.flac");
        let link = dir.path().join("b.flac");
        fs::hard_link(&a, &link).unwrap();
        let gone = dir.path().join("gone.flac");
        assert_eq!(compare(&[&gone, &a], &[&link]), vec![FileMatch::Same]);
    }

    #[test]
    fn a_failed_candidate_is_uncertain() {
        let targets = vec!["/a".to_string()];
        let candidates = vec!["/b".to_string(), "/c".to_string()];
        let answers = decide(
            &targets,
            &candidates,
            &[Resolved::Found(1)],
            &[Resolved::Failed, Resolved::Found(2)],
        );
        assert_eq!(answers, vec![FileMatch::Uncertain, FileMatch::None]);
    }

    #[test]
    fn a_missing_candidate_with_an_unreadable_target_is_uncertain() {
        let targets = vec!["/Album/a".to_string()];
        let candidates = vec!["/Linked/a".to_string()];
        for target in [Resolved::Missing, Resolved::Failed] {
            let answers = decide(
                &targets,
                &candidates,
                &[target],
                &[Resolved::<u64>::Missing],
            );
            assert_eq!(answers, vec![FileMatch::Uncertain]);
        }
        let answers = decide(
            &targets,
            &candidates,
            &[Resolved::Found(1)],
            &[Resolved::Missing],
        );
        assert_eq!(answers, vec![FileMatch::Missing]);
    }

    #[cfg(unix)]
    #[test]
    fn a_detached_folder_leaves_its_old_spellings_uncertain() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Album")).unwrap();
        file(&dir.path().join("Album"), "a.flac");
        std::os::unix::fs::symlink(dir.path().join("Album"), dir.path().join("Linked")).unwrap();
        let real = dir.path().join("Album").join("a.flac");
        let linked = dir.path().join("Linked").join("a.flac");
        fs::rename(dir.path().join("Album"), dir.path().join("Detached")).unwrap();
        assert_eq!(compare(&[&real], &[&linked]), vec![FileMatch::Uncertain]);
        assert_eq!(compare(&[&linked], &[&real]), vec![FileMatch::Uncertain]);
        fs::rename(dir.path().join("Detached"), dir.path().join("Album")).unwrap();
        assert_eq!(compare(&[&real], &[&linked]), vec![FileMatch::Same]);
    }

    #[test]
    fn no_candidates_reads_nothing() {
        let reads = Cell::new(0);
        let answers = same_files_with(&["/a".to_string()], &[], |_| {
            reads.set(reads.get() + 1);
            Resolved::Found(1)
        });
        assert!(answers.is_empty());
        assert_eq!(reads.get(), 0);
    }

    #[test]
    fn a_replace_between_reads_starts_over() {
        // The target is replaced once, during the first attempt's first read:
        // read 1 sees the old file, every later read the new one, which the
        // candidate also names.
        let reads = Cell::new(0);
        let answers = same_files_with(
            &["/Album/a".to_string()],
            &["/album/a".to_string()],
            |path| {
                reads.set(reads.get() + 1);
                if path == Path::new("/Album/a") && reads.get() == 1 {
                    Resolved::Found(7)
                } else {
                    Resolved::Found(8)
                }
            },
        );
        assert_eq!(answers, vec![FileMatch::Same]);
        assert_eq!(reads.get(), 8, "two attempts of two reads of two paths");
    }

    #[test]
    fn a_file_that_keeps_changing_is_uncertain() {
        let reads = Cell::new(0u64);
        let answers = same_files_with(&["/a".to_string()], &["/b".to_string()], |_| {
            reads.set(reads.get() + 1);
            Resolved::Found(reads.get())
        });
        assert_eq!(answers, vec![FileMatch::Uncertain]);
        assert_eq!(reads.get(), 12, "three attempts of two reads of two paths");
    }

    #[test]
    fn a_path_appearing_between_reads_starts_over() {
        let reads = Cell::new(0);
        let answers = same_files_with(&["/a".to_string()], &["/b".to_string()], |path| {
            reads.set(reads.get() + 1);
            match (path == Path::new("/b"), reads.get()) {
                (true, 2) => Resolved::Missing,
                (true, _) => Resolved::Found(2),
                (false, _) => Resolved::Found(1),
            }
        });
        assert_eq!(answers, vec![FileMatch::None]);
        assert_eq!(reads.get(), 8);
    }

    #[test]
    fn too_many_paths_is_an_error() {
        let many: Vec<String> = (0..=PATH_LIMIT).map(|n| format!("/{n}")).collect();
        let one = vec!["/x".to_string()];
        assert!(same_files(&many, &one).is_err());
        assert!(same_files(&one, &many).is_err());
        let limit: Vec<String> = many[..PATH_LIMIT].to_vec();
        assert!(same_files(&limit, &[]).is_ok());
    }
}
