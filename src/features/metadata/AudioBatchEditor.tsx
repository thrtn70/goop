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
import { basename, DraftTooLongNote, TextField } from "./fields";
import { checkQueue, noteQueuedTagWrite } from "./pendingTagWrites";
import { shownSetAside, withoutSetAsideText, type SetAside } from "./setAside";
import {
  dropConflicts, dropSettled, editTag, expectedTags, keepConflicts, keepOlderConflicts, storedItems, tagChange, tagField, tooLongForDraft,
  type StoredValues, type TagEdits, type TagField, type TagValues,
} from "./tagEdits";
import { checkShownTagWrite } from "./tagWriteCheck";
import { useSettledSetAside } from "./useSettledSetAside";
import { useTagSaveOutcome } from "./useTagSaveOutcome";

interface AudioBatchEditorProps {
  views: MetadataView[];
  onDone: () => void;
}

/** Placeholder showing the shared value across the selection, or "Multiple
 * values" when they differ — so the user sees current state without the field
 * being pre-filled (which would re-write it). */
function sharedPlaceholder(views: MetadataView[], get: (a: AudioTags) => string | null): string {
  const vals = new Set(views.map((v) => (v.audio ? get(v.audio) ?? "" : "")));
  if (vals.size === 1) {
    const only = [...vals][0];
    return only === "" ? "—" : only;
  }
  return "Multiple values";
}

interface SharedField {
  label: string;
  value: string;
  onChange: (value: string) => void;
  get: (tags: AudioTags) => string | null;
  numeric?: boolean;
}

/**
 * Multi-file album tagger. Shared fields (artist/album/year/…) apply to every
 * selected file when filled, and are left untouched when blank. Title and track
 * show each file's current value and keep only what the user typed, with the
 * value it replaced. "Apply" fans out into a single batch job.
 */
