import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, Job, MetadataDomain, MetadataView, MetadataWriteItem, RawTag } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 14. Case 64: a save carries every text item its editor read, so the
// writer can tell a second value or a fuller date apart. Case 65: an older
// Goop's draft for a file of the same name in a folder a link now points
// away from holds the Save. Case 66: two spellings of one selected file.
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

type Answer = "same" | "none" | "uncertain" | "missing";
type Call = { targets: string[]; candidates: string[] };
type Tag = keyof AudioTags;
type Operation = { kind: string; items: MetadataWriteItem[] };

const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const TITLE = "AudioTagForm.title";
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const A = "/one.flac";
const A_CAPS = "/ONE.flac";
const B = "/two.flac";
const C = "/three.flac";
// The review's redirect case: the older Goop's draft path went through a folder
// link to the album; the link points at another folder while the Save runs.
const EARLIER = "/earlier/a.flac";
const ALBUM_A = "/album/a.flac";
const ALBUM_B = "/album/b.flac";
const REDIRECTED = "/redirected/a.flac";
const HELD = "These tags weren't saved.";
const CONFLICTS = "Edits that differ from the file";
const DURATION: RawTag = { group: "Audio", tag: "Duration", value: "3:00" };

// Paths that lead to another path's file, as through a folder link.
let links: Map<string, string>;
// One disk entry for every spelling that differs only in case, as on a volume
// that ignores case, and for every link to the file.
const id = (path: string) => (links.get(path) ?? path).toLowerCase();

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
let refused: Set<string>;
let identityCalls: Call[];
// Saves the writer refused because a file no longer held the tags they were edited from.
let refusals: MetadataWriteItem[][];
let store: (typeof import("@/store/appStore"))["useAppStore"];

// The text items a file stores, as the reader lists them in the Tags group.
function storedItems(tags: Partial<AudioTags> | undefined): RawTag[] {
  const title = tags?.title;
  return title ? [{ group: "Tags", tag: "TrackTitle", value: title }] : [];
}

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const tags = disk.get(id(path));
  const audio = domain === "audio" ? { ...UNTAGGED, ...tags } : null;
  return { path, domain, audio, cover_art: null, raw: [DURATION, ...storedItems(tags)] };
}

// The writer's check: a tag it writes must still hold the value shown, and
// the file must still store the items read, an absent tag matching an empty one.
function changedOnDisk(item: MetadataWriteItem) {
  if (item.expected === null) return false;
  const tags = disk.get(id(item.path));
  const now: AudioTags = { ...UNTAGGED, ...tags };
  const shown = item.expected.shown;
  const writes = (Object.keys(UNTAGGED) as Tag[]).filter(tag => item.audio[tag] !== null);
  if (writes.some(tag => (now[tag] ?? "") !== (shown[tag] ?? ""))) return true;
  return writes.includes("title") && JSON.stringify(storedItems(tags)) !== JSON.stringify(item.expected.stored);
}

// The queued write lands at once unless the writer refuses it; a refused
// batch writes nothing.
function writeToDisk(op: Operation) {
  if (op.items.some(changedOnDisk)) {
    refusals.push(op.items);
    return Promise.resolve("job-1");
  }
  for (const entry of op.items) {
    const set = Object.fromEntries(Object.entries(entry.audio).filter(([, value]) => value !== null));
    disk.set(id(entry.path), { ...disk.get(id(entry.path)), ...set });
  }
  return Promise.resolve("job-1");
}

// The backend's identity check: spellings that differ only in case and links
// to the file are one file, unless `answer` says otherwise.
function identity(answer: (target: string, candidate: string) => Answer = (target, candidate) => id(target) === id(candidate) ? "same" : "none") {
  mockIPC(async (cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(`No backend in tests for ${cmd}`);
    const { targets, candidates } = args as Call;
    identityCalls.push({ targets: [...targets], candidates: [...candidates] });
    return candidates.map(candidate => {
      const found = targets.map(target => answer(target, candidate));
      if (found.includes("same")) return "same";
      if (found.includes("uncertain")) return "uncertain";
      return found.every(entry => entry === "missing") ? "missing" : "none";
    });
  });
}

