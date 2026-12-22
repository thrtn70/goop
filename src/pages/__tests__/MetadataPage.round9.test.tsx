import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 9. Case 36: typing never removes a kept text in the album editor.
// Cases 38 to 41: a tag save waits while the shared save still holds an older
// tag value that 0.3.12 could write back over the file. Case 42: row identities.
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

type Entries = Record<string, { value: unknown }>;

const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const batch = (paths: string[], slot: string) => JSON.stringify(["metadata", "batch", ...[...paths].sort(), slot]);
const A = "/one.flac";
const B = "/two.flac";
const PANEL = "Kept from an older Goop";
const HELD = "These tags weren't saved.";
const ALERT_LINE = "Until then, an older Goop may still show earlier tag edits, including ones dismissed here.";

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
// Keys whose writes storage refuses right now.
let refused: Set<string>;
// The shared save as it stood when each tag write was queued.
let sharedAtRun: (string | undefined)[];

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const audio = domain === "audio" ? { ...UNTAGGED, ...disk.get(path) } : null;
  return { path, domain, audio, cover_art: null, raw: [] };
}

// The queued write lands at once: each tag it sets replaces the file's.
function writeToDisk(op: { items: MetadataWriteItem[] }) {
  sharedAtRun.push(stored.get(DRAFT_STORAGE_KEY));
  for (const item of op.items) {
    const set = Object.fromEntries(Object.entries(item.audio ?? {}).filter(([, value]) => value !== null));
    disk.set(item.path, { ...disk.get(item.path), ...set });
  }
  return Promise.resolve("job-1");
}

