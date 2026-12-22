use crate::state::AppState;
use goop_core::{IpcError, Job, JobId, JobKind, MetadataOperation, MetadataView};
use goop_metadata::identity::FileMatch;
use tauri::State;

/// Read metadata for a set of paths. Synchronous-feeling (no job queued):
/// audio/image/pdf reads run on blocking threads, video shells out to the
/// bundled ffprobe. Never errors per file — a failed read yields a
/// `MetadataView` carrying an `Error` raw tag (see `goop_metadata::read`).
#[tauri::command]
pub async fn metadata_read(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<MetadataView>, IpcError> {
    Ok(goop_metadata::read(&state.resolver, &paths).await)
}

/// Enqueue a `MetadataOperation` as a `JobKind::Metadata` job. A batch
/// "Apply" is one job carrying every selected file; the metadata worker (in
/// `src-tauri/src/lib.rs`) writes each in turn and emits N/total progress.
/// Mirrors `commands::image::image_run` / `commands::pdf::pdf_run`.
#[tauri::command]
pub async fn metadata_run(
    state: State<'_, AppState>,
    op: MetadataOperation,
) -> Result<JobId, IpcError> {
    let job = metadata_job(&op)?;
    let id = job.id;
    state.store.insert(&job)?;
    Ok(id)
}

/// The queue job `metadata_run` stores for `op`.
pub(crate) fn metadata_job(op: &MetadataOperation) -> Result<Job, IpcError> {
    let payload = serde_json::to_value(op).map_err(|e| IpcError::Unknown(e.to_string()))?;
    Ok(Job::new(JobKind::Metadata, payload))
}

/// Answers, in candidate order, whether each candidate path is the same file
/// on disk as any target path (see `goop_metadata::identity`). The tag editor
/// asks before a save, so a case-only, symlinked or hard-linked spelling of a
/// file with older tag edits or a queued save still holds it.
#[tauri::command]
pub async fn metadata_same_files(
    targets: Vec<String>,
    candidates: Vec<String>,
) -> Result<Vec<FileMatch>, IpcError> {
    tokio::task::spawn_blocking(move || goop_metadata::identity::same_files(&targets, &candidates))
        .await
        .map_err(|e| IpcError::Unknown(e.to_string()))?
        .map_err(|e| IpcError::InvalidRequest(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use goop_metadata::identity::PATH_LIMIT;

    #[tokio::test]
    async fn same_files_answers_per_candidate() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.flac");
        std::fs::write(&a, b"tags").unwrap();
        let link = dir.path().join("b.flac");
        std::fs::hard_link(&a, &link).unwrap();
        let other = dir.path().join("c.flac");
        std::fs::write(&other, b"tags").unwrap();
        let text = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let answers = metadata_same_files(vec![text(&a)], vec![text(&link), text(&other)])
            .await
            .unwrap();
        assert_eq!(answers, vec![FileMatch::Same, FileMatch::None]);
    }

    #[tokio::test]
    async fn same_files_refuses_too_many_paths() {
        let many: Vec<String> = (0..=PATH_LIMIT).map(|n| format!("/{n}")).collect();
        let refused = metadata_same_files(many, vec!["/x".to_string()]).await;
        assert!(matches!(refused, Err(IpcError::InvalidRequest(_))));
    }
}
