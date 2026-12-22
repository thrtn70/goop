import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY } from "@/store/draftStorageKeys";

// Audio tag drafts hold only what the user typed, each with the value it
// replaced. A save made elsewhere, a restart, or a draft an older version
// saved must never turn a value the user did not type into a write.
// Each start loads a fresh draft store from the same storage.
const mocks = vi.hoisted(() => ({ open: vi.fn(), run: vi.fn(), read: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: vi.fn() }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, queue: { ...real.api.queue, list: async () => [] }, metadata: { ...real.api.metadata, run: mocks.run, read: mocks.read } } };
});

const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio", jpg: "image" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const batch = (paths: string[], slot: string) => JSON.stringify(["metadata", "batch", ...paths, slot]);

const READ_FAILURE = "Drive not connected";

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
// Files whose drive is gone: reading them returns the view the backend sends
// for a failed read, with no tags.
let unreadable: Set<string>;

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

beforeEach(() => {
  disk = new Map([["/one.flac", { title: null, track: null }], ["/two.flac", { title: "Song 2", track: "2" }]]);
  stored = new Map();
  unreadable = new Set();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  mocks.open.mockReset();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockImplementation(async (op: { items: MetadataWriteItem[] }) => { write(op.items); return "job"; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  return render(<StrictMode><MemoryRouter><Page /></MemoryRouter></StrictMode>);
}

async function restart(current: { unmount: () => void }) {
  current.unmount();
  return start();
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
  (mocks.run.mock.calls[call][0] as { items: MetadataWriteItem[] }).items.find(item => item.path === path)?.audio;

async function apply(n: number) {
  fireEvent.click(applyButton(n));
  await waitFor(() => expect(listed("one.flac")).toBeNull());
}

async function save(calls: number) {
  fireEvent.click(saveButton());
  await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(calls));
}

function savedEntries(): Record<string, { value: unknown }> {
  const raw = stored.get(DRAFT_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { entries: Record<string, { value: unknown }> }).entries : {};
}

// Every draft entry in storage, whichever saved part holds it.
function everyStoredEntry(): Record<string, { value: unknown }> {
  const drafts = [...stored].filter(([key]) => key.startsWith("goop.workspace-drafts.") && !key.endsWith(".unreadable"));
  const parts = drafts.map(([, raw]) => (JSON.parse(raw) as { entries?: Record<string, { value: unknown }> }).entries ?? {});
  return Object.assign({}, ...parts) as Record<string, { value: unknown }>;
}

function seed(values: Record<string, unknown>) {
  const entries = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
  stored.set(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries }));
}

const notice = () => screen.queryByRole("region", { name: "Edits that differ from the file" });
const noticeItems = async () =>
  within(await screen.findByRole("region", { name: "Edits that differ from the file" })).getAllByRole("listitem").map(item => item.textContent);

describe("audio drafts keep only what was typed", () => {
  for (const restarted of [false, true]) {
    const when = restarted ? "after a restart" : "without a restart";

    it(`an untouched single form adds nothing to a later save of the same file, ${when}`, async () => {
      const page = await start();
      await add("/one.flac");
      expect((await field("Title")).value).toBe("");
      if (restarted) {
        await restart(page);
        expect((await field("Title")).value).toBe("");
      }
      await add("/two.flac");
      await change("Title for one.flac", "New title");
      await change("Track number for one.flac", "12");
      await change("Artist", "New Artist");
      await apply(2);

      await add("/one.flac");
      expect((await field("Title")).value).toBe("New title");
      await change("Genre", "Disco");
      await save(2);
      expect(payload(1, "/one.flac")).toEqual({ ...UNTAGGED, genre: "Disco" });
    });

    it(`a single edit survives an album save of other fields, ${when}`, async () => {
      const page = await start();
      await add("/one.flac");
      await change("Title", "Solo unsent");
      if (restarted) {
        await restart(page);
        expect((await field("Title")).value).toBe("Solo unsent");
      }
      await add("/two.flac");
      await change("Artist", "New Artist");
      await apply(2);

      await add("/one.flac");
      expect((await field("Title")).value).toBe("Solo unsent");
      expect((await field("Artist")).value).toBe("New Artist");
      expect(notice()).toBeNull();
      await change("Genre", "Disco");
      await save(2);
      expect(payload(1, "/one.flac")).toEqual({ ...UNTAGGED, title: "Solo unsent", genre: "Disco" });
    });

    it(`a single edit survives a restart while its album is open, ${when}`, async () => {
      disk.set("/one.flac", { artist: "Old" });
      const page = await start();
      await add("/one.flac");
      await change("Title", "Solo unsent");
      await add("/two.flac");
      await field("Title for two.flac");
      if (restarted) {
        await restart(page);
        await field("Title for two.flac");
      }
      await change("Artist", "New Artist");
      await apply(2);

      await add("/one.flac");
      expect((await field("Title")).value).toBe("Solo unsent");
      await save(2);
      expect(payload(1, "/one.flac")).toEqual({ ...UNTAGGED, title: "Solo unsent" });
    });
  }

  it("saves only the file list while no field is edited", async () => {
    await start();
    await add("/one.flac");
    await field("Title");
    expect(Object.keys(savedEntries())).toEqual([FILES_KEY]);
    await add("/two.flac");
    await field("Title for two.flac");
    expect(Object.keys(savedEntries())).toEqual([FILES_KEY]);
  });

  it("keeps no draft of an edit typed and then undone", async () => {
    await start();
    await add("/one.flac");
    await change("Title", "Typed");
    await change("Title", "");
    await add("/two.flac");
    await change("Title for one.flac", "Typed");
    await change("Title for one.flac", "");
    await waitFor(() => expect(Object.keys(everyStoredEntry())).toEqual([FILES_KEY]));
  });

  it("keeps edits out of the drafts an older version reads, and restores them", async () => {
    const page = await start();
    await add("/one.flac");
    await change("Title", "Solo");
    await add("/two.flac");
    await change("Title for one.flac", "Album");
    await change("Track number for two.flac", "9");
    await waitFor(() => expect(Object.keys(everyStoredEntry())).toHaveLength(4));
    expect(Object.keys(savedEntries())).toEqual([FILES_KEY]);

    await restart(page);
    expect((await field("Title for one.flac")).value).toBe("Album");
    expect((await field("Track number for two.flac")).value).toBe("9");
  });

  it("restores a typed value and a cleared one after a restart and sends both", async () => {
    disk.set("/one.flac", { artist: "Band" });
    const page = await start();
    await add("/one.flac");
    await change("Title", "New");
    await change("Artist", "");
    await restart(page);
    expect((await field("Title")).value).toBe("New");
    expect((await field("Artist")).value).toBe("");
    await save(1);
    expect(payload(0, "/one.flac")).toEqual({ ...UNTAGGED, title: "New", artist: "" });
  });
});

describe("album per-track fields send only what was typed in that album", () => {
  for (const type of ["title", "track"] as const) {
    for (const blank of [true, false]) {
      for (const order of [["/two.flac", "/one.flac"], ["/one.flac", "/two.flac"]]) {
        it(`a ${type} a larger album saved is not sent again (${blank ? "untagged" : "tagged"} file, added as ${order.join(", ")})`, async () => {
          if (blank) disk.set("/two.flac", { title: null, track: null });
          const label = type === "title" ? "Title for " : "Track number for ";
          const pending = type === "title" ? "One pending" : "11";
          const saved = type === "title" ? "Song 2 saved" : "22";
          await start();
          await add("/one.flac", "/two.flac");
          await change(`${label}one.flac`, pending);
          await add("/three.flac");
          await change(`${label}two.flac`, saved);
          await apply(3);
          expect(payload(0, "/one.flac")?.[type]).toBeNull();
          expect(disk.get("/two.flac")?.[type]).toBe(saved);

          await add(...order);
          expect((await field(`${label}two.flac`)).value).toBe(saved);
          expect((await field(`${label}one.flac`)).value).toBe(pending);
          if (!blank) await change("Artist", "Later Artist");
          expect(applyButton(2).disabled).toBe(false);
          await apply(2);
          expect(payload(1, "/two.flac")).toEqual({ ...UNTAGGED, artist: blank ? null : "Later Artist" });
          expect(payload(1, "/one.flac")?.[type]).toBe(pending);
        });
      }
    }
  }
});

describe("saving one album leaves other albums' drafts", () => {
  for (const [second, relation] of [["/two.flac", "whose files start"], ["/z.flac", "sharing a file with"]]) {
    it(`saving an album ${relation} an unsent larger album keeps that album's comment`, async () => {
      const commentKey = batch(["/one.flac", "/two.flac", "/z.flac"], "AudioBatchEditor.comment");
      await start();
      await add("/one.flac", "/two.flac", "/z.flac");
      await change("Comment", "Unsent three");
      expect(savedEntries()[commentKey]?.value).toBe("Unsent three");
      await add("/zz.flac");
      await change("Artist", "Four tracks");
      await apply(4);

      await add("/one.flac", second);
      await change("Genre", "Dual");
      await apply(2);
      expect(savedEntries()[commentKey]?.value).toBe("Unsent three");

      await add("/one.flac", "/two.flac", "/z.flac");
      expect((await field("Comment")).value).toBe("Unsent three");
    });
  }
});

describe("an edit the file's tags have since overtaken", () => {
  it("asks before a single form saves an edit an album save overtook", async () => {
    await start();
    await add("/one.flac");
    await change("Title", "Mine");
    await add("/two.flac");
    await change("Title for one.flac", "Album title");
    await apply(2);

    await add("/one.flac");
    expect(await noticeItems()).toEqual(["Title: yours “Mine”, file now “Album title”"]);
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep my edits" }));
    expect(notice()).toBeNull();
    expect((await field("Title")).value).toBe("Mine");
    await save(2);
    expect(payload(1, "/one.flac")).toEqual({ ...UNTAGGED, title: "Mine" });
  });
});

describe("drafts an older version saved with every field filled in", () => {
  const legacySolo = () => {
    disk.set("/one.flac", { title: "Song 1", artist: "Band" });
    seed({
      [FILES_KEY]: ["/one.flac"],
      [solo("/one.flac", "AudioTagForm.title")]: "Old title",
      [solo("/one.flac", "AudioTagForm.artist")]: "",
      [solo("/one.flac", "AudioTagForm.album")]: "",
      [solo("/one.flac", "AudioTagForm.genre")]: "",
    });
  };

  it("shows each saved value that differs from the file and saves nothing until one is chosen", async () => {
    legacySolo();
    const page = await start();
    expect(await noticeItems()).toEqual(["Title: yours “Old title”, file now “Song 1”", "Artist: yours (blank), file now “Band”"]);
    expect((await field("Title")).value).toBe("Old title");
    expect((await field("Artist")).value).toBe("");
    expect(saveButton().disabled).toBe(true);
    expect(Object.keys(savedEntries()).filter(key => /AudioTagForm\.(title|artist|album|genre)"/.test(key))).toEqual([]);

    await restart(page);
    expect(await noticeItems()).toEqual(["Title: yours “Old title”, file now “Song 1”", "Artist: yours (blank), file now “Band”"]);
    fireEvent.click(screen.getByRole("button", { name: "Keep my edits" }));
    expect(notice()).toBeNull();
    expect(saveButton().disabled).toBe(false);
    await save(1);
    expect(payload(0, "/one.flac")).toEqual({ ...UNTAGGED, title: "Old title", artist: "" });
  });

  it("uses the file's current tags when asked", async () => {
    legacySolo();
    await start();
    await noticeItems();
    fireEvent.click(screen.getByRole("button", { name: "Use current tags" }));
    expect(notice()).toBeNull();
    expect((await field("Title")).value).toBe("Song 1");
    expect((await field("Artist")).value).toBe("Band");
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => expect(Object.keys(everyStoredEntry())).toEqual([FILES_KEY]));
  });

  it("drops saved values the file already holds without asking", async () => {
    disk.set("/one.flac", { title: "Song 1" });
    seed({
      [FILES_KEY]: ["/one.flac"],
      [solo("/one.flac", "AudioTagForm.title")]: "Song 1",
      [solo("/one.flac", "AudioTagForm.artist")]: "",
      [solo("/one.flac", "AudioTagForm.track")]: "",
    });
    await start();
    expect((await field("Title")).value).toBe("Song 1");
    expect(notice()).toBeNull();
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => expect(Object.keys(savedEntries())).toEqual([FILES_KEY]));
  });

  for (const choice of ["Keep my edits", "Use current tags"]) {
    it(`asks about an album's saved per-track values, then follows "${choice}"`, async () => {
      disk.set("/one.flac", { title: "Song 1", track: "1" });
      const paths = ["/one.flac", "/two.flac"];
      seed({
        [FILES_KEY]: paths,
        [batch(paths, "AudioBatchEditor.titles")]: { "/one.flac": "Old one", "/two.flac": "Song 2" },
        [batch(paths, "AudioBatchEditor.tracks")]: { "/one.flac": "1", "/two.flac": "7" },
      });
      await start();
      expect(await noticeItems()).toEqual(["Title for one.flac: yours “Old one”, file now “Song 1”", "Track number for two.flac: yours “7”, file now “2”"]);
      expect(applyButton(2).disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: choice }));
      expect(notice()).toBeNull();
      if (choice === "Use current tags") {
        expect((await field("Title for one.flac")).value).toBe("Song 1");
        expect((await field("Track number for two.flac")).value).toBe("2");
        expect(applyButton(2).disabled).toBe(true);
        return;
      }
      await apply(2);
      expect(payload(0, "/one.flac")).toEqual({ ...UNTAGGED, title: "Old one" });
      expect(payload(0, "/two.flac")).toEqual({ ...UNTAGGED, track: "7" });
    });
  }
});

