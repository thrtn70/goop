import { act, renderHook } from "@testing-library/react";
import { createElement, StrictMode, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Job, JobKind, JobState } from "@/types";

// The queue as the backend lists it. Each test loads fresh modules, so the
// app store and the record of just-queued saves start empty.
const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, queue: { ...real.api.queue, list: mocks.list } } };
});

type Pending = typeof import("../pendingTagWrites");
let pending: Pending;
let store: (typeof import("@/store/appStore"))["useAppStore"];

const A = "/music/one.flac";
const B = "/music/two.flac";
const FAILED: JobState = { error: { message: "Disk full", detail: null } };

function job(id: string, payload: unknown, state: JobState = "queued", kind: JobKind = "metadata"): Job {
  return { id, kind, state, payload: payload as Job["payload"], result: null, priority: 0, attempts: 0, created_at: 0n, started_at: null, finished_at: null };
}
const write = (...paths: string[]) => ({ kind: "write", backup: false, items: paths.map((path) => ({ path, audio: {}, cover_art: { kind: "keep" } })) });
// A save this build queues: each file carries the tags it was edited from (R14-2).
const checkedWrite = (...paths: string[]) => ({
  kind: "checked_write",
  backup: false,
  items: paths.map((path) => ({ path, audio: {}, cover_art: { kind: "keep" }, expected: { shown: {}, stored: [] } })),
});

beforeEach(async () => {
  holding = false;
  waiting = [];
  vi.resetModules();
  mocks.list.mockReset().mockResolvedValue([]);
  pending = await import("../pendingTagWrites");
  store = (await import("@/store/appStore")).useAppStore;
});

/** The queue lists `jobs` once, through the app's own refresh. */
async function listed(jobs: Job[]) {
  mocks.list.mockResolvedValueOnce(jobs);
  await act(async () => { await store.getState().refreshJobs(); });
}

/** A list request that waits until the test settles it. */
function waitingList() {
  let settle: { resolve: (jobs: Job[]) => void; reject: (error: Error) => void } | null = null;
  mocks.list.mockImplementationOnce(() => new Promise<Job[]>((resolve, reject) => { settle = { resolve, reject }; }));
  return () => {
    if (!settle) throw new Error("The list was never asked for");
    return settle;
  };
}

const watch = (paths: readonly string[]) => renderHook(() => pending.usePendingTagWrites(paths));
const heldOf = (result: { current: { held: ReadonlySet<string> } }) => [...result.current.held].sort();
// Lets the backend answer whether listed files are queued ones.
const answered = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

type Call = { targets: string[]; candidates: string[] };
// While set, each identity answer waits until the test calls its release.
let holding = false;
let waiting: (() => void)[] = [];
// The backend's identity check: `match` answers each listed file. Records calls.
function identity(match: (candidate: string, targets: readonly string[]) => string) {
  const calls: Call[] = [];
  mockIPC(async (cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(`No backend in tests for ${cmd}`);
    const call = args as Call;
    calls.push({ targets: [...call.targets], candidates: [...call.candidates] });
    if (holding) await new Promise<void>(resolve => { waiting.push(resolve); });
    return call.candidates.map(candidate => match(candidate, call.targets));
  });
  return calls;
}

