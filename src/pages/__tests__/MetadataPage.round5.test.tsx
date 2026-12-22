import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { AudioTags, Job, JobState, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { readDraftEntriesOutcome as readAsReleased } from "@/store/__tests__/fixtures/releasedV0312WorkspacePersistence";

// Round 5: Try again and queued tag saves never let an older draft overwrite a
// newer tag, and a trip through Goop 0.3.12 keeps every unsent tag edit as a
// question until the user decides. Each start loads a fresh app and draft
// store from the same storage and the same queue.
const mocks = vi.hoisted(() => ({ open: vi.fn(), run: vi.fn(), read: vi.fn(), list: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: vi.fn() }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return {
    ...real,
    api: {
      ...real.api,
      metadata: { ...real.api.metadata, run: mocks.run, read: mocks.read },
      queue: { ...real.api.queue, list: mocks.list },
    },
  };
});

type Tag = keyof AudioTags;
type Entries = Record<string, { value: unknown }>;

const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio", jpg: "image" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const batch = (paths: string[], slot: string) => JSON.stringify(["metadata", "batch", ...paths, slot]);
// The slots Goop 0.3.12's single form saves for every tag, typed or not.
const OLDER_SLOTS: Record<Tag, string> = {
  title: "AudioTagForm.title", artist: "AudioTagForm.artist", album: "AudioTagForm.album",
  album_artist: "AudioTagForm.albumArtist", track: "AudioTagForm.track", disc: "AudioTagForm.disc",
  year: "AudioTagForm.year", genre: "AudioTagForm.genre", composer: "AudioTagForm.composer", comment: "AudioTagForm.comment",
};
const OLDER_ALBUM_SLOTS = ["artist", "album", "albumArtist", "year", "genre", "disc", "composer", "comment"];

const A = "/one.flac";
const B = "/two.flac";
const C = "/three.flac";
const PHOTO = "/photo.jpg";
const READ_FAILURE = "Drive not connected";
const UNREAD = "Files Goop could not read";
const WAITING = "Files with a tag save in the queue";
const QUEUE_FAILED = "Queue could not be checked";
const CHECKING = "Checking the queue for unfinished tag saves…";
const OLDER = "Use the older Goop’s edits";

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
let unreadable: Set<string>;
// The backend's queue. "pending" lists wait until the test settles them.
let jobs: Job[];
let listMode: "normal" | "pending" | "fail";
let pendingLists: { resolve: (jobs: Job[]) => void; reject: (error: Error) => void }[];
let queued: number;
let store: (typeof import("@/store/appStore"))["useAppStore"];

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  if (unreadable.has(path)) return { path, domain, audio: null, cover_art: null, raw: [{ group: "Error", tag: "read", value: READ_FAILURE }] };
  const audio = domain === "audio" ? { ...UNTAGGED, ...disk.get(path) } : null;
  return { path, domain, audio, cover_art: null, raw: [] };
}

function write(items: MetadataWriteItem[]) {
  for (const { path, audio } of items) {
    const changed = Object.entries(audio).filter(([, value]) => value !== null);
    disk.set(path, { ...disk.get(path), ...Object.fromEntries(changed.map(([tag, value]) => [tag, value === "" ? null : value])) });
  }
}

const item = (path: string, audio: Partial<AudioTags>): MetadataWriteItem =>
  ({ path, audio: { ...UNTAGGED, ...audio }, cover_art: { kind: "keep" }, expected: null });

function job(id: string, items: unknown, state: JobState = "queued"): Job {
  const payload = { kind: "write", items, backup: false } as unknown as Job["payload"];
  return { id, kind: "metadata", state, payload, result: null, priority: 0, attempts: 0, created_at: 0n, started_at: null, finished_at: null };
}

