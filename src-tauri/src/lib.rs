pub mod app_update;
pub mod commands;
pub mod events;
pub mod logging;
mod performance;
mod startup_cleanup;
pub mod state;
pub mod thumbnail;
pub mod ytdlp_auto_update;

use events::TauriSink;
use goop_config as cfg;
use goop_converter::{detect_encoders, ConversionBackend, FfmpegBackend, ImageMagickBackend};
use goop_core::{
    path as gpath, ConvertRequest, EventSink, GoopError, ImageOperation, JobResult,
    MetadataOperation, PdfOperation, PidRegistry, ProgressEvent, ResultKind,
};
use goop_extractor::debrid::PARTIAL_ARTIFACTS_PAYLOAD_KEY;
use goop_extractor::ytdlp::ExtractRequest;

use goop_queue::{QueueStore, Scheduler, SchedulerPidRegistry, WorkerFn};
use goop_sidecar::BinaryResolver;
use startup_cleanup::{persist_job_payload_field, schedule_orphaned_download_cleanup};
use state::AppState;
use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use thumbnail::ThumbnailService;

fn uses_explicit_engine_path(request: &ConvertRequest) -> bool {
    request.video_options.is_some() || request.audio_options.is_some()
}

fn configure_responsiveness_context<R: tauri::Runtime>(
    context: &mut tauri::Context<R>,
    responsiveness: &performance::ResponsivenessState,
) -> Result<(), String> {
    if responsiveness.cleanup_requested() && !responsiveness.cleanup_mode() {
        return Err("responsiveness cleanup configuration is invalid".to_owned());
    }
    configure_responsiveness_windows(
        &mut context.config_mut().app.windows,
        responsiveness.data_store_identifier(),
        responsiveness.cleanup_mode(),
    )
}

#[cfg(any(target_os = "macos", test))]
fn validate_macos_version_for_responsiveness<F>(
    enabled: bool,
    cleanup_requested: bool,
    query_version: F,
) -> Result<(), String>
where
    F: FnOnce() -> Result<String, String>,
{
    if !enabled && !cleanup_requested {
        return Ok(());
    }
    let raw = query_version()?;
    let version = raw.trim();
    if version.is_empty()
        || version
            .split('.')
            .any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return Err("responsiveness requires a valid macOS version".to_owned());
    }
    let major = version
        .split('.')
        .next()
        .and_then(|part| part.parse::<u64>().ok())
        .ok_or_else(|| "responsiveness requires a valid macOS version".to_owned())?;
    if major < 14 {
        return Err("responsiveness data-store isolation requires macOS 14 or newer".to_owned());
    }
    Ok(())
}

fn validate_responsiveness_platform(
    responsiveness: &performance::ResponsivenessState,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        validate_macos_version_for_responsiveness(
            responsiveness.data_store_identifier().is_some(),
            responsiveness.cleanup_requested(),
            || {
                let output = Command::new("/usr/bin/sw_vers")
                    .arg("-productVersion")
                    .output()
                    .map_err(|_| "macOS version query failed".to_owned())?;
                if !output.status.success() || output.stdout.len() > 64 {
                    return Err("macOS version query failed".to_owned());
                }
                String::from_utf8(output.stdout)
                    .map_err(|_| "macOS version query returned invalid text".to_owned())
            },
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = responsiveness;
        Ok(())
    }
}

fn configure_responsiveness_windows(
    windows: &mut Vec<tauri::utils::config::WindowConfig>,
    identifier: Option<[u8; 16]>,
    cleanup_mode: bool,
) -> Result<(), String> {
    if cleanup_mode {
        let mut cleanup_window = windows
            .iter()
            .find(|window| window.label == "main")
            .cloned()
            .ok_or_else(|| "responsiveness main window is missing".to_owned())?;
        cleanup_window.create = true;
        cleanup_window.visible = false;
        cleanup_window.data_store_identifier = None;
        cleanup_window.url = tauri::WebviewUrl::External(
            "about:blank"
                .parse()
                .map_err(|_| "responsiveness cleanup URL is invalid".to_owned())?,
        );
        *windows = vec![cleanup_window];
        return Ok(());
    }
    let Some(identifier) = identifier else {
        return Ok(());
    };
    let main = windows
        .iter_mut()
        .find(|window| window.label == "main")
        .ok_or_else(|| "responsiveness main window is missing".to_owned())?;
    if main
        .data_store_identifier
        .is_some_and(|existing| existing != identifier)
    {
        return Err("responsiveness data store identifier conflicts with app config".to_owned());
    }
    main.data_store_identifier = Some(identifier);
    main.create = false;
    Ok(())
}

type DeferredMainWindow = (tauri::utils::config::WindowConfig, [u8; 16]);

fn deferred_main_window(
    windows: &[tauri::utils::config::WindowConfig],
    identifier: Option<[u8; 16]>,
) -> Result<Option<DeferredMainWindow>, String> {
    let Some(identifier) = identifier else {
        return Ok(None);
    };
    let main = windows
        .iter()
        .find(|window| window.label == "main")
        .ok_or_else(|| "responsiveness main window is missing".to_owned())?;
    if main.create || main.data_store_identifier != Some(identifier) {
        return Err("responsiveness main window was not deferred to its data store".to_owned());
    }
    Ok(Some((main.clone(), identifier)))
}

#[cfg(target_vendor = "apple")]
async fn remove_responsiveness_data_store(
    app: &tauri::AppHandle,
    identifier: [u8; 16],
) -> Result<bool, &'static str> {
    let identifiers = app
        .fetch_data_store_identifiers()
        .await
        .map_err(|_| "remove_failed")?;
    if !identifiers.contains(&identifier) {
        return Ok(false);
    }
    app.remove_data_store(identifier)
        .await
        .map_err(|_| "remove_failed")?;
    Ok(true)
}

