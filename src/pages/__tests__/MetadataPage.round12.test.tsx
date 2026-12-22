import { StrictMode, type ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, Job, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 12. Case 57: a read that shows a newer file while a Save is checked
// sends nothing. Case 58: a save first seen finished holds every Save until the
// file is read again. Case 59: adding a file again or coming back to the page
// asks the backend again. Case 60: recovery advice names only what the notice
// offers.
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
type Answer = "same" | "none" | "uncertain";
type Call = { targets: string[]; candidates: string[] };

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
const HELD = "These tags weren't saved.";
const CONFLICTS = "Edits that differ from the file";
const CHANGED = "These tags weren't saved. This file or its edits changed while Goop was checking. Check the tags, then save again.";
const CHANGED_ALBUM = "These tags weren't saved. These files or their edits changed while Goop was checking. Check the tags, then save again.";
const UNVERIFIED = "These tags weren't saved. Goop couldn't check the unfinished edits saved for restart, so an older Goop could still put earlier tag edits back over this file. Use Try again in the notice about unfinished edits, then save again.";

// One disk entry for every spelling that differs only in case, as on a volume
// that ignores case.
const id = (path: string) => path.toLowerCase();
const FAILED: Job["state"] = { error: { message: "Disk full", detail: null } };

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
// Keys whose writes storage refuses right now.
let refused: Set<string>;
// Keys whose reads throw right now.
let brokenReads: Set<string>;
// The shared save as it stood when each tag write was queued.
let sharedAtRun: (string | undefined)[];
let identityCalls: Call[];
// While set, the backend's answers about the file being saved wait for it.
let identityGate: Promise<void> | null;
let store: (typeof import("@/store/appStore"))["useAppStore"];
let screens: { Page: ComponentType; Alert: ComponentType } | null;

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const audio = domain === "audio" ? { ...UNTAGGED, ...disk.get(id(path)) } : null;
  return { path, domain, audio, cover_art: null, raw: [] };
}

// The queued write lands at once: each tag it sets replaces the file's.
function writeToDisk(op: { items: MetadataWriteItem[] }) {
  sharedAtRun.push(stored.get(DRAFT_STORAGE_KEY));
  for (const item of op.items) {
    const set = Object.fromEntries(Object.entries(item.audio ?? {}).filter(([, value]) => value !== null));
    disk.set(id(item.path), { ...disk.get(id(item.path)), ...set });
  }
  return Promise.resolve("job-1");
}

// The backend's identity check on that volume: spellings that differ only in
// case are one file. Only a Save of A (its files come first) waits for the gate;
// the queue's own questions list the queued files first.
function identity(answer: (target: string, candidate: string) => Answer = (target, candidate) => id(target) === id(candidate) ? "same" : "none") {
  mockIPC(async (cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(`No backend in tests for ${cmd}`);
    const { targets, candidates } = args as Call;
    identityCalls.push({ targets: [...targets], candidates: [...candidates] });
    if (identityGate && targets[0] === A) await identityGate;
    return candidates.map(candidate => {
      const found = targets.map(target => answer(target, candidate));
      return found.includes("same") ? "same" : found.includes("uncertain") ? "uncertain" : "none";
    });
  });
}

// The Save's identity answers wait until the returned function is called.
function holdAnswers() {
  let release!: () => void;
  identityGate = new Promise(resolve => { release = resolve; });
  return () => { identityGate = null; release(); };
}

function job(path: string, jobId: string, state: Job["state"] = "running", attempts = 0): Job {
  const items = [{ path, audio: { ...UNTAGGED, title: "Pending title" }, cover_art: { kind: "keep" } }];
  const payload = { kind: "write", items, backup: false } as unknown as Job["payload"];
  return { id: jobId, kind: "metadata", state, payload, result: null, priority: 0, attempts, created_at: 0n, started_at: null, finished_at: null };
}

beforeEach(() => {
  disk = new Map();
  stored = new Map();
  refused = new Set();
  brokenReads = new Set();
  sharedAtRun = [];
  identityCalls = [];
  identityGate = null;
  screens = null;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (brokenReads.has(key)) throw new Error("storage unreadable");
      return stored.get(key) ?? null;
    },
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

// A cold start: fresh modules read what storage holds now.
async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  const { default: Alert } = await import("@/components/DraftPersistenceAlert");
  store = (await import("@/store/appStore")).useAppStore;
  screens = { Page, Alert };
  return page();
}