function job(path: string, jobId: string, state: Job["state"] = "running"): Job {
  const items = [{ path, audio: { ...UNTAGGED, title: "Pending title" }, cover_art: { kind: "keep" }, expected: { shown: UNTAGGED, stored: [] } }];
  const payload = { kind: "checked_write", items, backup: false } as unknown as Job["payload"];
  return { id: jobId, kind: "metadata", state, payload, result: null, priority: 0, attempts: 0, created_at: 0n, started_at: null, finished_at: null };
}

beforeEach(() => {
  links = new Map();
  disk = new Map();
  stored = new Map();
  refused = new Set();
  identityCalls = [];
  refusals = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refused.has(key)) throw new Error("storage unavailable");
      stored.set(key, value);
    },
    removeItem: (key: string) => { stored.delete(key); },
  });
  mocks.open.mockReset();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockImplementation(writeToDisk);
  mocks.list.mockReset().mockResolvedValue([]);
  identity();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  const { default: Alert } = await import("@/components/DraftPersistenceAlert");
  store = (await import("@/store/appStore")).useAppStore;
  return render(<StrictMode><MemoryRouter><Alert /><Page /></MemoryRouter></StrictMode>);
}

function seed(paths: string[]) {
  const shared = JSON.stringify({ version: 2, entries: { [FILES_KEY]: { value: paths } } });
  const hash = draftTextHash(shared);
  stored.set(DRAFT_STORAGE_KEY, shared);
  stored.set(TAG_EDIT_STORAGE_KEY, JSON.stringify({ version: 1, entries: {}, pair: { before: hash, after: hash } }));
}

function seed0312(values: Record<string, unknown>) {
  const entries = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
  const raw = JSON.stringify({ version: 2, entries });
  stored.set(DRAFT_STORAGE_KEY, raw);
  return raw;
}

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const region = (name: string) => screen.findByRole("region", { name });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const held = () => screen.findByText((text) => text.startsWith(HELD));
const heldNow = () => screen.queryByText((text) => text.startsWith(HELD))?.textContent ?? null;
const operation = (index: number) => mocks.run.mock.calls[index]?.[0] as Operation | undefined;
const item = (index: number, path: string) => operation(index)?.items.find((entry) => entry.path === path);
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const shown = (title: string): AudioTags => ({ ...UNTAGGED, title });
const expectedFrom = (title: string) => ({ shown: shown(title), stored: [{ group: "Tags", tag: "TrackTitle", value: title }] });

function pick(path: string) {
  mocks.open.mockResolvedValueOnce([path]);
  fireEvent.click(button("Pick files…"));
}