#[cfg(not(target_vendor = "apple"))]
async fn remove_responsiveness_data_store(
    _app: &tauri::AppHandle,
    _identifier: [u8; 16],
) -> Result<bool, &'static str> {
    Err("unsupported_platform")
}

fn should_start_responsiveness_cleanup(cleanup_requested: bool, event: &tauri::RunEvent) -> bool {
    cleanup_requested && matches!(event, tauri::RunEvent::Ready)
}

async fn finish_responsiveness_cleanup(
    app_handle: tauri::AppHandle,
    cleanup: performance::ResponsivenessCleanupRequest,
) {
    let result = if cleanup.already_complete {
        Ok(false)
    } else {
        remove_responsiveness_data_store(&app_handle, cleanup.data_store_identifier).await
    };
    let state = app_handle.state::<performance::ResponsivenessState>();
    let receipt_result = match result {
        Ok(removed) => state.reconcile_cleanup_success(removed),
        Err(_) => Err("responsiveness data-store removal failed".to_owned()),
    };
    app_handle.exit(if receipt_result.is_ok() { 0 } else { 1 });
}

pub fn run() {
    let started = std::time::Instant::now();
    let performance = performance::PerformanceState::new(
        std::env::var_os("GOOP_STARTUP_REPORT").map(PathBuf::from),
        started,
    );
    let responsiveness = performance::ResponsivenessState::from_environment(started);
    if let Err(error) = validate_responsiveness_platform(&responsiveness) {
        eprintln!("error while configuring responsiveness run: {error}");
        return;
    }
    let mut context = tauri::generate_context!();
    if let Err(error) = configure_responsiveness_context(&mut context, &responsiveness) {
        eprintln!("error while configuring responsiveness run: {error}");
        return;
    }
    // Installs stderr AND a daily rolling file under `data_dir()/logs`. The
    // writer thread is owned by the module for the whole process; see
    // `logging::flush`, which every exit path below has to call because
    // `process::exit` runs no destructors.
    logging::init(&gpath::data_dir());
    // Single-instance guard (release builds only): a second launch focuses the
    // existing window instead of booting a second backend against the shared
    // queue. Not registered in debug builds so `tauri dev` can run alongside
    // the packaged app (they use separate data dirs); two dev instances are
    // still caught by the queue lock in setup(). Must be the first plugin.
    #[cfg_attr(debug_assertions, allow(unused_mut))]
    let mut builder = tauri::Builder::default();
    #[cfg(not(debug_assertions))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                if let Err(e) = w.set_focus() {
                    tracing::warn!(error = %e, "failed to focus existing window on second launch");
                }
            }
        }));
    }
    let result = builder
        .manage(performance)
        .manage(responsiveness)
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let responsiveness = app.state::<performance::ResponsivenessState>();
            if responsiveness.cleanup_request().is_some() {
                return Ok(());
            }
            if let Some((main, identifier)) = deferred_main_window(
                &app.config().app.windows,
                responsiveness.data_store_identifier(),
            )? {
                tauri::WebviewWindowBuilder::from_config(app.handle(), &main)?
                    .data_store_identifier(identifier)
                    .build()?;
            }
            // Tauri's externalBin bundler ships sidecars in the same directory as
            // the app's main executable (Contents/MacOS on macOS; next to the .exe
            // on Windows). Resolve that dir via current_exe so both bundled and
            // dev-mode (PATH fallback) scenarios work without hard-coding OS logic.
            let sidecar_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(std::path::Path::to_path_buf))
                .unwrap_or_else(|| std::path::PathBuf::from("."));
            // Updated sidecars (yt-dlp and gallery-dl, via their goop-native
            // updaters) land in a writable app-data dir that the resolver
            // prefers over the read-only bundled copy inside the signed app,
            // while the updated copy is newer than the bundled one.
            let resolver = Arc::new(
                BinaryResolver::new(sidecar_dir).with_update_dir(gpath::data_dir().join("bin")),
            );

            // Ghostscript ships its Resource/lib/iccprofiles tree via
            // `bundle.resources` in tauri.conf.json. Resolve the runtime
            // path so the gs invocations can search it. `None` in dev
            // builds falls back to gs's compile-time defaults.
            let gs_resource_dir: Option<PathBuf> = app
                .path()
                .resource_dir()
                .ok()
                .map(|d| d.join("gs-resources"))
                .filter(|p| p.exists());

            // Tesseract language packs split across two directories:
            //   - tessdata_user_dir: writable, holds user-downloaded packs
            //   - tessdata_bundled_dir: read-only, ships eng.traineddata
            // Phase 6 OCR passes both (in user-first order) to tesseract
            // via --tessdata-dir; the user dir takes precedence so an
            // updated download overrides the bundled file with the same
            // language code.
            let tessdata_user_dir = gpath::data_dir().join("tesseract-data");
            let tessdata_bundled_dir: Option<PathBuf> = app
                .path()
                .resource_dir()
                .ok()
                .map(|d| d.join("tesseract-data"))
                .filter(|p| p.exists());
            let settings_path = gpath::config_file();
            let settings = cfg::load(&settings_path).unwrap_or_default();
            let data_dir = gpath::data_dir();

            // Single-instance ownership FIRST — before opening the store.
            // Only the process holding the exclusive lock on
            // <data_dir>/queue.lock may open/migrate the DB, reconcile, and
            // run workers. Otherwise a second instance would flip this one's
            // `running` rows to error:interrupted while its in-process workers
            // keep writing .part files (zombie workers), and two fleets could
            // race the same partial file. Acquiring before QueueStore::open
            // also means a losing instance exits via the friendly dialog
            // below instead of colliding on concurrent schema-migration DDL
            // and dying with a raw "queue open" error. Held for the process
            // lifetime via AppState.
            let instance_guard = match goop_core::InstanceGuard::try_acquire(&data_dir) {
                Ok(Some(guard)) => guard,
                Ok(None) => {
                    tracing::warn!(dir = %data_dir.display(), "another Goop instance owns the queue; exiting");
                    app.dialog()
                        .message("Goop is already running. Switch to the open window to manage your downloads.")
                        .kind(MessageDialogKind::Info)
                        .blocking_show();
                    logging::flush();
                    std::process::exit(0);
                }
                Err(e) => {
                    tracing::error!(error = %e, dir = %data_dir.display(),
                        "could not acquire the queue lock; exiting to avoid corrupting a running instance");
                    app.dialog()
                        .message("Goop couldn't start: its application data folder is unavailable (check the folder's permissions). No downloads were changed.")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    // Nonzero: a genuine startup failure, distinct from the
                    // expected exit(0) "another instance owns it" case above,
                    // so supervisors and exit-code checks can tell them apart.
                    logging::flush();
                    std::process::exit(1);
                }
            };

            // The lock above already proved the data folder itself is usable —
            // `try_acquire` create_dir_all's it and opens queue.lock
            // read/write — so a failure here is about queue.db specifically: a
            // damaged or truncated file, one this user can't read, or a
            // migration that couldn't run. Handled like the lock failure
            // rather than with `?`, because `?` here was the one early return
            // in this closure and it lands in the `Err(error)` arm of `build`
            // at the bottom of this file, which only prints to a stderr no
            // packaged app has anyone attached to: the user got no window, no
            // dialog, and no reason.
            let db_path = data_dir.join("queue.db");
            let store = match QueueStore::open(&db_path) {
                Ok(store) => store,
                Err(e) => {
                    tracing::error!(error = %e, path = %db_path.display(),
                        "could not open the queue database; exiting");
                    // The path is in the message because the remedy needs it:
                    // nothing in the app resets the queue, so moving the file
                    // aside by hand is the only way out, and this folder is
                    // not somewhere anyone goes unprompted. The raw error
                    // stays in the log — it says "file is not a database",
                    // which tells the user nothing they can act on.
                    // Says what happened, not why. The same arm catches a
                    // damaged file, one this user can't read, a disk-full
                    // partway through an ALTER, and (on Windows) a backup or
                    // AV tool holding a sharing lock — and "move it aside"
                    // only fixes the first. Naming a cause we haven't
                    // established would send someone to move data for nothing,
                    // so the remedy is offered conditionally.
                    app.dialog()
                        .message(format!(
                            "Goop couldn't start: it couldn't open its download queue file. \
                             Your downloaded files are safe — that file only holds the list of \
                             jobs. If it's damaged, move it somewhere else and open Goop again; \
                             Goop will build a new one, and the queue and History will start \
                             over empty.\n\n{}",
                            db_path.display()
                        ))
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    // Nonzero for the same reason as the lock failure above: a
                    // genuine startup failure, distinct from the expected
                    // exit(0) "another instance owns it" case.
                    logging::flush();
                    std::process::exit(1);
                }
            };

            // Publication receipts are reconciled before ordinary interruption
            // and paused recovery can make a row eligible for another worker.
            if let Err(error) = store.reconcile_publications() {
                tracing::error!(%error, "failed to reconcile publication receipts; exiting");
                app.dialog()
                    .message("Goop couldn't verify output recovery records. Existing files were not changed. Check the application data folder's permissions and available disk space, then try again.")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
                logging::flush();
                std::process::exit(1);
            }
            let interrupted = match store.reconcile() {
                Ok(interrupted) => interrupted,
                Err(e) => {
                    tracing::error!(error = %e, "failed to reconcile interrupted jobs; exiting");
                    app.dialog()
                        .message("Goop couldn't start: it couldn't reconcile the download queue after the previous shutdown. Your downloaded files were not changed. Check the application data folder's permissions and available disk space, then try again.")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    logging::flush();
                    std::process::exit(1);
                }
            };
            for (id, kind) in &interrupted {
                tracing::warn!(
                    ?id,
                    ?kind,
                    message = "interrupted",
                    detail = "",
                    "job failed"
                );
            }
            if !interrupted.is_empty() {
                tracing::info!(
                    count = interrupted.len(),
                    "reconciled jobs interrupted by the previous shutdown"
                );
            }
            // Re-queue jobs left in `paused` state from a previous run —
            // except downloads. A paused download's partial files survive on
            // disk, so its Paused row survives the restart too and resumes
            // where it left off when the user asks. Every other kind was a
            // suspended child process that died with the app, so those
            // restart from scratch.
            match store.recover_paused() {
                Ok(0) => {}
                Ok(n) => tracing::info!(count = n, "re-queued paused jobs after restart"),
                Err(e) => tracing::error!(error = %e, "failed to recover paused jobs on boot"),
            }
            // Sweep only Goop-owned partial names. Retryable rows protect
            // their exact `.part`/`.meta` pair, and generic `.part` files are
            // never considered. Legacy marker files are obsolete and safe to
            // remove immediately; unclaimed current artifacts get a seven-day
            // grace period before cleanup.
            // Output folders can live on cloud/network providers whose directory
            // reads block in the kernel. Cleanup is best-effort startup hygiene,
            // so it must not hold the macOS event loop before the window appears.
            schedule_orphaned_download_cleanup(store.clone(), settings.clone());
            let app_handle = app.handle().clone();
            let sink: Arc<dyn EventSink> = Arc::new(TauriSink(app_handle.clone()));

            // Phase G: shared PID registry for pause/resume support. The
            // ffmpeg and Ghostscript workers register their child PIDs into
            // this; the scheduler looks them up to send SIGSTOP/SIGCONT.
            let pid_registry: Arc<dyn PidRegistry> = Arc::new(SchedulerPidRegistry::new());

            // Shared live settings handle: the extract worker reads the
            // TorBox key per dispatch (so a key added in Settings applies
            // to already-queued jobs) and AppState exposes the same lock
            // to the IPC layer.
            let settings_shared = Arc::new(parking_lot::RwLock::new(settings.clone()));

            // yt-dlp update coordinator. Built here rather than next to the
            // startup task it also drives, because the extract worker below
            // needs it: a job that fails the way a stale extractor fails asks
            // it for a fresh binary. Shared, so a manual check from Settings,
            // the daily check, and a failing job can never run three at once.
            let yt_dlp_updates = Arc::new(ytdlp_auto_update::YtDlpAutoUpdate::production(
                resolver.clone(),
                settings_shared.clone(),
                settings_path.clone(),
                sink.clone(),
            ));

            let r_for_extract = resolver.clone();
            let sink_for_extract = sink.clone();
            let settings_for_extract = settings_shared.clone();
            let store_for_extract = store.clone();
            let updates_for_extract = yt_dlp_updates.clone();
            let extract_worker: WorkerFn = Arc::new(move |id, payload, signals| {
                let r = r_for_extract.clone();
                let s = sink_for_extract.clone();
                let settings = settings_for_extract.clone();
                let store = store_for_extract.clone();
                let updates = updates_for_extract.clone();
                Box::pin(async move {
                    let recovery_store = store.clone();
                    let recovery = goop_extractor::recovery::ExtractRecovery::new(
                        payload.get(goop_extractor::recovery::RECOVERY_PAYLOAD_KEY).cloned(),
                        Arc::new(move |checkpoint| {
                            persist_job_payload_field(&recovery_store, id, goop_extractor::recovery::RECOVERY_PAYLOAD_KEY, serde_json::to_value(checkpoint)?)
                        }),
                    )?;
                    let req: ExtractRequest = serde_json::from_value(payload)
                        .map_err(|e| GoopError::Queue(format!("bad payload: {e}")))?;
                    // Debrid context rides along only when a key is set.
                    // The persist callback writes the TorBox item handle
                    // back into the stored payload so waiting-poll cycles
                    // and app restarts don't re-submit the link.
                    let debrid = settings.read().torbox_api_key.clone().map(|api_key| {
                        let item_store = store.clone();
                        let partial_store = store.clone();
                        goop_extractor::debrid::DebridCtx {
                            api_base: goop_extractor::debrid::TORBOX_API_BASE.to_string(),
                            api_key,
                            session_item: goop_extractor::debrid::DebridCtx::session(),
                            persist_item: Arc::new(move |item: &str| {
                                if let Err(e) = persist_job_payload_field(
                                    &item_store,
                                    id,
                                    "debrid_item",
                                    serde_json::Value::String(item.to_string()),
                                ) {
                                    tracing::warn!(?id, error = %e, "failed to persist debrid item handle");
                                }
                            }),
                            persist_partials: Arc::new(move |artifacts| {
                                let value = serde_json::to_value(artifacts).map_err(|e| {
                                    GoopError::Queue(format!(
                                        "failed to serialize debrid partial locations: {e}"
                                    ))
                                })?;
                                persist_job_payload_field(
                                    &partial_store,
                                    id,
                                    PARTIAL_ARTIFACTS_PAYLOAD_KEY,
                                    value,
                                )
                            }),
                        }
                    });
                    // Asked only when a failure looks like yt-dlp itself has
                    // gone stale, and answered `Some` only when a genuinely
                    // different binary lands on disk. The coordinator owns
                    // the kill switch and the 30-minute window, so a rotted
                    // site costs one version check rather than one per job.
                    let hook: goop_extractor::UpdateHook = Arc::new(move || {
                        let updates = updates.clone();
                        Box::pin(async move {
                            updates
                                .check_after_stale_failure(ytdlp_auto_update::now_ms())
                                .await
                        })
                    });
                    // Route via the dispatcher: it picks yt-dlp or
                    // gallery-dl based on the URL's classifier output and
                    // falls back to the OTHER extractor on a
                    // no-matching-extractor error, retrying transient
                    // network failures with backoff. Downloads honor both
                    // signals: cancel deletes partials, pause keeps them
                    // for resume.
                    let outcome = goop_extractor::dispatch_with_recovery(
                        &r,
                        s,
                        id,
                        &req,
                        signals,
                        debrid,
                        Some(hook),
                        recovery,
                    )
                    .await?;
                    Ok(JobResult {
                        video_attempt: None,
                        track_execution: None,
                        audio_execution: None,
                        video_execution: None,
                        video_track_execution: None,
                        image_metadata_execution: None,
                        compression_execution: None,
                        image_alpha_execution: None,
                        source_bytes: None,
                        target_bytes: None,
                        reencoded: None,
                        output_path: Some(outcome.output_path),
                        bytes: Some(outcome.bytes),
                        duration_ms: outcome.duration_ms,
                        result_kind: match outcome.result_kind {
                            goop_extractor::ResultKindTag::File => ResultKind::File,
                            goop_extractor::ResultKindTag::Folder => ResultKind::Folder,
                        },
                        file_count: outcome.file_count,
                        files: outcome.files,
                    })
                })
            });
            // Detect HW encoders once at startup. Result is shared with the
            // convert worker (read on every job) and AppState (so the
            // Settings UI can show what's available).
            let encoders = Arc::new(tauri::async_runtime::block_on(detect_encoders(&resolver)));
            let hw_enabled = Arc::new(AtomicBool::new(settings.hw_acceleration_enabled));

            let r_for_convert = resolver.clone();
            let sink_for_convert = sink.clone();
            let encoders_for_convert = encoders.clone();
            let hw_enabled_for_convert = hw_enabled.clone();
            let pids_for_convert = pid_registry.clone();
            let store_for_convert = store.clone();
            let convert_worker: WorkerFn = Arc::new(move |id, payload, signals| {
                let r = r_for_convert.clone();
                let s = sink_for_convert.clone();
                let enc = encoders_for_convert.clone();
                let hw_preference = hw_enabled_for_convert.clone();
                let pids = pids_for_convert.clone();
                let store = store_for_convert.clone();
                Box::pin(async move {
                    // Conversions pause via the PID registry (SIGSTOP on the
                    // ffmpeg child), so only the cancel token threads down.
                    let cancel = signals.cancel;
                    let req: ConvertRequest = serde_json::from_value(payload.clone())
                        .map_err(|e| GoopError::Queue(format!("bad payload: {e}")))?;
                    let hw = if req.video_options.is_some() { false } else { hw_preference.load(Ordering::Relaxed) };
                    // Explicit requests are freshly admitted by the FFmpeg worker
                    // before staging; legacy source routing retains its validation.
                    if !uses_explicit_engine_path(&req) {
                        goop_converter::capabilities::validate_request_source(&r, &req).await?;
                    }
                    goop_core::validate_audio_request(&req)?;
                    goop_core::validate_video_request(&req)?;
                    let publication = store.begin_publication(id, &payload)?;
                    let res = if req.target.is_image() {
                        // ImageMagick runs in-process — no child PID, no
                        // pause/resume support (out of scope for Phase G).
                        let im = ImageMagickBackend::new(&r, s)
                            .with_publication_observer(publication);
                        im.convert(id, &req, cancel).await?
                    } else {
                        let ffmpeg = FfmpegBackend::new(&r, s)
                            .with_encoders(enc, hw)
                            .with_pid_registry(pids)
                            .with_publication_observer(publication);
                        ffmpeg.convert(id, &req, cancel).await?
                    };
                    Ok(goop_converter::backend::conversion_job_result(&res))
                })
            });

            // Engine runners own staging, cancellation and final measurements.
            let r_for_pdf = resolver.clone();
            let gs_dir_for_pdf = gs_resource_dir.clone();
            let pids_for_pdf = pid_registry.clone();
            let tessdata_user_for_pdf = tessdata_user_dir.clone();
            let tessdata_bundled_for_pdf = tessdata_bundled_dir.clone();
            let pdf_worker: WorkerFn = Arc::new(move |id, payload, signals| {
                let context = goop_pdf::operation::Context {
                    resolver: r_for_pdf.clone(), gs_dir: gs_dir_for_pdf.clone(),
                    pids: pids_for_pdf.clone(), tessdata_user: tessdata_user_for_pdf.clone(),
                    tessdata_bundled: tessdata_bundled_for_pdf.clone(), id,
                };
                Box::pin(async move {
                    let op: PdfOperation = serde_json::from_value(payload)
                        .map_err(|e| GoopError::Queue(format!("bad pdf payload: {e}")))?;
                    goop_pdf::operation::run(op, context, signals.cancel).await
                })
            });
            let image_worker: WorkerFn = Arc::new(move |_id, payload, signals| {
                Box::pin(async move {
                    let op: ImageOperation = serde_json::from_value(payload)
                        .map_err(|e| GoopError::Queue(format!("bad image payload: {e}")))?;
                    goop_converter::image_operation::run(op, signals.cancel).await
                })
            });

            // Metadata worker (v0.2.9). A batch "Apply" is one job carrying
            // every selected file; we write each in turn (pure-Rust, in-process
            // via goop-metadata) and emit N/total progress so an album-sized
            // batch shows as a single queue row instead of dozens.
            let sink_for_meta = sink.clone();
            let metadata_worker: WorkerFn = Arc::new(move |id, payload, signals| {
                let s = sink_for_meta.clone();
                Box::pin(async move {
                    let (items, backup) = metadata_batch(payload)?;
                    if items.is_empty() {
                        return Err(GoopError::Queue("metadata write: no files in batch".into()));
                    }
                    let started = std::time::Instant::now();
                    let total = items.len();
                    check_metadata_batch(items.clone()).await?;
                    for (i, item) in items.iter().enumerate() {
                        if signals.cancel.is_cancelled() {
                            return Err(GoopError::Cancelled);
                        }
                        s.emit_progress(ProgressEvent {
                            job_id: id,
                            percent: (i as f32 / total as f32) * 100.0,
                            eta_secs: None,
                            speed_hr: None,
                            stage: format!("Writing tags ({}/{})", i + 1, total),
                            encoder: None,
                        });
                        let it = item.clone();
                        let token = signals.cancel.clone();
                        tokio::task::spawn_blocking(move || {
                            goop_metadata::write_item(&it, backup, &|| token.is_cancelled())
                        })
                        .await
                            .map_err(|e| GoopError::Queue(e.to_string()))?
                            .map_err(GoopError::from)?;
                    }
                    s.emit_progress(ProgressEvent {
                        job_id: id,
                        percent: 100.0,
                        eta_secs: None,
                        speed_hr: None,
                        stage: "Done".into(),
                        encoder: None,
                    });
                    // A single edit reveals the file; a batch reveals the
                    // containing folder with a file-count.
                    let (output_path, result_kind, file_count) = if items.len() == 1 {
                        (Some(items[0].path.clone()), ResultKind::File, 1u32)
                    } else {
                        let folder = items.first().and_then(|it| {
                            std::path::Path::new(&it.path)
                                .parent()
                                .map(|p| p.to_string_lossy().into_owned())
                        });
                        (folder, ResultKind::Folder, items.len() as u32)
                    };
                    Ok(JobResult {
                        video_attempt: None,
                        track_execution: None,
                        audio_execution: None,
                        video_execution: None,
                        video_track_execution: None,
                        image_metadata_execution: None,
                        compression_execution: None,
                        image_alpha_execution: None,
                        source_bytes: None,
                        target_bytes: None,
                        reencoded: None,
                        output_path,
                        bytes: None,
                        duration_ms: started.elapsed().as_millis() as u64,
                        result_kind,
                        file_count,
                        files: None,
                    })
                })
            });

            // Image + Metadata jobs reuse `convert_concurrency` for now: all
            // are CPU/IO-bound, in-process pure-Rust work with similar resource
            // characteristics. A dedicated `image_concurrency` Settings field
            // can land later if user feedback suggests image ops need a
            // distinct budget (e.g. RAW decoding is heavier than typical
            // convert jobs).
            let scheduler = Scheduler::with_pids_and_completion(
                store.clone(),
                sink.clone(),
                settings.extract_concurrency,
                settings.convert_concurrency,
                1,
                settings.convert_concurrency,
                settings.convert_concurrency,
                extract_worker,
                convert_worker,
                pdf_worker,
                image_worker,
                metadata_worker,
                pid_registry,
                Some(Arc::new(|job| Box::pin(async move {
                    tokio::task::spawn_blocking(move || goop_extractor::recovery::cleanup_completed_recovery(&job))
                        .await.map_err(|e| goop_core::GoopError::Queue(e.to_string()))?
                }))),
            );
            // Tauri's setup closure runs synchronously outside a Tokio context,
            // so spawn the worker loops on Tauri's own async runtime.
            let s_extract = scheduler.clone();
            tauri::async_runtime::spawn(async move {
                s_extract.run_kind(goop_core::JobKind::Extract).await
            });
            let s_convert = scheduler.clone();
            tauri::async_runtime::spawn(async move {
                s_convert.run_kind(goop_core::JobKind::Convert).await
            });
            let s_pdf = scheduler.clone();
            tauri::async_runtime::spawn(
                async move { s_pdf.run_kind(goop_core::JobKind::Pdf).await },
            );
            let s_image = scheduler.clone();
            tauri::async_runtime::spawn(async move {
                s_image.run_kind(goop_core::JobKind::Image).await
            });
            let s_metadata = scheduler.clone();
            tauri::async_runtime::spawn(async move {
                s_metadata.run_kind(goop_core::JobKind::Metadata).await
            });

            // Which sidecar builds this session is running. Off the critical
            // path — each one is a subprocess spawn — but early, so it lands
            // near the top of the day's file rather than after the first
            // failure it would have explained.
            {
                let r = resolver.clone();
                tauri::async_runtime::spawn(async move {
                    logging::log_sidecar_versions(&r).await;
                });
            }

            // Daily yt-dlp freshness check, on the coordinator built above.
            {
                // Deliberately after a delay: launch already contends for disk
                // and network (window, webview, sidecar version reads), and
                // nothing here is urgent enough to join that queue.
                let coord = yt_dlp_updates.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    coord.check_if_due(ytdlp_auto_update::now_ms()).await;
                });
            }

            let thumbs = ThumbnailService::new(gpath::data_dir(), gs_resource_dir.clone());
            goop_converter::preview::cleanup_stale_sessions(&gpath::data_dir().join("previews"))?;
            app.manage(goop_converter::preview::PreviewService::new(gpath::data_dir().join("previews")));
            app.manage(AppState {
                resolver,
                store,
                yt_dlp_updates,
                instance_guard,
                scheduler,
                settings: settings_shared,
                settings_path,
                thumbs,
                encoders,
                hw_enabled,
                tessdata_user_dir,
                tessdata_bundled_dir,
                torbox_hosters: tokio::sync::OnceCell::new(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            performance::performance_status,
            performance::performance_ready,
            performance::responsiveness_status,
            performance::responsiveness_ready,
            performance::responsiveness_control_ready,
            performance::responsiveness_action_ready,
            performance::responsiveness_write_component,
            commands::preview::begin_preview_session,
            commands::preview::release_preview_session,
            commands::preview::generate_preview,
            commands::preview::preview_eligibility,
            commands::preview::cancel_preview,
            commands::convert::convert_probe,
            commands::convert::convert_capabilities,
            commands::convert::convert_inspect,
            commands::convert::convert_video_plan,
            commands::convert::convert_audio_plan,
            commands::convert::convert_from_file,
            commands::extract::extract_probe,
            commands::extract::extract_from_url,
            commands::queue::queue_list,
            commands::queue::queue_reviewable_publication_ids,
            commands::queue::queue_review_publication,
            commands::queue::queue_recover_publication,
            commands::queue::queue_cancel,
            commands::queue::queue_cancel_many,
            commands::queue::queue_pause,
            commands::queue::queue_resume,
            commands::queue::queue_retry,
            commands::queue::queue_reorder,
            commands::queue::queue_move_to_top,
            commands::queue::queue_clear_completed,
            commands::queue::queue_completed_since,
            commands::queue::queue_reveal,
            commands::queue::output_open,
            commands::handoff::handoff_resolve,
            commands::sidecar::sidecar_status,
            commands::sidecar::sidecar_update_yt_dlp,
            commands::sidecar::sidecar_update_gallery_dl,
            commands::sidecar::sidecar_yt_dlp_version,
            commands::sidecar::sidecar_gallery_dl_version,
            commands::sidecar::sidecar_ffmpeg_version,
            commands::sidecar::sidecar_ghostscript_version,
            commands::sidecar::sidecar_mutool_version,
            commands::sidecar::sidecar_tesseract_version,
            commands::sidecar::sidecar_tessdata_installed,
            commands::sidecar::sidecar_tessdata_available,
            commands::sidecar::sidecar_tessdata_download,
            commands::sidecar::sidecar_tessdata_remove,
            commands::system::system_os_version,
            commands::settings::settings_get,
            commands::settings::settings_set,
            commands::settings::open_logs_folder,
            commands::preset::preset_list,
            commands::preset::preset_save,
            commands::preset::preset_import,
            commands::preset::preset_delete,
            commands::update::check_for_update,
            commands::update::download_update,
            commands::update::open_releases_page,
            commands::update::open_about_link,
            commands::pdf::pdf_probe,
            commands::pdf::pdf_run,
            commands::pdf::pdf_page_thumbs,
            commands::pdf::recognize_peek_text,
            commands::image::image_run,
            commands::image::image_decoders,
            commands::metadata::metadata_read,
            commands::metadata::metadata_run,
            commands::metadata::metadata_same_files,
            commands::history::history_list,
            commands::history::history_counts,
            commands::thumbnail::thumbnail_get,
            commands::file::file_move_to_trash,
            commands::file::job_forget,
            commands::file::job_forget_many,
        ])
        .build(context);
    match result {
        // `build` + `run(callback)` rather than plain `run()`, solely to get
        // the `Exit` event. `tao`'s event loop ends in `process::exit` on
        // both shipped platforms, which runs no destructors — so nothing
        // drops the log guard on a normal quit and the flush-on-drop that
        // `tracing-appender` documents never fires. The worker flushes after
        // each batch it drains, so this is about the tail rather than the
        // whole file, but the tail is the part that says what went wrong.
        Ok(app) => app.run(|app, event| {
            let cleanup = app
                .state::<performance::ResponsivenessState>()
                .cleanup_request();
            if should_start_responsiveness_cleanup(cleanup.is_some(), &event) {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(finish_responsiveness_cleanup(
                    app_handle,
                    cleanup.expect("cleanup request disappeared after readiness check"),
                ));
            }
            if matches!(event, tauri::RunEvent::Exit) {
                logging::flush();
            }
        }),
        Err(error) => {
            eprintln!("error while running tauri application: {error}");
            tracing::error!(%error, "failed to start");
            logging::flush();
        }
    }
}