beforeEach(() => {
  disk = new Map([[A, { title: "Song 1", artist: "Artist 1" }], [B, { title: "Song 2", track: "2" }], [C, { title: "Song 3" }]]);
  stored = new Map();
  unreadable = new Set();
  jobs = [];
  listMode = "normal";
  pendingLists = [];
  queued = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  mocks.open.mockReset();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  // A save is only queued: the worker writes the file when the test finishes the job.
  mocks.run.mockReset().mockImplementation(async (op: { items: MetadataWriteItem[] }) => {
    const id = `job-${++queued}`;
    jobs = [...jobs, job(id, op.items)];
    return id;
  });
  mocks.list.mockReset().mockImplementation(() => {
    if (listMode === "fail") return Promise.reject(new Error("Queue offline"));
    if (listMode === "pending") return new Promise<Job[]>((resolve, reject) => { pendingLists.push({ resolve, reject }); });
    return Promise.resolve(jobs.map((entry) => ({ ...entry })));
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  store = (await import("@/store/appStore")).useAppStore;
  return render(<StrictMode><MemoryRouter><Page /></MemoryRouter></StrictMode>);
}

async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(screen.getByRole("button", { name: "Pick files…" }));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

const listed = (name: string) => screen.queryByRole("button", { name: `Remove ${name}` });
const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const applyButton = (n: number) => screen.getByRole("button", { name: `Apply to ${n} tracks` }) as HTMLButtonElement;
const saveButton = () => screen.getByRole("button", { name: "Save in place" }) as HTMLButtonElement;
const payload = (call: number, path: string) =>
  (mocks.run.mock.calls[call][0] as { items: MetadataWriteItem[] }).items.find((entry) => entry.path === path)?.audio;
const readPaths = () => mocks.read.mock.calls.flatMap(([paths]) => paths as string[]);
const region = (name: string) => screen.findByRole("region", { name });
const tryAgainIn = async (name: string) => fireEvent.click(within(await region(name)).getByRole("button", { name: "Try again" }));

async function apply(n: number) {
  fireEvent.click(applyButton(n));
  await waitFor(() => expect(listed("one.flac")).toBeNull());
}

async function save(calls: number) {
  fireEvent.click(saveButton());
  await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(calls));
}

async function setState(id: string, state: JobState) {
  jobs = jobs.map((entry) => (entry.id === id ? { ...entry, state } : entry));
  await act(async () => { await store.getState().refreshJobs(); });
}

// The worker writes the job's tags, then the queue reports it done.
async function finish(id: string) {
  const found = jobs.find((entry) => entry.id === id);
  if (!found) throw new Error(`No job ${id}`);
  write((found.payload as unknown as { items: MetadataWriteItem[] }).items);
  await setState(id, "done");
}

async function settleLists(settle: (list: (typeof pendingLists)[number]) => void) {
  await act(async () => { pendingLists.splice(0).forEach(settle); });
}

function savedEntries(): Entries {
  const raw = stored.get(DRAFT_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { entries: Entries }).entries : {};
}

// The live saved parts, leaving out copies kept aside before a recovery.
const liveParts = () => [...stored].filter(([key]) => key.startsWith("goop.workspace-drafts.") && !key.includes(".unreadable"));

// Every draft entry in storage, whichever saved part holds it.
function everyStoredEntry(): Entries {
  const parts = liveParts().map(([, raw]) => (JSON.parse(raw) as { entries?: Entries }).entries ?? {});
  return Object.assign({}, ...parts) as Entries;
}

const storedText = () => liveParts().map(([, raw]) => raw).join("\n");
const released = () => readAsReleased({ getItem: (key: string) => stored.get(key) ?? null } as Storage).kind;
const soloEdits = () => (everyStoredEntry()[solo(A, "AudioTagForm.edits")]?.value ?? {}) as Record<string, unknown>;

const notice = () => screen.queryByRole("region", { name: "Edits that differ from the file" });
const noticeItems = async () =>
  within(await region("Edits that differ from the file")).getAllByRole("listitem").map((entry) => entry.textContent);

function writeShared(entries: Entries) {
  stored.set(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries }));
}

const listedFiles = (entries: Entries) => (entries[FILES_KEY]?.value as string[] | undefined) ?? [];
const withFiles = (entries: Entries, paths: string[]) =>
  ({ ...entries, [FILES_KEY]: { value: [...listedFiles(entries), ...paths.filter((path) => !listedFiles(entries).includes(path))] } });

// What Goop 0.3.12 leaves in the shared save after its single form was open for
// `path`: all ten tag slots, each the typed text, else its earlier draft, else
// the file's tag. It knows nothing of the tag save and keeps every other entry.
function olderSolo(path: string, typed: Partial<Record<Tag, string>> = {}, options: { cleared?: boolean } = {}) {
  let entries = savedEntries();
  for (const [tag, slot] of Object.entries(OLDER_SLOTS) as [Tag, string][]) {
    const earlier = entries[solo(path, slot)]?.value as string | undefined;
    entries[solo(path, slot)] = { value: typed[tag] ?? earlier ?? disk.get(path)?.[tag] ?? "" };
  }
  entries[solo(path, "AudioTagForm.cover")] ??= { value: { kind: "keep" } };
  entries[solo(path, "AudioTagForm.backup")] ??= { value: false };
  entries = withFiles(entries, [path]);
  if (options.cleared) {
    // Clear forgets every listed file's drafts and empties the list.
    const scope = (key: string) => (JSON.parse(key) as string[]).slice(0, 2).join("/");
    entries = Object.fromEntries(Object.entries(entries).filter(([key]) => !["metadata/source", "metadata/batch"].includes(scope(key))));
    entries[FILES_KEY] = { value: [] };
  }
  writeShared(entries);
}