describe("64: a save carries every text item its editor read", () => {
  it.each([false, true])("album %s: the shown tags and the Tags group, as a checked save", async (album) => {
    disk.set(id(A), { title: "Disk" });
    disk.set(id(B), { title: "Neighbour" });
    seed(album ? [A, B] : [A]);
    await start();
    await change(album ? "Title for one.flac" : "Title", "Mine");
    fireEvent.click(button(album ? "Apply to 2 tracks" : "Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(operation(0)?.kind).toBe("checked_write");
    expect(item(0, A)?.expected).toEqual(expectedFrom("Disk"));
    if (album) expect(item(0, B)?.expected).toEqual(expectedFrom("Neighbour"));
    expect(refusals).toEqual([]);
    expect(disk.get(id(A))?.title).toBe("Mine");
  });
});

describe("65: an older Goop's draft for a file of the same name holds the Save", () => {
  // 0.3.12 stored a title for EARLIER, which reached ALBUM_A through a folder
  // link, and the shared save now refuses writes. The link points elsewhere
  // while the Save runs, so the backend calls EARLIER another file.
  async function redirected(saved: string) {
    disk.set(id(ALBUM_A), { title: "Disk" });
    disk.set(id(ALBUM_B), { title: "Other" });
    links.set(EARLIER, ALBUM_A);
    const before = seed0312({ [FILES_KEY]: [EARLIER], [solo(EARLIER, TITLE)]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await field("Title");
    fireEvent.click(button("Clear"));
    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    pick(saved);
    await change("Title", "New");
    links.set(EARLIER, REDIRECTED);
    return before;
  }

  it("holds with the drafts kept while the stored title can't be retired", async () => {
    const before = await redirected(ALBUM_A);
    fireEvent.click(button("Save in place"));
    await held();
    expect(identityCalls).toContainEqual({ targets: [ALBUM_A], candidates: [EARLIER] });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);
    expect((await field("Title")).value).toBe("New");
    expect(disk.get(id(ALBUM_A))?.title).toBe("Disk");
  });

  it("saves once the stored title is retired", async () => {
    const storedTitle = () => JSON.parse(stored.get(DRAFT_STORAGE_KEY) ?? "{}").entries?.[solo(EARLIER, TITLE)];
    await redirected(ALBUM_A);
    expect(storedTitle()).toEqual({ value: "Disk" });
    refused.clear();
    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(heldNow()).toBeNull();
    expect(storedTitle()).toBeUndefined();
    expect(disk.get(id(ALBUM_A))?.title).toBe("New");
  });

  it("control: a file of another name saves at once", async () => {
    await redirected(ALBUM_B);
    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(heldNow()).toBeNull();
    expect(item(0, ALBUM_B)?.audio.title).toBe("New");
    expect(disk.get(id(ALBUM_B))?.title).toBe("New");
  });
});

describe("66: two spellings of one selected file", () => {
  // An album whose rows are `paths`, with edits on `edited`; then a save,
  // first seen finished, writes A under its lower-case spelling.
  async function finishedSaveOnA(paths: string[], edited: Record<string, string>) {
    disk.set(id(A), { title: "Disk" });
    disk.set(id(B), { title: "Neighbour" });
    disk.set(id(C), { title: "Third" });
    seed(paths);
    await start();
    for (const [label, value] of Object.entries(edited)) await change(label, value);
    disk.set(id(A), { title: "New title" });
    mocks.list.mockResolvedValue([job(A, "other", "done")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    await waitFor(async () => expect((await field("Title for one.flac")).value).toBe("New title"));
  }

  it("holds, reads every row again and keeps both drafts", async () => {
    await finishedSaveOnA([A, A_CAPS, B], { "Title for ONE.flac": "Mine", "Title for two.flac": "Track two" });
    fireEvent.click(button("Apply to 3 tracks"));
    await settle();
    await settle();
    expect(identityCalls).toContainEqual({ targets: [A_CAPS, B], candidates: [A] });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(heldNow()).toContain("changed while Goop was checking");
    await region(CONFLICTS);
    expect((await field("Title for ONE.flac")).value).toBe("Mine");
    expect((await field("Title for two.flac")).value).toBe("Track two");
    expect(disk.get(id(A))?.title).toBe("New title");
    expect(refusals).toEqual([]);
  });

  it("sends the first Apply after Keep my edits", async () => {
    await finishedSaveOnA([A, A_CAPS, B], { "Title for ONE.flac": "Mine", "Title for two.flac": "Track two" });
    fireEvent.click(button("Apply to 3 tracks"));
    await region(CONFLICTS);
    await settle();
    fireEvent.click(button("Keep my edits"));
    await settle();
    fireEvent.click(button("Apply to 3 tracks"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(item(0, A_CAPS)?.audio.title).toBe("Mine");
    expect(item(0, A_CAPS)?.expected).toEqual(expectedFrom("New title"));
    expect(refusals).toEqual([]);
    expect(disk.get(id(A))?.title).toBe("Mine");
    expect(disk.get(id(B))?.title).toBe("Track two");
  });

  it("control: independent rows send on the first click", async () => {
    await finishedSaveOnA([A, B, C], { "Title for two.flac": "Track two", "Title for three.flac": "Track three" });
    fireEvent.click(button("Apply to 3 tracks"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(identityCalls).toContainEqual({ targets: [B, C], candidates: [A] });
    expect(heldNow()).toBeNull();
    expect(refusals).toEqual([]);
    expect(disk.get(id(B))?.title).toBe("Track two");
    expect(disk.get(id(C))?.title).toBe("Track three");
  });
});