/// The files and backup choice of a queued tag save of either kind. A payload
/// this build can't read, or a checked save missing a read, fails before any
/// file is touched.
fn metadata_batch(
    payload: serde_json::Value,
) -> Result<(Vec<goop_core::MetadataWriteItem>, bool), GoopError> {
    serde_json::from_value::<MetadataOperation>(payload)
        .map_err(|e| GoopError::Queue(format!("bad metadata payload: {e}")))?
        .into_batch()
}

/// Checks a tag-save batch against its files before any is written, so a
/// batch whose file changed after the user read it writes nothing.
/// Each write checks its file again under the writer's lock.
async fn check_metadata_batch(items: Vec<goop_core::MetadataWriteItem>) -> Result<(), GoopError> {
    tokio::task::spawn_blocking(move || goop_metadata::check_items(&items))
        .await
        .map_err(|e| GoopError::Queue(e.to_string()))?
        .map_err(GoopError::from)
}

#[cfg(test)]
mod metadata_batch_tests {
    use super::*;
    use goop_core::{AudioTags, CoverArtOp, ExpectedTags, JobKind, MetadataWriteItem};

    fn never() -> bool {
        false
    }

    fn view_of(path: &std::path::Path) -> ExpectedTags {
        let (shown, _cover, raw) = goop_metadata::audio::read_audio(path).unwrap();
        ExpectedTags {
            shown,
            stored: raw.into_iter().filter(|t| t.group == "Tags").collect(),
        }
    }

