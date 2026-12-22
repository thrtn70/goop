import { StrictMode, type ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, Job, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 13. Case 61: every tag save carries the tags its editor showed, and
// the writer refuses it when the file no longer holds them, however late a
// read, a second spelling or a moved link showed the change. Case 62: a path
// that no longer exists may still be the file. Case 63: an album's first Save
// after Keep my edits goes through.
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
type Answer = "same" | "none" | "uncertain" | "missing";
type Call = { targets: string[]; candidates: string[] };
type Tag = keyof AudioTags;

const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };
const DOMAINS: Record<string, MetadataDomain> = { flac: "audio" };
const FILES_KEY = JSON.stringify(["metadata", "MetadataPage.files"]);
const TITLE = "AudioTagForm.title";
const solo = (path: string, slot: string) => JSON.stringify(["metadata", "source", path, slot]);
const A = "/one.flac";
const A_CAPS = "/ONE.flac";
const B = "/two.flac";
const ZED = "/zed.flac";
const OTHER = "/Music/album/b.flac";
// A path through a folder link to A's folder; the link moves away later.
const LINKED = "/mounted/one.flac";
const HELD = "These tags weren't saved.";
const CONFLICTS = "Edits that differ from the file";
const UNCHECKED = "These tags weren't saved. Goop couldn't check whether this file is the same as one with older tag edits, so an older Goop could still put those edits back over it. Try again.";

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
// While set, the backend's answers about the file being saved wait for it.
let identityGate: Promise<void> | null;
let store: (typeof import("@/store/appStore"))["useAppStore"];
let screens: { Page: ComponentType; Alert: ComponentType } | null;

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const audio = domain === "audio" ? { ...UNTAGGED, ...disk.get(id(path)) } : null;
  return { path, domain, audio, cover_art: null, raw: [] };
}

// The writer's check: a tag it writes must still hold the value it was edited
// from, an absent tag matching an empty one.
function changedOnDisk(item: MetadataWriteItem) {
  if (item.expected === null) return false;
  const now: AudioTags = { ...UNTAGGED, ...disk.get(id(item.path)) };
  return (Object.keys(UNTAGGED) as Tag[]).some(tag => item.audio[tag] !== null && (now[tag] ?? "") !== (item.expected?.shown[tag] ?? ""));
}

// The queued write lands at once unless the writer refuses it; a refused
// batch writes nothing.
function writeToDisk(op: { items: MetadataWriteItem[] }) {
  if (op.items.some(changedOnDisk)) {
    refusals.push(op.items);
    return Promise.resolve("job-1");
  }
  for (const item of op.items) {
    const set = Object.fromEntries(Object.entries(item.audio).filter(([, value]) => value !== null));
    disk.set(id(item.path), { ...disk.get(id(item.path)), ...set });
  }
  return Promise.resolve("job-1");
}

// The backend's identity check: spellings that differ only in case and links
// to the file are one file, unless `answer` says otherwise. Only a Save of A
// (its files come first) waits for the gate.
function identity(answer: (target: string, candidate: string) => Answer = (target, candidate) => id(target) === id(candidate) ? "same" : "none") {
  mockIPC(async (cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(`No backend in tests for ${cmd}`);
    const { targets, candidates } = args as Call;
    identityCalls.push({ targets: [...targets], candidates: [...candidates] });
    if (identityGate && targets[0] === A) await identityGate;
    return candidates.map(candidate => {
      const found = targets.map(target => answer(target, candidate));
      if (found.includes("same")) return "same";
      if (found.includes("uncertain")) return "uncertain";
      return found.every(entry => entry === "missing") ? "missing" : "none";
    });
  });
}

function holdAnswers() {
  let release!: () => void;
  identityGate = new Promise(resolve => { release = resolve; });
  return () => { identityGate = null; release(); };
}

function job(path: string, jobId: string, state: Job["state"] = "running"): Job {
  const items = [{ path, audio: { ...UNTAGGED, title: "Pending title" }, cover_art: { kind: "keep" }, expected: null }];
  const payload = { kind: "write", items, backup: false } as unknown as Job["payload"];
  return { id: jobId, kind: "metadata", state, payload, result: null, priority: 0, attempts: 0, created_at: 0n, started_at: null, finished_at: null };
}

