import SettingsPreview from "@/features/preview/SettingsPreview";
import InspectorPlayer, { useMediaPlayerEnabled } from "@/features/player/InspectorPlayer";
import WorkspaceFrame from "@/components/workspace/WorkspaceFrame";
import WorkspaceInspector from "@/components/workspace/WorkspaceInspector";
import WorkspaceList from "@/components/workspace/WorkspaceList";
import SourceRow, { sourceName } from "@/features/workspace/SourceRow";
import {
  newIdentity,
  reconcileSubmitted,
  type SubmissionReceipt,
} from "@/features/workspace/entries";
import { useSourceInspections, PROBING } from "@/hooks/useSourceInspections";
import { WorkspaceDraftProvider } from "@/store/workspaceDrafts";
import { claimWorkspaceFilePicker } from "@/store/workspaceDrafts";
import { chooseLastPdf } from "@/store/pdfSelection";
import { usePdfOperationReset } from "@/features/pdf/usePdfOperationReset";
import { forgetWorkspaceSource } from "@/store/workspaceDrafts";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import { clearWorkspaceDraftSlots } from "@/store/workspaceDrafts";
import { useCallback, useEffect, useRef, useState } from "react";
import { handoffOutcome, intakeHandoff, readHandoff } from "@/features/workspace/handoff";
import { batchKind, kindCounts, kindScope, targetScope, type ApplyScopeAction } from "@/features/workspace/batchScope";
import { batchResetSource, batchState, newBatchStampId, stampEntries } from "@/features/workspace/batchStamp";
import { applyButtonLabel, applyOutcome, applyTooltip, compressSettingsLine, FIX_SELECTED_FIRST, mediaDestination, noPresetTarget, presetOutcome, sourceCounts, WAIT_FOR_INSPECTION } from "@/features/workspace/batchCopy";
import WorkspaceOutputSummary from "@/features/workspace/WorkspaceOutputSummary";
import BatchInspectorStatus from "@/features/workspace/BatchInspectorStatus";
import { OutcomeStatus, useOutcomeStatus } from "@/features/workspace/OutcomeStatus";
import { useLocation, useNavigate } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import DropZone from "@/features/convert/DropZone";
import { compressionProblem } from "@/features/workspace/readiness";
import {
  CompressSettingsPanel,
  defaultMode,
} from "@/features/compress/CompressFileRow";
import type { CompressRowOptions } from "@/features/compress/CompressFileRow";
import { compressDraftSlots } from "@/features/compress/CompressControls";
import CompressActionBar from "@/features/compress/CompressActionBar";
import type { CompressFileEntry } from "@/features/compress/CompressActionBar";
import PresetChips from "@/features/presets/PresetChips";
import PdfFlow from "@/features/pdf/PdfFlow";
import { useAppStore } from "@/store/appStore";
import type { CompressMode, MetadataPolicy, Preset, TargetFormat } from "@/types";
import { metadataPolicyProblem } from "@/features/metadata/MetadataPolicyControl";

function dirname(p: string): string {
  const normalized = p.replace(/\\/g, "/");
  const last = normalized.lastIndexOf("/");
  return last > 0 ? normalized.slice(0, last) : ".";
}

function isPdf(p: string): boolean {
  return p.toLowerCase().endsWith(".pdf");
}

/**
 * Guess the target format from a file extension. Compress keeps the source
 * format — this is just for the output filename. The backend verifies.
 */
function targetFromPath(path: string): TargetFormat {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, TargetFormat> = {
    mp4: "mp4",
    m4v: "mp4",
    mkv: "mkv",
    webm: "webm",
    avi: "avi",
    mov: "mov",
    mp3: "mp3",
    m4a: "m4a",
    opus: "opus",
    wav: "wav",
    flac: "flac",
    ogg: "ogg",
    aac: "aac",
    png: "png",
    jpg: "jpeg",
    jpeg: "jpeg",
    webp: "webp",
    bmp: "bmp",
    tiff: "tiff",
    tif: "tiff",
    avif: "avif",
    jxl: "jpeg_xl",
  };
  return map[ext] ?? "mp4";
}