describe("a file whose tags cannot be read", () => {
  const failure = () => screen.findByRole("region", { name: "Files Goop could not read" });
  const tryAgain = () => fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  it("keeps a single file's edit until its tags can be read, then asks about the newer save", async () => {
    await start();
    await add("/one.flac");
    await change("Title", "Old draft");
    await add("/two.flac");
    await change("Title for one.flac", "New saved title");
    await apply(2);
    unreadable.add("/one.flac");

    await add("/one.flac");
    expect(within(await failure()).getByText(`one.flac: ${READ_FAILURE}`)).toBeTruthy();
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save in place" })).toBeNull();

    unreadable.delete("/one.flac");
    tryAgain();
    expect(await noticeItems()).toEqual(["Title: yours “Old draft”, file now “New saved title”"]);
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByRole("region", { name: "Files Goop could not read" })).toBeNull();
  });

  it("shows no editor for an album while one of its files cannot be read, then restores its edits", async () => {
    const page = await start();
    await add("/one.flac", "/two.flac");
    await change("Title for one.flac", "Album draft");
    unreadable.add("/two.flac");

    await restart(page);
    expect(within(await failure()).getByText(`two.flac: ${READ_FAILURE}`)).toBeTruthy();
    expect(screen.queryByLabelText("Title for one.flac")).toBeNull();
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Apply to / })).toBeNull();

    unreadable.delete("/two.flac");
    tryAgain();
    expect((await field("Title for one.flac")).value).toBe("Album draft");
    expect(notice()).toBeNull();
  });

  it("keeps an older version's draft while the file cannot be read", async () => {
    disk.set("/one.flac", { title: "Song 1" });
    unreadable.add("/one.flac");
    const legacy = solo("/one.flac", "AudioTagForm.title");
    seed({ [FILES_KEY]: ["/one.flac"], [legacy]: "" });

    await start();
    await failure();
    // The load saves the older draft as an edit, so a later older session cannot replace it.
    expect(everyStoredEntry()[solo("/one.flac", "AudioTagForm.edits")]?.value).toEqual({ title: { value: "", base: null } });
    expect(savedEntries()).not.toHaveProperty([legacy]);

    unreadable.delete("/one.flac");
    tryAgain();
    expect(await noticeItems()).toEqual(["Title: yours (blank), file now “Song 1”"]);
  });

  it("reads again after the read itself fails", async () => {
    await start();
    mocks.read.mockRejectedValue(new Error("Disk busy"));
    await add("/one.flac");
    expect(await screen.findByText("Disk busy")).toBeTruthy();
    mocks.read.mockImplementation(async (paths: string[]) => paths.map(readView));
    tryAgain();
    expect((await field("Title")).value).toBe("");
  });
});