function AudioBatchEditor({ views, onDone }: AudioBatchEditorProps) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);

  // Shared fields start blank: blank = leave each file's value untouched.
  const [artist, setArtist] = useWorkspaceDraftState("AudioBatchEditor.artist", "");
  const [album, setAlbum] = useWorkspaceDraftState("AudioBatchEditor.album", "");
  const [albumArtist, setAlbumArtist] = useWorkspaceDraftState("AudioBatchEditor.albumArtist", "");
  const [year, setYear] = useWorkspaceDraftState("AudioBatchEditor.year", "");
  const [genre, setGenre] = useWorkspaceDraftState("AudioBatchEditor.genre", "");
  const [disc, setDisc] = useWorkspaceDraftState("AudioBatchEditor.disc", "");
  const [composer, setComposer] = useWorkspaceDraftState("AudioBatchEditor.composer", "");
  const [comment, setComment] = useWorkspaceDraftState("AudioBatchEditor.comment", "");

  // Per-file edits, keyed by path.
  const [titleEdits, setTitleEdits] = useWorkspaceDraftState<TagEdits>("AudioBatchEditor.titleEdits", {});
  const [trackEdits, setTrackEdits] = useWorkspaceDraftState<TagEdits>("AudioBatchEditor.trackEdits", {});
  // Older Goop values set aside per file, offered to use or discard.
  const [titlesSetAside, setTitlesSetAside] = useWorkspaceDraftState<SetAside>("AudioBatchEditor.titlesSetAside", {});
  const [tracksSetAside, setTracksSetAside] = useWorkspaceDraftState<SetAside>("AudioBatchEditor.tracksSetAside", {});

  const [cover, setCover] = useWorkspaceDraftState<CoverArtOp>("AudioBatchEditor.cover", { kind: "keep" });
  const [backup, setBackup] = useWorkspaceDraftState("AudioBatchEditor.backup", false);
  const summaryId = useId();
  const { busy, begin } = useWorkspaceOperation();
  const [error, setError] = useTagSaveOutcome("AudioBatchEditor.error");
  const mark = useWorkspaceSubmissionMark();
  const noteIds = useId();

  const currents = useMemo(() => ({
    titles: Object.fromEntries(views.map((v) => [v.path, v.audio?.title ?? null])) as TagValues,
    tracks: Object.fromEntries(views.map((v) => [v.path, v.audio?.track ?? null])) as TagValues,
  }), [views]);
  // What each file stores for its title and track; an edit sends only while it is unchanged.
  const stored = useMemo(() => ({
    titles: Object.fromEntries(views.map((v) => [v.path, storedItems(v, "title")])) as StoredValues,
    tracks: Object.fromEntries(views.map((v) => [v.path, storedItems(v, "track")])) as StoredValues,
  }), [views]);
  useEffect(() => {
    setTitleEdits(current => dropSettled(current, currents.titles));
    setTrackEdits(current => dropSettled(current, currents.tracks));
  }, [currents, setTitleEdits, setTrackEdits]);
  useSettledSetAside(setTitlesSetAside, currents.titles);
  useSettledSetAside(setTracksSetAside, currents.tracks);

  const rows = useMemo(() => views.map((v) => ({
    view: v,
    title: tagField(titleEdits[v.path], currents.titles[v.path], stored.titles[v.path]),
    track: tagField(trackEdits[v.path], currents.tracks[v.path], stored.tracks[v.path]),
  })), [views, titleEdits, trackEdits, currents, stored]);

  const conflicts: TagConflict[] = rows.flatMap(({ view, title, track }) => [
    ...(title.kind === "conflict" ? [{ id: `title:${view.path}`, label: `Title for ${basename(view.path)}`, yours: title.shown, current: title.current, older: title.older, storedAs: title.storedAs }] : []),
    ...(track.kind === "conflict" ? [{ id: `track:${view.path}`, label: `Track number for ${basename(view.path)}`, yours: track.shown, current: track.current, older: track.older, storedAs: track.storedAs }] : []),
  ]);

  // A field the user can't type in can't take a kept text either.
  const locked = (field: TagField) => busy || (field.kind === "conflict" && field.older.length > 0);
  const shownTitles = useMemo(() => shownSetAside(titlesSetAside, titleEdits, currents.titles), [titlesSetAside, titleEdits, currents]);
  const shownTracks = useMemo(() => shownSetAside(tracksSetAside, trackEdits, currents.tracks), [tracksSetAside, trackEdits, currents]);
  const keptFor = (
    kind: "title" | "track",
    shown: SetAside,
    setEdits: typeof setTitleEdits,
    setSetAside: typeof setTitlesSetAside,
    values: TagValues,
    items: StoredValues,
  ): KeptText[] => rows.flatMap((row) => {
    const path = row.view.path;
    const label = `${kind === "title" ? "Title" : "Track number"} for ${basename(path)}`;
    return (Object.hasOwn(shown, path) ? shown[path] : []).map((text) => ({
      id: JSON.stringify([kind, path, text]),
      label,
      text,
      canUse: !locked(row[kind]),
      onUse: () => {
        setEdits((edits) => editTag(edits, path, text, values[path], items[path]));
        setSetAside((setAside) => withoutSetAsideText(setAside, path, text));
      },
      onDiscard: () => setSetAside((setAside) => withoutSetAsideText(setAside, path, text)),
    }));
  });
  const kept = [
    ...keptFor("title", shownTitles, setTitleEdits, setTitlesSetAside, currents.titles, stored.titles),
    ...keptFor("track", shownTracks, setTrackEdits, setTracksSetAside, currents.tracks, stored.tracks),
  ];

  const shared = (s: string): string | null => (s.trim() === "" ? null : s);

  const sharedFields: readonly SharedField[] = [
    { label: "Artist", value: artist, onChange: setArtist, get: (a) => a.artist },
    { label: "Album", value: album, onChange: setAlbum, get: (a) => a.album },
    { label: "Album artist", value: albumArtist, onChange: setAlbumArtist, get: (a) => a.album_artist },
    { label: "Year", value: year, onChange: setYear, get: (a) => a.year, numeric: true },
    { label: "Genre", value: genre, onChange: setGenre, get: (a) => a.genre },
    { label: "Disc", value: disc, onChange: setDisc, get: (a) => a.disc, numeric: true },
    { label: "Composer", value: composer, onChange: setComposer, get: (a) => a.composer },
    { label: "Comment", value: comment, onChange: setComment, get: (a) => a.comment },
  ];

  // Something to write iff a shared field is filled, a per-track value was
  // edited, or the cover op isn't "keep". Avoids enqueueing a no-op that just
  // touches mtimes.
  const dirty =
    [artist, album, albumArtist, year, genre, disc, composer, comment].some(
      (s) => s.trim() !== "",
    ) ||
    rows.some((row) => tagChange(row.title) !== null || tagChange(row.track) !== null) ||
    cover.kind !== "keep";
  const blocked = busy || !dirty || conflicts.length > 0;

  function keepAll() {
    setTitleEdits((edits) => keepConflicts(edits, currents.titles, stored.titles));
    setTrackEdits((edits) => keepConflicts(edits, currents.tracks, stored.tracks));
  }

  function takeCurrentAll() {
    setTitleEdits((edits) => dropConflicts(edits, currents.titles, stored.titles));
    setTrackEdits((edits) => dropConflicts(edits, currents.tracks, stored.tracks));
  }

  function takeOlderAll() {
    setTitleEdits((edits) => keepOlderConflicts(edits, currents.titles, stored.titles));
    setTrackEdits((edits) => keepOlderConflicts(edits, currents.tracks, stored.tracks));
  }

  async function handleApply() {
    if (blocked) return;
    // What the values below were read from; a Save it no longer matches sends nothing.
    const atClick = mark();
    const finish = begin();
    if (!finish) return;
    setError(null);
    try {
      const paths = views.map((view) => view.path);
      const items: MetadataWriteItem[] = rows.map((row) => {
        const audio: AudioTags = {
          title: tagChange(row.title),
          artist: shared(artist),
          album: shared(album),
          album_artist: shared(albumArtist),
          track: tagChange(row.track),
          disc: shared(disc),
          year: shared(year),
          genre: shared(genre),
          comment: shared(comment),
          composer: shared(composer),
        };
        // The writer refuses the save if a file no longer holds the tags it was read with.
        return { path: row.view.path, audio, cover_art: cover, expected: expectedTags(row.view) };
      });
      const result = await checkShownTagWrite(views, () => api.metadata.run(metadataWrite(items, backup)), () => mark() === atClick);
      if ("held" in result) {
        setError(result.held);
        return;
      }
      const jobId = await result.sent;
      noteQueuedTagWrite(jobId, paths);
      void checkQueue();
      enqueueToast({
        variant: "success",
        title: `Tagging ${items.length} files queued`,
      });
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
        <h3 className="font-display text-base font-semibold text-fg">
          Tag {views.length} tracks
        </h3>
        <p className="text-xs text-fg-muted">
          Shared fields below apply to every track when filled, and are left
          untouched when blank. Edit titles and track numbers per file.
        </p>
      </div>

      <TagConflictNotice conflicts={conflicts} onKeep={keepAll} onUseCurrent={takeCurrentAll} onUseOlder={takeOlderAll} />

      <SetAsideNotice texts={kept} busy={busy} />

      <CoverArtField current={views[0]?.cover_art ?? null} op={cover} onChange={setCover} batch disabled={busy} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {sharedFields.map((field) => (
          <TextField
            key={field.label}
            label={field.label}
            value={field.value}
            onChange={field.onChange}
            inputMode={field.numeric ? "numeric" : undefined}
            placeholder={sharedPlaceholder(views, field.get)}
            disabled={busy}
            draftTooLong={tooLongForDraft(field.value)}
          />
        ))}
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs uppercase tracking-wide text-fg-muted">Per-track</p>
        <div className="flex flex-col gap-1.5 rounded-md border border-subtle bg-surface-1 p-2">
          {rows.map(({ view: v, title, track }, index) => {
            const name = basename(v.path);
            const noteId = `${noteIds}-${index}`;
            const tooLong = (title.kind !== "current" && tooLongForDraft(title.shown))
              || (track.kind !== "current" && tooLongForDraft(track.shown));
            return (
              <div key={v.path} className="grid grid-cols-[1fr_minmax(0,2fr)_5rem] items-center gap-2">
                <span className="truncate text-xs text-fg-muted" title={v.path}>
                  {name}
                </span>
                <input
                  type="text"
                  value={title.shown}
                  placeholder="Title"
                  aria-label={`Title for ${name}`}
                  aria-describedby={tooLong ? noteId : undefined}
                  disabled={locked(title)}
                  onChange={(e) => {
                    const value = e.target.value;
                    setTitleEdits((edits) => editTag(edits, v.path, value, currents.titles[v.path], stored.titles[v.path]));
                  }}
                  className="rounded-md bg-surface-2 px-2 py-1.5 text-sm text-fg focus:outline-hidden focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  value={track.shown}
                  placeholder="#"
                  aria-label={`Track number for ${name}`}
                  aria-describedby={tooLong ? noteId : undefined}
                  disabled={locked(track)}
                  onChange={(e) => {
                    const value = e.target.value;
                    setTrackEdits((edits) => editTag(edits, v.path, value, currents.tracks[v.path], stored.tracks[v.path]));
                  }}
                  className="rounded-md bg-surface-2 px-2 py-1.5 text-sm text-fg focus:outline-hidden focus:ring-2 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
                />
                {tooLong && (
                  <div className="col-start-2 col-span-2">
                    <DraftTooLongNote id={noteId} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 border-t border-subtle pt-3">
        <button
          type="button"
          disabled={blocked}
          aria-describedby={summaryId}
          onClick={() => void handleApply()}
          className="btn-press rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition duration-fast ease-out enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Saving…" : `Apply to ${views.length} tracks`}
        </button>
        <SaveSummary id={summaryId} count={views.length} backup={backup} />
        <label className="flex items-center gap-2 text-xs text-fg-muted">
          <input type="checkbox" checked={backup} disabled={busy} onChange={(e) => setBackup(e.target.checked)} />
          Keep .bak backups
        </label>
        {error && <span className="text-xs text-error">{error}</span>}
      </div>
    </div>
  );
}

export default withWorkspaceDrafts(AudioBatchEditor, undefined, props => ["batch", ...props.views.map(v => v.path).sort()], ["AudioBatchEditor."]);
