import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "@/ipc/commands";
import { jobIdKey, useAppStore } from "@/store/appStore";
import type { Job } from "@/types";
import HistoryBulkActions from "../HistoryBulkActions";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async () => ({
  ...(await vi.importActual<typeof import("react-router-dom")>("react-router-dom")),
  useNavigate: () => navigate,
  useLocation: () => ({ key: "test-entry", pathname: "/history" }),
}));
vi.mock("@/ipc/commands", () => ({
  api: {
    queue: { reveal: vi.fn() },
    handoff: { resolve: vi.fn() },
    file: { moveToTrash: vi.fn() },
    job: { forget: vi.fn(), forgetMany: vi.fn() },
    history: { list: vi.fn(), counts: vi.fn() },
  },
}));

const resolve = vi.mocked(api.handoff.resolve);
const moveToTrash = vi.mocked(api.file.moveToTrash);

function job(id: string, overrides: Partial<Job> = {}): Job {
  return {
    id,
    kind: "extract",
    state: "done",
    payload: null,
    result: { output_path: `/out/${id}.mp4`, result_kind: "file", file_count: 1, bytes: 1n, duration_ms: 1n },
    priority: 0,
    attempts: 0,
    created_at: 1n,
    started_at: null,
    finished_at: 1n,
    ...overrides,
  } as Job;
}

const failed = job("failed", { state: { error: { message: "x", detail: null } }, result: null });
const noFileList = job("old", { result: { output_path: "/out/old", result_kind: "folder", file_count: 3, bytes: 1n, duration_ms: 1n } as Job["result"] });

function select(jobs: Job[]) {
  useAppStore.setState(state => ({
    history: { ...state.history, jobs, selectedIds: new Set(jobs.map(j => jobIdKey(j.id))) },
  }));
}

beforeEach(() => {
  navigate.mockClear();
  resolve.mockReset();
  moveToTrash.mockReset().mockResolvedValue(undefined);
  vi.mocked(api.job.forget).mockReset().mockResolvedValue(undefined);
  vi.mocked(api.job.forgetMany).mockReset().mockResolvedValue(0);
  vi.mocked(api.history.list).mockReset().mockResolvedValue([]);
  vi.mocked(api.history.counts).mockReset().mockResolvedValue({ all: 0, extract: 0, convert: 0, pdf: 0 });
  useAppStore.setState({ toasts: [] });
});

afterEach(cleanup);

describe("HistoryBulkActions handoffs", () => {
  it("hands every eligible selected item to Convert at once", async () => {
    const user = userEvent.setup();
    resolve.mockResolvedValue([{ paths: ["/out/a.mp4"], missing: 0 }, { paths: ["/out/b.mp4"], missing: 0 }]);
    select([job("a"), failed, job("b")]);
    render(<HistoryBulkActions />);
    await user.click(screen.getByRole("button", { name: "Convert…" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(navigate.mock.calls[0][0]).toBe("/convert");
    expect(navigate.mock.calls[0][1].state.handoff).toMatchObject({
      destination: "convert",
      items: [{ sourceJobId: "a", path: "/out/a.mp4" }, { sourceJobId: "b", path: "/out/b.mp4" }],
      skipped: { failed: 1 },
    });
  });

  it("offers Compress too, and neither when no selected item qualifies", () => {
    select([job("a")]);
    const view = render(<HistoryBulkActions />);
    expect(screen.getByRole("button", { name: "Compress…" })).toBeTruthy();
    view.unmount();
    select([failed, noFileList]);
    render(<HistoryBulkActions />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Convert…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Compress…" })).toBeNull();
  });

  it("lets the bar and its actions wrap in a narrow History column", () => {
    select([job("a")]);
    render(<HistoryBulkActions />);
    const bar = screen.getByText("1 selected").parentElement!;
    const actions = screen.getByRole("button", { name: "Convert…" }).parentElement!;
    expect(bar.className.split(" ")).toContain("flex-wrap");
    expect(actions.className.split(" ")).toContain("flex-wrap");
  });
});

describe("HistoryBulkActions Move to Trash", () => {
  async function trash(jobs: Job[]) {
    select(jobs);
    render(<HistoryBulkActions />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(useAppStore.getState().toasts).toHaveLength(1));
    const { variant, title, detail, announceAssertively } = useAppStore.getState().toasts[0];
    return { variant, title, detail, announceAssertively };
  }

  it("counts only the files that moved and says how many items had none", async () => {
    expect(await trash([job("a"), failed, job("b")])).toEqual({
      variant: "info", title: "2 moved to Trash", detail: "Skipped 1 with no file.",
    });
    expect(moveToTrash.mock.calls).toEqual([["/out/a.mp4"], ["/out/b.mp4"]]);
    expect(api.job.forgetMany).toHaveBeenCalledWith(["a", "b"]);
  });

  it("says nothing was skipped only when every item had a file", async () => {
    expect(await trash([job("a"), job("b")])).toEqual({ variant: "info", title: "2 moved to Trash", detail: undefined });
  });

  it("says what moved and what didn't when some files fail", async () => {
    moveToTrash.mockImplementation(path => (path === "/out/b.mp4" ? Promise.reject(new Error("denied")) : Promise.resolve()));
    expect(await trash([job("a"), job("b"), job("c"), failed])).toEqual({
      variant: "warning", title: "2 moved to Trash, 1 couldn't be moved", detail: "Skipped 1 with no file.", announceAssertively: true,
    });
    expect(api.job.forgetMany).toHaveBeenCalledWith(["a", "c"]);
  });

  it("never says a file moved when none did", async () => {
    moveToTrash.mockRejectedValue(new Error("denied"));
    expect(await trash([job("a"), failed])).toEqual({
      variant: "error", title: "Trash failed", detail: "Could not move 1 item to Trash. Skipped 1 with no file.",
    });
    expect(api.job.forget).not.toHaveBeenCalled();
  });

  it("still says the files moved when History can't be updated after them", async () => {
    vi.mocked(api.job.forgetMany).mockRejectedValue(new Error("database is locked"));
    expect(await trash([job("a"), job("b")])).toEqual({
      variant: "warning", title: "2 moved to Trash", detail: "History couldn't be updated: database is locked.", announceAssertively: true,
    });
  });

  it("puts what went wrong before what was skipped, since a long detail is cut at its end", async () => {
    vi.mocked(api.job.forget).mockRejectedValue(new Error("Try again."));
    expect((await trash([job("a"), failed])).detail).toBe("History couldn't be updated: Try again. Skipped 1 with no file.");
  });

  it("can't be used when no selected item has a file, and says why", () => {
    select([failed]);
    render(<HistoryBulkActions />);
    const button = screen.getByRole("button", { name: "Move to Trash", description: "No selected item has a file" });
    expect(button).toHaveProperty("disabled", true);
  });

  it("carries no reason once a selected item has a file", () => {
    select([failed, job("a")]);
    render(<HistoryBulkActions />);
    const button = screen.getByRole("button", { name: "Move to Trash" });
    expect(button).toHaveProperty("disabled", false);
    expect(button.title).toBe("");
  });
});