describe("a save waiting to be accepted", () => {
  function pendingSave() {
    let fail: (error: Error) => void = () => undefined;
    mocks.run.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    return async (error: Error) => { await act(async () => { fail(error); }); };
  }
  const control = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
  const disabled = (controls: HTMLInputElement[]) => controls.map(item => item.disabled);

  it("locks the single form until then, and unlocks it with the edits kept if the save fails", async () => {
    const fail = pendingSave();
    await start();
    await add("/one.flac");
    await change("Title", "Mine");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    const controls = () => [control("Title"), control("Artist"), control("Keep a .bak backup"), screen.getByRole("button", { name: "Replace…" }) as HTMLInputElement];
    expect(disabled(controls())).toEqual([true, true, true, true]);

    await fail(new Error("Disk full"));
    await screen.findByRole("button", { name: "Save in place" });
    expect(disabled(controls())).toEqual([false, false, false, false]);
    expect(control("Title").value).toBe("Mine");
  });

  it("locks the album editor until then, and unlocks it with the edits kept if the save fails", async () => {
    const fail = pendingSave();
    await start();
    await add("/one.flac", "/two.flac");
    await change("Title for one.flac", "Album");
    fireEvent.click(applyButton(2));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    const controls = () => [control("Title for one.flac"), control("Track number for two.flac"), control("Artist"), control("Keep .bak backups"), screen.getByRole("button", { name: "Replace…" }) as HTMLInputElement];
    expect(disabled(controls())).toEqual([true, true, true, true, true]);

    await fail(new Error("Disk full"));
    await screen.findByRole("button", { name: "Apply to 2 tracks" });
    expect(disabled(controls())).toEqual([false, false, false, false, false]);
    expect(control("Title for one.flac").value).toBe("Album");
  });
});

