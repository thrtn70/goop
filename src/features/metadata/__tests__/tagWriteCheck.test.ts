import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileMatch } from "../fileIdentity";

// The check a tag save runs right before it is sent: which other spellings
// could be the same file, asked of the backend, whether the form or a queued
// job moved while it waited, then the stored drafts' own check and the send
// with nothing run in between.
const mocks = vi.hoisted(() => ({
  sameFiles: vi.fn(),
  queued: vi.fn(),
  watch: vi.fn(),
  stale: vi.fn(),
  prepare: vi.fn(),
  forget: vi.fn(),
  reread: vi.fn(),
  reads: vi.fn(),
  since: vi.fn(),
  stamps: vi.fn(),
  movedSince: vi.fn(),
}));
vi.mock("../fileIdentity", async (importOriginal) => ({ ...(await importOriginal<typeof import("../fileIdentity")>()), sameFiles: mocks.sameFiles }));
vi.mock("../pendingTagWrites", () => ({
  queuedTagPathsNow: mocks.queued,
  watchTagJobs: mocks.watch,
  requestTagReread: mocks.reread,
  tagMovedSince: mocks.movedSince,
}));
vi.mock("../tagReadWatch", () => ({ watchTagReads: mocks.reads, tagReadsSince: mocks.since, tagReadStamps: mocks.stamps }));
vi.mock("@/store/workspaceDrafts", () => ({
  staleTagFilesNow: mocks.stale,
  prepareTagWrite: mocks.prepare,
  draftForgetAvailable: mocks.forget,
}));

import type { MetadataView } from "@/types";
import { CHECK_ROUNDS, checkShownTagWrite, checkTagWrite } from "../tagWriteCheck";

const A = "/a.flac";
const A_CAPS = "/A.flac";
const B = "/b.flac";
const Y = "/y.flac";
const Z = "/z.flac";
// The move count when the views shown were read.
const SINCE = 7;

// The jobs that moved since the views were read: `fresh` is drained by each
// take, `all` keeps every path touched since then, `last` the move count of
// each path's last move. Each touch is one move.
const moved = { fresh: new Set<string>(), all: new Set<string>(), unreadable: false, last: new Map<string, number>(), count: SINCE };
function touch(...paths: string[]) {
  moved.count += 1;
  for (const path of paths) {
    moved.fresh.add(path);
    moved.all.add(path);
    moved.last.set(path, moved.count);
  }
}

function answering(rule: (candidate: string) => FileMatch) {
  mocks.sameFiles.mockImplementation(async (_targets: string[], candidates: string[]) =>
    new Map(candidates.map(candidate => [candidate, rule(candidate)])));
}
const send = () => vi.fn(() => "job");
const unchanged = () => true;
const held = (kind: string, files = 1) => ({ held: { kind, files } });

beforeEach(() => {
  mocks.sameFiles.mockReset();
  answering(() => "none");
  mocks.queued.mockReset().mockReturnValue(new Set());
  mocks.stale.mockReset().mockReturnValue(new Set());
  mocks.prepare.mockReset().mockReturnValue(null);
  mocks.forget.mockReset().mockReturnValue(false);
  moved.fresh = new Set();
  moved.all = new Set();
  moved.unreadable = false;
  moved.last = new Map();
  moved.count = SINCE;
  mocks.movedSince.mockReset().mockImplementation((path: string, stamp: number) => (moved.last.get(path) ?? 0) > stamp);
  mocks.reread.mockReset();
  mocks.watch.mockReset().mockImplementation(() => ({
    take: () => {
      const fresh = moved.fresh;
      moved.fresh = new Set();
      return { fresh, all: new Set(moved.all), unreadable: moved.unreadable };
    },
  }));
});

