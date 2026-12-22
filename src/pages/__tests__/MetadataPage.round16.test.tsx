import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem, RawTag } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 16. Case 70: a field whose file stores more values, or a longer text,
// than a draft keeps still saves its edit and every other edit of the form.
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
type Item = readonly [string, string];
type Operation = { kind: string; items: MetadataWriteItem[] };

const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
// The stored keys each field reads and replaces, as in a FLAC file's comments.
const KEYS: Record<Tag, readonly string[]> = {
  title: ["TrackTitle"], artist: ["TrackArtist"], album: ["AlbumTitle"], album_artist: ["AlbumArtist"],
  track: ["TrackNumber"], disc: ["DiscNumber"], year: ["RecordingDate", "Year"], genre: ["Genre"],
  comment: ["Comment"], composer: ["Composer"],
};
const TAGS = Object.keys(UNTAGGED) as Tag[];
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const batch = (paths: string[], slot: string) => JSON.stringify(["metadata", "batch", ...[...paths].sort(), slot]);
const A = "/one.flac";
const B = "/two.flac";
const CONFLICTS = "Edits that differ from the file";
const PANEL = "Kept from an older Goop";
// The most stored values, and the longest text, a draft keeps for a field.
const STORED_ITEMS = 64;
const DRAFT_TEXT = 65_536;

// Each file's stored text items, in file order.
let disk: Map<string, readonly Item[]>;
let stored: Map<string, string>;
// Saves the writer refused because a file no longer held the tags they were edited from.
let refusals: MetadataWriteItem[][];

const itemsOf = (path: string) => disk.get(path) ?? [];
const asRaw = (items: readonly Item[]): RawTag[] => items.map(([tag, value]) => ({ group: "Tags", tag, value }));
const values = (tag: string, prefix: string, count: number): Item[] =>
  Array.from({ length: count }, (_, index) => [tag, `${prefix}${index}`] as const);

// The reader shows each field's first stored value.
function shownFrom(items: readonly Item[]): AudioTags {
  const shown = { ...UNTAGGED };
  for (const tag of TAGS) shown[tag] = items.find(([key]) => KEYS[tag].includes(key))?.[1] ?? null;
  return shown;
}

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];
  const items = itemsOf(path);
  return { path, domain, audio: domain === "audio" ? shownFrom(items) : null, cover_art: null, raw: asRaw(items) };
}

// The non-empty stored items a write of `tag` replaces.
const replaced = (raw: readonly RawTag[], tag: Tag) =>
  raw.filter(entry => entry.group === "Tags" && entry.value !== "" && KEYS[tag].includes(entry.tag)).map(entry => [entry.tag, entry.value]);

// The writer's check: each field it writes must still show the value read and
// store the items read for its keys.
function changedOnDisk(item: MetadataWriteItem) {
  if (item.expected === null) return false;
  const { shown, stored: read } = item.expected;
  const now = asRaw(itemsOf(item.path));
  const nowShown = shownFrom(itemsOf(item.path));
  return TAGS.filter(tag => item.audio[tag] !== null).some(tag =>
    (nowShown[tag] ?? "") !== (shown[tag] ?? "") || JSON.stringify(replaced(now, tag)) !== JSON.stringify(replaced(read, tag)));
}

// The queued write lands at once unless the writer refuses it. A written field
// replaces every item of its keys with one.
function writeToDisk(op: Operation) {
  if (op.items.some(changedOnDisk)) {
    refusals.push(op.items);
    return Promise.resolve("job-1");
  }
  for (const entry of op.items) {
    let items = itemsOf(entry.path);
    for (const tag of TAGS) {
      const value = entry.audio[tag];
      if (value === null) continue;
      items = [...items.filter(([key]) => !KEYS[tag].includes(key)), ...(value === "" ? [] : [[KEYS[tag][0], value] as const])];
    }
    disk.set(entry.path, items);
  }
  return Promise.resolve("job-1");
}

beforeEach(() => {
  disk = new Map();
  stored = new Map();
  refusals = [];
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  mocks.open.mockReset();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockImplementation(writeToDisk);
  mocks.list.mockReset().mockResolvedValue([]);
  mockIPC(async (cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(`No backend in tests for ${cmd}`);
    const { targets, candidates } = args as { targets: string[]; candidates: string[] };
    return candidates.map(candidate => targets.includes(candidate) ? "same" : "none");
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  const { default: Alert } = await import("@/components/DraftPersistenceAlert");
  return render(<StrictMode><MemoryRouter><Alert /><Page /></MemoryRouter></StrictMode>);
}

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

async function restart(current: { unmount: () => void }) {
  await settle();
  current.unmount();
  return start();
}

// A shared save 0.3.12 wrote: no tag save, older tag slots in the shared save.
function seed0312(entries: Record<string, unknown>) {
  stored.set(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: asEntries(entries) }));
}

// A finished pair of saves from this Goop: the shared save lists the files and
// the tag save holds the given entries.
function seed(paths: string[], tagEntries: Record<string, unknown>) {
  const shared = JSON.stringify({ version: 2, entries: { [FILES_KEY]: { value: paths } } });
  const hash = draftTextHash(shared);
  stored.set(DRAFT_STORAGE_KEY, shared);
  stored.set(TAG_EDIT_STORAGE_KEY, JSON.stringify({ version: 1, entries: asEntries(tagEntries), pair: { before: hash, after: hash } }));
}

function asEntries(entries: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, { value }]));
}

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const listed = (name: string) => screen.queryByRole("button", { name: `Remove ${name}` });
const notice = () => screen.queryByRole("region", { name: CONFLICTS });
const noticeItems = async () =>
  within(await screen.findByRole("region", { name: CONFLICTS })).getAllByRole("listitem").map(entry => entry.textContent ?? "");
