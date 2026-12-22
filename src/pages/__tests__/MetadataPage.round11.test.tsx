import { StrictMode, type ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, Job, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 11. Case 50: a Save that something changed while it was checked sends
// nothing. Case 51: Clear or Remove during the check sends nothing. Case 52:
// cleanup after a Save keeps a change made outside this window. Case 53: an
// outside change made while a write was refused survives the next Save. Case
// 54: a queue answer lasts only as long as the saves it was given for. Case
// 55: storage Goop couldn't check is not "changed elsewhere". Case 56: the
// full message names Forget only while Forget is shown.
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
const FORGET = "Forget edits from earlier sessions";
const CONFLICTS = "Edits that differ from the file";
const CHANGED = "These tags weren't saved. This file or its edits changed while Goop was checking. Check the tags, then save again.";
const CHANGED_ALBUM = "These tags weren't saved. These files or their edits changed while Goop was checking. Check the tags, then save again.";
const ELSEWHERE = "These tags weren't saved. Unfinished edits were changed outside this window, so an older Goop could still put earlier tag edits back over this file. Finish or discard those tag edits there, then try again.";
const ELSEWHERE_ALBUM = "These tags weren't saved. Unfinished edits were changed outside this window, so an older Goop could still put earlier tag edits back over these files. Finish or discard those tag edits there, then try again.";
const UNVERIFIED = "These tags weren't saved. Goop couldn't check the unfinished edits saved for restart, so an older Goop could still put earlier tag edits back over this file. Use Try again in the notice about unfinished edits, then save again.";
const FULL_FORGET = "These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over this file. Forget edits from earlier sessions or finish other edits, then try again.";
const FULL_FORGET_ALBUM = "These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over these files. Forget edits from earlier sessions or finish other edits, then try again.";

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

describe("50: a Save that something changed while it was checked sends nothing", () => {
  type Step = "nothing" | "Use current tags" | "Keep my edits";
  const cases: [string, string, boolean, Step][] = [];
  for (const album of [false, true]) {
    const kind = album ? "album" : "solo";
    for (const [spelling, path] of [["exact spelling", A], ["other spelling", A_CAPS]] as const) {
      for (const step of ["nothing", "Use current tags", "Keep my edits"] as const) {
        cases.push([`${kind}, ${spelling}, then ${step}`, path, album, step]);
      }
    }
  }

  // A save for `path` is listed, writes Pending title and finishes while the
  // Save waits for the backend; then the user does `step` in the reopened form.
  it.each(cases)("%s", async (_name, path, album, step) => {
    const { blocker, release } = await checking(album);
    mocks.list.mockResolvedValue([blocker, job(path, "late")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    expect(screen.queryByLabelText(titleLabel(album))).toBeNull();
    disk.set(id(path), { title: "Pending title" });
    act(() => store.getState().applyQueue({ job_id: "late", state: "done", result: null }));
    await settle();
    expect((await region(CONFLICTS)).textContent).toContain("Pending title");
    if (step !== "nothing") {
      fireEvent.click(button(step));
      await settle();
    }

    await act(async () => { release(); });
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
    expect((await held()).textContent).toBe(album ? CHANGED_ALBUM : CHANGED);
    expect(disk.get(id(A))?.title).toBe("Pending title");
  });

  it.each([false, true])("album %s: a save retried on the file during the check", async (album) => {
    const { blocker, release } = await checking(album, [job(A, "late", FAILED, 0)]);
    mocks.list.mockResolvedValue([blocker, job(A, "late", "running", 1)]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    disk.set(id(A), { title: "Pending title" });
    act(() => store.getState().applyQueue({ job_id: "late", state: "done", result: null }));
    await settle();
    await region(CONFLICTS);

    await act(async () => { release(); });
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
    expect((await held()).textContent).toBe(album ? CHANGED_ALBUM : CHANGED);
  });

  it.each([false, true])("album %s, control: a save for an unrelated file during the check costs one more question", async (album) => {
    const { blocker, release } = await checking(album);
    mocks.list.mockResolvedValue([blocker, job(OTHER, "late")]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    disk.set(id(OTHER), { title: "Pending title" });
    act(() => store.getState().applyQueue({ job_id: "late", state: "done", result: null }));
    await settle();

    await act(async () => { release(); });
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.title).toBe("My older edit");
    expect(heldNow()).toBeNull();
  });

  it.each([false, true])("album %s, control: leaving the page and coming back during the check still saves once", async (album) => {
    const { release } = await checking(album);
    remount();
    await field(titleLabel(album));
    await act(async () => { release(); });
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    await settle();
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(sent(0, A)?.title).toBe("My older edit");
  });
});

describe("51: Clear or Remove during the check sends nothing", () => {
  const cases: [string, boolean][] = [];
  for (const action of ["Clear", "Remove one.flac"]) for (const album of [false, true]) cases.push([action, album]);

  it.each(cases)("%s, album %s", async (action, album) => {
    const { release } = await checking(album);
    expect(button(action).disabled).toBe(false);
    fireEvent.click(button(action));
    await settle();
    expect(screen.queryByLabelText(titleLabel(album))).toBeNull();

    await act(async () => { release(); });
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(heldNow()).toBeNull();
    expect(disk.get(id(A))?.title).toBe("Disk");
  });

  it.each([false, true])("control: album %s, left alone the Save is sent once", async (album) => {
    const { release } = await checking(album);
    await act(async () => { release(); });
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.title).toBe("My older edit");
  });
});

describe("52: cleanup after a Save keeps a change made outside this window", () => {
  type Where = "unrelated shared" | "unrelated side" | "related side" | "related shared" | "rejected by the queue";
  const cases: [string, boolean, Where][] = [];
  for (const album of [false, true]) {
    for (const where of ["unrelated shared", "unrelated side", "related side", "related shared", "rejected by the queue"] as const) {
      cases.push([`${album ? "album" : "solo"}, ${where}`, album, where]);
    }
  }

  const decoded = async () => {
    const { readDraftEntriesOutcome } = await import("@/store/workspacePersistence");
    return JSON.stringify(readDraftEntriesOutcome(window.localStorage));
  };

  // Review case StorageRestartR10: after an Artist edit, another window stores a
  // draft; then Save, and later a cold restart.
  it.each(cases)("%s", async (_name, album, where) => {
    const files = album ? [A, ZED] : [A];
    for (const path of files) disk.set(id(path), { title: "Disk" });
    seed(files, {});
    await start();
    await change("Artist", "my edit");
    const outsidePath = where.startsWith("related") ? A : B;
    const side = where.endsWith("side");
    if (side) {
      const raw = JSON.parse(stored.get(TAG_EDIT_STORAGE_KEY)!) as { entries: Entries };
      raw.entries[solo(outsidePath, "AudioTagForm.edits")] = { value: { title: { value: "Fresh external", base: "Disk" } } };
      stored.set(TAG_EDIT_STORAGE_KEY, JSON.stringify(raw));
    } else {
      seed0312({ [FILES_KEY]: files, [solo(outsidePath, "AudioTagForm.artist")]: "Fresh external" });
    }
    const key = side ? TAG_EDIT_STORAGE_KEY : DRAFT_STORAGE_KEY;
    expect(await decoded()).toContain("Fresh external");
    if (where === "rejected by the queue") mocks.run.mockRejectedValue(new Error("queue rejected"));

    fireEvent.click(button(saveLabel(album)));
    if (where === "related shared") {
      expect((await held()).textContent).toBe(album ? ELSEWHERE_ALBUM : ELSEWHERE);
      expect(mocks.run).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
      await settle();
      if (where !== "rejected by the queue") await waitFor(() => expect(screen.queryByLabelText("Artist")).toBeNull());
    }
    expect(stored.get(key)).toContain("Fresh external");

    cleanup();
    await start();
    await settle();
    expect(await decoded()).toContain("Fresh external");
  });

  it.each([false, true])("control: album %s, with no outside change the saved form and its list entry are gone after a restart", async (album) => {
    const files = album ? [A, ZED] : [A];
    for (const path of files) disk.set(id(path), { title: "Disk" });
    seed(files, {});
    await start();
    await change("Artist", "my edit");
    fireEvent.click(button(saveLabel(album)));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByLabelText("Artist")).toBeNull());

    cleanup();
    await start();
    await settle();
    expect(screen.queryByLabelText("Artist")).toBeNull();
    const shared = (JSON.parse(stored.get(DRAFT_STORAGE_KEY)!) as { entries: Entries }).entries;
    expect(shared[FILES_KEY]?.value ?? []).toEqual([]);
    expect(await decoded()).not.toContain("my edit");
  });
});

describe("53: an outside change made while a write was refused survives the next Save", () => {
  // Review case GuardR10: the first Save's write of the shared save is refused,
  // and another window may store a draft in that moment.
  it.each([false, true])("another window writes during the refusal: %s", async (intervene) => {
    disk.set(id(A), { title: "Disk" });
    seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await change("Title", "Mine");
    const setItem = window.localStorage.setItem;
    let interposed = false;
    window.localStorage.setItem = (key, value) => {
      try {
        setItem(key, value);
      } catch (error) {
        if (key === DRAFT_STORAGE_KEY && intervene && !interposed) {
          interposed = true;
          seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Disk", [solo(B, "AudioTagForm.artist")]: "Outside" });
        }
        throw error;
      }
    };
    fireEvent.click(button("Save in place"));
    await held();
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(interposed).toBe(intervene);
    const between = stored.get(DRAFT_STORAGE_KEY);

    refused.clear();
    window.localStorage.setItem = setItem;
    fireEvent.click(button("Save in place"));
    await settle();
    await settle();
    if (intervene) {
      expect(mocks.run).not.toHaveBeenCalled();
      expect((await held()).textContent).toBe(ELSEWHERE);
      expect(stored.get(DRAFT_STORAGE_KEY)).toBe(between);
    } else {
      await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
      expect(sent(0, A)?.title).toBe("Mine");
    }
  });
});

describe("54: a queue answer lasts only as long as the saves it was given for", () => {
  type Next = "a second save" | "the same save retried";
  const cases: [string, string, Next, boolean][] = [];
  for (const late of [false, true]) {
    cases.push([`a second save on the same file, ${late ? "first answer late" : "first answer in time"}`, B, "a second save", late]);
    cases.push([`control: a second save on another file, ${late ? "first answer late" : "first answer in time"}`, ZED, "a second save", late]);
  }
  cases.push(["the same save retried", B, "the same save retried", false]);

  // Review case AliasReuseR10: B first answers "different file"; by the next save
  // on that path it has become A, and the backend says so.
  it.each(cases)("%s", async (_name, later, next, late) => {
    disk.set(id(A), { title: "Before" });
    seed([A], {});
    mocks.list.mockResolvedValue([job(B, "old")]);
    let releaseFirst!: () => void;
    const firstWaits = new Promise<void>(resolve => { releaseFirst = resolve; });
    mockIPC(async (cmd, args) => {
      if (cmd !== "metadata_same_files") throw new Error(cmd);
      identityCalls.push(args as Call);
      if (identityCalls.length === 1) {
        if (late) await firstWaits;
        return ["none"];
      }
      return ["same"];
    });
    await start();
    await waitFor(() => expect(identityCalls).toHaveLength(1));
    await settle();
    act(() => store.getState().applyQueue({ job_id: "old", state: next === "a second save" ? "done" : FAILED, result: null }));
    await settle();
    expect((await field("Title")).value).toBe("Before");

    const second = next === "a second save" ? job(later, "new") : job(B, "old", "running", 1);
    mocks.list.mockResolvedValue([second]);
    await act(async () => { await store.getState().refreshJobs(); });
    await settle();
    await act(async () => { releaseFirst(); });
    await settle();
    expect(screen.queryByLabelText("Title")).toBeNull();

    disk.set(id(A), { title: "Pending title" });
    act(() => store.getState().applyQueue({ job_id: second.id as string, state: "done", result: null }));
    await settle();
    expect((await field("Title")).value).toBe("Pending title");
  });
});

describe("55: storage Goop couldn't check is not \"changed elsewhere\"", () => {
  // Review case StorageExtraR10: a refused shared write, and the one read right
  // after it fails. Nothing else wrote.
  it("a failed read after a failed write: the next Save saves the drafts and sends once", async () => {
    disk.set(id(A), { title: "Disk" });
    seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await field("Artist");
    const { getItem, setItem } = window.localStorage;
    let failNextRead = false;
    let failures = 0;
    window.localStorage.setItem = (key, value) => {
      try { setItem(key, value); } finally { if (key === DRAFT_STORAGE_KEY) failNextRead = true; }
    };
    window.localStorage.getItem = (key) => {
      if (failNextRead) {
        failNextRead = false;
        failures += 1;
        throw new Error("read unavailable");
      }
      return getItem(key);
    };
    await change("Artist", "New");
    window.localStorage.setItem = setItem;
    window.localStorage.getItem = getItem;
    refused.clear();
    expect(failures).toBe(1);

    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.artist).toBe("New");
    expect(screen.queryByText(ELSEWHERE)).toBeNull();
    expect(entriesOf(sharedAtRun[0])).not.toHaveProperty([solo(A, TITLE)]);
  });

  it("a failed launch read holds as unverified until Try again, then saves once", async () => {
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
    expect(mocks.run).not.toHaveBeenCalled();

    fireEvent.click(button("Try again"));
    await settle();
    expect((await field("Artist")).value).toBe("Mine");
    fireEvent.click(button("Save in place"));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.artist).toBe("Mine");
  });
});

