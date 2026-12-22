import { act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioTags, Job, MetadataView } from "@/types";

// Round 12, R12-2: a Save waits on what the editor flow reads while it is
// checked. Each test loads fresh modules, so no watch or move carries over.
const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, queue: { ...real.api.queue, list: mocks.list } } };
});

type Reads = typeof import("../tagReadWatch");
let reads: Reads;
let pending: typeof import("../pendingTagWrites");
let store: (typeof import("@/store/appStore"))["useAppStore"];

const A = "/music/one.flac";
const B = "/music/two.flac";
const C = "/music/three.flac";
const TAGS: AudioTags = {
  title: "Local", artist: null, album: null, album_artist: null, track: null,
  disc: null, year: null, genre: null, comment: null, composer: null,
};

function view(path: string, audio: Partial<AudioTags> | null = {}, cover: MetadataView["cover_art"] = null): MetadataView {
  return { path, domain: "audio", audio: audio === null ? null : { ...TAGS, ...audio }, cover_art: cover, raw: [] };
}

function job(id: string, path: string, state: Job["state"]): Job {
  const payload = { kind: "write", backup: false, items: [{ path, audio: {}, cover_art: { kind: "keep" } }] };
  return { id, kind: "metadata", state, payload: payload as Job["payload"], result: null, priority: 0, attempts: 0, created_at: 0n, started_at: null, finished_at: null };
}

async function listed(jobs: Job[]) {
  mocks.list.mockResolvedValueOnce(jobs);
  await act(async () => { await store.getState().refreshJobs(); });
}

beforeEach(async () => {
  vi.resetModules();
  mocks.list.mockReset().mockResolvedValue([]);
  reads = await import("../tagReadWatch");
  pending = await import("../pendingTagWrites");
  store = (await import("@/store/appStore")).useAppStore;
});

describe("watchTagReads", () => {
  it("stays put when a file is read again with the same tags", () => {
    const shown = view(A);
    const watch = reads.watchTagReads([shown, view(B)]);
    reads.tagReadArrived(A, view(A), 0);
    reads.tagReadArrived(B, view(B), 0);
    expect(watch.moved()).toBe(false);
    watch.stop();
  });

  it.each([
    ["other tags", view(A, { title: "Job title" })],
    ["no tags it could read", view(A, null)],
    ["other cover art", view(A, {}, { mime_type: "image/png", base64: "AAAA" })],
  ])("moves when a watched file is read again with %s, and stays moved", (_name, reread) => {
    const watch = reads.watchTagReads([view(A), view(B)]);
    reads.tagReadArrived(A, reread, 0);
    expect(watch.moved()).toBe(true);
    reads.tagReadArrived(A, view(A), 0);
    expect(watch.moved()).toBe(true);
    watch.stop();
  });

  it("moves when a read of a watched file fails", () => {
    const watch = reads.watchTagReads([view(A)]);
    reads.tagReadFailed([B]);
    expect(watch.moved()).toBe(false);
    reads.tagReadFailed([B, A]);
    expect(watch.moved()).toBe(true);
    watch.stop();
  });

  it("ignores files it doesn't watch and reads after it stops", () => {
    const watch = reads.watchTagReads([view(A)]);
    reads.tagReadArrived(C, view(C, { title: "Other" }), 0);
    expect(watch.moved()).toBe(false);
    watch.stop();
    reads.tagReadArrived(A, view(A, { title: "Job title" }), 0);
    reads.tagReadFailed([A]);
    expect(watch.moved()).toBe(false);
  });

  it("keeps each watch to itself", () => {
    const first = reads.watchTagReads([view(A)]);
    const second = reads.watchTagReads([view(B)]);
    reads.tagReadArrived(B, view(B, { title: "Job title" }), 0);
    expect(first.moved()).toBe(false);
    expect(second.moved()).toBe(true);
    first.stop();
    second.stop();
  });
});

describe("tagReadsSince", () => {
  it("gives the earliest stamp of the views shown", async () => {
    await listed([]);
    const first = view(A);
    reads.tagReadArrived(A, first, pending.tagMoveStamp());
    await listed([job("job-1", C, "done")]);
    const second = view(B);
    reads.tagReadArrived(B, second, pending.tagMoveStamp());
    expect(pending.tagMoveStamp()).toBeGreaterThan(reads.tagReadsSince([first]));
    expect(reads.tagReadsSince([second, first])).toBe(reads.tagReadsSince([first]));
    expect(reads.tagReadsSince([second])).toBe(pending.tagMoveStamp());
  });

  it("falls back to the stamp now for a view the flow never reported", async () => {
    await listed([job("job-1", C, "done")]);
    expect(reads.tagReadsSince([view(A)])).toBe(pending.tagMoveStamp());
    expect(reads.tagReadsSince([])).toBe(pending.tagMoveStamp());
  });
});

// R13-3: each file counts tag-save moves from its own read.
describe("tagReadStamps", () => {
  it("gives each shown file its own stamp, and the stamp now for a view the flow never reported", async () => {
    await listed([]);
    const first = view(A);
    const early = pending.tagMoveStamp();
    reads.tagReadArrived(A, first, early);
    await listed([job("job-1", C, "done")]);
    const second = view(B);
    const late = pending.tagMoveStamp();
    reads.tagReadArrived(B, second, late);
    await listed([job("job-1", C, "done"), job("job-2", C, "done")]);
    expect(late).toBeGreaterThan(early);
    expect(Object.fromEntries(reads.tagReadStamps([first, second, view(C)]))).toEqual({ [A]: early, [B]: late, [C]: pending.tagMoveStamp() });
    expect(reads.tagReadStamps([]).size).toBe(0);
  });

  it("keeps the earlier stamp for a file shown twice", async () => {
    await listed([]);
    const first = view(A);
    const early = pending.tagMoveStamp();
    reads.tagReadArrived(A, first, early);
    await listed([job("job-1", C, "done")]);
    const again = view(A, { title: "Again" });
    reads.tagReadArrived(A, again, pending.tagMoveStamp());
    expect(reads.tagReadStamps([again, first]).get(A)).toBe(early);
  });
});
