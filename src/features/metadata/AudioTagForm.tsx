import { useWorkspaceOperation } from "@/store/workspaceOperations";
import { runSaveCleanup, useWorkspaceDraftState, useWorkspaceSubmissionMark, withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { useEffect, useId, useMemo } from "react";
import { api, metadataWrite } from "@/ipc/commands";
import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";
import type { AudioTags, CoverArtOp, MetadataView, MetadataWriteItem } from "@/types";
import CoverArtField from "./CoverArtField";
import SaveSummary from "./SaveSummary";
import SetAsideNotice, { type KeptText } from "./SetAsideNotice";
import TagConflictNotice, { type TagConflict } from "./TagConflictNotice";
import UniversalMetadataView from "./UniversalMetadataView";
import { basename, TextField } from "./fields";
import { checkQueue, noteQueuedTagWrite } from "./pendingTagWrites";
import { shownSetAside, withoutSetAsideText, type SetAside } from "./setAside";
import {
  dropConflicts, dropSettled, editTag, expectedTags, keepConflicts, keepOlderConflicts, shownTags, storedFields, tagChange, tagField, tooLongForDraft,
  type TagEdits,
} from "./tagEdits";
import { checkShownTagWrite } from "./tagWriteCheck";
import { useSettledSetAside } from "./useSettledSetAside";
import { useTagSaveOutcome } from "./useTagSaveOutcome";

interface AudioTagFormProps {
  view: MetadataView;
  onDone: () => void;
}

type Tag = keyof AudioTags;
const FIELDS: readonly { tag: Tag; label: string; numeric?: boolean }[] = [
  { tag: "title", label: "Title" },
  { tag: "artist", label: "Artist" },
  { tag: "album", label: "Album" },
  { tag: "album_artist", label: "Album artist" },
  { tag: "track", label: "Track", numeric: true },
  { tag: "disc", label: "Disc", numeric: true },
  { tag: "year", label: "Year", numeric: true },
  { tag: "genre", label: "Genre" },
  { tag: "composer", label: "Composer" },
  { tag: "comment", label: "Comment" },
];

/** Single-file audio editor. Fields show the file's current tags; only values
 * the user typed are kept, each with the value it replaced, and only those
 * that still match the file are saved. */
function AudioTagForm({ view, onDone }: AudioTagFormProps) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const orig = useMemo<AudioTags>(() => shownTags(view.audio), [view.audio]);
  // What the file stores for each field; an edit sends only while it is unchanged.
  const stored = useMemo(() => storedFields(view), [view]);

  const [edits, setEdits] = useWorkspaceDraftState<TagEdits>("AudioTagForm.edits", {});
  const [setAside, setSetAside] = useWorkspaceDraftState<SetAside>("AudioTagForm.setAside", {});
  const [cover, setCover] = useWorkspaceDraftState<CoverArtOp>("AudioTagForm.cover", { kind: "keep" });
  const [backup, setBackup] = useWorkspaceDraftState("AudioTagForm.backup", false);
  const summaryId = useId();
  const { busy, begin } = useWorkspaceOperation();
  const [error, setError] = useTagSaveOutcome("AudioTagForm.error");
  const mark = useWorkspaceSubmissionMark();
  useEffect(() => {
    setEdits(current => dropSettled(current, orig));
  }, [orig, setEdits]);
  useSettledSetAside(setSetAside, orig);

  const fields = useMemo(
    () => FIELDS.map((field) => ({ ...field, state: tagField(edits[field.tag], orig[field.tag], stored[field.tag]) })),
    [edits, orig, stored],
  );
  // A field the user can't type in can't take a kept text either.
  const locked = (field: (typeof fields)[number]) =>
    busy || (field.state.kind === "conflict" && field.state.older.length > 0);
  const audio = useMemo<AudioTags>(
    () => Object.fromEntries(fields.map((field) => [field.tag, tagChange(field.state)])) as AudioTags,
    [fields],
  );
  const conflicts: TagConflict[] = fields.flatMap((field) =>
    field.state.kind === "conflict"
      ? [{ id: field.tag, label: field.label, yours: field.state.shown, current: field.state.current, older: field.state.older, storedAs: field.state.storedAs }]
      : [],
  );
  const shown = useMemo(() => shownSetAside(setAside, edits, orig), [setAside, edits, orig]);
  const kept: KeptText[] = fields.flatMap((field) =>
    (Object.hasOwn(shown, field.tag) ? shown[field.tag] : []).map((text) => ({
      id: JSON.stringify([field.tag, text]),
      label: field.label,
      text,
      canUse: !locked(field),
      onUse: () => {
        setEdits((e) => editTag(e, field.tag, text, orig[field.tag], stored[field.tag]));
        setSetAside((sa) => withoutSetAsideText(sa, field.tag, text));
      },
      onDiscard: () => setSetAside((sa) => withoutSetAsideText(sa, field.tag, text)),
    })),
  );

  const dirty = Object.values(audio).some((v) => v !== null) || cover.kind !== "keep";
  const blocked = !dirty || busy || conflicts.length > 0;

  async function handleApply() {
    if (blocked) return;
    // What the values below were read from; a Save it no longer matches sends nothing.
    const atClick = mark();
    const finish = begin();
    if (!finish) return;
    setError(null);
    try {
      // The writer refuses the save if the file no longer holds the tags it was read with.
      const item: MetadataWriteItem = { path: view.path, audio, cover_art: cover, expected: expectedTags(view) };
      const result = await checkShownTagWrite([view], () => api.metadata.run(metadataWrite([item], backup)), () => mark() === atClick);
      if ("held" in result) {
        setError(result.held);
        return;
      }
      const jobId = await result.sent;
      noteQueuedTagWrite(jobId, [view.path]);
      void checkQueue();
      enqueueToast({ variant: "success", title: "Metadata update queued" });
      runSaveCleanup(onDone);
    } catch (e) {
      setError(formatError(e));
    } finally {
      finish();
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="font-display text-base font-semibold text-fg">{basename(view.path)}</h3>
        <p className="text-xs text-fg-muted">Edit tags, then save in place.</p>
      </div>

      <TagConflictNotice
        conflicts={conflicts}
        onKeep={() => setEdits((e) => keepConflicts(e, orig, stored))}
        onUseCurrent={() => setEdits((e) => dropConflicts(e, orig, stored))}
        onUseOlder={() => setEdits((e) => keepOlderConflicts(e, orig, stored))}
      />

      <SetAsideNotice texts={kept} busy={busy} />

      <CoverArtField current={view.cover_art} op={cover} onChange={setCover} disabled={busy} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fields.map((field) => (
          <TextField
            key={field.tag}
            label={field.label}
            value={field.state.shown}
            onChange={(value) => setEdits((e) => editTag(e, field.tag, value, orig[field.tag], stored[field.tag]))}
            inputMode={field.numeric ? "numeric" : undefined}
            // Locked until the save is accepted, so no edit lands between
            // the save and the edits it clears.
            disabled={locked(field)}
            draftTooLong={field.state.kind !== "current" && tooLongForDraft(field.state.shown)}
          />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-4 border-t border-subtle pt-3">
        <button
          type="button"
          disabled={blocked}
          aria-describedby={summaryId}
          onClick={() => void handleApply()}
          className="btn-press rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition duration-fast ease-out enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save in place"}
        </button>
        <SaveSummary id={summaryId} count={1} backup={backup} />
        <label className="flex items-center gap-2 text-xs text-fg-muted">
          <input type="checkbox" checked={backup} disabled={busy} onChange={(e) => setBackup(e.target.checked)} />
          Keep a .bak backup
        </label>
        {error && <span className="text-xs text-error">{error}</span>}
      </div>

      <details className="text-xs">
        <summary className="cursor-pointer text-fg-muted hover:text-fg">All tags</summary>
        <div className="mt-2">
          <UniversalMetadataView view={view} title="Raw tags" />
        </div>
      </details>
    </div>
  );
}

export default withWorkspaceDrafts(AudioTagForm, undefined, props => ["source", props.view.path], ["AudioTagForm."]);