    fn titled(title: &str) -> AudioTags {
        AudioTags {
            title: Some(title.into()),
            ..Default::default()
        }
    }

    fn save(
        path: &std::path::Path,
        title: &str,
        expected: Option<ExpectedTags>,
    ) -> MetadataWriteItem {
        MetadataWriteItem {
            path: path.to_string_lossy().into_owned(),
            audio: titled(title),
            cover_art: CoverArtOp::Keep,
            expected,
        }
    }

    #[tokio::test]
    async fn a_batch_with_a_changed_file_is_refused_with_the_sentence() {
        let dir = tempfile::tempdir().unwrap();
        let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../crates/goop-metadata/tests/fixtures/silent.mp3");
        let a = dir.path().join("a.mp3");
        let b = dir.path().join("b.mp3");
        std::fs::copy(&fixture, &a).unwrap();
        std::fs::copy(&fixture, &b).unwrap();
        for path in [&a, &b] {
            goop_metadata::write_item(&save(path, "Shown", None), false, &never).unwrap();
        }
        let shown = view_of(&a);
        let batch = vec![
            save(&a, "A mine", Some(shown.clone())),
            save(&b, "B mine", Some(shown)),
        ];
        check_metadata_batch(batch.clone()).await.unwrap();

        goop_metadata::write_item(&save(&b, "Newer", None), false, &never).unwrap();
        let refused = check_metadata_batch(batch).await.unwrap_err();
        assert!(
            matches!(refused, GoopError::InvalidRequest(_)),
            "{refused:?}"
        );
        assert_eq!(
            refused.user_message(),
            "The tags in b.mp3 changed after you opened it, so Goop didn't save over them. \
             Open it again and redo your edit."
        );
    }

