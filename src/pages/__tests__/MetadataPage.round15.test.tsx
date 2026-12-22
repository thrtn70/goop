import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem, RawTag } from "@/types";
import { DRAFT_STORAGE_KEY } from "@/store/draftStorageKeys";

// Round 15. Case 67: an edit made before an album save replaced the stored
// value under the same shown text asks before it sends. Case 68: the same
// after a restart, for a single form and an album's per-track title. Case 69:
// an older Goop's draft for a file whose name the volume treats as the saved
// file's holds the Save.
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
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio", mp3: "audio" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const TITLE = "AudioTagForm.title";
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const A = "/one.flac";
const B = "/two.flac";
const HELD = "These tags weren't saved.";
const CONFLICTS = "Edits that differ from the file";
const DURATION: RawTag = { group: "Audio", tag: "Duration", value: "3:00" };

// Paths that lead to another path's file, as through a folder link.
let links: Map<string, string>;
// One disk entry for every spelling the volume folds together (case, Unicode
// form, ß and SS) and for every link to the file.
const fold = (text: string) => text.normalize("NFC").toUpperCase().toLowerCase();
const id = (path: string) => fold(links.get(path) ?? path);

// Each file's stored text items, in file order.
let disk: Map<string, readonly Item[]>;
let stored: Map<string, string>;
let refused: Set<string>;
let identityCalls: Call[];
// Saves the writer refused because a file no longer held the tags they were edited from.
let refusals: MetadataWriteItem[][];

const put = (path: string, items: readonly Item[]) => disk.set(id(path), items);
const itemsOf = (path: string) => disk.get(id(path)) ?? [];
const asRaw = (items: readonly Item[]): RawTag[] => items.map(([tag, value]) => ({ group: "Tags", tag, value }));

// The reader shows each field's first stored value, and a year's first four characters.
function shownFrom(items: readonly Item[]): AudioTags {
  const shown = { ...UNTAGGED };
  for (const tag of TAGS) {
    const value = items.find(([key]) => KEYS[tag].includes(key))?.[1] ?? null;
    shown[tag] = tag === "year" && value !== null ? value.slice(0, 4) : value;
  }
  return shown;
}

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];
  const items = itemsOf(path);
  const audio = domain === "audio" ? shownFrom(items) : null;
  return { path, domain, audio, cover_art: null, raw: [DURATION, ...asRaw(items)] };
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

// The queued write lands at once unless the writer refuses it; a refused batch
// writes nothing. A written field replaces every item of its keys with one.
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
    put(entry.path, items);
  }
  return Promise.resolve("job-1");
}

const sameFile = (target: string, candidate: string): Answer => id(target) === id(candidate) ? "same" : "none";

// The backend's identity check: spellings the volume folds together and links
// to the file are one file, unless `answer` says otherwise.
function identity(answer: (target: string, candidate: string) => Answer = sameFile) {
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
  return render(<StrictMode><MemoryRouter><Alert /><Page /></MemoryRouter></StrictMode>);
}

async function restart(current: { unmount: () => void }) {
  current.unmount();
  return start();
}

function seed0312(values: Record<string, unknown>) {
  const entries = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
  const raw = JSON.stringify({ version: 2, entries });
  stored.set(DRAFT_STORAGE_KEY, raw);
  return raw;
}

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const listed = (name: string) => screen.queryByRole("button", { name: `Remove ${name}` });
const held = () => screen.findByText((text) => text.startsWith(HELD));
const heldNow = () => screen.queryByText((text) => text.startsWith(HELD))?.textContent ?? null;
const notice = () => screen.queryByRole("region", { name: CONFLICTS });
const noticeItems = async () =>
  within(await screen.findByRole("region", { name: CONFLICTS })).getAllByRole("listitem").map(entry => entry.textContent);
const operation = (index: number) => mocks.run.mock.calls[index]?.[0] as Operation | undefined;
const item = (index: number, path: string) => operation(index)?.items.find((entry) => entry.path === path);
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(button("Pick files…"));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