// Goop 0.3.12 saves the file in place and forgets its drafts.
function olderSave(path: string, typed: Partial<AudioTags>) {
  disk.set(path, { ...disk.get(path), ...typed });
  const prefix = solo(path, "").slice(0, -3);
  const entries = Object.fromEntries(Object.entries(savedEntries()).filter(([key]) => !key.startsWith(prefix)));
  entries[FILES_KEY] = { value: listedFiles(entries).filter((listedPath) => listedPath !== path) };
  writeShared(entries);
}

// Goop 0.3.12's album editor: per-track titles and track numbers seeded from
// the files, typed values on top, and the shared fields left blank.
function olderBatch(paths: string[], typed: { titles?: Record<string, string>; tracks?: Record<string, string> }) {
  const sorted = [...paths].sort();
  let entries = savedEntries();
  const perTrack = (tag: Tag, over: Record<string, string> = {}) =>
    Object.fromEntries(sorted.map((path) => [path, over[path] ?? disk.get(path)?.[tag] ?? ""]));
  entries[batch(sorted, "AudioBatchEditor.titles")] = { value: perTrack("title", typed.titles) };
  entries[batch(sorted, "AudioBatchEditor.tracks")] = { value: perTrack("track", typed.tracks) };
  for (const slot of OLDER_ALBUM_SLOTS) entries[batch(sorted, `AudioBatchEditor.${slot}`)] ??= { value: "" };
  entries[batch(sorted, "AudioBatchEditor.cover")] ??= { value: { kind: "keep" } };
  entries[batch(sorted, "AudioBatchEditor.backup")] ??= { value: false };
  entries = withFiles(entries, sorted);
  writeShared(entries);
}

// "New 1" typed for A's title, then a Goop 0.3.12 session, then this Goop again.
async function newTitleThen(older: () => void) {
  const page = await start();
  await add(A);
  await change("Title", "New 1");
  page.unmount();
  older();
  return start();
}

