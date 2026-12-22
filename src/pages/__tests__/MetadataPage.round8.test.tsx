import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 8, case 33: the "Kept from an older Goop" panel. Older texts this Goop
// set aside are listed when they differ from the file and no edit holds them.
// Use makes a typed edit that Save sends; Discard removes the text; Save,
// Remove and Clear drop the lists; the panel never blocks Save.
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

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const audio = domain === "audio" ? { ...UNTAGGED, ...disk.get(path) } : null;
  return { path, domain, audio, cover_art: null, raw: [] };
}

beforeEach(() => {
  disk = new Map();
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  mocks.open.mockReset();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockResolvedValue("job-1");
  mocks.list.mockReset().mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  return render(<StrictMode><MemoryRouter><Page /></MemoryRouter></StrictMode>);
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

const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const region = (name: string) => screen.findByRole("region", { name });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const saveButton = () => button("Save in place");
const panelButtons = async () =>
  within(await region(PANEL)).getAllByRole("button").map((entry) => entry.getAttribute("aria-label"));
const tagEntries = (): Entries => {
  const raw = stored.get(TAG_EDIT_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { entries: Entries }).entries : {};
};
const storedText = () =>
  [...stored].filter(([key]) => key.startsWith("goop.workspace-drafts.") && !key.includes(".unreadable")).map(([, raw]) => raw).join("\n");
const sent = (index: number, path: string) =>
  (mocks.run.mock.calls[index]?.[0] as { items: MetadataWriteItem[] } | undefined)?.items.find((entry) => entry.path === path)?.audio;

describe("the single form's kept texts", () => {
  it("lists only texts that differ from the file and no edit holds, and never blocks Save", async () => {
    disk.set(A, { title: "Song 1", artist: "Artist 1" });
    seed([A], {
      [solo(A, "AudioTagForm.edits")]: { album: { value: "My album", base: "" } },
      [solo(A, "AudioTagForm.setAside")]: { title: ["Kept title", "Song 1"], artist: ["Artist 1"], album: ["My album"] },
    });
    await start();

    expect(within(await region(PANEL)).getAllByRole("listitem")).toHaveLength(1);
    expect(within(await region(PANEL)).getByText("Title: “Kept title”")).toBeTruthy();
    expect(await panelButtons()).toEqual(["Use “Kept title” for Title", "Discard “Kept title” for Title"]);
    // Round 9: only the file removes a kept text; an edit holding it hides it.
    await waitFor(() => expect(tagEntries()[solo(A, "AudioTagForm.setAside")]?.value).toEqual({ title: ["Kept title"], album: ["My album"] }));
    expect((await field("Title")).value).toBe("Song 1");

    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)).toMatchObject({ title: null, album: "My album" });
    await waitFor(() => expect(storedText()).not.toContain("Kept title"));
  });

  it("Use puts the text in the field as a typed edit that Save sends", async () => {
    disk.set(A, { title: "Song 1" });
    seed([A], { [solo(A, "AudioTagForm.setAside")]: { title: ["Kept title"] } });
    await start();

    fireEvent.click(within(await region(PANEL)).getByRole("button", { name: "Use “Kept title” for Title" }));
    expect((await field("Title")).value).toBe("Kept title");
    expect(screen.queryByRole("region", { name: PANEL })).toBeNull();
    await waitFor(() => expect(tagEntries()[solo(A, "AudioTagForm.edits")]?.value).toEqual({ title: { value: "Kept title", base: "Song 1" } }));
    expect(tagEntries()).not.toHaveProperty([solo(A, "AudioTagForm.setAside")]);

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.title).toBe("Kept title");
    await waitFor(() => expect(storedText()).not.toContain("Kept title"));
  });

  it("Discard removes one text, and it stays removed after a restart", async () => {
    disk.set(A, { title: "Song 1" });
    seed([A], { [solo(A, "AudioTagForm.setAside")]: { title: ["First", "Second"] } });
    const page = await start();

    fireEvent.click(within(await region(PANEL)).getByRole("button", { name: "Discard “First” for Title" }));
    await waitFor(async () => expect(await panelButtons()).toEqual(["Use “Second” for Title", "Discard “Second” for Title"]));
    await waitFor(() => expect(tagEntries()[solo(A, "AudioTagForm.setAside")]?.value).toEqual({ title: ["Second"] }));
    page.unmount();

    await start();
    expect(await panelButtons()).toEqual(["Use “Second” for Title", "Discard “Second” for Title"]);
    expect(storedText()).not.toContain("First");
  });

  it("typing a kept text hides it but keeps it, so typing on brings it back", async () => {
    disk.set(A, { title: "Song 1" });
    seed([A], { [solo(A, "AudioTagForm.setAside")]: { title: ["Kept title"] } });
    await start();
    await region(PANEL);

    fireEvent.change(await field("Title"), { target: { value: "Kept title" } });
    await waitFor(() => expect(screen.queryByRole("region", { name: PANEL })).toBeNull());
    await waitFor(() => expect(tagEntries()[solo(A, "AudioTagForm.edits")]?.value).toEqual({ title: { value: "Kept title", base: "Song 1" } }));
    expect(tagEntries()[solo(A, "AudioTagForm.setAside")]?.value).toEqual({ title: ["Kept title"] });

    fireEvent.change(await field("Title"), { target: { value: "Kept titles" } });
    expect(await panelButtons()).toEqual(["Use “Kept title” for Title", "Discard “Kept title” for Title"]);
  });

  it("Use waits while the field asks about older drafts", async () => {
    disk.set(A, { title: "Song 1" });
    seed([A], {
      [solo(A, "AudioTagForm.edits")]: { title: { value: "Mine", base: null, alternatives: ["Old"] } },
      [solo(A, "AudioTagForm.setAside")]: { title: ["Kept title"] },
    });
    await start();

    expect(await panelButtons()).toEqual(["Use “Kept title” for Title", "Discard “Kept title” for Title"]);
    expect(button("Use “Kept title” for Title").disabled).toBe(true);
    expect(button("Discard “Kept title” for Title").disabled).toBe(false);

    fireEvent.click(button("Keep my edits"));
    await waitFor(() => expect(button("Use “Kept title” for Title").disabled).toBe(false));
    fireEvent.click(button("Use “Kept title” for Title"));
    expect((await field("Title")).value).toBe("Kept title");
  });

  it.each([["Remove", "Remove one.flac"], ["Clear", "Clear"]])("%s drops the kept texts", async (_name, label) => {
    disk.set(A, { title: "Song 1" });
    seed([A], { [solo(A, "AudioTagForm.setAside")]: { title: ["Kept title"] } });
    await start();
    await region(PANEL);

    fireEvent.click(button(label));
    await waitFor(() => expect(storedText()).not.toContain("Kept title"));
    expect(screen.queryByRole("region", { name: PANEL })).toBeNull();
  });
});

