import { cloneVideoOptions, videoOptionsError, videoRequestOptions, videoDraftSlots, type VideoDraftText } from "@/features/convert/videoOptions";
import {
  audioAvailability,
  audioDraftSlots,
  audioOptionsProblem,
  audioRequestOptions,
  audioSourceFacts,
  cloneAudioOptions,
  isAudioTarget,
} from "@/features/convert/audioOptions";
import { useAudioPlans, useVideoPlans } from "@/features/convert/useVideoPlan";
import { audioExecutionText, videoExecutionText } from "@/features/preview/outputSummary";
import SettingsPreview from "@/features/preview/SettingsPreview";
import RecognizeChip from "@/features/recognize/RecognizeChip";
import InspectorPlayer, { useMediaPlayerEnabled } from "@/features/player/InspectorPlayer";
import WorkspaceFrame from "@/components/workspace/WorkspaceFrame";
import WorkspaceInspector from "@/components/workspace/WorkspaceInspector";
import WorkspaceList from "@/components/workspace/WorkspaceList";
import SourceRow, { sourceName, type SourceRowResponsivenessAction } from "@/features/workspace/SourceRow";
import {
  newIdentity,
  reconcileSubmitted,
  type SubmissionReceipt,
} from "@/features/workspace/entries";
import { useSourceInspections, PROBING } from "@/hooks/useSourceInspections";
import { WorkspaceDraftProvider } from "@/store/workspaceDrafts";
import { claimWorkspaceFilePicker } from "@/store/workspaceDrafts";
import { chooseLastPdf, useSelectedPdf } from "@/store/pdfSelection";
import { usePdfOperationReset } from "@/features/pdf/usePdfOperationReset";
import { forgetWorkspaceSource } from "@/store/workspaceDrafts";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useWorkspaceDraftState } from "@/store/workspaceDrafts";
import { useCallback, useEffect, useRef, useState } from "react";
import { handoffOutcome, intakeHandoff, readHandoff } from "@/features/workspace/handoff";
import { batchKind, kindCounts, kindScope, targetScope, type ApplyScopeAction } from "@/features/workspace/batchScope";
import { batchResetSource, batchState, newBatchStampId, stampEntries } from "@/features/workspace/batchStamp";
import { applyButtonLabel, applyOutcome, applyTooltip, convertSettingsLine, FIX_SELECTED_FIRST, mediaDestination, noPresetTarget, outputBreakdown, presetOutcome, sourceCounts, WAIT_FOR_INSPECTION } from "@/features/workspace/batchCopy";
import WorkspaceOutputSummary from "@/features/workspace/WorkspaceOutputSummary";
import BatchInspectorStatus from "@/features/workspace/BatchInspectorStatus";
import { OutcomeStatus, useOutcomeStatus } from "@/features/workspace/OutcomeStatus";
import { useLocation, useNavigate } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import DropZone from "@/features/convert/DropZone";
import {
  ConvertSettingsPanel,
  defaultGifOptions,
} from "@/features/convert/FileRow";
import type { FileRowOptions } from "@/features/convert/FileRow";
import ConvertActionBar from "@/features/convert/ConvertActionBar";
import type { FileEntry } from "@/features/convert/ConvertActionBar";
import { cloneImageOptions, imageDraftProblem, imageDraftSlots, type ImageDraftText } from "@/features/convert/imageOptions";
import { gifDraftSlots } from "@/features/convert/GifOptionsPanel";
import { cloneImageAlphaPolicy } from "@/features/convert/imageAlphaPolicy";
import { useWorkspaceDraftEntries, clearWorkspaceDraftSlots } from "@/store/workspaceDrafts";
import { smartDefault } from "@/features/convert/TargetPicker";
import { conversionProblem } from "@/features/workspace/readiness";
import PresetChips from "@/features/presets/PresetChips";
import PdfFlow from "@/features/pdf/PdfFlow";
import {
  cloneTrackOptions,
  activeTrackRequestOptions,
  resolvedTrackOptions,
  selectedTrackChoice,
  trackOptionsAfterSourceReplacement,
  trackRequestOptions,
  trackSelectionProblem,
} from "@/features/convert/trackOptions";
import { restoredTracks } from "@/features/convert/restoreTracks";
import {
  resolvedVideoTrackOptions,
  videoTrackOptionsProblem,
  videoTrackPresetPolicyProblem,
  videoTrackOptionsFromPreset,
  videoTrackPolicyForPreset,
  cloneVideoTrackPolicyDraft,
  appliedVideoTrackState,
} from "@/features/convert/videoTrackOptions";

import { useAppStore } from "@/store/appStore";
import type { ImageColorPolicy, MetadataPolicy, Preset, TargetFormat } from "@/types";
import { metadataPolicyProblem } from "@/features/metadata/MetadataPolicyControl";
import { imageColorPolicyProblem } from "@/features/metadata/ImageColorPolicyControl";
import {
  acknowledgeResponsivenessVisible,
  cancelResponsivenessAction,
  claimResponsivenessAction,
  expectsResponsivenessAction,
  recordResponsivenessHandlerEnd,
  recordResponsivenessHandlerStart,
  responsivenessWorkloadCount,
} from "@/performance/responsivenessRuntime";

function dirname(p: string): string {
  const normalized = p.replace(/\\/g, "/");
  const last = normalized.lastIndexOf("/");
  return last > 0 ? normalized.slice(0, last) : ".";
}

function isPdf(p: string): boolean {
  return p.toLowerCase().endsWith(".pdf");
}