const operation = (index: number) => mocks.run.mock.calls[index]?.[0] as Operation | undefined;
const item = (index: number, path: string) => operation(index)?.items.find((entry) => entry.path === path);
// A notice line that begins with `prefix`.
const asks = (prefix: string) => expect.stringMatching(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(button("Pick files…"));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

async function save(calls: number) {
  fireEvent.click(button("Save in place"));
  await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(calls));
}

async function apply(n: number) {
  fireEvent.click(button(`Apply to ${n} tracks`));
  await waitFor(() => expect(listed("one.flac")).toBeNull());
}

describe("70: a field that stores more than a draft keeps", () => {
  // An Artist edit and a Genre edit, with the file's Artist stored `count` times.
  async function edited(count: number) {
    disk.set(A, [["TrackTitle", "Song 1"], ...values("TrackArtist", "A", count)]);
    const page = await start();
    await add(A);
    await change("Artist", "B");
    await change("Genre", "Disco");
    return restart(page);
  }

  it("keeps both edits and asks only about the artist", async () => {
    await edited(STORED_ITEMS + 1);
    expect((await field("Artist")).value).toBe("B");
    expect((await field("Genre")).value).toBe("Disco");
    expect(await noticeItems()).toEqual([asks("Artist: yours “B”, file now “A0”")]);
    expect(button("Save in place").disabled).toBe(true);

    fireEvent.click(button("Keep my edits"));
    expect(notice()).toBeNull();
    await save(1);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, artist: "B", genre: "Disco" });
    expect(refusals).toEqual([]);
    expect(itemsOf(A)).toEqual([["TrackTitle", "Song 1"], ["TrackArtist", "B"], ["Genre", "Disco"]]);
  });

  it("control: a field stored as many times as a draft keeps restores without asking", async () => {
    await edited(STORED_ITEMS);
    expect((await field("Artist")).value).toBe("B");
    expect((await field("Genre")).value).toBe("Disco");
    expect(notice()).toBeNull();
    await save(1);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, artist: "B", genre: "Disco" });
    expect(refusals).toEqual([]);
  });

  it.each([
    ["as long as a draft's text", DRAFT_TEXT],
    ["longer than a draft's text", DRAFT_TEXT + 1],
  ])("keeps a Comment edit over a stored comment %s, and asks", async (_name, length) => {
    disk.set(A, [["TrackTitle", "Song 1"], ["Comment", "x".repeat(length)]]);
    const page = await start();
    await add(A);
    await change("Comment", "Short");
    await change("Genre", "Disco");
    await restart(page);
    expect((await field("Comment")).value).toBe("Short");
    expect((await field("Genre")).value).toBe("Disco");
    expect(await noticeItems()).toEqual([asks("Comment: yours “Short”")]);

    fireEvent.click(button("Keep my edits"));
    await save(1);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, comment: "Short", genre: "Disco" });
    expect(refusals).toEqual([]);
  });

  it("keeps an older Goop's artist kept over a file with many artists", async () => {
    disk.set(A, [["TrackTitle", "Song 1"], ...values("TrackArtist", "A", STORED_ITEMS + 1)]);
    seed0312({ [FILES_KEY]: [A], [solo(A, "AudioTagForm.artist")]: "Mine" });
    const page = await start();
    expect((await field("Artist")).value).toBe("Mine");
    expect(await noticeItems()).toEqual([asks("Artist: yours “Mine”")]);
    fireEvent.click(button("Keep my edits"));
    expect(notice()).toBeNull();

    await restart(page);
    expect((await field("Artist")).value).toBe("Mine");
    expect(await noticeItems()).toEqual([asks("Artist: yours “Mine”")]);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("keeps both per-track titles when one file stores many titles", async () => {
    disk.set(A, values("TrackTitle", "T", STORED_ITEMS + 1));
    disk.set(B, [["TrackTitle", "Song 2"], ["TrackNumber", "2"]]);
    const page = await start();
    await add(A, B);
    await change("Title for one.flac", "Mine 1");
    await change("Title for two.flac", "Mine 2");
    await restart(page);
    expect((await field("Title for one.flac")).value).toBe("Mine 1");
    expect((await field("Title for two.flac")).value).toBe("Mine 2");
    expect(await noticeItems()).toEqual([asks("Title for one.flac: yours “Mine 1”, file now “T0”")]);

    fireEvent.click(button("Keep my edits"));
    await apply(2);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, title: "Mine 1" });
    expect(item(0, B)?.audio).toEqual({ ...UNTAGGED, title: "Mine 2" });
    expect(refusals).toEqual([]);
  });

  it("keeps a kept title put back over a file with many titles", async () => {
    disk.set(A, values("TrackTitle", "T", STORED_ITEMS + 1));
    disk.set(B, [["TrackTitle", "Song 2"]]);
    seed([A, B], { [batch([A, B], "AudioBatchEditor.titlesSetAside")]: { [A]: ["Kept"] } });
    const page = await start();
    await screen.findByRole("region", { name: PANEL });
    fireEvent.click(button("Use “Kept” for Title for one.flac"));
    expect((await field("Title for one.flac")).value).toBe("Kept");

    await restart(page);
    expect((await field("Title for one.flac")).value).toBe("Kept");
    expect((await field("Title for two.flac")).value).toBe("Song 2");
    expect(screen.queryByRole("region", { name: PANEL })).toBeNull();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});