describe("the album editor's kept texts", () => {
  it("lists each file's texts, drops the ones the file holds, and Use edits that row", async () => {
    disk.set(A, { title: "Song 1", track: "1" });
    disk.set(B, { title: "Song 2", track: "2" });
    seed([A, B], {
      [batch([A, B], "AudioBatchEditor.titlesSetAside")]: { [A]: ["Song 1", "Kept one"], [B]: ["Kept two"] },
      [batch([A, B], "AudioBatchEditor.tracksSetAside")]: { [B]: ["2", "7"] },
    });
    await start();

    expect(await panelButtons()).toEqual([
      "Use “Kept one” for Title for one.flac", "Discard “Kept one” for Title for one.flac",
      "Use “Kept two” for Title for two.flac", "Discard “Kept two” for Title for two.flac",
      "Use “7” for Track number for two.flac", "Discard “7” for Track number for two.flac",
    ]);
    await waitFor(() => expect(tagEntries()[batch([A, B], "AudioBatchEditor.tracksSetAside")]?.value).toEqual({ [B]: ["7"] }));

    fireEvent.click(button("Use “Kept two” for Title for two.flac"));
    expect((await field("Title for two.flac")).value).toBe("Kept two");
    expect((await field("Title for one.flac")).value).toBe("Song 1");

    fireEvent.click(button("Apply to 2 tracks"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, B)).toMatchObject({ title: "Kept two", track: null });
    expect(sent(0, A)).toMatchObject({ title: null, track: null });
    await waitFor(() => expect(storedText()).not.toContain("Kept one"));
  });
});