function CompressPage() {
  const location = useLocation();
  const nav = useNavigate();
  const [files, setFiles] = useWorkspaceDraftState<CompressFileEntry[]>(
    "CompressPage.files",
    [],
  );
  const [pdfs, setPdfs] = useWorkspaceDraftState<string[]>(
    "CompressPage.pdfs",
    [],
  );
  usePdfOperationReset("compress", pdfs);
  const [selectedId, setSelectedId] = useWorkspaceDraftState<string | null>(
    "CompressPage.selectedId",
    null,
  );
  const { byId, retry } = useSourceInspections(files);
  const policy =
    useAppStore((s) => s.settings?.default_metadata_policy) ?? "preserve";
  useEffect(() => {
    if (files.some((f) => !f.id))
      setFiles((previous) =>
        previous.map((f) => (f.id ? f : { ...f, ...newIdentity() })),
      );
  }, [files, setFiles]);
  const selected = files.find((f) => f.id === selectedId) ?? files[0];
  const selectedState = byId[selected?.id ?? ""] ?? PROBING;
  const mediaPlayerEnabled = useMediaPlayerEnabled();
  useEffect(() => {
    if (selected?.id !== selectedId) setSelectedId(selected?.id ?? null);
  }, [selected?.id, selectedId, setSelectedId]);
  useEffect(() => {
    setFiles((previous) => {
      let changed = false;
      const next = previous.map((f) => {
        const state = byId[f.id ?? ""];
        if (f.optionsReady || state?.phase !== "ready") return f;
        changed = true;
        return {
          ...f,
          revision: (f.revision ?? 0) + 1,
          optionsReady: true,
          mode: defaultMode(state.capabilities.compression),
        };
      });
      return changed ? next : previous;
    });
  }, [byId, setFiles]);
  const onSettled = useCallback(
    (success: SubmissionReceipt[]) => {
      let removed: string[] = [];
      setFiles((previous) => {
        const next = reconcileSubmitted(previous, success);
        removed = previous
          .filter((f) => !next.some((n) => n.id === f.id))
          .map((f) => f.path);
        return next;
      });
      removed.forEach((path) => forgetWorkspaceSource("compress", path));
    },
    [setFiles],
  );

  const addPaths = useCallback(
    (paths: string[]) => {
      const pdfPaths = paths.filter(isPdf);
      const mediaPaths = paths.filter((p) => !isPdf(p));
      chooseLastPdf("compress", pdfPaths);
      if (pdfPaths.length > 0) {
        setPdfs((prev) => {
          const existing = new Set(prev);
          return [...prev, ...pdfPaths.filter((p) => !existing.has(p))];
        });
      }
      if (mediaPaths.length > 0) {
        setFiles((prev) => {
          const existing = new Set(prev.map((f) => f.path));
          const fresh: CompressFileEntry[] = mediaPaths
            .filter((p) => !existing.has(p))
            .map((p) => ({
              ...newIdentity(),
              path: p,
              target: targetFromPath(p),
              sourceDir: dirname(p),
              mode: { kind: "quality", value: 75 },
              metadataPolicy: policy,
            }));
          return [...prev, ...fresh];
        });
      }
    },
    [policy, setFiles, setPdfs],
  );

  // A handoff's files join the drafts; nothing is queued.
  useEffect(() => {
    if (consumedEntry.current === location.key) return;
    const handoff = readHandoff(location.state, "compress");
    if (!handoff) return;
    const intake = intakeHandoff(files, pdfs, handoff.items, (path): CompressFileEntry => ({
      ...newIdentity(), path, target: targetFromPath(path), sourceDir: dirname(path),
      mode: {kind:"quality",value:75},
      metadataPolicy: policy,
    }));
    setFiles(intake.rows);
    setPdfs(intake.pdfs);
    chooseLastPdf("compress", handoff.items.map(item => item.path).filter(isPdf));
    if (intake.selectId) setSelectedId(intake.selectId);
    setHandoffNote(handoffOutcome("compress", intake.added, intake.existing, handoff.skipped));
    consumedEntry.current = location.key;
    nav(location.pathname, {replace:true,state:null});
  }, [location, nav, files, pdfs, policy, setFiles, setPdfs, setSelectedId]);

  // Partial text is still a newer edit, even before blur commits request fields.
  const handleDraftEdit = useCallback(
    (id: string) => {
      setFiles((previous) =>
        previous.map((file) =>
          file.id === id
            ? { ...file, revision: (file.revision ?? 0) + 1 }
            : file,
        ),
      );
    },
    [setFiles],
  );

  const handleOptionsChange = useCallback(
    (id: string, opts: CompressRowOptions) => {
      setFiles((prev) =>
        prev.map((f) =>
          f.id === id
            ? {
                ...f,
                revision: (f.revision ?? 0) + 1,
                mode: opts.mode,
                metadataPolicy: opts.metadataPolicy,
                optionsReady: true,
              }
            : f,
        ),
      );
    },
    [setFiles],
  );

  const handleRemove = useCallback(
    (path: string) => {
      const index = files.findIndex((f) => f.path === path);
      if (files[index]?.id === selectedId)
        setSelectedId(files[index + 1]?.id ?? files[index - 1]?.id ?? null);
      forgetWorkspaceSource("compress", path);
      setFiles((prev) => prev.filter((f) => f.path !== path));
    },
    [files, selectedId, setSelectedId, setFiles],
  );

  const [applicationError, setApplicationError] = useState<string | null>(null);
  const [applicationStatus, setApplicationStatus] = useOutcomeStatus(files.map(file => file.id ?? file.path).join("\n"));
  // A handoff's status line is announced after its rows render, so it
  // describes the list it was added to.
  const [handoffNote, setHandoffNote] = useState<string | null>(null);
  const consumedEntry = useRef<string | null>(null);
  useEffect(() => {
    if (handoffNote === null) return;
    setApplicationStatus(handoffNote);
    setHandoffNote(null);
  }, [handoffNote, setApplicationStatus]);
  const refuse = (message: string) => { setApplicationError(message); setApplicationStatus(null); };
  // Validate every row in scope before changing any; rows outside it are
  // returned untouched. Without an explicit target each row keeps its own
  // format: compression settings never change what a file is.
  const applyCompressionToScope = (
    settings: { mode: CompressMode; metadataPolicy: MetadataPolicy; target?: TargetFormat },
    scope: { ids: ReadonlySet<string>; stamp: { id: string; label: string } },
  ): boolean => {
    const inScope = (file: CompressFileEntry) => file.id !== undefined && scope.ids.has(file.id);
    const next = files.map((file) => !inScope(file) ? file : {
      ...file,
      revision: (file.revision ?? 0) + 1,
      mode: settings.mode,
      target: settings.target ?? file.target,
      metadataPolicy: settings.metadataPolicy,
      optionsReady: true,
    });
    const incompatible = next.filter(inScope).flatMap((file) => {
      const state = byId[file.id ?? ""] ?? PROBING;
      const compression = compressionProblem(file.mode, state, file.target);
      const metadata = state.phase === "ready" && state.probe.source_kind === "image"
        ? metadataPolicyProblem(
            file.metadataPolicy ?? "preserve",
            state.capabilities.targets.find((candidate) => candidate.target === file.target)?.image_metadata,
            "rgb_reencode",
          )
        : null;
      const problem = compression ?? metadata;
      return problem ? [`${sourceName(file.path)}: ${problem}`] : [];
    });
    if (incompatible.length) {
      refuse(`Settings were not applied. ${incompatible.join(" ")}`);
      return false;
    }
    setApplicationError(null);
    // An unfinished Target size edit would outlive a mode it already matches.
    // Under another mode the text is only the tab's memory, so it stays.
    if (settings.mode.kind === "target_size_bytes") {
      files.filter(inScope).forEach(file => clearWorkspaceDraftSlots("compress", ["source", file.path], compressDraftSlots));
    }
    setFiles(stampEntries(next, scope.ids, scope.stamp));
    return true;
  };
  // A preset applies to the files whose capabilities admit its format.
  const applyPreset = (preset: Preset) => {
    if (preset.image_options) { refuse("Image settings cannot be applied in Compress. Use Convert for JPEG quality and dimensions."); return; }
    if (!preset.compress_mode) return;
    const scope = targetScope(files, byId, preset.target);
    if (scope.pending) { refuse(WAIT_FOR_INSPECTION); return; }
    if (scope.ids.length === 0) { refuse(noPresetTarget(preset.target)); return; }
    const label = preset.name || "a preset";
    const applied = applyCompressionToScope(
      { mode: preset.compress_mode, metadataPolicy: preset.metadata_policy ?? "preserve", target: preset.target },
      { ids: new Set(scope.ids), stamp: { id: newBatchStampId(), label } },
    );
    if (applied) setApplicationStatus(presetOutcome(label, kindCounts(scope.ids, byId), scope.kept));
  };

  const handleBrowse = useCallback(async () => {
    const picked = await open({
      multiple: true,
      title: "Select files to compress",
    });
    if (picked) {
      const paths = Array.isArray(picked) ? picked : [picked];
      addPaths(paths.filter((p): p is string => typeof p === "string"));
    }
  }, [addPaths]);

  // Phase H: Cmd+O increments `pendingFilePicker`. Only fire when this
  // page is the active route — guards against double-fire if a future
  // animated route transition keeps both Convert and Compress mounted
  // briefly.
  const pickerToken = useAppStore((s) => s.pendingFilePicker);
  useEffect(() => {
    if (
      pickerToken > 0 &&
      location.pathname.startsWith("/compress") &&
      claimWorkspaceFilePicker(pickerToken)
    ) {
      void handleBrowse();
    }
  }, [pickerToken, handleBrowse, location.pathname]);

  const problems = files.map((f) => {
    const state = byId[f.id ?? ""] ?? PROBING;
    if (f.imageOptions) return "Image settings cannot be used in Compress.";
    const compression = compressionProblem(f.mode, state, f.target);
    if (compression) return compression;
    if (state.phase === "ready" && state.probe.source_kind === "image") {
      const imageMetadata = state.capabilities.targets.find(c => c.target === f.target)?.image_metadata;
      return metadataPolicyProblem(f.metadataPolicy ?? "preserve", imageMetadata, "rgb_reencode");
    }
    return null;
  });
  const blocked = problems.some(Boolean) || files.some((f) => !f.optionsReady);
  const selectedIndex = selected ? files.indexOf(selected) : -1;
  const kind = batchKind(byId[selected?.id ?? ""]);
  // Compress has no settings for subtitle files, so there is nothing to apply.
  const selectedKind = kind === "subtitle" ? null : kind;
  const applyScope = selectedKind ? kindScope(files, byId, selectedKind) : null;
  // Only the source row's own problems block Apply; applying may fix the others.
  const selectedProblem = selectedIndex < 0 ? null : problems[selectedIndex] ?? null;
  const applySelectedToKind = () => {
    if (!selected?.id || !selectedKind || !applyScope || applyScope.pending || selectedProblem) return;
    const applied = applyCompressionToScope(
      { mode: selected.mode, metadataPolicy: selected.metadataPolicy ?? "preserve" },
      { ids: new Set(applyScope.ids), stamp: { id: newBatchStampId(), label: sourceName(selected.path) } },
    );
    if (applied) setApplicationStatus(applyOutcome(applyScope.ids.length, selectedKind, applyScope.kept));
  };
  const applyLabel = selected && selectedKind && applyScope
    ? applyButtonLabel(selectedKind, applyScope.ids.length, files.length, applyScope.pending)
    : null;
  const applyScopeAction: ApplyScopeAction | null = applyLabel && selected && selectedKind && applyScope ? {
    label: applyLabel,
    title: applyTooltip(sourceName(selected.path), selectedKind, applyScope.ids.length === files.length),
    disabledReason: applyScope.pending ? WAIT_FOR_INSPECTION : selectedProblem ? FIX_SELECTED_FIRST : null,
    onApply: applySelectedToKind,
  } : null;
  const selectedBatchState = selected ? batchState(selected) : null;
  const resetSource = selected && selectedBatchState === "edited" ? batchResetSource(selected, files) : null;
  // Copies an unedited batch member's compression back onto this row alone.
  const restoreBatchSettings = () => {
    if (!selected?.id || !selected.batch || !resetSource) return false;
    const restored = applyCompressionToScope(
      { mode: resetSource.mode, metadataPolicy: resetSource.metadataPolicy ?? "preserve" },
      { ids: new Set([selected.id]), stamp: { id: selected.batch.id, label: selected.batch.label } },
    );
    if (restored) setApplicationStatus(null);
    return restored;
  };
  const settled = (file: CompressFileEntry) => file.optionsReady === true && byId[file.id ?? ""]?.phase === "ready";
  // The action bar owns this choice; both read the same draft.
  const [outputFolder] = useWorkspaceDraftState<string | null>("CompressActionBar.overrideDir", null);
  return (
    <WorkspaceFrame
      title="Compress"
      description="Smaller files, with settings that fit the source."
      toolbar={
        <button
          type="button"
          onClick={() => void handleBrowse()}
          className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-fg"
        >
          Add files
        </button>
      }
      outputSummary={
        <WorkspaceOutputSummary
          scope={sourceCounts(files.length, pdfs.length)}
          destination={mediaDestination(files.length, outputFolder)}
          hasPdfs={pdfs.length > 0}
        />
      }
      inspector={
        <WorkspaceInspector
          media={mediaPlayerEnabled ? <InspectorPlayer path={selected?.path ?? null} state={selectedState} /> : undefined}
          title="Compression"
          description={
            selected ? (
              <BatchInspectorStatus
                name={sourceName(selected.path)}
                state={selectedBatchState}
                label={selected.batch?.label ?? ""}
                onRestore={resetSource ? restoreBatchSettings : null}
              />
            ) : "Select a source to get started."
          }
          actions={<>
            <CompressActionBar
              files={files}
              presetSource={selected}
              disabled={blocked}
              onEnqueued={() => {}}
              onSettled={onSettled}
              applyScope={applyScopeAction}
            />
            <OutcomeStatus outcome={applicationStatus} />
          </>}
        >
          {selected &&
          selectedState.phase === "ready" &&
          selected.optionsReady ? (
            <WorkspaceDraftProvider scope={["source", selected.path]}>
              <p className="mb-3 text-xs text-fg-secondary">Output: {selected.target.toUpperCase()}</p>
              <CompressSettingsPanel
                target={selected.target}
                onDraftEdit={() => selected.id && handleDraftEdit(selected.id)}
                state={selectedState}
                mode={selected.mode}
                onChange={(mode) =>
                  selected.id && handleOptionsChange(selected.id, { mode, metadataPolicy: selected.metadataPolicy ?? "preserve" })
                }
                metadataPolicy={selected.metadataPolicy ?? "preserve"}
                onMetadataChange={(metadataPolicy) => selected.id && handleOptionsChange(selected.id, { mode: selected.mode, metadataPolicy })}
              />
              <SettingsPreview blockedReason={problems[files.indexOf(selected)]} request={{input_path:selected.path,target:selected.target,
                quality_preset:null,resolution_cap:null,compress_mode:selected.mode,
                metadata_policy:selected.metadataPolicy ?? "preserve",subtitle:null,gif_options:null}}/>
            </WorkspaceDraftProvider>
          ) : (
            <p className="text-sm text-fg-secondary">
              {selectedState.phase === "error"
                ? selectedState.message
                : selected
                  ? "Inspecting source…"
                  : "Add files or drop them into the source list."}
            </p>
          )}
          {applicationError && <p role="alert" className="mt-4 text-xs text-warning">{applicationError}</p>}
          {blocked && files.length > 0 && (
            <p className="mt-4 text-xs text-warning">
              Review the source list before starting. Every file needs supported
              settings.
            </p>
          )}
        </WorkspaceInspector>
      }
    >
      {files.length === 0 && pdfs.length === 0 && (
        <DropZone onFiles={addPaths}>
          <div className="px-4 py-5 text-sm text-fg-secondary">
            {files.length || pdfs.length
              ? "Drop more files here."
              : "Drop video, audio, images, or PDFs here."}{" "}
            <button
              type="button"
              onClick={() => void handleBrowse()}
              className="text-accent underline"
            >
              Pick from your computer
            </button>
          </div>
        </DropZone>
      )}
      <WorkspaceList label="Sources">
        <ul>
          {files.map((f, i) => (
            <SourceRow
              key={f.id ?? f.path}
              path={f.path}
              selected={f.id === selected?.id}
              state={byId[f.id ?? ""] ?? PROBING}
              problem={problems[i]}
              edited={f.submittedEdit}
              summary={settled(f) ? compressSettingsLine(f) : null}
              batchState={batchState(f)}
              onSelect={() => setSelectedId(f.id ?? null)}
              onRemove={() => handleRemove(f.path)}
              onRetry={() => f.id && retry(f.id)}
            />
          ))}
        </ul>
      </WorkspaceList>
      {pdfs.length > 0 && (
        <section aria-label="PDF operations" className="mt-4">
          <PdfFlow
            files={pdfs}
            onFilesChanged={(next) => {
              pdfs
                .filter((path) => !next.includes(path))
                .forEach((path) => forgetWorkspaceSource("compress", path));
              setPdfs(next);
            }}
            onDone={finished => setPdfs(current => current.filter(path => !finished.includes(path)))}
            defaultOp="compress"
          />
        </section>
      )}
      {files.length > 0 && (
        <div className="py-4">
          <PresetChips kind="compress" onApply={applyPreset} />
        </div>
      )}
      {(files.length > 0 || pdfs.length > 0) && (
        <DropZone compact onFiles={addPaths}>
          <div className="px-3 py-2 text-sm text-fg-secondary">
            Drop more files here.{" "}
            <button
              type="button"
              onClick={() => void handleBrowse()}
              className="text-accent underline"
            >
              Pick from your computer
            </button>
          </div>
        </DropZone>
      )}
    </WorkspaceFrame>
  );
}

export default withWorkspaceDrafts(CompressPage, "compress");