// Leaving the page and coming back, in the same session.
function remount() {
  cleanup();
  return page();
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
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const held = () => screen.findByText((text) => text.startsWith(HELD));
const heldNow = () => screen.queryByText((text) => text.startsWith(HELD))?.textContent ?? null;
const sent = (index: number, path: string) =>
  (mocks.run.mock.calls[index]?.[0] as { items: MetadataWriteItem[] } | undefined)?.items.find((entry) => entry.path === path)?.audio;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const titleLabel = (album: boolean) => album ? "Title for one.flac" : "Title";
const saveLabel = (album: boolean) => album ? "Apply to 2 tracks" : "Save in place";

function pick(path: string) {
  mocks.open.mockResolvedValueOnce([path]);
  fireEvent.click(button("Pick files…"));
}

// An unrelated save sits in the queue, so a Save asks the backend about it and
// waits there while the test moves things.
async function checking(album: boolean, extraJobs: Job[] = []) {
  disk.set(id(A), { title: "Disk" });
  disk.set(id(B), { title: "Neighbour" });
  seed(album ? [A, B] : [A], {});
  const blocker = job(ZED, "blocker");
  mocks.list.mockResolvedValue([blocker, ...extraJobs]);
  await start();
  await change(titleLabel(album), "My older edit");
  const release = holdAnswers();
  fireEvent.click(button(saveLabel(album)));
  await waitFor(() => expect(identityCalls).toContainEqual({ targets: album ? [A, B] : [A], candidates: [ZED] }));
  expect(mocks.run).not.toHaveBeenCalled();
  return { blocker, release };
}


describe("57: a read during the check that shows a newer file sends nothing", () => {
  const routes = ["unchanged", "updated", "choice", "failed read", "read error"] as const;
  const cases = [false, true].flatMap(album => routes.map(route => [`${album ? "album" : "solo"}, ${route}`, album, route] as const));

  // Leaving the page and coming back reads the files again while the Save waits.
  it.each(cases)("%s, through a remount", async (_name, album, route) => {
    const { release } = await checking(album);
    if (route !== "unchanged") disk.set(id(A), { title: "Fresh on disk" });
    if (route === "failed read") mocks.read.mockRejectedValue(new Error("not readable now"));
    if (route === "read error") {
      mocks.read.mockImplementation(async (paths: string[]) => paths.map(path => path === A ? { ...readView(path), audio: null } : readView(path)));
    }
    remount();
    await settle();
    if (route === "updated" || route === "choice") {
      expect((await region(CONFLICTS)).textContent).toContain("Fresh on disk");
      if (route === "choice") fireEvent.click(button("Use current tags"));
    } else if (route === "unchanged") {
      await field(titleLabel(album));
    } else {
      expect((await region("Files Goop could not read")).textContent).toContain("Your unsaved tag edits are kept");
    }
    expect(mocks.read.mock.calls.length).toBeGreaterThanOrEqual(2);

    await act(async () => { release(); });
    await settle();
    expect(mocks.run).toHaveBeenCalledTimes(route === "unchanged" ? 1 : 0);
    if (route !== "unchanged") expect(disk.get(id(A))?.title).toBe("Fresh on disk");
  });

  const unrelated = [false, true].flatMap(album => [false, true].map(changed =>
    [`${album ? "album" : "solo"}, file ${changed ? "changed" : "unchanged"}`, album, changed] as const));

  // A save for another file starts, so the listed files are compared again and read again.
  it.each(unrelated)("%s, through a new save for another file", async (_name, album, changed) => {
    const { blocker, release } = await checking(album);
    if (changed) disk.set(id(A), { title: "Fresh on disk" });
    mocks.list.mockResolvedValue([blocker, job(OTHER, "unrelated")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    await field(titleLabel(album));
    expect(mocks.read.mock.calls.length).toBeGreaterThan(1);
    if (changed) expect((await region(CONFLICTS)).textContent).toContain("Fresh on disk");

    await act(async () => { release(); });
    await settle();
    expect(mocks.run).toHaveBeenCalledTimes(changed ? 0 : 1);
    expect(disk.get(id(A))?.title).toBe(changed ? "Fresh on disk" : "My older edit");
  });
});

describe("58: a save first seen finished holds every Save until the file is read again", () => {
  const cases: [string, boolean, string, boolean][] = [];
  for (const album of [false, true]) {
    for (const [spelling, path] of [["exact spelling", A], ["other spelling", A_CAPS], ["another file", OTHER]] as const) {
      for (const retry of [false, true]) cases.push([`${album ? "album" : "solo"}, ${spelling}, ${retry ? "retried" : "new"} save`, album, path, retry]);
    }
  }

  // The save is listed only once it has finished, while the Save waits.
  it.each(cases)("%s", async (_name, album, path, retry) => {
    const { blocker, release } = await checking(album, retry ? [job(path, "late", FAILED, 0)] : []);
    disk.set(id(path), { title: "Job title" });
    mocks.list.mockResolvedValue([blocker, job(path, "late", "done", retry ? 1 : 0)]);
    await act(async () => {
      store.getState().applyQueue({ job_id: "late", state: "done", result: null });
      await store.getState().refreshJobs();
    });
    await settle();
    await act(async () => { release(); });
    await settle();

    if (path === OTHER) {
      expect(mocks.run).toHaveBeenCalledTimes(1);
      expect(sent(0, A)?.title).toBe("My older edit");
      return;
    }
    expect(mocks.run).not.toHaveBeenCalled();
    expect((await held()).textContent).toBe(album ? CHANGED_ALBUM : CHANGED);
    expect((await region(CONFLICTS)).textContent).toContain("Job title");
    const again = button(saveLabel(album));
    if (!again.disabled) fireEvent.click(again);
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(disk.get(id(A))?.title).toBe("Job title");
  });

  it.each([false, true])("album %s: with no Save waiting, the file is read again at once", async (album) => {
    disk.set(id(A), { title: "Disk" });
    disk.set(id(B), { title: "Neighbour" });
    seed(album ? [A, B] : [A], {});
    await start();
    await change(titleLabel(album), "Mine");
    const reads = mocks.read.mock.calls.length;
    disk.set(id(A), { title: "Job title" });
    mocks.list.mockResolvedValue([job(A, "late", "done")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    expect((await region(CONFLICTS)).textContent).toContain("Job title");
    expect(mocks.read.mock.calls.length).toBeGreaterThan(reads);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("59: a file added again or a page opened again asks the backend again", () => {
  const cases: [string, "remove" | "leave", boolean][] = [];
  for (const action of ["remove", "leave"] as const) {
    for (const swapped of [false, true]) {
      cases.push([`${action === "remove" ? "Remove and add back" : "leave and come back"}, ${swapped ? "now the queued file" : "unchanged"}`, action, swapped]);
    }
  }

  // A folder link moves while the file is away, so its path now leads to the file a queued save writes.
  it.each(cases)("%s", async (_name, action, swapped) => {
    disk.set(id(A), { title: "First" });
    disk.set(id(OTHER), { title: "Second" });
    mocks.list.mockResolvedValue([job(OTHER, "job1")]);
    seed([A], {});
    await start();
    expect((await field("Title")).value).toBe("First");
    const asked = identityCalls.length;

    if (action === "remove") fireEvent.click(button("Remove one.flac"));
    else cleanup();
    await settle();
    if (swapped) {
      const linked = new Set([A, OTHER]);
      identity((target, candidate) => (linked.has(target) && linked.has(candidate)) || id(target) === id(candidate) ? "same" : "none");
      disk.set(id(A), { title: "Second" });
    }
    if (action === "remove") pick(A);
    else remount();
    await settle();

    await waitFor(() => expect(identityCalls.length).toBeGreaterThan(asked));
    if (!swapped) {
      expect((await field("Title")).value).toBe("First");
      return;
    }
    expect((await region("Files with a tag save in the queue")).textContent).toContain("one.flac");
    expect(screen.queryByLabelText("Title")).toBeNull();
  });
});

describe("60: recovery advice names only what the notice offers", () => {
  it("names Try again while the notice shows it, and goes once Try again has saved", async () => {
    disk.set(id(A), { title: "Disk" });
    seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Disk" });
    brokenReads.add(TAG_EDIT_STORAGE_KEY);
    await start();
    brokenReads.clear();
    await settle();
    pick(A);
    await change("Artist", "Mine");
    fireEvent.click(button("Save in place"));
    expect((await held()).textContent).toBe(UNVERIFIED);
    expect(button("Try again")).toBeTruthy();

    fireEvent.click(button("Try again"));
    await settle();
    expect((await field("Artist")).value).toBe("Mine");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(heldNow() ?? "").not.toContain("Try again");
  });

  it.each([false, true])("a later read failed at launch: %s; a too-large Save names the size", async (fail) => {
    disk.set(id(A), { title: "Disk" });
    seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Disk", [solo(ZED, "AudioTagForm.artist")]: "Zed" });
    const read = localStorage.getItem.bind(localStorage);
    let reads = 0;
    localStorage.getItem = (key: string) => {
      if (key === DRAFT_STORAGE_KEY && ++reads === 2 && fail) throw new Error("unexpected launch read");
      return read(key);
    };
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    for (const label of ["Artist", "Album", "Comment"]) await change(label, "字".repeat(60_000));
    refused.clear();
    fireEvent.click(button("Save in place"));
    await held();
    await settle();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(heldNow()).toContain("too large");
    if (heldNow()?.includes("Try again")) expect(screen.queryByRole("button", { name: "Try again" })).not.toBeNull();
  });
});