describe("Try again and queued tag saves", () => {
  it("holds a file with a queued save, then asks before an earlier draft replaces the saved title", async () => {
    await start();
    await add(A, B);
    await change("Title for one.flac", "Earlier draft");
    await add(C);
    await change("Title for one.flac", "Later queued title");
    await apply(3);
    expect(payload(0, A)?.title).toBe("Later queued title");

    unreadable.add(B);
    mocks.read.mockClear();
    await add(A, B, PHOTO);
    expect((await region(WAITING)).textContent).toContain("one.flac");
    await screen.findByRole("heading", { name: "photo.jpg" });
    expect(readPaths()).not.toContain(A);
    expect(screen.queryByLabelText("Title for one.flac")).toBeNull();

    await finish("job-1");
    await region(UNREAD);
    unreadable.delete(B);
    mocks.read.mockClear();
    await tryAgainIn(UNREAD);
    await waitFor(() => expect(readPaths()).toEqual(expect.arrayContaining([A, B])));
    expect(readPaths()).not.toContain(PHOTO);

    expect(await noticeItems()).toEqual(["Title for one.flac: yours “Earlier draft”, file now “Later queued title”"]);
    await change("Artist", "Someone");
    expect(applyButton(2).disabled).toBe(true);
    expect(JSON.stringify(mocks.run.mock.calls)).not.toContain("Earlier draft");
  });

  it("Try again reads every selected audio file again and leaves the photo viewer loaded", async () => {
    unreadable.add(B);
    await start();
    await add(A, B, PHOTO);
    await region(UNREAD);
    const photo = await screen.findByRole("heading", { name: "photo.jpg" });

    unreadable.delete(B);
    mocks.read.mockClear();
    await tryAgainIn(UNREAD);
    await waitFor(() => expect(readPaths()).toEqual(expect.arrayContaining([A, B])));
    expect(readPaths()).not.toContain(PHOTO);
    expect(photo.isConnected).toBe(true);
    expect((await field("Title for one.flac")).value).toBe("Song 1");
  });

  const SETTLED: [JobState, JobState][] = [
    ["queued", "done"],
    ["running", { error: { message: "Disk full", detail: null } }],
    ["paused", "cancelled"],
  ];
  for (const [unfinished, ended] of SETTLED) {
    it(`holds a file while its save is ${unfinished} and reads it once the save is ${typeof ended === "string" ? ended : "failed"}`, async () => {
      jobs = [job("job-1", [item(A, { title: "Queued" })], unfinished)];
      await start();
      await add(A);
      const panel = await region(WAITING);
      expect(panel.textContent).toContain("one.flac");
      expect(panel.textContent).toContain("Goop is still saving tags to these files. Editing opens again once the save in the queue finishes.");
      expect(screen.queryByLabelText("Title")).toBeNull();
      expect(readPaths()).not.toContain(A);

      await setState("job-1", ended);
      expect((await field("Title")).value).toBe("Song 1");
      expect(readPaths()).toContain(A);
      expect(screen.queryByRole("region", { name: WAITING })).toBeNull();
    });
  }

  it("holds a file saved a moment ago until a queue list fetched after the save leaves the job out", async () => {
    await start();
    await add(A);
    await change("Title", "Mine");
    listMode = "pending";
    mocks.run.mockImplementationOnce(async () => "job-unlisted");
    await save(1);
    await waitFor(() => expect(listed("one.flac")).toBeNull());

    await add(A);
    expect((await region(WAITING)).textContent).toContain("one.flac");
    expect(screen.queryByLabelText("Title")).toBeNull();

    listMode = "normal";
    await settleLists((list) => list.resolve([]));
    expect((await field("Title")).value).toBe("Song 1");
  });

  it("holds audio until the queue is checked, and offers Try again when it cannot be", async () => {
    listMode = "pending";
    await start();
    await add(A, PHOTO);
    await screen.findByText(CHECKING);
    await screen.findByRole("heading", { name: "photo.jpg" });
    expect(screen.queryByLabelText("Title")).toBeNull();

    await settleLists((list) => list.reject(new Error("Queue offline")));
    const failed = await region(QUEUE_FAILED);
    expect(failed.textContent).toContain("Goop could not check the queue for unfinished tag saves, so tag editing stays closed.");
    expect(screen.queryByLabelText("Title")).toBeNull();

    listMode = "normal";
    await tryAgainIn(QUEUE_FAILED);
    expect((await field("Title")).value).toBe("Song 1");
  });

  it("holds every selected audio file while a tag save in the queue cannot be read", async () => {
    jobs = [job("job-1", "garbled")];
    await start();
    await add(A, B, PHOTO);
    const panel = await region(WAITING);
    expect(panel.textContent).toContain("one.flac");
    expect(panel.textContent).toContain("two.flac");
    await screen.findByRole("heading", { name: "photo.jpg" });
    expect(readPaths()).not.toContain(A);
    expect(readPaths()).not.toContain(B);
  });

  const ENDED: [string, JobState][] = [["failed", { error: { message: "Disk full", detail: null } }], ["cancelled", "cancelled"]];
  for (const [name, ended] of ENDED) {
    it(`closes an open editor when a ${name} save for its file is queued again, keeping the typed edit`, async () => {
      jobs = [job("job-1", [item(A, { title: "Queued" })], ended)];
      await start();
      await add(A);
      await change("Title", "Mine");

      await setState("job-1", "queued");
      expect((await region(WAITING)).textContent).toContain("one.flac");
      expect(screen.queryByLabelText("Title")).toBeNull();
      expect(storedText()).toContain("Mine");

      await finish("job-1");
      expect(await noticeItems()).toEqual(["Title: yours “Mine”, file now “Queued”"]);
    });
  }

  it("refreshes the remaining song when the unreadable one is removed", async () => {
    unreadable.add(B);
    await start();
    await add(A, B, PHOTO);
    await region(UNREAD);
    disk.set(A, { title: "New on disk" });
    mocks.read.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Remove two.flac" }));
    expect((await field("Title")).value).toBe("New on disk");
    expect(readPaths()).toEqual([A]);
  });

  it("can recheck a held file when the completion event was missed", async () => {
    jobs = [job("missed", [item(A, {})])];
    await start();
    await add(A);
    const panel = await region(WAITING);
    jobs = [];
    fireEvent.click(within(panel).getByRole("button", { name: "Check queue again" }));
    expect((await field("Title")).value).toBe("Song 1");
  });

  it("rechecks the file when a retry finishes in the same render", async () => {
    jobs = [job("quick", [item(A, {})], "cancelled")];
    await start();
    await add(A);
    await change("Title", "Mine");
    act(() => {
      store.getState().applyQueue({ job_id: "quick", state: "queued", result: null });
      disk.set(A, { title: "Just written" });
      store.getState().applyQueue({ job_id: "quick", state: "done", result: null });
    });
    expect(await noticeItems()).toEqual(["Title: yours “Mine”, file now “Just written”"]);
    expect(saveButton().disabled).toBe(true);
  });

  it("discards a late read started before a fast retry", async () => {
    jobs = [job("quick", [item(A, {})], "cancelled")];
    let release!: () => void;
    mocks.read.mockImplementationOnce((paths: string[]) => {
      const old = paths.map(readView);
      return new Promise(resolve => { release = () => resolve(old); });
    });
    await start();
    await add(A);
    await waitFor(() => expect(readPaths()).toContain(A));
    act(() => {
      store.getState().applyQueue({ job_id: "quick", state: "queued", result: null });
      disk.set(A, { title: "Just written" });
      store.getState().applyQueue({ job_id: "quick", state: "done", result: null });
    });
    await act(async () => { release(); });
    expect((await field("Title")).value).toBe("Just written");
  });

  it("keeps the retry check in force when the user leaves and reopens Metadata", async () => {
    unreadable.add(B);
    const page = await start();
    await add(A, B);
    await region(UNREAD);
    unreadable.clear();
    listMode = "pending";
    await tryAgainIn(UNREAD);
    await waitFor(() => expect(pendingLists).toHaveLength(1));
    page.unmount();
    mocks.read.mockClear();
    const { default: Page } = await import("@/pages/MetadataPage");
    await act(async () => { render(<MemoryRouter><Page /></MemoryRouter>); });
    expect(readPaths()).toEqual([]);
    expect(screen.queryByLabelText("Title for one.flac")).toBeNull();
    expect(pendingLists).toHaveLength(1);
    await act(async () => { pendingLists[0].resolve([job("running", [item(A, {})])]); });
    await region(WAITING);
    expect(readPaths()).not.toContain(A);
  });

  it("waits for the retry queue check before reading any audio", async () => {
    unreadable.add(B);
    await start();
    await add(A, B, PHOTO);
    await region(UNREAD);
    listMode = "pending";
    unreadable.delete(B);
    mocks.read.mockClear();
    await tryAgainIn(UNREAD);
    await waitFor(() => expect(pendingLists).toHaveLength(1));
    expect(readPaths()).toEqual([]);
    expect(screen.queryByLabelText("Title for one.flac")).toBeNull();
    await settleLists((list) => list.resolve([job("late", [item(A, {})])]));
    expect((await region(WAITING)).textContent).toContain("one.flac");
    expect(readPaths()).toEqual([B]);
  });

  it("keeps the editor closed when the queue cannot be checked on Try again", async () => {
    jobs = [job("job-1", [item(A, { title: "Queued" })])];
    unreadable.add(B);
    await start();
    await add(A, B);
    await region(UNREAD);

    listMode = "fail";
    unreadable.delete(B);
    await tryAgainIn(UNREAD);
    await region(QUEUE_FAILED);
    expect(screen.queryByLabelText("Title for one.flac")).toBeNull();
    expect(screen.queryByLabelText("Title")).toBeNull();
  });
});