function pick(path: string) {
  mocks.open.mockResolvedValueOnce([path]);
  fireEvent.click(button("Pick files…"));
}

async function apply(n: number) {
  fireEvent.click(button(`Apply to ${n} tracks`));
  await waitFor(() => expect(listed("one.flac")).toBeNull());
}

async function save(calls: number) {
  fireEvent.click(button("Save in place"));
  await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(calls));
}

describe("67: a single form's edit an album save replaced under the same shown text", () => {
  // Year 2025 is typed over 2024 for one file, then the album writes the full
  // date 2024-12-31 to both files. The single form still shows 2024.
  async function overtaken(albumField: string, albumValue: string) {
    put(A, [["TrackTitle", "Song 1"], ["RecordingDate", "2024"]]);
    put(B, [["TrackTitle", "Song 2"], ["RecordingDate", "2024"]]);
    await start();
    await add(A);
    await change("Year", "2025");
    await add(B);
    await change(albumField, albumValue);
    await apply(2);
    await add(A);
  }

  it("asks, showing the stored date, and sends nothing until a button is chosen", async () => {
    await overtaken("Year", "2024-12-31");
    expect(itemsOf(A)).toEqual([["TrackTitle", "Song 1"], ["RecordingDate", "2024-12-31"]]);
    expect(await noticeItems()).toEqual(["Year: yours “2025”, file now “2024”, stored as “2024-12-31”"]);
    expect(button("Save in place").disabled).toBe(true);

    await change("Genre", "Disco");
    expect(button("Save in place").disabled).toBe(true);
    fireEvent.click(button("Save in place"));
    await settle();
    expect(mocks.run).toHaveBeenCalledTimes(1);

    await change("Year", "2026");
    expect(await noticeItems()).toEqual(["Year: yours “2026”, file now “2024”, stored as “2024-12-31”"]);
    expect(button("Save in place").disabled).toBe(true);

    fireEvent.click(button("Keep my edits"));
    expect(notice()).toBeNull();
    await save(2);
    expect(item(1, A)?.audio).toEqual({ ...UNTAGGED, year: "2026", genre: "Disco" });
    expect(item(1, A)?.expected?.stored).toContainEqual({ group: "Tags", tag: "RecordingDate", value: "2024-12-31" });
    expect(refusals).toEqual([]);
    expect(itemsOf(A)).toEqual([["TrackTitle", "Song 1"], ["RecordingDate", "2026"], ["Genre", "Disco"]]);
  });

  it("uses the file's date when asked", async () => {
    await overtaken("Year", "2024-12-31");
    await noticeItems();
    fireEvent.click(button("Use current tags"));
    expect(notice()).toBeNull();
    expect((await field("Year")).value).toBe("2024");
    expect(button("Save in place").disabled).toBe(true);
  });

  it("control: an album save of another field leaves the edit to send", async () => {
    await overtaken("Genre", "Rock");
    expect((await field("Year")).value).toBe("2025");
    expect(notice()).toBeNull();
    await save(2);
    expect(item(1, A)?.audio).toEqual({ ...UNTAGGED, year: "2025" });
    expect(refusals).toEqual([]);
  });
});