    /// The payload type of the released 0.3.12 (`f95e1ce`): one variant, and
    /// items without `expected`.
    #[derive(Debug, serde::Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    #[allow(dead_code)]
    enum ReleasedOperation {
        Write {
            items: Vec<ReleasedItem>,
            backup: bool,
        },
    }

    #[derive(Debug, serde::Deserialize)]
    #[allow(dead_code)]
    struct ReleasedItem {
        path: String,
        audio: AudioTags,
        cover_art: CoverArtOp,
    }

    fn checked(path: &std::path::Path) -> MetadataWriteItem {
        save(
            path,
            "Mine",
            Some(ExpectedTags {
                shown: titled("Shown"),
                stored: Vec::new(),
            }),
        )
    }

    #[test]
    fn a_checked_save_survives_a_restart_and_only_this_build_reads_it() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("queue.db");
        let song = dir.path().join("a.flac");
        let op = MetadataOperation::CheckedWrite {
            items: vec![checked(&song)],
            backup: false,
        };
        let job = commands::metadata::metadata_job(&op).unwrap();
        QueueStore::open(&db).unwrap().insert(&job).unwrap();

        // A restart: open the queue again and reconcile it as startup does.
        let store = QueueStore::open(&db).unwrap();
        store.reconcile().unwrap();
        let queued = store
            .next_queued(&JobKind::Metadata, i64::MAX)
            .unwrap()
            .expect("the save is still queued");
        assert_eq!(queued.id, job.id);
        assert_eq!(queued.payload["kind"], serde_json::json!("checked_write"));