describe("checkTagWrite", () => {
  it("sends at once when no other file could be this one", async () => {
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.sameFiles).not.toHaveBeenCalled();
    expect(mocks.prepare).toHaveBeenCalledWith([A], new Map());
    expect(run).toHaveBeenCalledTimes(1);
    expect(mocks.watch).toHaveBeenCalledTimes(1);
    expect(mocks.watch).toHaveBeenCalledWith(SINCE);
  });

  it("does not ask about a stored value for the file itself", async () => {
    mocks.stale.mockReturnValue(new Set([A]));
    mocks.prepare.mockReturnValue("stale");
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("stale"));
    expect(mocks.sameFiles).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each([["unknown", null], ["writing the file", new Set([A])]])("holds while the queue is %s, without asking", async (_name, queued) => {
    mocks.queued.mockReturnValue(queued);
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("queue"));
    expect(mocks.sameFiles).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["same", "uncertain"] as const)("holds for the queue when a queued file is %s", async (answer) => {
    mocks.queued.mockReturnValue(new Set([A_CAPS]));
    answering(() => answer);
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("queue"));
    expect(mocks.sameFiles).toHaveBeenCalledWith([A], [A_CAPS]);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("passes the backend's answers to the stored drafts' own check", async () => {
    mocks.stale.mockReturnValue(new Set([A_CAPS, A]));
    mocks.queued.mockReturnValue(new Set([Z]));
    answering(candidate => candidate === A_CAPS ? "same" : "none");
    mocks.prepare.mockReturnValue("stale");
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("stale"));
    expect(mocks.sameFiles).toHaveBeenCalledWith([A], [A_CAPS, Z]);
    expect(mocks.prepare).toHaveBeenCalledWith([A], new Map([[A_CAPS, "same"], [Z, "none"]]));
    expect(run).not.toHaveBeenCalled();
  });

  it("asks about a stale file's name in the saved file's folder, with the other candidates", async () => {
    const saved = "/album/Straße.flac";
    const stale = "/earlier/STRASS~1.FLA";
    const sibling = "/album/STRASS~1.FLA";
    mocks.stale.mockReturnValue(new Set([stale]));
    mocks.queued.mockReturnValue(new Set([Z]));
    answering(candidate => candidate === sibling ? "same" : "none");
    mocks.prepare.mockReturnValue("stale");
    const run = send();
    expect(await checkTagWrite([saved], run, unchanged, SINCE)).toEqual(held("stale"));
    expect(mocks.sameFiles).toHaveBeenCalledTimes(1);
    expect(mocks.sameFiles).toHaveBeenCalledWith([saved], [stale, sibling, Z]);
    expect(mocks.prepare).toHaveBeenCalledWith([saved], new Map([[stale, "none"], [sibling, "same"], [Z, "none"]]));
    expect(run).not.toHaveBeenCalled();
  });

  // R16-3: outside a Windows path a backslash is part of the name.
  it("asks about the stale name with its backslash kept", async () => {
    const saved = "/album/song.flac";
    const stale = "/earlier/bonus\\alias.flac";
    mocks.stale.mockReturnValue(new Set([stale]));
    answering(candidate => candidate === "/album/alias.flac" ? "same" : "none");
    const run = send();
    expect(await checkTagWrite([saved], run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[saved], [stale, "/album/bonus\\alias.flac"]]]);
  });

  // R16-4: the backend answers at most 4,096 paths on a side.
  const folders = (count: number, name: string) => Array.from({ length: count }, (_, index) => `/f${index}/${name}`);

  it("asks the other files without the stale names when those are too many to ask", async () => {
    const stale = ["/earlier/s1.flac", "/earlier/s2.flac"];
    const saved = folders(2_049, "song.flac");
    mocks.stale.mockReturnValue(new Set(stale));
    mocks.queued.mockReturnValue(new Set([Z]));
    mocks.prepare.mockReturnValue("unchecked");
    const run = send();
    expect(await checkTagWrite(saved, run, unchanged, SINCE)).toEqual(held("unchecked", 2_049));
    expect(mocks.sameFiles.mock.calls).toEqual([[saved, [...stale, Z]]]);
    expect(mocks.prepare).toHaveBeenCalledWith(saved, new Map([[stale[0], "none"], [stale[1], "none"], [Z, "none"]]));
    expect(run).not.toHaveBeenCalled();
  });

  it("asks the stale names in the next round when they fit only on their own", async () => {
    const stale = "/earlier/s.flac";
    const saved = folders(4_000, "song.flac");
    const queued = Array.from({ length: 200 }, (_, index) => `/queued/${index}.flac`);
    mocks.stale.mockReturnValue(new Set([stale]));
    mocks.queued.mockReturnValue(new Set(queued));
    const run = send();
    expect(await checkTagWrite(saved, run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[saved, [stale, ...queued]], [saved, folders(4_000, "s.flac")]]);
    expect(mocks.prepare.mock.calls[0][1].size).toBe(4_201);
  });

  it("asks again only about files that appear while it waits", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async (_targets: string[], candidates: string[]) => {
      mocks.queued.mockReturnValue(new Set([A_CAPS]));
      return new Map(candidates.map(candidate => [candidate, "none"]));
    });
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[A], [Z]], [[A], [A_CAPS]]]);
  });

  it("reads the queue again after the answers", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      mocks.queued.mockReturnValue(new Set([A]));
      return new Map([[Z, "none"]]);
    });
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("queue"));
    expect(run).not.toHaveBeenCalled();
  });

  it("holds as unchecked when new files keep appearing", async () => {
    let next = 0;
    mocks.stale.mockImplementation(() => new Set([`/new-${next}.flac`]));
    mocks.sameFiles.mockImplementation(async (_targets: string[], candidates: string[]) => {
      next += 1;
      return new Map(candidates.map(candidate => [candidate, "none"]));
    });
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("unchecked"));
    expect(mocks.sameFiles).toHaveBeenCalledTimes(CHECK_ROUNDS);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("returns the kind and the file count, not a finished message", async () => {
    mocks.prepare.mockReturnValue("full");
    mocks.forget.mockReturnValue(true);
    expect(await checkTagWrite([A, B], send(), unchanged, SINCE)).toEqual(held("full", 2));
  });

  it("sends right after the drafts' own check, with nothing run in between", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    const order: string[] = [];
    mocks.prepare.mockImplementation(() => {
      order.push("check");
      queueMicrotask(() => order.push("other work"));
      return null;
    });
    await checkTagWrite([A], () => order.push("send"), unchanged, SINCE);
    expect(order).toEqual(["check", "send", "other work"]);
  });
});