beforeEach(() => {
  disk = new Map();
  stored = new Map();
  refused = new Set();
  sharedAtRun = [];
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
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  const { default: Alert } = await import("@/components/DraftPersistenceAlert");
  return render(<StrictMode><MemoryRouter><Alert /><Page /></MemoryRouter></StrictMode>);
}

// A finished pair of saves from this Goop: the shared save lists the files and
// the tag save holds the given entries.
function seed(paths: string[], tagEntries: Record<string, unknown>) {
  const shared = JSON.stringify({ version: 2, entries: { [FILES_KEY]: { value: paths } } });
  const hash = draftTextHash(shared);
  const entries: Entries = Object.fromEntries(Object.entries(tagEntries).map(([key, value]) => [key, { value }]));
  stored.set(DRAFT_STORAGE_KEY, shared);
  stored.set(TAG_EDIT_STORAGE_KEY, JSON.stringify({ version: 1, entries, pair: { before: hash, after: hash } }));
}

// A shared save 0.3.12 wrote: no tag save, older tag slots in the shared save.
function seed0312(values: Record<string, unknown>) {
  const entries = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
  const raw = JSON.stringify({ version: 2, entries });
  stored.set(DRAFT_STORAGE_KEY, raw);
  return raw;
}

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const region = (name: string) => screen.findByRole("region", { name });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const saveButton = () => button("Save in place");
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const panelButtons = () => {
  const panel = screen.queryByRole("region", { name: PANEL });
  return panel ? within(panel).getAllByRole("button").map((entry) => entry.getAttribute("aria-label")) : [];
};
const entriesOf = (raw: string | undefined): Entries => raw ? (JSON.parse(raw) as { entries: Entries }).entries : {};
const tagEntries = () => entriesOf(stored.get(TAG_EDIT_STORAGE_KEY));
const sent = (index: number, path: string) =>
  (mocks.run.mock.calls[index]?.[0] as { items: MetadataWriteItem[] } | undefined)?.items.find((entry) => entry.path === path)?.audio;

// 0.3.12's single form, its Artist-only save: a stored title that differs from
// the file is sent with it.
function released0312Title(path: string) {
  const saved = entriesOf(stored.get(DRAFT_STORAGE_KEY))[solo(path, "AudioTagForm.title")]?.value;
  const file = disk.get(path)?.title ?? "";
  const shown = typeof saved === "string" ? saved : file;
  return shown === file ? null : shown;
}

describe("36: typing in the album editor never removes a kept text", () => {
  type Retype = [name: string, slot: "titlesSetAside" | "tracksSetAside", label: string, path: string, kept: string[], typed: string[]];
  const cases: Retype[] = [
    ["track 1 then 12", "tracksSetAside", "Track number for two.flac", B, ["1"], ["1", "12"]],
    ["title King then Kingdom", "titlesSetAside", "Title for two.flac", B, ["King"], ["K", "Ki", "Kin", "King", "Kingd", "Kingdo", "Kingdom"]],
    ["track 3 then 32", "tracksSetAside", "Track number for one.flac", A, ["3"], ["3", "32"]],
    ["blank then new text", "titlesSetAside", "Title for two.flac", B, ["", "Another"], ["", "N", "Ne", "New"]],
    ["control: one-step replace", "tracksSetAside", "Track number for two.flac", B, ["1"], ["12"]],
  ];

  it.each(cases)("%s", async (_name, slot, label, path, kept, typed) => {
    disk.set(A, { title: "One", track: "1" });
    disk.set(B, { title: "Two", track: "2" });
    const key = batch([A, B], `AudioBatchEditor.${slot}`);
    seed([A, B], { [key]: { [path]: kept } });
    const page = await start();
    await region(PANEL);

    for (const text of typed) {
      await change(label, text);
      expect((await field(label)).value).toBe(text);
      expect(tagEntries()[key]?.value).toEqual({ [path]: kept });
    }
    const offered = kept.flatMap(text => {
      const shown = text === "" ? "(blank)" : `“${text}”`;
      return [`Use ${shown} for ${label}`, `Discard ${shown} for ${label}`];
    });
    await waitFor(() => expect(panelButtons()).toEqual(offered));
    page.unmount();

    await start();
    expect((await field(label)).value).toBe(typed[typed.length - 1]);
    await waitFor(() => expect(panelButtons()).toEqual(offered));
    expect(tagEntries()[key]?.value).toEqual({ [path]: kept });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("control: the single form keeps a text typed then typed past", async () => {
    disk.set(A, { title: "One" });
    const key = solo(A, "AudioTagForm.setAside");
    seed([A], { [key]: { title: ["King"] } });
    await start();
    await region(PANEL);
    for (const text of ["King", "Kingdom"]) {
      await change("Title", text);
      expect(tagEntries()[key]?.value).toEqual({ title: ["King"] });
    }
    await waitFor(() => expect(panelButtons()).toEqual(["Use “King” for Title", "Discard “King” for Title"]));
  });
});

describe("38-39: a song save waits while 0.3.12 could put an older title back", () => {
  it.each([
    ["shared writes refused", [DRAFT_STORAGE_KEY]],
    ["both draft keys refused", [DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY]],
  ])("38: %s through the Save: nothing is queued and the file keeps Disk", async (_name, keys) => {
    disk.set(A, { title: "Disk" });
    const before = seed0312({ [FILES_KEY]: [A], [solo(A, "AudioTagForm.title")]: "Disk" });
    keys.forEach(key => refused.add(key));
    await start();

    expect((await field("Title")).value).toBe("Disk");
    await change("Title", "New");
    fireEvent.click(saveButton());
    expect(await screen.findByText((text) => text.startsWith(HELD))).toBeTruthy();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);
    expect(disk.get(A)?.title).toBe("Disk");
    expect(released0312Title(A)).toBeNull();
    expect((await field("Title")).value).toBe("New");
  });

  it("39: shared writes refused at launch and working by the Save: the save clears Disk first, then queues", async () => {
    disk.set(A, { title: "Disk" });
    seed0312({ [FILES_KEY]: [A], [solo(A, "AudioTagForm.title")]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();

    await change("Title", "New");
    refused.clear();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.title).toBe("New");
    expect(entriesOf(sharedAtRun[0])).not.toHaveProperty([solo(A, "AudioTagForm.title")]);
    expect(screen.queryByText((text) => text.startsWith(HELD))).toBeNull();
    expect(disk.get(A)?.title).toBe("New");
    expect(released0312Title(A)).toBeNull();
  });
});

describe("40: an album dismissed with Use current tags while shared writes fail", () => {
  it("warns in the alert, holds the album save, and saves once writes work again", async () => {
    disk.set(A, { title: "Disk", track: "1" });
    disk.set(B, { title: "Song 2", track: "2" });
    const before = seed0312({
      [FILES_KEY]: [A, B],
      [batch([A, B], "AudioBatchEditor.titles")]: { [A]: "Disk", [B]: "Draft two" },
      [batch([A, B], "AudioBatchEditor.tracks")]: { [A]: "1", [B]: "27" },
    });
    refused.add(DRAFT_STORAGE_KEY);
    await start();

    fireEvent.click(await screen.findByRole("button", { name: "Use current tags" }));
    expect((await field("Title for two.flac")).value).toBe("Song 2");
    expect(await screen.findByText((text) => text.includes(ALERT_LINE))).toBeTruthy();

    await change("Artist", "Artist only");
    fireEvent.click(button("Apply to 2 tracks"));
    expect(await screen.findByText((text) => text.startsWith(HELD))).toBeTruthy();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);

    refused.clear();
    fireEvent.click(button("Apply to 2 tracks"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, B)).toMatchObject({ artist: "Artist only", title: null, track: null });
    const shared = entriesOf(sharedAtRun[0]);
    expect(shared).not.toHaveProperty([batch([A, B], "AudioBatchEditor.titles")]);
    expect(shared).not.toHaveProperty([batch([A, B], "AudioBatchEditor.tracks")]);
    await waitFor(() => expect(screen.queryByText((text) => text.includes(ALERT_LINE))).toBeNull());
  });
});

describe("41: only files with an older value held in the shared save wait", () => {
  it("a file with nothing stale saves while shared writes are refused", async () => {
    disk.set(A, { title: "Song 1" });
    seed0312({ [FILES_KEY]: [A], [solo("/zed.flac", "AudioTagForm.title")]: "Zed" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();

    await change("Title", "New");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.title).toBe("New");
  });

  it("an album with one affected file is held whole", async () => {
    disk.set(A, { title: "Disk", track: "1" });
    disk.set(B, { title: "Two", track: "2" });
    seed0312({ [FILES_KEY]: [A, B], [solo(A, "AudioTagForm.title")]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();

    await change("Artist", "Artist only");
    fireEvent.click(button("Apply to 2 tracks"));
    expect(await screen.findByText((text) => text.startsWith(HELD))).toBeTruthy();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("42: a colon in a file name can't make two kept rows share one identity", () => {
  it("each Discard leaves exactly the rows storage holds", async () => {
    const C = "/one.flac:mix.flac";
    const key = batch([A, C], "AudioBatchEditor.titlesSetAside");
    disk.set(A, { title: "1" });
    disk.set(C, { title: "2" });
    seed([A, C], { [key]: { [A]: ["Z", "mix.flac:Intro"], [C]: ["Intro"] } });
    await start();
    await region(PANEL);

    const rows = () => (tagEntries()[key]?.value ?? {}) as Record<string, string[]>;
    const offered = () => [A, C].flatMap(path => (rows()[path] ?? []).flatMap(text => {
      const label = `Title for ${path.slice(1)}`;
      return [`Use “${text}” for ${label}`, `Discard “${text}” for ${label}`];
    }));
    expect(panelButtons()).toEqual(offered());

    fireEvent.click(button("Discard “Z” for Title for one.flac"));
    await waitFor(() => expect(rows()).toEqual({ [A]: ["mix.flac:Intro"], [C]: ["Intro"] }));
    expect(panelButtons()).toEqual(offered());

    fireEvent.click(button("Discard “mix.flac:Intro” for Title for one.flac"));
    await waitFor(() => expect(rows()).toEqual({ [C]: ["Intro"] }));
    expect(panelButtons()).toEqual(["Use “Intro” for Title for one.flac:mix.flac", "Discard “Intro” for Title for one.flac:mix.flac"]);
  });
});