        let released = serde_json::from_value::<ReleasedOperation>(queued.payload.clone());
        assert!(released.is_err(), "0.3.12 must refuse it: {released:?}");
        let (items, backup) = metadata_batch(queued.payload).unwrap();
        assert_eq!((items, backup), (vec![checked(&song)], false));
    }

    #[test]
    fn the_worker_reads_a_legacy_save_and_refuses_a_checked_one_missing_its_read() {
        let song = std::path::Path::new("/music/a.flac");
        let legacy = serde_json::json!({
            "kind": "write",
            "items": [{ "path": "/music/a.flac", "audio": { "title": "Mine" }, "cover_art": { "kind": "keep" } }],
            "backup": true,
        });
        let (items, backup) = metadata_batch(legacy).unwrap();
        assert_eq!((items, backup), (vec![save(song, "Mine", None)], true));

        let missing = serde_json::to_value(MetadataOperation::CheckedWrite {
            items: vec![checked(song), save(song, "Mine", None)],
            backup: false,
        })
        .unwrap();
        match metadata_batch(missing) {
            Err(GoopError::Queue(message)) => {
                assert!(message.starts_with("bad metadata payload"), "{message}")
            }
            other => panic!("expected a bad payload, got {other:?}"),
        }
    }
}

#[cfg(test)]
mod explicit_engine_path_tests {
    use super::*;

