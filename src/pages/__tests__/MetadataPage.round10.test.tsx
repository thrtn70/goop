import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { AudioTags, Job, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";
import { DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { draftTextHash } from "@/store/draftPair";

// Round 10. Case 44: a save for another spelling of a file whose older tag
// value is still stored waits. Case 45: the same for a file with a tag save in
// the queue. Case 46: values an older Goop drops hold nothing. Case 47: the
// full message offers Forget only when Forget is shown. Case 48: a change made
// outside this window survives Save. Case 49: one save per click while the
// check runs.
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
const PREV = "/Music/Album/a.flac";
const ALIAS = "/Music/album/a.flac";
const OTHER = "/Music/album/b.flac";
const HELD = "These tags weren't saved.";
const WAITING = "Files with a tag save in the queue";
const FORGET = "Forget edits from earlier sessions";
const UNCHECKED = "These tags weren't saved. Goop couldn't check whether this file is the same as one with older tag edits, so an older Goop could still put those edits back over it. Try again.";
const FULL = "These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over this file. Copy long edits somewhere safe, then shorten them or finish other edits, and try again.";
const FULL_FORGET = "These tags weren't saved. Unfinished edits are too large to save, so an older Goop could still put earlier tag edits back over this file. Forget edits from earlier sessions or finish other edits, then try again.";
const ELSEWHERE = "These tags weren't saved. Unfinished edits were changed outside this window, so an older Goop could still put earlier tag edits back over this file. Finish or discard those tag edits there, then try again.";

// One disk entry for every spelling that differs only in case, as on a volume
// that ignores case.
const id = (path: string) => path.toLowerCase();

let disk: Map<string, Partial<AudioTags>>;
let stored: Map<string, string>;
// Keys whose writes storage refuses right now.
let refused: Set<string>;
// Keys whose reads throw right now.
let brokenReads: Set<string>;
// The shared save as it stood when each tag write was queued.
let sharedAtRun: (string | undefined)[];
let identityCalls: Call[];
// While set, the backend's identity answers wait for it.
let identityGate: Promise<void> | null;
let store: (typeof import("@/store/appStore"))["useAppStore"];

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
// case are one file. `answer` replaces the rule for one test.
function identity(answer: (target: string, candidate: string) => Answer = (target, candidate) => id(target) === id(candidate) ? "same" : "none") {
  mockIPC(async (cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(`No backend in tests for ${cmd}`);
    const { targets, candidates } = args as Call;
    identityCalls.push({ targets: [...targets], candidates: [...candidates] });
    if (identityGate) await identityGate;
    return candidates.map(candidate => {
      const found = targets.map(target => answer(target, candidate));
      return found.includes("same") ? "same" : found.includes("uncertain") ? "uncertain" : "none";
    });
  });
}

// Identity answers wait until the returned function is called.
function holdAnswers() {
  let release!: () => void;
  identityGate = new Promise(resolve => { release = resolve; });
  return () => { identityGate = null; release(); };
}

function queued(path: string, jobId = "earlier"): Job {
  const items = [{ path, audio: { ...UNTAGGED, title: "Pending title" }, cover_art: { kind: "keep" } }];
  const payload = { kind: "write", items, backup: false } as unknown as Job["payload"];
  return { id: jobId, kind: "metadata", state: "running", payload, result: null, priority: 0, attempts: 0, created_at: 0n, started_at: null, finished_at: null };
}

beforeEach(() => {
  disk = new Map();
  stored = new Map();
  refused = new Set();
  brokenReads = new Set();
  sharedAtRun = [];
  identityCalls = [];
  identityGate = null;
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

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  const { default: Alert } = await import("@/components/DraftPersistenceAlert");
  store = (await import("@/store/appStore")).useAppStore;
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
const held = () => screen.findByText((text) => text.startsWith(HELD));
const entriesOf = (raw: string | undefined): Entries => raw ? (JSON.parse(raw) as { entries: Entries }).entries : {};
const readPaths = () => mocks.read.mock.calls.flatMap(([paths]) => paths as string[]);
const sent = (index: number, path: string) =>
  (mocks.run.mock.calls[index]?.[0] as { items: MetadataWriteItem[] } | undefined)?.items.find((entry) => entry.path === path)?.audio;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

function pick(path: string) {
  mocks.open.mockResolvedValueOnce([path]);
  fireEvent.click(button("Pick files…"));
}

describe("44: a save for another spelling of a file with an older stored title waits", () => {
  // The review's three stages: the shared save still holds Disk for PREV and refuses
  // writes; the list is cleared, `current` picked and its Title set to New.
  async function retitle(current: string) {
    disk.set(id(PREV), { title: "Disk" });
    disk.set(id(OTHER), { title: "Other" });
    const before = seed0312({ [FILES_KEY]: [PREV], [solo(PREV, TITLE)]: "Disk" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await field("Title");
    fireEvent.click(button("Clear"));
    await waitFor(() => expect(screen.queryByLabelText("Title")).toBeNull());
    pick(current);
    await change("Title", "New");
    return before;
  }

  it("holds the save, queues nothing and keeps the stored draft", async () => {
    const before = await retitle(ALIAS);
    fireEvent.click(saveButton());
    expect(await held()).toBeTruthy();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);
    expect(disk.get(id(PREV))?.title).toBe("Disk");
    expect(identityCalls).toContainEqual({ targets: [ALIAS], candidates: [PREV] });
  });

  it("holds the same spelling without asking the backend", async () => {
    await retitle(PREV);
    fireEvent.click(saveButton());
    expect(await held()).toBeTruthy();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(identityCalls).toEqual([]);
  });

  it("holds as unchecked when Goop can't tell whether the files are the same", async () => {
    identity(() => "uncertain");
    const before = await retitle(ALIAS);
    fireEvent.click(saveButton());
    expect((await held()).textContent).toBe(UNCHECKED);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(before);
  });

  it("control: a different file saves", async () => {
    await retitle(OTHER);
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, OTHER)?.title).toBe("New");
  });

  it("once shared writes work again, clears the older title first, then saves", async () => {
    await retitle(ALIAS);
    refused.clear();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, ALIAS)?.title).toBe("New");
    expect(entriesOf(sharedAtRun[0])).not.toHaveProperty([solo(PREV, TITLE)]);
  });
});

describe("45: a file with a tag save in the queue under another spelling stays closed", () => {
  async function waiting(current: string) {
    disk.set(id(PREV), { title: "Disk" });
    disk.set(id(OTHER), { title: "Other" });
    seed0312({ [FILES_KEY]: [current] });
    mocks.list.mockResolvedValue([queued(PREV)]);
    await start();
  }

  it.each([["the same spelling", PREV], ["another spelling", ALIAS]])("holds %s until the save finishes", async (_name, current) => {
    await waiting(current);
    expect((await region(WAITING)).textContent).toContain("a.flac");
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(readPaths()).not.toContain(current);

    act(() => store.getState().applyQueue({ job_id: "earlier", state: "done", result: null }));
    expect((await field("Title")).value).toBe("Disk");
  });

  it("control: a separate file opens and saves once", async () => {
    await waiting(OTHER);
    await change("Title", "Second edit");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, OTHER)?.title).toBe("Second edit");
  });

  it("keeps a file Goop can't match closed until the queue is done", async () => {
    identity(() => "uncertain");
    await waiting(OTHER);
    expect((await region(WAITING)).textContent).toContain("b.flac");
    expect(screen.queryByLabelText("Title")).toBeNull();

    act(() => store.getState().applyQueue({ job_id: "earlier", state: "done", result: null }));
    expect((await field("Title")).value).toBe("Other");
  });

  it("holds a Save when a save for another spelling of the file is queued during the check", async () => {
    disk.set(id(A), { title: "Song" });
    seed0312({ [FILES_KEY]: [A], [solo(ZED, TITLE)]: "Zed" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await change("Title", "New");

    const release = holdAnswers();
    fireEvent.click(saveButton());
    await waitFor(() => expect(identityCalls).toContainEqual({ targets: [A], candidates: [ZED] }));
    act(() => store.setState(state => ({ jobs: [...state.jobs, queued(A_CAPS, "late")] })));
    await act(async () => { release(); });

    await waitFor(() => expect(identityCalls).toContainEqual({ targets: [A], candidates: [A_CAPS] }));
    await settle();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("46: tag values an older Goop drops hold nothing", () => {
  const deep = (depth: number) => "[".repeat(depth) + "]".repeat(depth);
  // A shared save from raw JSON values, so a value can be nested past what
  // JSON.stringify would build.
  const shared = (values: Record<string, string>) =>
    `{"version":2,"entries":{${Object.entries(values).map(([key, value]) => `${JSON.stringify(key)}:{"value":${value}}`).join(",")}}}`;

  it.each([
    ["a number for this file", { [solo(A, TITLE)]: "42" }],
    ["an unknown slot for this file", { [solo(A, "AudioTagForm.mood")]: "\"Older\"" }],
    ["a bad cover for this file", { [solo(A, "AudioTagForm.cover")]: "{\"kind\":\"bogus\"}" }],
    ["a nested object for this file", { [solo(A, TITLE)]: "{\"a\":{\"b\":\"Older\"}}" }],
    ["a value nested too deep for this file", { [solo(A, TITLE)]: deep(17) }],
    ["a value nested too deep for another file", { [solo(B, TITLE)]: deep(15_000) }],
  ])("%s", async (_name, values) => {
    disk.set(id(A), { title: "Disk" });
    stored.set(DRAFT_STORAGE_KEY, shared(values));
    await start();
    pick(A);
    await change("Artist", "Mine");
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.artist).toBe("Mine");
  });

  it("control: a save waits while the stored drafts can't be read", async () => {
    disk.set(id(A), { title: "Disk" });
    seed([A], {});
    await start();
    await change("Title", "New");
    brokenReads.add(DRAFT_STORAGE_KEY);
    fireEvent.click(saveButton());
    expect(await held()).toBeTruthy();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("47: the full message offers Forget only when Forget is shown", () => {
  // Review case FullR9: long edits on one file fill the shared save.
  async function fill(extra: Record<string, unknown>) {
    disk.set(id(A), { title: "Disk" });
    seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Disk", ...extra });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    for (const label of ["Artist", "Album", "Comment"]) await change(label, "字".repeat(60_000));
    refused.clear();
    fireEvent.click(saveButton());
    return held();
  }

  it("all edits on this file: explains how to shorten them, and shows no Forget", async () => {
    expect((await fill({})).textContent).toBe(FULL);
    expect(screen.queryByRole("button", { name: FORGET })).toBeNull();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("edits from an earlier session: points to Forget, which is shown", async () => {
    expect((await fill({ [solo(ZED, "AudioTagForm.artist")]: "Zed" })).textContent).toBe(FULL_FORGET);
    expect(screen.queryByRole("button", { name: FORGET })).not.toBeNull();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("48: a change made outside this window survives Save", () => {
  it("holds a save the outside change touches, and keeps that change", async () => {
    disk.set(id(A), { title: "Disk" });
    seed([A], {});
    await start();
    await change("Artist", "my edit");
    const outside = seed0312({ [FILES_KEY]: [A], [solo(A, TITLE)]: "Another draft", [solo(B, "AudioTagForm.artist")]: "Brand new" });
    const side = stored.get(TAG_EDIT_STORAGE_KEY);

    fireEvent.click(saveButton());
    expect((await held()).textContent).toBe(ELSEWHERE);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(stored.get(DRAFT_STORAGE_KEY)).toBe(outside);
    expect(stored.get(TAG_EDIT_STORAGE_KEY)).toBe(side);
  });

  it("saves a file the outside change doesn't touch, and keeps that change", async () => {
    disk.set(id(A), { title: "Disk" });
    seed([A], {});
    await start();
    await change("Artist", "my edit");
    seed0312({ [FILES_KEY]: [A], [solo(B, "AudioTagForm.artist")]: "Brand new" });

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.artist).toBe("my edit");
    expect(entriesOf(sharedAtRun[0])[solo(B, "AudioTagForm.artist")]?.value).toBe("Brand new");
  });

  it("retries its own write that failed before the Save", async () => {
    disk.set(id(A), { title: "Disk" });
    stored.set(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: { [FILES_KEY]: { value: [A] }, [solo(A, TITLE)]: { value: "Disk" } } }));
    stored.set(TAG_EDIT_STORAGE_KEY, JSON.stringify({ version: 1, entries: {} }));
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    const side = stored.get(TAG_EDIT_STORAGE_KEY);
    await change("Title", "New");
    expect(stored.get(TAG_EDIT_STORAGE_KEY)).not.toBe(side);

    refused.clear();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent(0, A)?.title).toBe("New");
    expect(entriesOf(sharedAtRun[0])).not.toHaveProperty([solo(A, TITLE)]);
  });
});

describe("49: one save per click while the check runs", () => {
  // A stale value for another file, so Save has to ask the backend.
  async function checking() {
    disk.set(id(A), { title: "Song" });
    seed0312({ [FILES_KEY]: [A], [solo(ZED, TITLE)]: "Zed" });
    refused.add(DRAFT_STORAGE_KEY);
    await start();
    await change("Title", "New");
    return holdAnswers();
  }

  it("shows Saving… and sends nothing until the check answers", async () => {
    const release = await checking();
    fireEvent.click(saveButton());
    expect(((await screen.findByRole("button", { name: "Saving…" })) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(identityCalls).toHaveLength(1));
    expect(mocks.run).not.toHaveBeenCalled();

    await act(async () => { release(); });
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
  });

  it("sends one save for two clicks before the form updates", async () => {
    const release = await checking();
    const save = saveButton();
    act(() => { save.click(); save.click(); });
    await act(async () => { release(); });
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    await settle();
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("opens Save again after a hold", async () => {
    identity(() => "uncertain");
    const release = await checking();
    fireEvent.click(saveButton());
    await act(async () => { release(); });
    expect((await held()).textContent).toBe(UNCHECKED);
    expect(saveButton().disabled).toBe(false);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});