describe("68: a restored edit whose field gained a stored value", () => {
  it("asks for a single form's artist", async () => {
    put(A, [["TrackTitle", "Song 1"], ["TrackArtist", "A"]]);
    const page = await start();
    await add(A);
    await change("Artist", "B");
    put(A, [["TrackTitle", "Song 1"], ["TrackArtist", "A"], ["TrackArtist", "Guest"]]);
    await restart(page);
    expect(await noticeItems()).toEqual(["Artist: yours “B”, file now “A”, stored as “A”, “Guest”"]);
    expect(button("Save in place").disabled).toBe(true);
    fireEvent.click(button("Keep my edits"));
    await save(1);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, artist: "B" });
    expect(refusals).toEqual([]);
    expect(itemsOf(A)).toEqual([["TrackTitle", "Song 1"], ["TrackArtist", "B"]]);
  });

  it("asks for an album's per-track title", async () => {
    put(A, [["TrackTitle", "Disk"]]);
    put(B, [["TrackTitle", "Song 2"], ["TrackNumber", "2"]]);
    const page = await start();
    await add(A, B);
    await change("Title for one.flac", "Mine");
    put(A, [["TrackTitle", "Disk"], ["TrackTitle", "Live"]]);
    await restart(page);
    expect(await noticeItems()).toEqual(["Title for one.flac: yours “Mine”, file now “Disk”, stored as “Disk”, “Live”"]);
    expect(button("Apply to 2 tracks").disabled).toBe(true);
    fireEvent.click(button("Keep my edits"));
    await apply(2);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, title: "Mine" });
    expect(refusals).toEqual([]);
  });

  it("control: a file whose stored values didn't change sends the edit", async () => {
    put(A, [["TrackTitle", "Song 1"], ["TrackArtist", "A"]]);
    const page = await start();
    await add(A);
    await change("Artist", "B");
    await restart(page);
    expect((await field("Artist")).value).toBe("B");
    expect(notice()).toBeNull();
    await save(1);
    expect(item(0, A)?.audio).toEqual({ ...UNTAGGED, artist: "B" });
  });
});

describe("69: an older Goop's draft for a name the volume treats as the saved file", () => {
  // 0.3.12 stored a title for `stale`, which reached the album through a
  // folder link, and the shared save now refuses writes. The link points
  // elsewhere while the Save runs.
  async function rolledBack(stale: string, album: string, saved: string) {
    put(album, [["TrackTitle", "Disk"]]);
    links.set(stale, album);
    const before = seed0312({ [FILES_KEY]: [stale], [solo(stale, TITLE)]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await field("Title");
    fireEvent.click(button("Clear"));
    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    pick(saved);
    await change("Title", "New");
    links.set(stale, `/redirected${stale.slice(stale.lastIndexOf("/"))}`);
    return before;
  }

  async function expectHeld(before: string, saved: string) {
    fireEvent.click(button("Save in place"));
    await held();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);
    expect((await field("Title")).value).toBe("New");
    expect(itemsOf(saved)).toEqual([["TrackTitle", "Disk"]]);
  }

  async function expectSaved(saved: string) {
    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(heldNow()).toBeNull();
    expect(itemsOf(saved)).toEqual([["TrackTitle", "New"]]);
  }

  it("holds a name that differs only by ß and SS", async () => {
    const before = await rolledBack("/earlier/Straße.flac", "/album/Straße.flac", "/album/STRASSE.flac");
    await expectHeld(before, "/album/STRASSE.flac");
    expect(identityCalls).toContainEqual({ targets: ["/album/STRASSE.flac"], candidates: ["/earlier/Straße.flac"] });
  });

  describe("a short name", () => {
    const STALE = "/earlier/LONGSO~1.MP3";
    const SAVED = "/album/Long Song Name.mp3";
    const SIBLING = "/album/LONGSO~1.MP3";

    it("holds when the stale name in the saved file's folder is the saved file", async () => {
      links.set(SIBLING, SAVED);
      const before = await rolledBack(STALE, SAVED, SAVED);
      await expectHeld(before, SAVED);
      expect(identityCalls).toContainEqual({ targets: [SAVED], candidates: [STALE, SIBLING] });
    });

    it("control: saves when that name is another file", async () => {
      await rolledBack(STALE, SAVED, SAVED);
      await expectSaved(SAVED);
      expect(identityCalls).toContainEqual({ targets: [SAVED], candidates: [STALE, SIBLING] });
    });

    it("control: saves when nothing is at that name", async () => {
      identity((target, candidate) => candidate === SIBLING ? "missing" : sameFile(target, candidate));
      await rolledBack(STALE, SAVED, SAVED);
      await expectSaved(SAVED);
    });
  });
});