    fn request(extra: serde_json::Value) -> ConvertRequest {
        let mut value = serde_json::json!({
            "input_path": "source.wav",
            "output_path": "converted.mp3",
            "target": "mp3",
            "quality_preset": null,
            "resolution_cap": null,
            "gif_options": null,
            "compress_mode": null,
            "batch_id": null,
            "metadata_policy": null,
            "subtitle": null,
            "image_options": null,
            "video_options": null,
            "audio_options": null
        });
        value
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().expect("test override object").clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn explicit_audio_and_video_use_fresh_engine_admission_but_automatic_does_not() {
        assert!(!uses_explicit_engine_path(&request(serde_json::json!({}))));
        assert!(uses_explicit_engine_path(&request(serde_json::json!({
            "audio_options": {"kind": "copy"}
        }))));
        assert!(uses_explicit_engine_path(&request(serde_json::json!({
            "target": "mp4",
            "video_options": {"kind": "copy"}
        }))));
    }

    #[test]
    fn responsiveness_window_configuration_is_inert_isolated_and_cleanup_only() {
        let main = tauri::utils::config::WindowConfig {
            label: "main".to_owned(),
            title: "Goop".to_owned(),
            width: 1200.0,
            min_width: Some(900.0),
            ..Default::default()
        };
        let mut windows = vec![main];
        let original = windows.clone();

        configure_responsiveness_windows(&mut windows, None, false).unwrap();
        assert_eq!(windows, original);
        assert_eq!(deferred_main_window(&windows, None), Ok(None));

        let identifier = [7; 16];
        assert!(deferred_main_window(&windows, Some(identifier)).is_err());
        configure_responsiveness_windows(&mut windows, Some(identifier), false).unwrap();
        let deferred = tauri::utils::config::WindowConfig {
            create: false,
            data_store_identifier: Some(identifier),
            ..original[0].clone()
        };
        assert_eq!(windows, vec![deferred.clone()]);
        assert_eq!(
            deferred_main_window(&windows, Some(identifier)),
            Ok(Some((deferred, identifier)))
        );
        assert!(deferred_main_window(&windows, Some([8; 16])).is_err());
        assert!(configure_responsiveness_windows(&mut windows, Some([8; 16]), false).is_err());

        configure_responsiveness_windows(&mut windows, None, true).unwrap();
        assert_eq!(windows.len(), 1);
        assert!(windows[0].create);
        assert!(!windows[0].visible);
        assert_eq!(windows[0].data_store_identifier, None);
        assert!(matches!(
            &windows[0].url,
            tauri::WebviewUrl::External(url) if url.as_str() == "about:blank"
        ));
    }

    #[test]
    fn responsiveness_cleanup_waits_for_the_running_event_loop() {
        assert!(!should_start_responsiveness_cleanup(
            false,
            &tauri::RunEvent::Ready
        ));
        assert!(!should_start_responsiveness_cleanup(
            true,
            &tauri::RunEvent::Resumed
        ));
        assert!(!should_start_responsiveness_cleanup(
            true,
            &tauri::RunEvent::Exit
        ));
        assert!(should_start_responsiveness_cleanup(
            true,
            &tauri::RunEvent::Ready
        ));
    }

    #[test]
    fn responsiveness_macos_version_gate_is_inert_when_disabled_and_requires_14() {
        let mut queried = false;
        assert!(validate_macos_version_for_responsiveness(false, false, || {
            queried = true;
            Err("must not run".to_owned())
        })
        .is_ok());
        assert!(!queried);

        assert!(
            validate_macos_version_for_responsiveness(true, false, || Ok("13.6.9".to_owned()))
                .is_err()
        );
        assert!(
            validate_macos_version_for_responsiveness(true, false, || Ok("14.0".to_owned()))
                .is_ok()
        );
        assert!(
            validate_macos_version_for_responsiveness(true, false, || Ok("15".to_owned())).is_ok()
        );
        assert!(
            validate_macos_version_for_responsiveness(true, false, || Ok("14beta".to_owned()))
                .is_err()
        );
        assert!(
            validate_macos_version_for_responsiveness(false, true, || Ok("13.7".to_owned()))
                .is_err()
        );
        assert!(
            validate_macos_version_for_responsiveness(false, true, || Ok("14.0".to_owned()))
                .is_ok()
        );
    }
}
