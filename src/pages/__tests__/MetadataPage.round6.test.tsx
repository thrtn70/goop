import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { AudioTags, Job, JobState, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";
import { DRAFT_BYTE_LIMIT } from "@/store/workspacePersistence";

// Round 6: a macOS file name with a backslash waits for its queued tag save,
// a second trip through Goop 0.3.12 keeps the unanswered older drafts, an
// interrupted save that Goop 0.3.12 could recreate asks before applying, and
// an edit is never saved without the record of an older draft it dismissed.
// Round 7: a title dismissed here and typed again in Goop 0.3.12 is never
// offered as an edit or sent. Round 8: it is kept aside, off the shared save,
// until Save.
// Each start loads a fresh app and draft store from the same storage and the
// same queue.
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
// The slots Goop 0.3.12's single form saves for every tag, typed or not.
const OLDER_SLOTS: Record<Tag, string> = {
  title: "AudioTagForm.title", artist: "AudioTagForm.artist", album: "AudioTagForm.album",
  album_artist: "AudioTagForm.albumArtist", track: "AudioTagForm.track", disc: "AudioTagForm.disc",
  year: "AudioTagForm.year", genre: "AudioTagForm.genre", composer: "AudioTagForm.composer", comment: "AudioTagForm.comment",
};

const A = "/one.flac";

const WAITING = "Files with a tag save in the queue";

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
// A storage key whose writes fail, as when storage is full.
let refused: string | null;
// The backend's queue.
let jobs: Job[];
let queued: number;
let store: (typeof import("@/store/appStore"))["useAppStore"];

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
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
  disk = new Map();
  stored = new Map();
  refused = null;
  jobs = [];
  queued = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === refused) throw new Error("quota");
      stored.set(key, value);
    },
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
  mocks.list.mockReset().mockImplementation(() => Promise.resolve(jobs.map((entry) => ({ ...entry }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  store = (await import("@/store/appStore")).useAppStore;
  return render(<StrictMode><MemoryRouter><Page /></MemoryRouter></StrictMode>);
}

// Picks files without waiting for their list labels.
function pick(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(screen.getByRole("button", { name: "Pick files…" }));
}

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: "Save in place" }) as HTMLButtonElement;
const readPaths = () => mocks.read.mock.calls.flatMap(([paths]) => paths as string[]);
const region = (name: string) => screen.findByRole("region", { name });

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

// Every live saved draft part, leaving out copies kept aside before a recovery.
const storedText = () =>
  [...stored].filter(([key]) => key.startsWith("goop.workspace-drafts.") && !key.includes(".unreadable")).map(([, raw]) => raw).join("\n");

const noticeItems = async () =>
  within(await region("Edits that differ from the file")).getAllByRole("listitem").map((entry) => entry.textContent);

async function add(...paths: string[]) {
  pick(...paths);
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

function savedEntries(): Entries {
  const raw = stored.get(DRAFT_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { entries: Entries }).entries : {};
}

const listedFiles = (entries: Entries) => (entries[FILES_KEY]?.value as string[] | undefined) ?? [];

// What Goop 0.3.12 leaves in the shared save after its single form was open for
// `path`: all ten tag slots, each the typed text, else its earlier draft, else
// the file's tag. It knows nothing of the tag save and keeps every other entry.
function olderSolo(path: string, typed: Partial<Record<Tag, string>>) {
  const entries = savedEntries();
  for (const [tag, slot] of Object.entries(OLDER_SLOTS) as [Tag, string][]) {
    const earlier = entries[solo(path, slot)]?.value as string | undefined;
    entries[solo(path, slot)] = { value: typed[tag] ?? earlier ?? disk.get(path)?.[tag] ?? "" };
  }
  entries[solo(path, "AudioTagForm.cover")] ??= { value: { kind: "keep" } };
  entries[solo(path, "AudioTagForm.backup")] ??= { value: false };
  if (!listedFiles(entries).includes(path)) entries[FILES_KEY] = { value: [...listedFiles(entries), path] };
  stored.set(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries }));
}

// "New 1" typed for A's title in this Goop, then a Goop 0.3.12 session typing
// "Old 2" for it and any other tags given.
async function newThenOlder(typed: Partial<Record<Tag, string>> = {}) {
  disk.set(A, { title: "Song 1", artist: "Artist 1" });
  const page = await start();
  await add(A);
  await change("Title", "New 1");
  await waitFor(() => expect(storedText()).toContain("New 1"));
  page.unmount();
  olderSolo(A, { ...typed, title: "Old 2" });
}

