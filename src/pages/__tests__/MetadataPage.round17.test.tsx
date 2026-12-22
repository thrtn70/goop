import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem, RawTag } from "@/types";

// Round 17. Case 71: an edit over a blank field that stored more values than a
// draft keeps asks after a restart, even when the field was emptied since.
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
const A = "/one.flac";
const CONFLICTS = "Edits that differ from the file";
// The most stored values a draft keeps for a field.
const STORED_ITEMS = 64;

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

// Closes Goop, lets another app store `items` in the file, and starts again.
async function reopen(current: { unmount: () => void }, items: readonly Item[]) {
  await settle();
  current.unmount();
  disk.set(A, items);
  return start();
}

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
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

describe("71: a blank field that stored more than a draft keeps, emptied since", () => {
  const TITLE: Item = ["TrackTitle", "Song 1"];

  // An Artist edit over `artists`, then a restart after another app removed
  // every artist, then a Genre edit.
  async function cleared(artists: readonly Item[]) {
    disk.set(A, [TITLE, ...artists]);
    const page = await start();
    await add(A);
    expect((await field("Artist")).value).toBe("");
    await change("Artist", "B");
    await reopen(page, [TITLE]);
    expect((await field("Artist")).value).toBe("B");
    await change("Genre", "Disco");
  }

  const blankFirst = (count: number): Item[] => [["TrackArtist", ""], ...values("TrackArtist", "A", count)];

  describe.each([["more values than a draft keeps", STORED_ITEMS + 1], ["as many values as a draft keeps", STORED_ITEMS]])("%s", (_name, count) => {
    it("asks about the artist and writes nothing", async () => {
      await cleared(blankFirst(count));
      expect(await noticeItems()).toEqual([asks("Artist: yours “B”")]);
      expect(button("Save in place").disabled).toBe(true);
      fireEvent.click(button("Save in place"));
      await settle();
      expect(mocks.run).not.toHaveBeenCalled();
      expect(itemsOf(A)).toEqual([TITLE]);
    });

    it("leaves the artist removed when the current tags are used", async () => {
      await cleared(blankFirst(count));
      await noticeItems();
      fireEvent.click(button("Use current tags"));
      expect(notice()).toBeNull();
      expect((await field("Artist")).value).toBe("");
      await save(1);
      expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, genre: "Disco" });
      expect(refusals).toEqual([]);
      expect(itemsOf(A)).toEqual([TITLE, ["Genre", "Disco"]]);
    });

    it("writes both when the edits are kept", async () => {
      await cleared(blankFirst(count));
      await noticeItems();
      fireEvent.click(button("Keep my edits"));
      expect(notice()).toBeNull();
      await save(1);
      expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, artist: "B", genre: "Disco" });
      expect(refusals).toEqual([]);
    });
  });

  it("asks about a Year that was blank over many dates", async () => {
    disk.set(A, [TITLE, ["RecordingDate", ""], ...values("RecordingDate", "undated ", STORED_ITEMS + 1)]);
    const page = await start();
    await add(A);
    await change("Year", "2024");
    await reopen(page, [TITLE]);
    expect((await field("Year")).value).toBe("2024");
    expect(await noticeItems()).toEqual([asks("Year: yours “2024”")]);
    expect(button("Save in place").disabled).toBe(true);
  });

  it("control: a field that stored nothing restores its edit without asking", async () => {
    await cleared([]);
    expect(notice()).toBeNull();
    await save(1);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, artist: "B", genre: "Disco" });
    expect(refusals).toEqual([]);
  });
});