describe("checkTagWrite when something moves during the check", () => {
  it("holds as changed when the form moved before it starts", async () => {
    const run = send();
    expect(await checkTagWrite([A], run, () => false, SINCE)).toEqual(held("changed"));
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("holds as changed when the form moved while the backend answered", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    let still = true;
    mocks.sameFiles.mockImplementationOnce(async () => {
      still = false;
      return new Map([[Z, "none"]]);
    });
    const run = send();
    expect(await checkTagWrite([A, B], run, () => still, SINCE)).toEqual(held("changed", 2));
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("holds as changed when a job on a selected file moved", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      touch(A);
      return new Map([[Z, "none"]]);
    });
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("changed"));
    expect(mocks.sameFiles).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).toHaveBeenCalledWith([A]);
  });

  it("holds as changed when a moved job can't be read", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      moved.unreadable = true;
      return new Map([[Z, "none"]]);
    });
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("changed"));
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).toHaveBeenCalledWith([A]);
  });

  it.each(["same", "uncertain"] as const)("asks about a job that came and went, and holds as changed when it is %s", async (answer) => {
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      touch(A_CAPS);
      return new Map([[Z, "none"]]);
    });
    mocks.sameFiles.mockImplementationOnce(async () => new Map([[A_CAPS, answer]]));
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("changed"));
    expect(mocks.sameFiles.mock.calls).toEqual([[[A], [Z]], [[A], [A_CAPS]]]);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).toHaveBeenCalledWith([A]);
  });

  it("asks one more question about an unrelated job, then sends", async () => {
    mocks.stale.mockReturnValue(new Set([Y]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      touch(Z);
      return new Map([[Y, "none"]]);
    });
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[A], [Y]], [[A], [Z]]]);
    expect(mocks.prepare).toHaveBeenCalledWith([A], new Map([[Y, "none"], [Z, "none"]]));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("forgets the answer for a file whose job moved and asks again", async () => {
    mocks.queued.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      touch(Z);
      return new Map([[Z, "none"]]);
    });
    mocks.sameFiles.mockImplementationOnce(async () => new Map([[Z, "same"]]));
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual(held("queue"));
    expect(mocks.sameFiles.mock.calls).toEqual([[[A], [Z]], [[A], [Z]]]);
    expect(run).not.toHaveBeenCalled();
  });

  it("asks for no reread when only the form moved, the queue holds, or the drafts hold", async () => {
    expect(await checkTagWrite([A], send(), () => false, SINCE)).toEqual(held("changed"));
    mocks.queued.mockReturnValue(new Set([A]));
    expect(await checkTagWrite([A], send(), unchanged, SINCE)).toEqual(held("queue"));
    mocks.queued.mockReturnValue(new Set());
    mocks.prepare.mockReturnValue("stale");
    expect(await checkTagWrite([A], send(), unchanged, SINCE)).toEqual(held("stale"));
    expect(mocks.reread).not.toHaveBeenCalled();
  });

  it("holds as changed when a job moved on a selected file before the click, and asks for a reread", async () => {
    touch(A);
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE)).toEqual(held("changed", 2));
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).toHaveBeenCalledWith([A, B]);
  });
});