function newConvertRow(path: string): FileEntry {
  return {
    ...newIdentity(),
    path,
    target: "mp4" as TargetFormat,
    sourceDir: dirname(path),
    gifOptions: null,
    metadataPolicy: "preserve" as MetadataPolicy,
    imageColorPolicy: "preserve" as ImageColorPolicy,
    imageAlphaPolicy: null,
    subtitle: null,
    qualityPreset: null,
    resolutionCap: null,
  };
}

function ConvertPage() {
  const location = useLocation();
  const nav = useNavigate();
  const [files, setFiles] = useWorkspaceDraftState<FileEntry[]>(
    "ConvertPage.files",
    [],
  );
  const [pdfs, setPdfs] = useWorkspaceDraftState<string[]>(
    "ConvertPage.pdfs",
    [],
  );
  usePdfOperationReset("convert", pdfs);
  const selectedPdf = useSelectedPdf("convert", pdfs);
  const [selectedId, setSelectedId] = useWorkspaceDraftState<string | null>(
    "ConvertPage.selectedId",
    null,
  );
  const pendingResponsivenessAction = useRef<SourceRowResponsivenessAction | null>(null);
  const pendingBrowseAction = useRef<{ actionId: number; expectedCount: number } | null>(null);
  const { byId, retry } = useSourceInspections(files);
  const draftEntries = useWorkspaceDraftEntries();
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
  const [alphaDraftProblems, setAlphaDraftProblems] = useState<Record<string, string>>({});
  const handleAlphaValidityChange = useCallback((id: string, problem: string | null) => {
    setAlphaDraftProblems(previous => {
      if ((previous[id] ?? null) === problem) return previous;
      const next = {...previous};
      if (problem) next[id] = problem;
      else delete next[id];
      return next;
    });
  }, []);
  const withAudioInspection = (file: FileEntry) => {
    const state = byId[file.id ?? ""];
    if (state?.phase !== "ready") return file;
    const targetCapability = state.capabilities.targets.find(c => c.target === file.target);
    const audioSettings = targetCapability?.audio_settings;
    const trackSettings = targetCapability?.track_settings;
    const videoTrackSettings = targetCapability?.video_track_settings;
    const probe = state.probe;
    const sourceScopedOptions = trackOptionsAfterSourceReplacement(file.trackOptions, file.videoOptions ? videoTrackSettings : trackSettings);
    const videoTrackEnabled = file.videoTrackOptionsEnabled === true || sourceScopedOptions?.kind === "video" || file.pendingTrackPolicy?.kind === "video";
    const effectiveTrackOptions = file.videoOptions && videoTrackEnabled
      ? file.pendingTrackPolicy?.kind === "video"
        ? videoTrackOptionsFromPreset(file.pendingTrackPolicy, videoTrackSettings)
        : resolvedVideoTrackOptions(sourceScopedOptions, videoTrackSettings)
      : file.audioOptions
        ? resolvedTrackOptions(sourceScopedOptions, trackSettings)
        : cloneTrackOptions(sourceScopedOptions);
    const selectedChoice = selectedTrackChoice(trackSettings, effectiveTrackOptions?.kind === "audio" ? effectiveTrackOptions : null);
    const baseAvailability = audioAvailability(audioSettings, targetCapability?.available ?? false, targetCapability?.reason);
    const copyChoices = trackSettings?.audio_choices.filter(choice => choice.copy.available) ?? [];
    const encodeChoices = trackSettings?.audio_choices.filter(choice => choice.encode.available) ?? [];
    const copy = trackSettings
      ? {
          available: copyChoices.length > 0,
          reason: copyChoices.length > 0 ? null : trackSettings.audio_choices[0]?.copy.reason ?? null,
        }
      : null;
    const encode = trackSettings
      ? {
          available: encodeChoices.length > 0,
          reason: encodeChoices.length > 0 ? null : trackSettings.audio_choices[0]?.encode.reason ?? null,
        }
      : null;
    return {
      ...file,
      ...(sourceScopedOptions === undefined && !effectiveTrackOptions
        ? {}
        : { trackOptions: effectiveTrackOptions }),
      trackSettings,
      videoTrackSettings,
      videoTrackOptionsEnabled: file.videoTrackOptionsEnabled,
      trackSourceUnavailableReason: state.track_source_unavailable_reason ?? null,
      audioAvailability: {
        ...baseAvailability,
        copyAvailable: copy?.available ?? baseAvailability.copyAvailable,
        copyReason: copy ? copy.reason ?? null : baseAvailability.copyReason,
        encodeAvailable: encode?.available ?? baseAvailability.encodeAvailable,
        encodeReason: encode ? encode.reason ?? null : baseAvailability.encodeReason,
      },
      audioSource: audioSourceFacts(
        probe.audio_details,
        probe.audio_codecs?.length ?? (probe.has_audio ? 1 : 0),
        probe.has_video || probe.has_subtitles,
        selectedChoice?.track.index,
      ),
    };
  };
  const imageProblems = files.map(file => {
    const state = byId[file.id ?? ""];
    if (state?.phase !== "ready") return null;
    const raw: ImageDraftText = {};
    for (const slot of imageDraftSlots) {
      const value = draftEntries[JSON.stringify(["convert", "source", file.path, file.id, slot])]?.value;
      if (typeof value === "string") raw[slot.slice("ImageOptionsPanel.".length) as keyof ImageDraftText] = value;
    }
    return imageDraftProblem(file.imageOptions, state.capabilities.targets.find(c => c.target === file.target)?.image_settings, raw);
  });
  const videoFiles = files.map(file => {
    const state = byId[file.id ?? ""];
    const raw: VideoDraftText = {};
    for (const slot of videoDraftSlots) {
      const value = draftEntries[JSON.stringify(["convert", "source", file.path, file.id, slot])]?.value;
      if (typeof value === "string") raw[slot.slice("VideoOptionsPanel.".length) as keyof VideoDraftText] = value;
    }
    const bitrateDraft = draftEntries[JSON.stringify(["convert", "source", file.path, file.id, "AudioOptionsPanel.bitrateDraft"])]?.value;
    return withAudioInspection({
      ...file,
      videoDraft: raw,
      audioBitrateDraft: typeof bitrateDraft === "string" ? bitrateDraft : undefined,
      videoCapability: state?.phase === "ready" ? state.capabilities.targets.find(c => c.target === file.target)?.video_settings : null,
    });
  });
  const videoProblems = videoFiles.map(videoOptionsError);
  const audioProblems = videoFiles.map(audioOptionsProblem);
  useEffect(() => {
    if (files.some((f) => !f.id))
      setFiles((previous) =>
        previous.map((f) => (f.id ? f : { ...f, ...newIdentity() })),
      );
  }, [files, setFiles]);
  useEffect(() => {
    setFiles((previous) => {
      let changed = false;
      const next = previous.map((file) => {
        const boundSource = file.trackOptions?.source ?? file.videoTrackPolicyDraft?.source;
        if (!boundSource) return file;
        const state = byId[file.id ?? ""];
        if (state?.phase !== "ready") return file;
        const target = state.capabilities.targets.find(candidate => candidate.target === file.target);
        const currentSource = file.trackOptions?.kind === "video" || file.videoTrackPolicyDraft
          ? target?.video_track_settings?.source
          : target?.track_settings?.source;
        if (!currentSource || currentSource.canonical_path === boundSource.canonical_path) return file;
        changed = true;
        return { ...file, trackOptions: null, pendingTrackPolicy: null, videoTrackPolicyDraft: null, revision: (file.revision ?? 0) + 1 };
      });
      return changed ? next : previous;
    });
  }, [byId, setFiles]);
  const selected = files.find((f) => f.id === selectedId) ?? files[0];
  const selectedState = byId[selected?.id ?? ""] ?? PROBING;
  const mediaPlayerEnabled = useMediaPlayerEnabled();
  const selectedVideo = videoFiles.find(file => file.id === selected?.id);
  useEffect(() => {
    const pending = pendingResponsivenessAction.current;
    if (!pending) return;
    const visible = pending.kind === "select"
      ? selected?.id === pending.sourceId
      : !files.some((file) => file.id === pending.sourceId);
    if (!visible) return;
    pendingResponsivenessAction.current = null;
    acknowledgeResponsivenessVisible(pending.actionId);
  }, [files, selected?.id]);
  useEffect(() => () => {
    const pending = pendingResponsivenessAction.current;
    if (pending) cancelResponsivenessAction(pending.actionId);
    const browse = pendingBrowseAction.current;
    if (browse) cancelResponsivenessAction(browse.actionId);
  }, []);
  useEffect(() => {
    const pending = pendingBrowseAction.current;
    if (!pending || files.length + pdfs.length !== pending.expectedCount) return;
    pendingBrowseAction.current = null;
    acknowledgeResponsivenessVisible(pending.actionId);
  }, [files.length, pdfs.length]);
  const planEntries = videoFiles.flatMap(file => {
    const videoTrackEnabled = file.videoTrackOptionsEnabled === true || file.trackOptions?.kind === "video" || file.pendingTrackPolicy?.kind === "video";
    if (!file.id || !file.videoOptions || !file.optionsReady || videoOptionsError(file) || (videoTrackEnabled && videoTrackOptionsProblem({ options: file.trackOptions, settings: file.videoTrackSettings, mode: file.videoOptions.kind === "copy" ? "copy" : "custom", unavailableReason: file.trackSourceUnavailableReason, pendingPolicy: file.pendingTrackPolicy }))) return [];
    const trackOptions = activeTrackRequestOptions(file);
    return [{
      id: file.id, sourceIdentity: JSON.stringify([file.id, file.revision, file.trackOptions]),
      request: {
        input_path: file.path, output_path: "", target: file.target,
        video_options: videoRequestOptions(file), ...(trackOptions ? { track_options: trackOptions } : {}), quality_preset: null, resolution_cap: file.resolutionCap,
        compress_mode: null, batch_id: null, metadata_policy: file.metadataPolicy,
        image_color_policy: file.imageColorPolicy,
        image_alpha_policy: cloneImageAlphaPolicy(file.imageAlphaPolicy),
        subtitle: file.subtitle, gif_options: file.gifOptions, image_options: cloneImageOptions(file.imageOptions),
      },
    }];
  });
  const videoPlans = useVideoPlans(planEntries);
  const audioPlanEntries = videoFiles.flatMap(file => {
    if (!file.id || !file.audioOptions || !file.optionsReady || audioOptionsProblem(file) || trackSelectionProblem(file)) return [];
    const trackOptions = trackRequestOptions(file);
    if (!trackOptions) return [];
    return [{
      id: file.id,
      sourceIdentity: JSON.stringify([file.id, file.revision, trackOptions.source]),
      request: {
        input_path: file.path, output_path: "", target: file.target,
        audio_options: audioRequestOptions(file), track_options: trackOptions,
        video_options: null, quality_preset: null, resolution_cap: null,
        compress_mode: null, batch_id: null, metadata_policy: file.metadataPolicy,
        image_color_policy: file.imageColorPolicy,
        image_alpha_policy: cloneImageAlphaPolicy(file.imageAlphaPolicy),
        subtitle: null, gif_options: null, image_options: null,
      },
    }];
  });
  const audioPlans = useAudioPlans(audioPlanEntries);
  const plannedFiles = videoFiles.map(file => {
    const audioPlan = audioPlans[file.id ?? ""];
    return {
      ...file,
      audioPlanReady: !file.audioOptions || (!file.trackSettings && file.trackOptions === undefined) || Boolean(audioPlan?.summary),
      audioPlanError: audioPlan?.error ?? null,
    };
  });
  const selectedPlanned = plannedFiles.find(file => file.id === selected?.id);
  const videoPlan = videoPlans[selected?.id ?? ""];
  const audioPlan = audioPlans[selected?.id ?? ""];
  const planProblem = (file: FileEntry) => {
    if (file.videoOptions) {
      const videoTrackEnabled = file.videoTrackOptionsEnabled === true || file.trackOptions?.kind === "video" || file.pendingTrackPolicy?.kind === "video";
      const trackProblem = videoTrackEnabled ? videoTrackOptionsProblem({ options: file.trackOptions, settings: file.videoTrackSettings,
        mode: file.videoOptions.kind === "copy" ? "copy" : "custom", unavailableReason: file.trackSourceUnavailableReason,
        pendingPolicy: file.pendingTrackPolicy }) : null;
      if (trackProblem) return trackProblem;
      const plan = videoPlans[file.id ?? ""];
      return plan?.summary ? null : plan?.error ?? "Checking video processing…";
    }
    if (file.audioOptions && (file.trackSettings || file.trackOptions !== undefined) && !trackSelectionProblem(file)) {
      const plan = audioPlans[file.id ?? ""];
      return plan?.summary ? null : plan?.error ?? "Checking audio processing…";
    }
    return null;
  };

  useEffect(() => {
    if (selected?.id !== selectedId) setSelectedId(selected?.id ?? null);
  }, [selected?.id, selectedId, setSelectedId]);
  const policy =
    useAppStore((s) => s.settings?.default_metadata_policy) ?? "preserve";
  useEffect(() => {
    setFiles((previous) => {
      let changed = false;
      const next = previous.map((f) => {
        const state = byId[f.id ?? ""];
        if (f.optionsReady || state?.phase !== "ready") return f;
        changed = true;
        const target = smartDefault(state.probe);
        const imageCapability = state.capabilities.targets.find(c => c.target === target)?.image_settings;
        return {
          ...f,
          revision: (f.revision ?? 0) + 1,
          optionsReady: true,
          target,
          imageOptions: imageCapability?.available ? { jpeg_quality: imageCapability.default_quality, resize: { kind: "original" as const } } : null,
          gifOptions: target === "gif" ? defaultGifOptions() : null,
          metadataPolicy: policy,
          imageColorPolicy: f.imageColorPolicy ?? "preserve",
          imageAlphaPolicy: cloneImageAlphaPolicy(f.imageAlphaPolicy),
        };
      });
      return changed ? next : previous;
    });
  }, [byId, policy, setFiles]);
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
      removed.forEach((path) => forgetWorkspaceSource("convert", path));
    },
    [setFiles],
  );

  // A handoff from History, Quick View or the queue lands here with
  // location.state. Its files join the drafts; nothing is queued.
  useEffect(() => {
    if (consumedEntry.current === location.key) return;
    const state = location.state as { prefill?: { path: string } } | null;
    const handoff = readHandoff(location.state, "convert");
    const prefill = state?.prefill?.path;
    const items = handoff?.items ?? (typeof prefill === "string" && prefill ? [{ sourceJobId: "", path: prefill }] : null);
    if (!items) return;
    const intake = intakeHandoff(files, pdfs, items, newConvertRow);
    setFiles(intake.rows);
    setPdfs(intake.pdfs);
    chooseLastPdf("convert", items.map(item => item.path).filter(isPdf));
    if (intake.selectId) setSelectedId(intake.selectId);
    if (handoff) setHandoffNote(handoffOutcome("convert", intake.added, intake.existing, handoff.skipped));
    // Clear the navigation state so a back/forward doesn't re-seed.
    consumedEntry.current = location.key;
    nav(location.pathname, { replace: true, state: null });
  }, [location, nav, setFiles, setPdfs, setSelectedId, files, pdfs]);

  const addPaths = useCallback(
    (paths: string[]) => {
      const pdfPaths = paths.filter(isPdf);
      const nonPdfPaths = paths.filter((p) => !isPdf(p));
      chooseLastPdf("convert", pdfPaths);
      if (pdfPaths.length > 0) {
        setPdfs((prev) => {
          const existing = new Set(prev);
          return [...prev, ...pdfPaths.filter((p) => !existing.has(p))];
        });
      }
      if (nonPdfPaths.length > 0) {
        setFiles((prev) => {
          const existing = new Set(prev.map((f) => f.path));
          const fresh: FileEntry[] = nonPdfPaths
            .filter((p) => !existing.has(p))
            .map(newConvertRow);
          return [...prev, ...fresh];
        });
      }
    },
    [setFiles, setPdfs],
  );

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
    (id: string, opts: FileRowOptions) => {
      const current = files.find(file => file.id === id);
      if (current?.imageOptions && opts.imageOptions == null) clearWorkspaceDraftSlots("convert", ["source", current.path, id], imageDraftSlots);
      setFiles((prev) =>
        prev.map((f) =>
          f.id === id
            ? {
                ...f,
                revision: (f.revision ?? 0) + 1,
                optionsReady: true,
                target: opts.target,
                gifOptions: opts.gifOptions ? { ...opts.gifOptions } : null,
                imageOptions: cloneImageOptions(opts.imageOptions),
                videoOptions: cloneVideoOptions(opts.videoOptions),
                audioOptions: cloneAudioOptions(opts.audioOptions),
                ...(opts.trackOptions === undefined ? {} : { trackOptions: cloneTrackOptions(opts.trackOptions) }),
                ...(opts.pendingTrackPolicy === undefined ? {} : { pendingTrackPolicy: opts.pendingTrackPolicy ? structuredClone(opts.pendingTrackPolicy) : null }),
                ...(opts.videoTrackPolicyDraft === undefined ? {} : { videoTrackPolicyDraft: cloneVideoTrackPolicyDraft(opts.videoTrackPolicyDraft) }),
                videoTrackOptionsEnabled: current?.videoTrackOptionsEnabled === true
                  || (current?.videoOptions == null && opts.videoOptions != null && Boolean((opts.videoTrackSettings?.audio_tracks.length ?? 0) > 1 || opts.videoTrackSettings?.subtitle_tracks.length))
                  || opts.trackOptions?.kind === "video" || opts.pendingTrackPolicy?.kind === "video" || Boolean(opts.videoTrackPolicyDraft),
                metadataPolicy: opts.metadataPolicy,
                imageColorPolicy: opts.imageColorPolicy,
                imageAlphaPolicy: cloneImageAlphaPolicy(opts.imageAlphaPolicy),
                subtitle: opts.subtitle ? { ...opts.subtitle } : null,
                qualityPreset: opts.qualityPreset ?? null,
                resolutionCap: opts.resolutionCap ?? null,
              }
            : f,
        ),
      );
    },
    [files, setFiles],
  );

  const handleRemove = useCallback(
    (path: string) => {
      const index = files.findIndex((f) => f.path === path);
      if (files[index]?.id === selectedId)
        setSelectedId(files[index + 1]?.id ?? files[index - 1]?.id ?? null);
      forgetWorkspaceSource("convert", path);
      setFiles((prev) => prev.filter((f) => f.path !== path));
    },
    [files, selectedId, setSelectedId, setFiles],
  );

  // Validate every row in scope before changing any entry or raw editor;
  // rows outside the scope are returned untouched.
  const applySettings = (
    settings: FileRowOptions,
    scope: { ids: ReadonlySet<string>; stamp: { id: string; label: string } },
    sourceId?: string,
  ): boolean => {
    const inScope = (file: FileEntry) => file.id !== undefined && scope.ids.has(file.id);
    const carriesTrackIntent = settings.trackOptions !== undefined;
    const portableVideoPolicy = settings.pendingTrackPolicy?.kind === "video"
      ? settings.pendingTrackPolicy
      : videoTrackPolicyForPreset(settings.trackOptions);
    const next = files.map(file => {
      if (!inScope(file)) return file;
      const state = byId[file.id ?? ""];
      const videoTrackSettings = state?.phase === "ready"
        ? state.capabilities.targets.find(target => target.target === settings.target)?.video_track_settings
        : null;
      const preservedSourceVideo = sourceId === file.id && settings.trackOptions?.kind === "video"
        ? cloneTrackOptions(settings.trackOptions)
        : null;
      const resolvedVideo = preservedSourceVideo
        ?? (portableVideoPolicy ? videoTrackOptionsFromPreset(portableVideoPolicy, videoTrackSettings) : null);
      return ({
      ...file,
      target: settings.target, metadataPolicy: settings.metadataPolicy,
      imageColorPolicy: settings.imageColorPolicy ?? "preserve",
      imageAlphaPolicy: cloneImageAlphaPolicy(settings.imageAlphaPolicy),
      qualityPreset: settings.qualityPreset ?? null,
      resolutionCap: settings.resolutionCap ?? null,
      optionsReady: true,
      videoTrackOptionsEnabled: settings.videoTrackOptionsEnabled === true || settings.trackOptions?.kind === "video" || settings.pendingTrackPolicy?.kind === "video",
      revision: (file.revision ?? 0) + 1,
      imageOptions: cloneImageOptions(settings.imageOptions),
      videoOptions: cloneVideoOptions(settings.videoOptions),
      audioOptions: cloneAudioOptions(settings.audioOptions),
      ...(carriesTrackIntent
        ? portableVideoPolicy
          ? appliedVideoTrackState({ policy: portableVideoPolicy, settings: videoTrackSettings, preserved: resolvedVideo })
          : { trackOptions: sourceId === file.id && settings.trackOptions
            ? cloneTrackOptions(settings.trackOptions)
            : null, pendingTrackPolicy: null, videoTrackPolicyDraft: null }
        : { trackOptions: undefined, pendingTrackPolicy: undefined, videoTrackPolicyDraft: undefined }),
      gifOptions: settings.gifOptions ? { ...settings.gifOptions } : null,
      subtitle: settings.subtitle ? { ...settings.subtitle } : null,
      });
    });
    const incompatible = next.filter(inScope).map(withAudioInspection).flatMap(file => {
      const state = byId[file.id ?? ""] ?? PROBING;
      const capability = state.phase === "ready" ? state.capabilities.targets.find(c => c.target === file.target)?.video_settings : null;
      const metadataProblem = state.phase === "ready"
        && state.probe.source_kind === "image"
        && (file.imageColorPolicy ?? "preserve") === "preserve"
        ? metadataPolicyProblem(
            file.metadataPolicy ?? "preserve",
            state.capabilities.targets.find(c => c.target === file.target)?.image_metadata,
            file.imageOptions ? "channel_aware" : "rgb_reencode",
          )
        : null;
      const videoTrackEnabled = file.videoOptions
        && (file.videoTrackOptionsEnabled || file.trackOptions?.kind === "video" || file.pendingTrackPolicy?.kind === "video");
      const choosesTracksPerFile = file.pendingTrackPolicy?.kind === "video"
        && (file.pendingTrackPolicy.audio.kind === "choose_per_file"
          || file.pendingTrackPolicy.subtitles.kind === "choose_per_file");
      const videoTrackProblem = videoTrackEnabled
        ? choosesTracksPerFile
          ? videoTrackPresetPolicyProblem({
              policy: file.pendingTrackPolicy,
              settings: file.videoTrackSettings,
              mode: file.videoOptions!.kind === "copy" ? "copy" : "custom",
              unavailableReason: file.trackSourceUnavailableReason,
            })
          : videoTrackOptionsProblem({
            options: file.trackOptions,
            settings: file.videoTrackSettings,
            mode: file.videoOptions!.kind === "copy" ? "copy" : "custom",
            unavailableReason: file.trackSourceUnavailableReason,
            pendingPolicy: file.pendingTrackPolicy,
          })
        : null;
      // A portable Hardware required preset stays selected even when this
      // source or platform cannot admit it. The row owns the visible reason
      // and remains blocked until the user changes the intent.
      const videoProblem = file.videoOptions?.kind === "hardware_encode"
        ? null
        : videoOptionsError({...file, videoCapability:capability});
      const problem = audioOptionsProblem(file)
        ?? videoProblem
        ?? videoTrackProblem
        ?? conversionProblem({...file,qualityPreset:file.videoOptions || file.audioOptions ? null : file.qualityPreset}, state)
        ?? metadataProblem
        ?? (state.phase === "ready" && state.probe.source_kind === "image"
          ? imageColorPolicyProblem(
              file.imageColorPolicy ?? "preserve",
              state.capabilities.targets.find(c => c.target === file.target)?.image_color,
            )
          : null);
      return problem ? [`${sourceName(file.path)}: ${problem}`] : [];
    });
    if (incompatible.length) {
      setApplicationError(`Settings were not applied. ${incompatible.join(" ")}`);
      setApplicationStatus(null);
      return false;
    }
    setApplicationError(null);
    const replaceableVideoDrafts = videoDraftSlots.filter(slot => slot !== "VideoOptionsPanel.savedSoftware");
    files.filter(inScope).forEach(file => {
      clearWorkspaceDraftSlots("convert", ["source", file.path, file.id ?? ""], [...imageDraftSlots, ...replaceableVideoDrafts, ...audioDraftSlots, "AudioOptionsPanel.savedCustom"]);
      // GIF trim text sits beside the per-file panels, keyed by path alone.
      clearWorkspaceDraftSlots("convert", ["source", file.path], gifDraftSlots);
    });
    setFiles(stampEntries(next, scope.ids, scope.stamp));
    return true;
  };

  const refuse = (message: string) => { setApplicationError(message); setApplicationStatus(null); };
  // A preset applies to the files whose capabilities admit its format, and
  // says which files kept their settings.
  const applyPreset = (preset: Preset) => {
    if (preset.compress_mode) { refuse("Compression settings cannot be applied in Convert."); return; }
    const scope = targetScope(files, byId, preset.target);
    if (scope.pending) { refuse(WAIT_FOR_INSPECTION); return; }
    if (scope.ids.length === 0) { refuse(noPresetTarget(preset.target)); return; }
    const label = preset.name || "a preset";
    const applied = applySettings({
      target: preset.target,
      imageOptions: cloneImageOptions(preset.image_options),
      videoOptions: cloneVideoOptions(preset.video_options),
      audioOptions: cloneAudioOptions(preset.audio_options),
      gifOptions: preset.gif_options ?? (preset.target === "gif" ? defaultGifOptions() : null),
      metadataPolicy: preset.metadata_policy ?? "preserve",
      imageColorPolicy: preset.image_color_policy ?? "preserve",
      imageAlphaPolicy: cloneImageAlphaPolicy(preset.image_alpha_policy),
      subtitle: preset.subtitle ?? null,
      qualityPreset: preset.quality_preset,
      resolutionCap: preset.resolution_cap,
      trackOptions: preset.track_policy ? null : undefined,
      pendingTrackPolicy: preset.track_policy ?? undefined,
      videoTrackOptionsEnabled: preset.track_policy?.kind === "video" || undefined,
    }, { ids: new Set(scope.ids), stamp: { id: newBatchStampId(), label } });
    if (applied) setApplicationStatus(presetOutcome(label, kindCounts(scope.ids, byId), scope.kept));
  };


  const handleBrowse = useCallback(async () => {
    const picked = await open({
      multiple: true,
      title: "Select files to convert",
    });
    if (picked) {
      const paths = Array.isArray(picked) ? picked : [picked];
      addPaths(paths.filter((p): p is string => typeof p === "string"));
    }
  }, [addPaths]);

  const handleMeasuredBrowse = useCallback(async (trusted: boolean) => {
    const actionId = expectsResponsivenessAction({ eventType: "click", targetRole: "button", accessibleName: "Add files" })
      ? claimResponsivenessAction({
          eventType: "click", targetRole: "button", accessibleName: "Add files",
          trusted, priorValue: String(files.length + pdfs.length),
        })
      : null;
    if (actionId === null) { await handleBrowse(); return; }
    const expectedCount = responsivenessWorkloadCount("fixture_count");
    if (expectedCount === null) {
      cancelResponsivenessAction(actionId);
      await handleBrowse();
      return;
    }
    pendingBrowseAction.current = { actionId, expectedCount };
    recordResponsivenessHandlerStart(actionId);
    let browse: Promise<void>;
    try {
      browse = handleBrowse();
    } finally {
      recordResponsivenessHandlerEnd(actionId);
    }
    await browse;
  }, [files.length, handleBrowse, pdfs.length]);

  // Phase H: Cmd+O increments `pendingFilePicker`. Only fire when this
  // page is the active route — the location guard prevents both Convert
  // and Compress from triggering simultaneously if a future animated
  // route transition keeps both mounted briefly.
  const pickerToken = useAppStore((s) => s.pendingFilePicker);
  useEffect(() => {
    if (
      pickerToken > 0 &&
      location.pathname.startsWith("/convert") &&
      claimWorkspaceFilePicker(pickerToken)
    ) {
      void handleBrowse();
    }
  }, [pickerToken, handleBrowse, location.pathname]);

  const metadataProblems = plannedFiles.map((file) => {
    const state = byId[file.id ?? ""] ?? PROBING;
    if (state.phase !== "ready" || state.probe.source_kind !== "image") return null;
    if ((file.imageColorPolicy ?? "preserve") !== "preserve") return null;
    return metadataPolicyProblem(
      file.metadataPolicy ?? "preserve",
      state.capabilities.targets.find(c => c.target === file.target)?.image_metadata,
      file.imageOptions ? "channel_aware" : "rgb_reencode",
    );
  });
  const colorProblems = plannedFiles.map((file) => {
    const state = byId[file.id ?? ""] ?? PROBING;
    if (state.phase !== "ready" || state.probe.source_kind !== "image") return null;
    return imageColorPolicyProblem(
      file.imageColorPolicy ?? "preserve",
      state.capabilities.targets.find(c => c.target === file.target)?.image_color,
    );
  });
  const baseProblems = files.map((f, i) =>
    alphaDraftProblems[f.id ?? ""] ?? audioProblems[i] ?? videoProblems[i] ?? conversionProblem({...f,qualityPreset:f.videoOptions || f.audioOptions ? null : f.qualityPreset}, byId[f.id ?? ""] ?? PROBING) ?? imageProblems[i] ?? metadataProblems[i] ?? colorProblems[i],
  );
  const problems = plannedFiles.map((file, index) => (file.videoOptions && (file.videoTrackOptionsEnabled || file.trackOptions?.kind === "video" || file.pendingTrackPolicy?.kind === "video") ? videoTrackOptionsProblem({
    options: file.trackOptions, settings: file.videoTrackSettings,
    mode: file.videoOptions.kind === "copy" ? "copy" : "custom",
    unavailableReason: file.trackSourceUnavailableReason, pendingPolicy: file.pendingTrackPolicy,
  }) : trackSelectionProblem(file)) ?? baseProblems[index]);
  const blocked = problems.some(Boolean) || files.some((f) => !f.optionsReady);
  const selectedIndex = selected ? files.indexOf(selected) : -1;
  const selectedKind = batchKind(byId[selected?.id ?? ""]);
  const applyScope = selectedKind ? kindScope(files, byId, selectedKind) : null;
  // Only the source row's own settings problems block Apply; applying may fix
  // the others. A plan still being checked is not a settings problem.
  const selectedProblem = selectedIndex < 0 ? null : problems[selectedIndex] ?? null;
  const applySelectedToKind = () => {
    if (!selected?.id || !selectedKind || !applyScope || applyScope.pending || selectedProblem) return;
    const source = plannedFiles[selectedIndex];
    const applied = applySettings(
      { ...source, audioOptions: audioRequestOptions(source), videoOptions: videoRequestOptions(source) },
      { ids: new Set(applyScope.ids), stamp: { id: newBatchStampId(), label: sourceName(selected.path) } },
      selected.id,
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
  // Copies an unedited batch member's stored settings back onto this row
  // alone. Stored, not request-validated: an edit marks a row Edited, so the
  // member holds exactly what the batch wrote, including a Hardware required
  // intent this machine cannot run, which applySettings admits as before.
  // Track choices the batch left to each file stay the row's own; naming the
  // row as source makes applySettings keep the track fields it is given.
  const restoreBatchSettings = () => {
    if (!selected?.id || !selected.batch || !resetSource) return false;
    const source = plannedFiles[files.indexOf(resetSource)];
    const withAudio = source.audioOptions != null;
    const restored = applySettings(
      { ...source, ...restoredTracks(resetSource, selected, withAudio) },
      { ids: new Set([selected.id]), stamp: { id: selected.batch.id, label: selected.batch.label } },
      selected.id,
    );
    if (restored) setApplicationStatus(null);
    return restored;
  };
  const settled = (file: FileEntry) => file.optionsReady === true && byId[file.id ?? ""]?.phase === "ready";
  // The action bar owns this choice; both read the same draft.
  const [outputFolder] = useWorkspaceDraftState<string | null>("ConvertActionBar.overrideDir", null);
  return (
    <WorkspaceFrame
      title="Convert"
      description="Choose a format for each source."
      toolbar={
        <button
          type="button"
          data-responsiveness-role="button"
          data-responsiveness-name="Add files"
          onClick={(event) => void handleMeasuredBrowse(event.nativeEvent.isTrusted)}
          className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-fg"
        >
          Add files
        </button>
      }
      outputSummary={
        <WorkspaceOutputSummary
          scope={sourceCounts(files.length, pdfs.length, outputBreakdown(files.filter(settled)))}
          destination={mediaDestination(files.length, outputFolder)}
          hasPdfs={pdfs.length > 0}
        />
      }
      inspector={
        <WorkspaceInspector
          media={mediaPlayerEnabled ? <InspectorPlayer path={selected?.path ?? null} state={selectedState} /> : undefined}
          title="Output settings"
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
            <ConvertActionBar
              files={plannedFiles}
              presetSource={selectedPlanned}
              presetValidationError={
                selected ? baseProblems[files.indexOf(selected)] ?? null : null
              }
              disabled={blocked}
              planningBlocked={plannedFiles.some(file => !!planProblem(file))}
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
            <WorkspaceDraftProvider key={selected.id} scope={["source", selected.path]} sourcePaths={[selected.path]}>
              <ConvertSettingsPanel
                onDraftEdit={() => selected.id && handleDraftEdit(selected.id)}
                onAlphaValidityChange={(problem) => selected.id && handleAlphaValidityChange(selected.id, problem)}
                path={selected.path}
                draftIdentity={selected.id}
                batchRevision={selected.batch?.revision}
                options={selectedPlanned ?? selected}
                state={selectedState}
                onReinspect={() => selected.id && retry(selected.id)}
                onOptionsChange={(_, opts) =>
                  selected.id && handleOptionsChange(selected.id, opts)
                }
              />
              {selected.videoOptions && <section aria-label="Video processing summary" className="mt-4 text-xs text-fg-secondary">
                {videoPlan?.busy && <p>Checking video processing…</p>}
                {videoPlan?.error && <p role="alert" className="text-warning">{videoPlan?.error}</p>}
                {videoPlan?.summary && <p>{selected.target.toUpperCase()} · {videoExecutionText(videoPlan?.summary, selectedPlanned?.trackOptions?.kind !== "video")}</p>}
              </section>}
              {selectedPlanned?.audioOptions && selectedPlanned.trackOptions && <section aria-label="Audio processing summary" className="mt-4 text-xs text-fg-secondary">
                {audioPlan?.busy && <p>Checking audio processing…</p>}
                {audioPlan?.summary && <p>{selected.target.toUpperCase()} · {audioExecutionText(audioPlan.summary)}</p>}
              </section>}
              {!isAudioTarget(selected.target) && !selected.audioOptions && <SettingsPreview blockedReason={problems[files.indexOf(selected)]} videoSettings={selectedVideo?.videoCapability} imageSettings={selectedState.capabilities.targets.find(capability => capability.target === selected.target)?.image_settings} request={{input_path:selected.path,target:selected.target,
                quality_preset:selected.videoOptions ? null : selected.qualityPreset,video_options:cloneVideoOptions(selected.videoOptions),resolution_cap:selected.resolutionCap,
                compress_mode:null,metadata_policy:selected.metadataPolicy,image_color_policy:selected.imageColorPolicy ?? "preserve",
                image_alpha_policy:cloneImageAlphaPolicy(selected.imageAlphaPolicy),
                subtitle:selected.subtitle,gif_options:selected.gifOptions,image_options:cloneImageOptions(selected.imageOptions)}}/>}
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
              : "Drop something here. Video, audio, images, and PDFs."}{" "}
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
              sourceId={f.id ?? "missing-source-id"}
              selected={f.id === selected?.id}
              state={byId[f.id ?? ""] ?? PROBING}
              problem={problems[i] ?? planProblem(plannedFiles[i])}
              edited={f.submittedEdit}
              summary={settled(f) ? convertSettingsLine(f, { image: Boolean(imageProblems[i]), color: Boolean(colorProblems[i]), metadata: Boolean(metadataProblems[i]) }) : null}
              batchState={batchState(f)}
              onSelect={() => setSelectedId(f.id ?? null)}
              onRemove={() => handleRemove(f.path)}
              onRetry={() => f.id && retry(f.id)}
              onResponsivenessAction={(action) => {
                pendingResponsivenessAction.current = action;
                if (action.kind === "select" && selected?.id === action.sourceId) {
                  pendingResponsivenessAction.current = null;
                  acknowledgeResponsivenessVisible(action.actionId);
                }
              }}
            />
          ))}
        </ul>
      </WorkspaceList>
      {files.some(file => file.videoOptions) && (
        <section aria-label="Video processing plans" className="mt-4 rounded-lg border border-subtle bg-surface-0 p-3 text-xs">
          <h3 className="font-medium text-fg">Video processing</h3>
          <ul className="mt-2 space-y-3" aria-live="polite">
            {files.map((file, i) => {
              if (!file.videoOptions) return null;
              const plan = videoPlans[file.id ?? ""];
              const problem = problems[i] ?? planProblem(plannedFiles[i]);
              return <li key={file.id ?? file.path}>
                <p className="font-medium text-fg" title={file.path}>{sourceName(file.path)}</p>
                <p className={problems[i] || plan?.error ? "text-warning" : "text-fg-secondary"}>
                  {problem ?? (plan?.summary && file.target.toUpperCase() + " · " + videoExecutionText(plan.summary, videoFiles[i]?.trackOptions?.kind !== "video"))}
                </p>
              </li>;
            })}
          </ul>
        </section>
      )}
      {pdfs.length > 0 && (
        <section aria-label="PDF operations" className="mt-4">
          <RecognizeChip path={selectedPdf} />
          <PdfFlow
            files={pdfs}
            onFilesChanged={(next) => {
              pdfs
                .filter((path) => !next.includes(path))
                .forEach((path) => forgetWorkspaceSource("convert", path));
              setPdfs(next);
            }}
            onDone={finished => setPdfs(current => current.filter(path => !finished.includes(path)))}
          />
        </section>
      )}
      {files.length > 0 && (
        <div className="py-4">
          <PresetChips kind="convert" onApply={applyPreset} />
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

export default withWorkspaceDrafts(ConvertPage, "convert");