const TWO_OLDER = "Title: yours “New 1”, from an older Goop “Old 2”, “Old 3”, file now “Song 1”";

describe("a macOS file name with a backslash", () => {
  // The backend reads "song\.flac" as a FLAC file in the folder "/music".
  const SONG = "/music/song\\.flac";

  it("waits for the queued tag save and never sends the older title", async () => {
    disk.set(SONG, { title: "Original" });
    const page = await start();
    pick(SONG);
    await change("Title", "Early");
    await waitFor(() => expect(storedText()).toContain("Early"));
    page.unmount();

    jobs = [job("job-1", [item(SONG, { title: "Newer" })])];
    mocks.read.mockClear();
    await start();
    await region(WAITING);
    expect(readPaths()).not.toContain(SONG);
    expect(screen.queryByLabelText("Title")).toBeNull();

    await finish("job-1");
    expect(await noticeItems()).toEqual(["Title: yours “Early”, file now “Newer”"]);
    await change("Artist", "Someone");
    expect(saveButton().disabled).toBe(true);
    expect(JSON.stringify(mocks.run.mock.calls)).not.toContain("Early");
  });
});

describe("a second trip through Goop 0.3.12", () => {
  it("keeps the first older title when this Goop only loads its drafts in between", async () => {
    await newThenOlder();
    vi.resetModules();
    await import("@/store/workspaceDrafts");
    expect(stored.get(TAG_EDIT_STORAGE_KEY)).toContain("Old 2");
    expect(savedEntries()).not.toHaveProperty([solo(A, "AudioTagForm.title")]);

    olderSolo(A, { title: "Old 3" });
    await start();
    expect(await noticeItems()).toEqual([TWO_OLDER]);
  });

  it("keeps the first older title when the page opens, every tag differs from the file and nothing is typed", async () => {
    // No older value matches the file, so opening the form settles nothing.
    await newThenOlder({
      artist: "Older artist", album: "Older album", album_artist: "Older band", track: "7", disc: "2",
      year: "1999", genre: "Older genre", composer: "Older composer", comment: "Older comment",
    });
    const page = await start();
    await field("Title");
    expect(stored.get(TAG_EDIT_STORAGE_KEY)).toContain("Old 2");
    page.unmount();

    olderSolo(A, { title: "Old 3" });
    await start();
    expect(await noticeItems()).toContain(TWO_OLDER);
  });
});