// R13-3: a selected file counts tag-save moves from its own read.
describe("checkTagWrite with each file's own read stamp", () => {
  it("sends when a selected file's job moved before that file was read again", async () => {
    touch(A);
    const readAt = new Map([[A, moved.count], [B, SINCE]]);
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE, readAt)).toEqual({ sent: "job" });
    expect(mocks.movedSince).toHaveBeenCalledWith(A, moved.count);
    expect(mocks.reread).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("holds as changed when a selected file's job moved after its own read, before or during the check", async () => {
    touch(A);
    const readAt = new Map([[A, moved.count], [B, SINCE]]);
    touch(A);
    expect(await checkTagWrite([A, B], send(), unchanged, SINCE, readAt)).toEqual(held("changed", 2));
    expect(mocks.reread).toHaveBeenCalledWith([A, B]);

    moved.fresh = new Set();
    moved.all = new Set();
    moved.last = new Map();
    mocks.reread.mockReset();
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      touch(B);
      return new Map([[Z, "none"]]);
    });
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE, readAt)).toEqual(held("changed", 2));
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).toHaveBeenCalledWith([A, B]);
  });

  it("counts a file missing from the stamps from the earliest read", async () => {
    touch(B);
    expect(await checkTagWrite([A, B], send(), unchanged, SINCE, new Map([[A, moved.count]]))).toEqual(held("changed", 2));
  });

  it("still asks about another spelling moved since the earliest read", async () => {
    touch(A_CAPS);
    answering(() => "same");
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE, new Map([[A, moved.count], [B, SINCE]]))).toEqual(held("changed", 2));
    expect(mocks.sameFiles).toHaveBeenCalledWith([A, B], [A_CAPS]);
    expect(run).not.toHaveBeenCalled();
  });
});

// R14-4: another selected row may be the file a save moved on, under another
// spelling, and still show what the file held before.
describe("checkTagWrite with two spellings of a selected file", () => {
  const C = "/c.flac";

  it.each(["same", "uncertain"] as const)("asks the rows read before a save moved on a selected file, and holds as changed when %s", async (answer) => {
    touch(A);
    const readAt = new Map([[A, moved.count], [A_CAPS, SINCE], [B, SINCE]]);
    answering(() => answer);
    const run = send();
    expect(await checkTagWrite([A, A_CAPS, B], run, unchanged, SINCE, readAt)).toEqual(held("changed", 3));
    expect(mocks.sameFiles.mock.calls).toEqual([[[A_CAPS, B], [A]]]);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).toHaveBeenCalledWith([A, A_CAPS, B]);
  });

  it.each(["none", "missing"] as const)("sends on the first click when the older rows are %s", async (answer) => {
    touch(A);
    const readAt = new Map([[A, moved.count], [B, SINCE]]);
    answering(() => answer);
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE, readAt)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[B], [A]]]);
    expect(mocks.prepare).toHaveBeenCalledWith([A, B], new Map());
    expect(mocks.reread).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("asks only the rows read before the move", async () => {
    touch(A);
    const readAt = new Map([[A, moved.count], [B, moved.count], [C, SINCE]]);
    const run = send();
    expect(await checkTagWrite([A, B, C], run, unchanged, SINCE, readAt)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[C], [A]]]);
  });

  it("asks nothing when every row was read after the move", async () => {
    touch(A);
    const readAt = new Map([[A, moved.count], [B, moved.count]]);
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE, readAt)).toEqual({ sent: "job" });
    expect(mocks.sameFiles).not.toHaveBeenCalled();
  });

  it("asks each moved file about its own older rows", async () => {
    touch(A);
    const afterA = moved.count;
    touch(B);
    const readAt = new Map([[A, moved.count], [B, moved.count], [C, afterA]]);
    const run = send();
    expect(await checkTagWrite([A, B, C], run, unchanged, SINCE, readAt)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[C], [B]]]);
  });

  it("asks in the same round as the other files, and keeps the answer for the next round", async () => {
    touch(A);
    const readAt = new Map([[A, moved.count], [B, SINCE]]);
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async (_targets: string[], candidates: string[]) => {
      mocks.queued.mockReturnValue(new Set([Y]));
      return new Map(candidates.map(candidate => [candidate, "none"]));
    });
    const run = send();
    expect(await checkTagWrite([A, B], run, unchanged, SINCE, readAt)).toEqual({ sent: "job" });
    expect(mocks.sameFiles.mock.calls).toEqual([[[A, B], [Z]], [[B], [A]], [[A, B], [Y]]]);
    expect(mocks.prepare).toHaveBeenCalledWith([A, B], new Map([[Z, "none"], [Y, "none"]]));
  });
});