describe("usePendingTagWrites", () => {
  it.each(["queued", "running", "paused"] as const)("holds a file while its tag save is %s", async (state) => {
    await listed([job("job-1", write(A), state)]);
    const { result } = watch([A, B]);
    await answered();
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([A]);
  });

  it.each([["done", "done"], ["failed", FAILED], ["cancelled", "cancelled"]] as [string, JobState][])(
    "releases a file once its tag save is %s",
    async (_name, ended) => {
      await listed([job("job-1", write(A, B))]);
      const { result } = watch([A, B]);
      expect(heldOf(result)).toEqual([A, B]);
      await listed([job("job-1", write(A, B), ended)]);
      expect(heldOf(result)).toEqual([]);
    },
  );

  it("holds a file again when its ended save is queued once more", async () => {
    await listed([job("job-1", write(A), FAILED)]);
    const { result } = watch([A]);
    expect(heldOf(result)).toEqual([]);
    act(() => store.getState().applyQueue({ job_id: "job-1", state: "queued", result: null }));
    expect(heldOf(result)).toEqual([A]);
  });

  // R14-2 item 4: a save queued by 0.3.12 and one queued by this build both hold their files.
  it.each([["an earlier version's save", write], ["a checked save", checkedWrite]])("holds only the files of %s", async (_name, save) => {
    await listed([job("job-1", save(A), "running")]);
    const { result } = watch([A, B]);
    await answered();
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([A]);
    await listed([job("job-1", save(A), "done")]);
    expect(heldOf(result)).toEqual([]);
  });

  it("leaves files alone for jobs that are not tag saves", async () => {
    await listed([job("job-1", write(A), "running", "convert")]);
    const { result } = watch([A]);
    expect(heldOf(result)).toEqual([]);
  });

  it.each([
    ["no items", { kind: "write", items: [] }],
    ["an empty path", write("")],
    ["text", "garbled"],
    ["no list of files", { kind: "write", items: "garbled", backup: false }],
    ["a file with no path", { kind: "write", items: [{ audio: {} }], backup: false }],
    ["an unknown kind of save", { kind: "strip", items: [{ path: A }] }],
  ])("holds every file while an unfinished tag save in the queue has %s", async (_name, payload) => {
    await listed([job("job-1", payload)]);
    const { result } = watch([A, B]);
    expect(heldOf(result)).toEqual([A, B]);
    await listed([job("job-1", payload, "done")]);
    expect(heldOf(result)).toEqual([]);
  });

  it("holds a just-queued save until a list asked for after it leaves the job out", async () => {
    await listed([]);
    const { result } = watch([A, B]);
    const early = waitingList();
    let earlier: Promise<void> = Promise.resolve();
    act(() => { earlier = store.getState().refreshJobs(); });

    act(() => pending.noteQueuedTagWrite("job-9", [A]));
    await answered();
    expect(heldOf(result)).toEqual([A]);

    // A list asked for before the save was noted may predate the job.
    await act(async () => { early().resolve([]); await earlier; });
    expect(heldOf(result)).toEqual([A]);

    await act(() => pending.checkQueue());
    expect(heldOf(result)).toEqual([]);
  });

  it("does not let a list started before a retry release the retried file", async () => {
    const ended = job("job-9", write(A), FAILED);
    await listed([ended]);
    const { result } = watch([A]);
    const early = waitingList();
    let earlier: Promise<void> = Promise.resolve();
    act(() => { earlier = store.getState().refreshJobs(); });
    act(() => store.getState().applyQueue({ job_id: "job-9", state: "queued", result: null }));
    expect(heldOf(result)).toEqual([A]);
    await act(async () => { early().resolve([ended]); await earlier; });
    expect(heldOf(result)).toEqual([A]);
    await listed([job("job-9", write(A), "done")]);
    expect(heldOf(result)).toEqual([]);
  });

  it("follows the list once it shows a just-queued save", async () => {
    await listed([]);
    const { result } = watch([A]);
    act(() => pending.noteQueuedTagWrite("job-9", [A]));
    await listed([job("job-9", write(A), "running")]);
    expect(heldOf(result)).toEqual([A]);
    await listed([job("job-9", write(A), "done")]);
    expect(heldOf(result)).toEqual([]);
  });

  it("holds every file until the first list loads, and asks for it once", async () => {
    const first = waitingList();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(StrictMode, null, children);
    const { result } = renderHook(() => pending.usePendingTagWrites([A, B]), { wrapper });
    expect(result.current.status).toBe("loading");
    expect(heldOf(result)).toEqual([A, B]);
    expect(mocks.list).toHaveBeenCalledTimes(1);

    await act(async () => { first().resolve([]); });
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([]);
  });

  it("asks for nothing while no audio file is selected", () => {
    const { result } = watch([]);
    expect(result.current.held.size).toBe(0);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("holds every file after a failed check until a later list loads", async () => {
    await listed([]);
    const { result } = watch([A, B]);
    mocks.list.mockRejectedValueOnce(new Error("Queue offline"));
    await act(() => pending.checkQueue());
    expect(result.current.status).toBe("failed");
    expect(heldOf(result)).toEqual([A, B]);
    // A failure is not retried by itself.
    expect(mocks.list).toHaveBeenCalledTimes(2);

    await act(() => pending.checkQueue());
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([]);
  });

  it("reports failed when the very first list cannot be loaded", async () => {
    const first = waitingList();
    const { result } = watch([A]);
    await act(async () => { first().reject(new Error("Queue offline")); });
    expect(result.current.status).toBe("failed");
    expect(heldOf(result)).toEqual([A]);
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it("keeps the same held set while nothing changes", async () => {
    await listed([job("job-1", write(A))]);
    const { result, rerender } = watch([A, B]);
    await answered();
    const before = result.current.held;
    rerender();
    await listed([job("job-1", write(A))]);
    expect(result.current.held).toBe(before);
  });
});

describe("usePendingTagWrites with another spelling of a queued file", () => {
  const A_CAPS = "/music/ONE.flac";

  it("holds a listed file until the backend says it is another file", async () => {
    const calls = identity(() => "none");
    await listed([job("job-1", write(A))]);
    const { result } = watch([B]);
    expect(result.current.status).toBe("loading");
    expect(heldOf(result)).toEqual([B]);
    await answered();
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([]);
    expect(calls).toEqual([{ targets: [A], candidates: [B] }]);
  });

  it.each(["same", "uncertain"])("keeps a file the backend calls %s held until the save ends", async (answer) => {
    identity(() => answer);
    await listed([job("job-1", write(A))]);
    const { result } = watch([A_CAPS]);
    await answered();
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([A_CAPS]);
    await listed([job("job-1", write(A), "done")]);
    expect(heldOf(result)).toEqual([]);
  });

  // R13-2: a listed path that doesn't exist is not a queued file.
  it("lets a file the backend calls missing through, as another file", async () => {
    identity(() => "missing");
    await listed([job("job-1", write(A))]);
    const { result } = watch([B]);
    await answered();
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([]);
  });

  it("asks once while the queue stays the same, and again when it changes", async () => {
    const calls = identity(() => "none");
    await listed([job("job-1", write(A))]);
    const { result, rerender } = watch([B]);
    await answered();
    rerender();
    await listed([job("job-1", write(A))]);
    await answered();
    expect(calls).toHaveLength(1);

    holding = true;
    await listed([job("job-1", write(A)), job("job-2", write("/music/three.flac"))]);
    await answered();
    // The earlier answer was for another queue, so B waits for a new one.
    expect(result.current.status).toBe("loading");
    expect(heldOf(result)).toEqual([B]);
    expect(waiting).toHaveLength(1);
    waiting[0]();
    await answered();
    expect(heldOf(result)).toEqual([]);
    expect(calls).toEqual([
      { targets: [A], candidates: [B] },
      { targets: [A, "/music/three.flac"], candidates: [B] },
    ]);
  });

  it("drops an answer given for a queue that has since changed", async () => {
    const B_CAPS = "/music/TWO.flac";
    identity((_candidate, targets) => targets.includes(B_CAPS) ? "same" : "none");
    holding = true;
    await listed([job("job-1", write(A))]);
    const { result } = watch([B]);
    // A save for another spelling of B joins the queue before the first answer,
    // and the answer for the new queue comes first.
    await listed([job("job-1", write(A)), job("job-2", write(B_CAPS))]);
    await answered();
    expect(waiting).toHaveLength(2);
    waiting[1]();
    await answered();
    waiting[0]();
    await answered();
    expect(heldOf(result)).toEqual([B]);
  });

  it("reports a file held while the backend has not answered", async () => {
    identity(() => "none");
    await listed([]);
    const invalidated: string[][] = [];
    const stop = pending.watchTagHolds([B], 0, held => invalidated.push([...held]));
    await listed([job("job-1", write(A))]);
    expect(invalidated).toEqual([[B]]);
    stop();
  });
});

describe("usePendingTagWrites answers last only as long as the saves they were given for", () => {
  const A_CAPS = "/music/ONE.flac";
  const retried = (id: string, payload: unknown, attempts: number, state: JobState = "queued") => ({ ...job(id, payload, state), attempts });
  // The reply the backend gives when a held answer is released.
  let reply = "none";

  it.each(["listed", "noted"])("asks again about a second save on the same file, %s after the first finished", async (how) => {
    reply = "none";
    const calls = identity(() => reply);
    await listed([job("job-1", write(A))]);
    const { result } = watch([A_CAPS]);
    await answered();
    expect(heldOf(result)).toEqual([]);
    await listed([job("job-1", write(A), "done")]);
    reply = "same";
    if (how === "listed") await listed([job("job-1", write(A), "done"), job("job-2", write(A))]);
    else act(() => pending.noteQueuedTagWrite("job-2", [A]));
    await answered();
    expect(calls).toHaveLength(2);
    expect(heldOf(result)).toEqual([A_CAPS]);
  });

  it("asks again when the same save is retried", async () => {
    reply = "none";
    const calls = identity(() => reply);
    await listed([job("job-1", write(A), "running")]);
    const { result } = watch([A_CAPS]);
    await answered();
    expect(heldOf(result)).toEqual([]);
    reply = "same";
    await listed([retried("job-1", write(A), 1)]);
    await answered();
    expect(calls).toHaveLength(2);
    expect(heldOf(result)).toEqual([A_CAPS]);
  });

  it("drops a late answer about a save that has since finished", async () => {
    identity(() => reply);
    holding = true;
    await listed([job("job-1", write(A))]);
    const { result } = watch([A_CAPS]);
    await answered();
    expect(waiting).toHaveLength(1);
    await listed([job("job-1", write(A), "done")]);
    await listed([job("job-1", write(A), "done"), job("job-2", write(A))]);
    await answered();
    expect(waiting).toHaveLength(2);
    // The first answer, about the finished save, says another file; it no longer counts.
    reply = "none";
    waiting[0]();
    await answered();
    expect(heldOf(result)).toEqual([A_CAPS]);
    reply = "same";
    waiting[1]();
    await answered();
    expect(result.current.status).toBe("ready");
    expect(heldOf(result)).toEqual([A_CAPS]);
  });

  it("forgets the answers when the queue empties with no editor on screen", async () => {
    reply = "none";
    const calls = identity(() => reply);
    await listed([job("job-1", write(A), "running")]);
    const first = watch([A_CAPS]);
    await answered();
    expect(heldOf(first.result)).toEqual([]);
    first.unmount();
    await listed([job("job-1", write(A), "done")]);
    await listed([job("job-1", write(A), "done"), job("job-2", write(A))]);
    reply = "same";
    const { result } = watch([A_CAPS]);
    expect(heldOf(result)).toEqual([A_CAPS]);
    await answered();
    expect(calls).toHaveLength(2);
    expect(heldOf(result)).toEqual([A_CAPS]);
  });
});

describe("watchTagJobs", () => {
  const C = "/music/three.flac";
  const sorted = (paths: ReadonlySet<string>) => [...paths].sort();

  it("records a tag save that starts and ends while it watches", async () => {
    await listed([]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([job("job-1", write(A), "running")]);
    await listed([job("job-1", write(A), "done")]);
    const taken = moved.take();
    expect(sorted(taken.fresh)).toEqual([A]);
    expect(sorted(taken.all)).toEqual([A]);
    expect(taken.unreadable).toBe(false);
  });

  it("records a save first seen already finished, one that changes state, and one that leaves the list", async () => {
    await listed([job("job-1", write(A), "running"), job("job-2", write(B), "queued")]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([job("job-2", write(B), "running"), job("job-3", write(C), FAILED)]);
    expect(sorted(moved.take().fresh)).toEqual([A, B, C].sort());
  });

  it("records a retry by its attempts", async () => {
    await listed([job("job-1", write(A), "running")]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([{ ...job("job-1", write(A), "running"), attempts: 1 }]);
    expect(sorted(moved.take().fresh)).toEqual([A]);
  });

  it("records a save just noted", async () => {
    await listed([]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    pending.noteQueuedTagWrite("job-1", [B]);
    expect(sorted(moved.take().fresh)).toEqual([B]);
  });

  it("ignores saves that didn't move and jobs that aren't tag saves", async () => {
    await listed([job("job-1", write(A), "running"), job("job-2", write(B), "done")]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([job("job-1", write(A), "running"), job("job-2", write(B), "done"), job("x", write(C), "running", "convert")]);
    const taken = moved.take();
    expect(sorted(taken.fresh)).toEqual([]);
    expect(sorted(taken.all)).toEqual([]);
    expect(taken.unreadable).toBe(false);
  });

  it("records the files of a checked save, not an unreadable one", async () => {
    await listed([]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([job("job-1", checkedWrite(A), "done")]);
    const taken = moved.take();
    expect(sorted(taken.fresh)).toEqual([A]);
    expect(taken.unreadable).toBe(false);
  });

  it("says when a moved save can't be read", async () => {
    await listed([]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([job("job-1", "garbled", "done")]);
    expect(moved.take().unreadable).toBe(true);
  });

  it("hands each move out once and keeps every path since its stamp", async () => {
    await listed([]);
    const moved = pending.watchTagJobs(pending.tagMoveStamp());
    await listed([job("job-1", write(A))]);
    expect(sorted(moved.take().fresh)).toEqual([A]);
    const again = moved.take();
    expect(sorted(again.fresh)).toEqual([]);
    expect(sorted(again.all)).toEqual([A]);
    await listed([job("job-1", write(A)), job("job-2", write(B))]);
    const later = moved.take();
    expect(sorted(later.fresh)).toEqual([B]);
    expect(sorted(later.all)).toEqual([A, B]);
  });

  // R12-3: the stamp comes from the read, so a save that moved between the
  // read and the click counts too.
  it.each([
    ["first seen already finished", [job("job-1", write(A), "done")]],
    ["first seen failed", [job("job-1", write(A), FAILED)]],
    ["retried", [{ ...job("job-0", write(A), "running"), attempts: 1 }]],
  ] as [string, Job[]][])("sees a save %s after the stamp, before the watch began", async (_name, jobs) => {
    await listed([job("job-0", write(A), "running")]);
    const since = pending.tagMoveStamp();
    await listed([job("job-0", write(A), "running"), ...jobs]);
    const moved = pending.watchTagJobs(since);
    const taken = moved.take();
    expect(sorted(taken.fresh)).toEqual([A]);
    expect(sorted(taken.all)).toEqual([A]);
  });

  it("sees a save that left the list or was just noted after the stamp", async () => {
    await listed([job("job-0", write(A), "done")]);
    const since = pending.tagMoveStamp();
    await listed([]);
    pending.noteQueuedTagWrite("job-1", [B]);
    expect(sorted(pending.watchTagJobs(since).take().all)).toEqual([A, B]);
  });

  it("leaves out moves made before its stamp", async () => {
    await listed([job("job-1", write(A), "done")]);
    pending.noteQueuedTagWrite("job-2", [B]);
    const taken = pending.watchTagJobs(pending.tagMoveStamp()).take();
    expect(sorted(taken.all)).toEqual([]);
    expect(taken.unreadable).toBe(false);
  });

  it("counts a save it can't read only when it moved after the stamp", async () => {
    await listed([job("job-1", "garbled", "done")]);
    const since = pending.tagMoveStamp();
    expect(pending.watchTagJobs(since).take().unreadable).toBe(false);
    await listed([]);
    expect(pending.watchTagJobs(since).take().unreadable).toBe(true);
  });
});

// R13-3: each file counts tag-save moves from its own read.
describe("tagMovedSince", () => {
  it("counts only a move on that exact path after the stamp", async () => {
    const before = pending.tagMoveStamp();
    await listed([job("job-1", write(A), "done")]);
    const after = pending.tagMoveStamp();
    expect(pending.tagMovedSince(A, before)).toBe(true);
    expect(pending.tagMovedSince(A, after)).toBe(false);
    expect(pending.tagMovedSince(B, before)).toBe(false);
    expect(pending.tagMovedSince("/music/ONE.flac", before)).toBe(false);
    await listed([]);
    expect(pending.tagMovedSince(A, after)).toBe(true);
  });
});

describe("watchTagHolds drops the view of a file a save moved (R12-3)", () => {
  const C = "/music/three.flac";

  function holds(paths: readonly string[]) {
    const invalidated: string[][] = [];
    const stop = pending.watchTagHolds(paths, 0, held => invalidated.push([...held].sort()));
    return { invalidated, stop };
  }

  it("drops a listed file whose save is first seen already finished", async () => {
    await listed([]);
    const { invalidated, stop } = holds([A, B]);
    await listed([job("job-1", write(A), "done")]);
    expect(invalidated).toEqual([[A]]);
    // The same list again moves nothing.
    await listed([job("job-1", write(A), "done")]);
    expect(invalidated).toEqual([[A]]);
    stop();
  });

  it("leaves files a save didn't touch", async () => {
    await listed([]);
    const { invalidated, stop } = holds([A, B]);
    await listed([job("job-1", write(C), "done")]);
    expect(invalidated).toEqual([]);
    stop();
  });

  it("drops every listed file when a save that moved can't be read", async () => {
    await listed([]);
    const { invalidated, stop } = holds([A, B]);
    await listed([job("job-1", "garbled", "done")]);
    expect(invalidated).toEqual([[A, B]]);
    stop();
  });

  it("passes on a request to read listed files again until it stops", async () => {
    await listed([]);
    const { invalidated, stop } = holds([A, B]);
    pending.requestTagReread([A, C]);
    expect(invalidated).toEqual([[A]]);
    pending.requestTagReread([C]);
    expect(invalidated).toEqual([[A]]);
    stop();
    pending.requestTagReread([A]);
    expect(invalidated).toEqual([[A]]);
  });
});

describe("usePendingTagWrites keeps answers per listing (R12-4)", () => {
  let reply = "none";

  it("asks again about a file removed and added back", async () => {
    reply = "none";
    const calls = identity(() => reply);
    await listed([job("job-1", write(A))]);
    const { result, rerender } = renderHook(({ paths }) => pending.usePendingTagWrites(paths), { initialProps: { paths: [B] } });
    await answered();
    expect(heldOf(result)).toEqual([]);
    rerender({ paths: [] });
    reply = "same";
    rerender({ paths: [B] });
    await answered();
    expect(calls).toHaveLength(2);
    expect(heldOf(result)).toEqual([B]);
  });

  it("asks again when the page is opened again", async () => {
    reply = "none";
    const calls = identity(() => reply);
    await listed([job("job-1", write(A))]);
    const first = watch([B]);
    await answered();
    expect(heldOf(first.result)).toEqual([]);
    first.unmount();
    await answered();
    reply = "same";
    const second = watch([B]);
    await answered();
    expect(calls).toHaveLength(2);
    expect(heldOf(second.result)).toEqual([B]);
  });

  it("drops a late reply asked before the file was removed and added back", async () => {
    reply = "none";
    const calls = identity(() => reply);
    holding = true;
    await listed([job("job-1", write(A))]);
    const { result, rerender } = renderHook(({ paths }) => pending.usePendingTagWrites(paths), { initialProps: { paths: [B] } });
    await answered();
    rerender({ paths: [] });
    rerender({ paths: [B] });
    await answered();
    expect(calls).toHaveLength(2);
    reply = "none";
    waiting[0]();
    await answered();
    expect(heldOf(result)).toEqual([B]);
    expect(result.current.status).toBe("loading");
    reply = "same";
    waiting[1]();
    await answered();
    expect(heldOf(result)).toEqual([B]);
    expect(result.current.status).toBe("ready");
  });

  it("asks once in StrictMode", async () => {
    const calls = identity(() => "none");
    await listed([job("job-1", write(A))]);
    const { result } = renderHook(() => pending.usePendingTagWrites([B]), { wrapper: ({ children }: { children: ReactNode }) => createElement(StrictMode, null, children) });
    await answered();
    expect(calls).toHaveLength(1);
    expect(heldOf(result)).toEqual([]);
  });
});

describe("queuedTagPathsNow", () => {
  it("answers from the queue at the moment it is asked", async () => {
    expect(pending.queuedTagPathsNow()).toBeNull();
    await listed([]);
    expect([...(pending.queuedTagPathsNow() ?? [B])]).toEqual([]);

    pending.noteQueuedTagWrite("job-1", [A]);
    expect([...(pending.queuedTagPathsNow() ?? [])]).toEqual([A]);

    mocks.list.mockRejectedValueOnce(new Error("Queue offline"));
    await pending.checkQueue();
    expect(pending.queuedTagPathsNow()).toBeNull();
  });

  it("is null while an unfinished tag save in the queue can't be read", async () => {
    await listed([job("job-1", "garbled")]);
    expect(pending.queuedTagPathsNow()).toBeNull();
    await listed([job("job-1", write(A)), job("job-2", write(B), "done")]);
    expect([...(pending.queuedTagPathsNow() ?? [])]).toEqual([A]);
  });
});

describe("isAudioPath", () => {
  it.each(["/a.flac", "/B.MP3", "C:\\music\\c.aifc", "/d.spx", "/e.m4b"])("reads %s as audio", (path) => {
    expect(pending.isAudioPath(path)).toBe(true);
  });

  it.each(["/a.jpg", "/b.pdf", "/c", "/d.flac.jpg", "/e.flac/f", "/.flac"])("does not read %s as audio", (path) => {
    expect(pending.isAudioPath(path)).toBe(false);
  });

  // The backend reads the extension with Rust's `Path`. On macOS only "/"
  // separates folders, so a backslash is part of the file name; Windows paths
  // start with a drive letter or "\\" and split on both slashes.
  it.each([
    "/music/song\\.flac",
    "/music/x\\y.MP3",
    "/music/song.flac/",
    "/music/song.flac/.",
    "/music//song.flac",
    "C:/music/song.flac",
    "c:\\music\\song.flac\\",
    "\\\\server\\share\\song.opus",
    "\\\\?\\C:\\music\\song.wav",
  ])("reads %s as audio, as the backend does", (path) => {
    expect(pending.isAudioPath(path)).toBe(true);
  });

  it.each([
    "/music/.flac",
    "C:\\music\\.flac",
    "C:\\music\\song.flac\\..",
    "/music/song.flac/..",
    "\\\\server\\share\\.mp3",
    "/music/song.fl\\ac",
    "C:\\",
    "/",
    "",
  ])("does not read %s as audio, as the backend does not", (path) => {
    expect(pending.isAudioPath(path)).toBe(false);
  });
});
