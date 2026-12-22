import { afterEach, describe, expect, it, vi } from "vitest";
import { mockIPC } from "@tauri-apps/api/mocks";
import { SAME_FILES_LIMIT, SAME_FILES_TIMEOUT_MS, sameFiles } from "../fileIdentity";

type Call = { targets: string[]; candidates: string[] };

// Answers every identity check with `reply`, recording what was asked.
function backend(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  mockIPC((cmd, args) => {
    if (cmd !== "metadata_same_files") throw new Error(cmd);
    const call = args as Call;
    calls.push(call);
    return reply(call);
  });
  return calls;
}

const answers = (found: ReadonlyMap<string, string>) => Object.fromEntries(found);

afterEach(() => { vi.useRealTimers(); });

describe("sameFiles", () => {
  it("asks nothing when there is nothing to compare", async () => {
    const calls = backend(() => []);
    expect(answers(await sameFiles(["/a.flac"], []))).toEqual({});
    expect(calls).toEqual([]);
  });

  it("asks once per spelling and answers each candidate", async () => {
    const calls = backend(({ candidates }) => candidates.map(path => path === "/A.flac" ? "same" : "none"));
    const found = await sameFiles(["/a.flac"], ["/A.flac", "/b.flac", "/A.flac"]);
    expect(answers(found)).toEqual({ "/A.flac": "same", "/b.flac": "none" });
    expect(calls).toEqual([{ targets: ["/a.flac"], candidates: ["/A.flac", "/b.flac"] }]);
  });

  it("passes an uncertain answer through", async () => {
    backend(() => ["uncertain", "none"]);
    expect(answers(await sameFiles(["/a.flac"], ["/b.flac", "/c.flac"]))).toEqual({ "/b.flac": "uncertain", "/c.flac": "none" });
  });

  // R13-2: a candidate that doesn't exist, with every target read.
  it("passes a missing answer through", async () => {
    backend(() => ["missing", "same"]);
    expect(answers(await sameFiles(["/a.flac"], ["/b.flac", "/c.flac"]))).toEqual({ "/b.flac": "missing", "/c.flac": "same" });
  });

  it.each([
    ["a failed call", () => { throw new Error("backend gone"); }],
    ["a reply of the wrong length", () => ["none"]],
    ["an unknown answer", () => ["none", "maybe"]],
    ["a reply that is not a list", () => ({ "/b.flac": "none", "/c.flac": "none" })],
  ])("%s leaves every candidate uncertain", async (_name, reply) => {
    backend(reply);
    expect(answers(await sameFiles(["/a.flac"], ["/b.flac", "/c.flac"]))).toEqual({ "/b.flac": "uncertain", "/c.flac": "uncertain" });
  });

  it("stops waiting after the time limit and leaves every candidate uncertain", async () => {
    vi.useFakeTimers();
    backend(() => new Promise(() => {}));
    let found: ReadonlyMap<string, string> | null = null;
    void sameFiles(["/a.flac"], ["/b.flac"]).then(result => { found = result; });
    await vi.advanceTimersByTimeAsync(SAME_FILES_TIMEOUT_MS - 1);
    expect(found).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(found && answers(found)).toEqual({ "/b.flac": "uncertain" });
    expect(SAME_FILES_TIMEOUT_MS).toBe(10_000);
  });

  // R16-4: the backend refuses more paths than this on either side.
  const paths = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => `/${prefix}${index}.flac`);

  it("asks nothing over the backend's limit and leaves every candidate uncertain", async () => {
    const calls = backend(({ candidates }) => candidates.map(() => "none"));
    expect(SAME_FILES_LIMIT).toBe(4_096);
    const over = await sameFiles(["/a.flac"], paths(SAME_FILES_LIMIT + 1, "c"));
    expect(over.size).toBe(SAME_FILES_LIMIT + 1);
    expect([...over.values()].every(answer => answer === "uncertain")).toBe(true);
    expect(answers(await sameFiles(paths(SAME_FILES_LIMIT + 1, "t"), ["/b.flac"]))).toEqual({ "/b.flac": "uncertain" });
    expect(calls).toEqual([]);
  });

  it("asks at the limit, counting each spelling once", async () => {
    const calls = backend(({ candidates }) => candidates.map(() => "none"));
    const at = paths(SAME_FILES_LIMIT, "c");
    const found = await sameFiles(paths(SAME_FILES_LIMIT, "t"), [...at, at[0]]);
    expect(found.get(at[0])).toBe("none");
    expect(calls).toHaveLength(1);
  });

  it("clears its timer once the backend answers", async () => {
    vi.useFakeTimers();
    backend(() => ["none"]);
    await sameFiles(["/a.flac"], ["/b.flac"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