// R13-2: a path that doesn't exist is not the file being saved.
describe("checkTagWrite with a missing answer", () => {
  it("lets a queued file the backend calls missing through", async () => {
    mocks.queued.mockReturnValue(new Set([Z]));
    answering(() => "missing");
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.prepare).toHaveBeenCalledWith([A], new Map([[Z, "missing"]]));
  });

  it("lets a moved job on a missing path through without a reread", async () => {
    touch(Z);
    answering(() => "missing");
    const run = send();
    expect(await checkTagWrite([A], run, unchanged, SINCE)).toEqual({ sent: "job" });
    expect(mocks.reread).not.toHaveBeenCalled();
  });
});

describe("checkShownTagWrite", () => {
  const view = (path: string): MetadataView => ({ path, domain: "audio", audio: null, cover_art: null, raw: [] });
  let readMoved = false;
  const stop = vi.fn();

  beforeEach(() => {
    readMoved = false;
    stop.mockReset();
    mocks.since.mockReset().mockReturnValue(SINCE);
    mocks.stamps.mockReset().mockImplementation((views: MetadataView[]) => new Map(views.map((shown) => [shown.path, SINCE])));
    mocks.reads.mockReset().mockImplementation(() => ({ moved: () => readMoved, stop }));
  });

  it("checks the files shown from when they were read, and sends", async () => {
    const views = [view(A), view(B)];
    const run = send();
    expect(await checkShownTagWrite(views, run, unchanged)).toEqual({ sent: "job" });
    expect(mocks.reads).toHaveBeenCalledWith(views);
    expect(mocks.since).toHaveBeenCalledWith(views);
    expect(mocks.watch).toHaveBeenCalledWith(SINCE);
    expect(mocks.prepare).toHaveBeenCalledWith([A, B], new Map());
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("holds as changed when a file shown was read again differently while it waited", async () => {
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockImplementationOnce(async () => {
      readMoved = true;
      return new Map([[Z, "none"]]);
    });
    const run = send();
    expect(await checkShownTagWrite([view(A)], run, unchanged)).toEqual(held("changed"));
    expect(run).not.toHaveBeenCalled();
    expect(mocks.reread).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("holds as changed when the form moved, and stops watching when the check fails", async () => {
    expect(await checkShownTagWrite([view(A)], send(), () => false)).toEqual(held("changed"));
    mocks.stale.mockReturnValue(new Set([Z]));
    mocks.sameFiles.mockRejectedValueOnce(new Error("backend down"));
    await expect(checkShownTagWrite([view(A)], send(), unchanged)).rejects.toThrow("backend down");
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("counts moves on each shown file from that file's own read", async () => {
    touch(A);
    const readAgain = moved.count;
    mocks.stamps.mockReturnValue(new Map([[A, readAgain], [B, SINCE]]));
    const views = [view(A), view(B)];
    const run = send();
    expect(await checkShownTagWrite(views, run, unchanged)).toEqual({ sent: "job" });
    expect(mocks.stamps).toHaveBeenCalledWith(views);
    expect(mocks.watch).toHaveBeenCalledWith(SINCE);
    touch(A);
    expect(await checkShownTagWrite(views, send(), unchanged)).toEqual(held("changed", 2));
  });
});