const entriesOf = (raw: string | undefined): Entries => raw ? (JSON.parse(raw) as { entries: Entries }).entries : {};

describe("56: the full message names Forget only while Forget is shown", () => {
  // Review cases StorageVariantsR10 and StorageExtraR10: long edits on top of an
  // earlier session's edit for another file fill the shared save.
  async function fill(album: boolean) {
    const files = album ? [A, B] : [A];
    for (const path of files) disk.set(id(path), { title: "Disk" });
    seed0312({ [FILES_KEY]: files, [solo(A, TITLE)]: "Disk", [solo(ZED, "AudioTagForm.artist")]: "Zed" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    for (const label of ["Artist", "Album", "Comment"]) await change(label, "字".repeat(60_000));
    refused.clear();
    fireEvent.click(button(saveLabel(album)));
    expect((await held()).textContent).toBe(album ? FULL_FORGET_ALBUM : FULL_FORGET);
    expect(screen.queryByRole("button", { name: FORGET })).not.toBeNull();
  }

  it.each([false, true])("album %s: shortening the edits clears the hold", async (album) => {
    await fill(album);
    await change("Artist", "short");
    await settle();
    expect(screen.queryByRole("button", { name: FORGET })).toBeNull();
    expect(heldNow()).toBeNull();
  });

  it.each([false, true])("album %s: after Forget the message no longer names it", async (album) => {
    await fill(album);
    fireEvent.click(button(FORGET));
    await settle();
    expect(screen.queryByRole("button", { name: FORGET })).toBeNull();
    expect(heldNow() ?? "").not.toContain(FORGET);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});