describe("a value too long to keep as a draft", () => {
  const TOO_LONG = /Too long to keep as a draft/;

  it("flags the field and still restores the other edits", async () => {
    const page = await start();
    await add("/one.flac");
    await change("Title", "Kept");
    await change("Comment", "x".repeat(65_537));
    expect(screen.getByText(TOO_LONG)).toBeTruthy();

    await restart(page);
    expect((await field("Title")).value).toBe("Kept");
    expect((await field("Comment")).value).toBe("");
    expect(screen.queryByText(TOO_LONG)).toBeNull();
  });

  it("asks again after a restart instead of keeping a very long replaced value", async () => {
    disk.set("/one.flac", { comment: "y".repeat(70_000) });
    const page = await start();
    await add("/one.flac");
    expect((await field("Comment")).value).toHaveLength(70_000);
    expect(screen.queryByText(TOO_LONG)).toBeNull();
    await change("Title", "Kept");
    await change("Comment", "");

    await restart(page);
    expect((await field("Title")).value).toBe("Kept");
    expect((await field("Comment")).value).toBe("");
    expect((await noticeItems()).map(item => item?.slice(0, 22))).toEqual(["Comment: yours (blank)"]);
    expect([...stored.values()].some(raw => raw.includes("y".repeat(5_000)))).toBe(false);
  });
});