beforeEach(() => {
  links = new Map();
  disk = new Map();
  stored = new Map();
  refused = new Set();
  identityCalls = [];
  refusals = [];
  identityGate = null;
  screens = null;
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

const page = () => {
  const { Page, Alert } = screens!;
  return render(<StrictMode><MemoryRouter><Alert /><Page /></MemoryRouter></StrictMode>);
};

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  const { default: Alert } = await import("@/components/DraftPersistenceAlert");
  store = (await import("@/store/appStore")).useAppStore;
  screens = { Page, Alert };
  return page();
}

function remount() {
  cleanup();
  return page();
}

function seed(paths: string[]) {
  const shared = JSON.stringify({ version: 2, entries: { [FILES_KEY]: { value: paths } } });
  const hash = draftTextHash(shared);
  const entries: Entries = {};
  stored.set(DRAFT_STORAGE_KEY, shared);
  stored.set(TAG_EDIT_STORAGE_KEY, JSON.stringify({ version: 1, entries, pair: { before: hash, after: hash } }));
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
const item = (index: number, path: string) =>
  (mocks.run.mock.calls[index]?.[0] as { items: MetadataWriteItem[] } | undefined)?.items.find((entry) => entry.path === path);
// Every item sent for `path`, in every save.
const sentFor = (path: string) => mocks.run.mock.calls.flatMap((call) => (call[0] as { items: MetadataWriteItem[] }).items.filter((entry) => entry.path === path));
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const titleLabel = (album: boolean) => album ? "Title for one.flac" : "Title";
const saveLabel = (album: boolean) => album ? "Apply to 2 tracks" : "Save in place";
const shown = (title: string): AudioTags => ({ ...UNTAGGED, title });
// What a save carries as read: the tags shown, and no stored items, as these views list none.
const read = (title: string) => ({ shown: shown(title), stored: [] });

function pick(path: string) {
  mocks.open.mockResolvedValueOnce([path]);
  fireEvent.click(button("Pick files…"));
}

function opened(album: boolean) {
  disk.set(id(A), { title: "Disk" });
  disk.set(id(B), { title: "Neighbour" });
  seed(album ? [A, B] : [A]);
}

// An unrelated save sits in the queue, so a Save asks the backend about it and
// waits there while the test moves things.
async function checking(album: boolean) {
  opened(album);
  const blocker = job(ZED, "blocker");
  mocks.list.mockResolvedValue([blocker]);
  await start();
  await change(titleLabel(album), "My older edit");
  const release = holdAnswers();
  fireEvent.click(button(saveLabel(album)));
  await waitFor(() => expect(identityCalls).toContainEqual({ targets: album ? [A, B] : [A], candidates: [ZED] }));
  expect(mocks.run).not.toHaveBeenCalled();
  return { blocker, release };
}

// Whatever was sent, A keeps the newer title and every save for it carried
// the tags shown before it changed.
function keptNewer(title: string) {
  expect(disk.get(id(A))?.title).toBe(title);
  for (const sent of sentFor(A)) expect(sent.expected).toEqual(read("Disk"));
}

const ALBUMS = [false, true];

describe("61: a save carries the tags its editor showed", () => {
  it.each(ALBUMS)("album %s: each file's own shown tags", async (album) => {
    opened(album);
    await start();
    await change(titleLabel(album), "Mine");
    fireEvent.click(button(saveLabel(album)));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(item(0, A)?.expected).toEqual(read("Disk"));
    expect(item(0, A)?.audio.title).toBe("Mine");
    if (album) expect(item(0, B)?.expected).toEqual(read("Neighbour"));
    expect(disk.get(id(A))?.title).toBe("Mine");
  });

  it("an untagged file sends empty tags as expected", async () => {
    seed([A]);
    await start();
    await change("Title", "First title");
    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(item(0, A)?.expected).toEqual({ shown: UNTAGGED, stored: [] });
    expect(disk.get(id(A))?.title).toBe("First title");
  });

  // Review R12 finding 1: a read the page threw away, or one still on its way,
  // showed the newer title only after the check let the Save through.
  for (const album of ALBUMS) {
    for (const state of ["updated", "null", "rejected"] as const) {
      it(`album ${album}: an older mount's read replies ${state}`, async () => {
        opened(album);
        let go!: () => void;
        const waiting = new Promise<void>(resolve => { go = resolve; });
        let hold = true;
        mocks.list.mockResolvedValue([job(ZED, "blocker")]);
        mocks.read.mockImplementation(async (paths: string[]) => {
          const old = hold;
          if (old) {
            await waiting;
            if (state === "rejected") throw new Error("Lost access");
          }
          return paths.map(path => old && state === "null" && path === A ? { ...readView(path), audio: null } : readView(path));
        });
        await start();
        await waitFor(() => expect(mocks.read).toHaveBeenCalled());
        await settle();
        hold = false;
        remount();
        await change(titleLabel(album), "Older");
        const release = holdAnswers();
        fireEvent.click(button(saveLabel(album)));
        await waitFor(() => expect(identityCalls.some(call => call.targets[0] === A)).toBe(true));
        disk.set(id(A), { title: "New title" });
        await act(async () => { go(); });
        await settle();
        await act(async () => { release(); });
        await settle();
        const again = screen.queryByRole("button", { name: saveLabel(album) }) as HTMLButtonElement | null;
        if (again && !again.disabled) fireEvent.click(again);
        await settle();
        await settle();
        keptNewer("New title");
      });
    }

    for (const timing of ["earlier", "later"] as const) {
      it(`album ${album}: a new read caught the change ${timing}`, async () => {
        const { release } = await checking(album);
        let go!: () => void;
        const waiting = new Promise<void>(resolve => { go = resolve; });
        const captured: string[] = [];
        disk.set(id(A), { title: "New title" });
        mocks.read.mockImplementation(async (paths: string[]) => {
          const copy = paths.map(readView);
          captured.push(copy[0]?.audio?.title ?? "");
          await waiting;
          return copy;
        });
        remount();
        await waitFor(() => expect(captured[0]).toBe("New title"));
        if (timing === "earlier") {
          await act(async () => { go(); });
          await settle();
        }
        await act(async () => { release(); });
        await settle();
        await act(async () => { go(); });
        await settle();
        keptNewer("New title");
      });
    }

    // Review R12 finding 2: another spelling of A, added while the Save waits,
    // shows a newer title.
    it(`album ${album}: another spelling added during the check`, async () => {
      const { release } = await checking(album);
      disk.set(id(A_CAPS), { title: "Newer shown" });
      pick(A_CAPS);
      await settle();
      await settle();
      expect((await field("Title for ONE.flac")).value).toBe("Newer shown");
      await act(async () => { release(); });
      await settle();
      await settle();
      keptNewer("Newer shown");
    });

    it(`album ${album}: control, an unrelated file added during the check`, async () => {
      const { release } = await checking(album);
      disk.set(id(OTHER), { title: "Newer shown" });
      pick(OTHER);
      await settle();
      await settle();
      await act(async () => { release(); });
      await settle();
      await settle();
      expect(mocks.run).toHaveBeenCalledTimes(1);
      expect(item(0, A)?.expected).toEqual(read("Disk"));
      expect(disk.get(id(A))?.title).toBe("My older edit");
      expect(disk.get(id(OTHER))?.title).toBe("Newer shown");
    });

    // Review R12 finding 3: a finished save wrote A through a folder link that
    // has moved since, so the backend can't tie the link's path to A.
    for (const answer of ["missing", "none"] as const) {
      it(`album ${album}: a finished save through a link the backend now calls ${answer}`, async () => {
        opened(album);
        links.set(LINKED, A);
        await start();
        await change(titleLabel(album), "Unsaved draft");
        disk.set(id(LINKED), { title: "Job title" });
        links.delete(LINKED);
        identity((target, candidate) => candidate === LINKED ? answer : id(target) === id(candidate) ? "same" : "none");
        mocks.list.mockResolvedValue([job(LINKED, "job-b", "done")]);
        await act(async () => { await store.getState().refreshJobs(); });
        await settle();
        fireEvent.click(button(saveLabel(album)));
        await settle();
        await settle();
        keptNewer("Job title");
      });
    }
  }
});

describe("62: a path that no longer exists may still be the file", () => {
  // Review R12 finding 4: 0.3.12's stored title for PREV, whose folder link has
  // moved away, while the shared save refuses writes.
  async function retitle() {
    disk.set(id(A), { title: "Disk" });
    links.set(LINKED, A);
    const before = seed0312({ [FILES_KEY]: [LINKED], [solo(LINKED, TITLE)]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await field("Title");
    fireEvent.click(button("Clear"));
    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    links.delete(LINKED);
    identity((target, candidate) => candidate === LINKED ? "missing" : id(target) === id(candidate) ? "same" : "none");
    pick(A);
    await change("Title", "New");
    return before;
  }

  it("holds as unchecked while the stored title can't be retired", async () => {
    const before = await retitle();
    fireEvent.click(button("Save in place"));
    expect((await held()).textContent).toBe(UNCHECKED);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);
    expect(identityCalls).toContainEqual({ targets: [A], candidates: [LINKED] });
  });

  it("saves once the stored title is retired", async () => {
    await retitle();
    refused.clear();
    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(heldNow()).toBeNull();
    expect(stored.get(DRAFT_STORAGE_KEY) ?? "").not.toContain(solo(LINKED, TITLE).slice(1, -1));
    expect(disk.get(id(A))?.title).toBe("New");
  });
});

describe("63: the first Save after Keep my edits goes through", () => {
  for (const album of ALBUMS) {
    for (const action of ["before", "during", "alias"] as const) {
      it(`album ${album}: a finished save ${action === "before" ? "before the Save" : action === "during" ? "during the check" : "on another spelling"}`, async () => {
        let release = () => {};
        const extra: Job[] = [];
        let mine = "Older";
        if (action === "before") {
          opened(album);
          await start();
          await change(titleLabel(album), mine);
        } else {
          const check = await checking(album);
          release = check.release;
          extra.push(check.blocker);
          mine = "My older edit";
        }
        disk.set(id(A), { title: "New title" });
        mocks.list.mockResolvedValue([...extra, job(action === "alias" ? A_CAPS : A, "other", "done")]);
        await act(async () => { await store.getState().refreshJobs(); });
        await settle();
        await act(async () => { release(); });
        await settle();
        await region(CONFLICTS);
        fireEvent.click(button("Keep my edits"));
        await settle();
        const first = button(saveLabel(album));
        expect(first.disabled).toBe(false);
        fireEvent.click(first);
        await settle();
        await settle();
        expect(heldNow()).toBeNull();
        expect(mocks.run).toHaveBeenCalledTimes(1);
        expect(item(0, A)?.audio.title).toBe(mine);
        expect(item(0, A)?.expected).toEqual(read("New title"));
        expect(refusals).toEqual([]);
        expect(disk.get(id(A))?.title).toBe(mine);
      });
    }
  }

  it.each(ALBUMS)("album %s: a save on A after its new read still holds", async (album) => {
    opened(album);
    await start();
    await change(titleLabel(album), "Older");
    disk.set(id(A), { title: "New title" });
    mocks.list.mockResolvedValue([job(A, "other", "done")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    await region(CONFLICTS);
    fireEvent.click(button("Keep my edits"));
    await settle();
    const release = holdAnswers();
    mocks.list.mockResolvedValue([job(A, "other", "done"), job(ZED, "blocker")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    fireEvent.click(button(saveLabel(album)));
    await waitFor(() => expect(identityCalls.some(call => call.targets[0] === A && call.candidates.includes(ZED))).toBe(true));
    disk.set(id(A), { title: "Third title" });
    mocks.list.mockResolvedValue([job(A, "other", "done"), job(ZED, "blocker"), job(A, "third", "done")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    await act(async () => { release(); });
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(heldNow()).toContain("changed while Goop was checking");
    expect(disk.get(id(A))?.title).toBe("Third title");
  });
});