describe("a trip through Goop 0.3.12 keeps both tag drafts", () => {
  const BUTTONS: [string, string | null][] = [["Keep my edits", "New 1"], ["Use current tags", null], [OLDER, "Old 2"]];
  for (const [button, title] of BUTTONS) {
    it(`keeps "New 1" and "Old 2" until "${button}" decides the title`, async () => {
      await newTitleThen(() => olderSolo(A, { title: "Old 2" }));
      expect(await noticeItems()).toEqual(["Title: yours “New 1”, from an older Goop “Old 2”, file now “Song 1”"]);
      expect((await field("Title")).disabled).toBe(true);
      expect(storedText()).toContain("New 1");
      expect(storedText()).toContain("Old 2");

      await change("Genre", "Jazz");
      expect(saveButton().disabled).toBe(true);
      await waitFor(() => expect(storedText()).toContain("Jazz"));
      expect(storedText()).toContain("New 1");
      expect(storedText()).toContain("Old 2");
      expect(released()).toBe("v2");

      fireEvent.click(screen.getByRole("button", { name: button }));
      await waitFor(() => expect(notice()).toBeNull());
      await save(1);
      expect(payload(0, A)).toEqual({ ...UNTAGGED, title, genre: "Jazz" });
      expect(released()).toBe("v2");
    });
  }

  it("asks about New 1 against the file once Goop 0.3.12 saved Old 2 to it", async () => {
    const page = await start();
    await add(A);
    await change("Title", "New 1");
    page.unmount();
    olderSolo(A, { title: "Old 2" });
    olderSave(A, { title: "Old 2" });
    await start();
    await add(A);
    expect(await noticeItems()).toEqual(["Title: yours “New 1”, file now “Old 2”"]);
  });

  it("still asks when the older draft is already on the file, and taking it leaves nothing to save", async () => {
    await newTitleThen(() => {
      olderSolo(A, { title: "Old 2" });
      disk.set(A, { ...disk.get(A), title: "Old 2" });
    });
    expect(await noticeItems()).toEqual(["Title: yours “New 1”, from an older Goop “Old 2”, file now “Old 2”"]);
    fireEvent.click(screen.getByRole("button", { name: OLDER }));
    await waitFor(() => expect(notice()).toBeNull());
    expect((await field("Title")).value).toBe("Old 2");
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => expect(soloEdits()).not.toHaveProperty("title"));
  });

  it("keeps album track numbers 11 and 17 for the same file", async () => {
    const page = await start();
    await add(A, B);
    await change("Track number for one.flac", "11");
    page.unmount();
    olderBatch([A, B], { tracks: { [A]: "17" } });
    await start();
    expect(await noticeItems()).toEqual(["Track number for one.flac: yours “11”, from an older Goop “17”, file now (blank)"]);
    expect((await field("Track number for one.flac")).disabled).toBe(true);
    expect((await field("Track number for two.flac")).value).toBe("2");
  });

  it("turns an edit into a question after Goop 0.3.12 cleared the list", async () => {
    await newTitleThen(() => olderSolo(A, {}, { cleared: true }));
    await add(A);
    expect(await noticeItems()).toEqual(["Title: yours “New 1”, file now “Song 1”"]);
    expect(saveButton().disabled).toBe(true);
  });

  it("asks again after Goop 0.3.12 cleared the file and opened it once more", async () => {
    const page = await newTitleThen(() => olderSolo(A));
    expect(await noticeItems()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep my edits" }));
    await waitFor(() => expect(notice()).toBeNull());
    page.unmount();
    olderSolo(A, {}, { cleared: true });
    olderSolo(A);
    await start();
    const items = await noticeItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^Title: yours “New 1”, .*file now “Song 1”$/);
  });

  it("turns edits into questions when Goop 0.3.12 only opened the form", async () => {
    await newTitleThen(() => olderSolo(A));
    expect(await noticeItems()).toEqual(["Title: yours “New 1”, from an older Goop “Song 1”, file now “Song 1”"]);
    expect(saveButton().disabled).toBe(true);
  });

  it("keeps both older drafts from two Goop 0.3.12 sessions", async () => {
    const page = await newTitleThen(() => olderSolo(A, { title: "Old 2" }));
    await noticeItems();
    await waitFor(() => expect(Object.keys(savedEntries())).not.toContain(solo(A, "AudioTagForm.title")));
    page.unmount();
    olderSolo(A, { title: "Old 3" });
    await start();
    expect(await noticeItems()).toEqual(["Title: yours “New 1”, from an older Goop “Old 2”, “Old 3”, file now “Song 1”"]);
  });

  it("settles only the older draft with the third button and leaves a changed file open", async () => {
    const page = await newTitleThen(() => olderSolo(A, { title: "Old 2" }));
    await noticeItems();
    await change("Artist", "Mine");
    await waitFor(() => expect(storedText()).toContain("Mine"));
    page.unmount();
    disk.set(A, { ...disk.get(A), artist: "Artist 2" });
    await start();
    expect(await noticeItems()).toEqual([
      "Title: yours “New 1”, from an older Goop “Old 2”, file now “Song 1”",
      "Artist: yours “Mine”, file now “Artist 2”",
    ]);

    fireEvent.click(screen.getByRole("button", { name: OLDER }));
    await waitFor(() => expect(screen.queryByRole("button", { name: OLDER })).toBeNull());
    expect(await noticeItems()).toEqual(["Artist: yours “Mine”, file now “Artist 2”"]);
    expect((await field("Title")).value).toBe("Old 2");
    expect(saveButton().disabled).toBe(true);
  });
});