describe("a tag save cut short before the shared save", () => {
  // The shared save of a page with no files listed.
  const EMPTY_LIST = JSON.stringify({
    version: 2,
    entries: { [JSON.stringify(["extract", "UrlHero.lastUrl"])]: { value: null }, [FILES_KEY]: { value: [] } },
  });

  it("asks before applying the edit once Goop 0.3.12 could have written the earlier shared text again", async () => {
    disk.set(A, { title: "Disk", track: "1" });
    stored.set(DRAFT_STORAGE_KEY, EMPTY_LIST);
    refused = DRAFT_STORAGE_KEY;
    const page = await start();
    await add(A);
    await change("Title", "Mine");
    await waitFor(() => expect(stored.get(TAG_EDIT_STORAGE_KEY)).toContain("Mine"));
    page.unmount();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(EMPTY_LIST);

    // Goop 0.3.12 opens A, then Clear leaves exactly the text it had before.
    refused = null;
    olderSolo(A, {});
    stored.set(DRAFT_STORAGE_KEY, EMPTY_LIST);

    await start();
    await add(A);
    expect(await noticeItems()).toEqual(["Title: yours “Mine”, file now “Disk”"]);
    await change("Artist", "Artist only");
    expect(saveButton().disabled).toBe(true);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("an edit saved near the size limit after dismissing an older title", () => {
  const IMAGES_KEY = JSON.stringify(["image", "ImagePage.files"]);
  const PAGE = { [FILES_KEY]: [A], [JSON.stringify(["extract", "UrlHero.lastUrl"])]: null };
  const KEPT = { [solo(A, "AudioTagForm.edits")]: { value: { artist: { value: "Live", base: "" } } } };
  // The tag save that would keep the Artist edit without the dismissed title's record.
  const WITHOUT_RECORD = JSON.stringify({ version: 1, entries: KEPT, pair: { before: draftTextHash(""), after: draftTextHash("") } }).length;
  const asEntries = (values: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
  const shared = (values: Record<string, unknown>) => JSON.stringify({ version: 2, entries: asEntries(values) });

  // Image page paths that make the page's own shared save `size` bytes long.
  function imagePaths(size: number): string[] {
    const folder = `${"x".repeat(80)}/`.repeat(7);
    const paths = Array.from({ length: 775 }, (_, i) => `/${folder}t${i}.png`);
    while (shared({ ...PAGE, [IMAGES_KEY]: paths }).length + 900 < size) paths.push(`/${folder}p${paths.length}.png`);
    paths.push(`/${"y".repeat(size - shared({ ...PAGE, [IMAGES_KEY]: [...paths, "/"] }).length)}`);
    expect(shared({ ...PAGE, [IMAGES_KEY]: paths }).length).toBe(size);
    return paths;
  }

  // Storage refuses the shared save while the user types an Artist and drops the
  // title an older Goop left, so the tag save is the only one this session writes.
  async function dismissOlderTitle(spare: number) {
    const paths = imagePaths(DRAFT_BYTE_LIMIT - WITHOUT_RECORD - 1 - spare);
    const older = shared({ ...PAGE, [IMAGES_KEY]: paths, [solo(A, "AudioTagForm.title")]: "Old title" });
    stored.set(DRAFT_STORAGE_KEY, older);
    refused = DRAFT_STORAGE_KEY;
    vi.resetModules();
    const { default: Page } = await import("@/pages/MetadataPage");
    const { default: Alert } = await import("@/components/DraftPersistenceAlert");
    const page = render(<StrictMode><MemoryRouter><Alert /><Page /></MemoryRouter></StrictMode>);
    expect((await noticeItems()).join("\n")).toContain("Old title");
    await change("Artist", "Live");
    fireEvent.click(screen.getByRole("button", { name: "Use current tags" }));
    expect(screen.queryByRole("region", { name: "Edits that differ from the file" })).toBeNull();
    return { page, older };
  }

  it("says the edits are too large and saves none of them when the title's record does not fit", async () => {
    const { page, older } = await dismissOlderTitle(0);
    expect(await screen.findByText(/too large to keep after a restart/)).toBeTruthy();
    expect(stored.get(TAG_EDIT_STORAGE_KEY) ?? "").not.toContain("Live");
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(older);
    page.unmount();

    // As the warning said, neither the Artist edit nor the dismissal outlasts the restart.
    refused = null;
    await start();
    expect((await noticeItems()).join("\n")).toContain("Old title");
    expect((await field("Artist")).value).toBe("");
  });

  it("keeps the Artist edit and the dismissal together when both fit", async () => {
    const { page } = await dismissOlderTitle(200);
    await waitFor(() => expect(stored.get(TAG_EDIT_STORAGE_KEY)).toContain("Live"));
    page.unmount();

    refused = null;
    await start();
    expect((await field("Artist")).value).toBe("Live");
    expect((await noticeItems()).join("\n")).not.toContain("Old title");
  });
});

describe("a title dismissed here and typed again in Goop 0.3.12", () => {
  it("sets the title aside, asks only about the new artist and Save drops it", async () => {
    disk.set(A, { title: "Song 1", artist: "Artist 1" });
    stored.set(DRAFT_STORAGE_KEY, JSON.stringify({
      version: 2, entries: { [FILES_KEY]: { value: [A] }, [solo(A, "AudioTagForm.title")]: { value: "Old title" } },
    }));
    // Storage refuses the shared save, so only the tag save records the dismissal.
    refused = DRAFT_STORAGE_KEY;
    const page = await start();
    expect((await noticeItems()).join("\n")).toContain("Old title");
    fireEvent.click(screen.getByRole("button", { name: "Use current tags" }));
    await waitFor(() => expect(stored.get(TAG_EDIT_STORAGE_KEY)).toContain("absorbed"));
    page.unmount();

    // Goop 0.3.12 clears its list, adds the file again and types the same title and a new artist.
    refused = null;
    stored.set(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: { [FILES_KEY]: { value: [] } } }));
    olderSolo(A, { title: "Old title", artist: "New artist" });

    await start();
    expect(await noticeItems()).toEqual(["Artist: yours “New artist”, file now “Artist 1”"]);
    expect((await field("Title")).value).toBe("Song 1");
    expect(savedEntries()).not.toHaveProperty([solo(A, "AudioTagForm.title")]);
    expect(within(await region("Kept from an older Goop")).getByText(/Old title/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep my edits" }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(mocks.run.mock.calls)).not.toContain("Old title");
    await waitFor(() => expect(savedEntries()).not.toHaveProperty([solo(A, "AudioTagForm.edits")]));
    expect(storedText()).not.toContain("Old title");
  });
});
