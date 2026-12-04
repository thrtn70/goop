import { api } from "@/ipc/commands";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "@/store/appStore";
import type { Job } from "@/types";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import QueueRow from "@/features/queue/QueueRow";
import { beginRecognizeSession, cancelRecognizeSubmission, clearRecognizeSession, useRecognizeSession } from "@/store/recognizeSession";
import { clearWorkspaceDrafts } from "@/store/workspaceDrafts";
import RecognizePage from "@/pages/RecognizePage";
import RecognizeChip from "@/features/recognize/RecognizeChip";
import RecognizeResultPane from "@/features/recognize/RecognizeResultPane";

// --- Mocks ---

const { mockTessInstalled, mockReveal, dropHandlers, folders, mockResolve } = vi.hoisted(() => ({
  folders: new Set<string>(),
  mockResolve: vi.fn(),
  mockTessInstalled: vi.fn(),
  mockReveal: vi.fn(),
  dropHandlers: [] as Array<(event: { payload: { type: string; paths?: string[] } }) => void>,
}));

vi.mock("@/ipc/commands", () => ({
  api: {
    sidecar: { tessdataInstalled: () => mockTessInstalled() },
    pdf: { run: vi.fn(), recognizePeekText: vi.fn() },
    handoff: { resolve: (sources: { output_path: string }[]) => mockResolve(sources) },
    queue: { moveToTop: vi.fn().mockResolvedValue(undefined), list: vi.fn().mockResolvedValue([]), reveal: (p: string) => mockReveal(p) },
  },
  pdfRecognizeText: (
    input: string,
    outputPath: string,
    outputKind: string,
    lang: string,
  ) => ({ kind: "recognize_text", input, output_path: outputPath, output_kind: outputKind, lang }),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: (handler: (typeof dropHandlers)[number]) => {
      dropHandlers.push(handler);
      return Promise.resolve(() => {
        dropHandlers.splice(dropHandlers.indexOf(handler), 1);
      });
    },
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>(
    "react-router-dom",
  );
  return { ...actual, useNavigate: () => mockNavigate };
});

beforeEach(() => {
  mockTessInstalled.mockResolvedValue([
    { code: "eng", display_name: "English", bundled: true, size_bytes: 1, installed: true },
  ]);
  mockReveal.mockResolvedValue(undefined);
  mockNavigate.mockReset();
  folders.clear();
  mockResolve.mockImplementation(async (sources: { output_path: string }[]) =>
    sources.map(({ output_path }) => (folders.has(output_path) ? { paths: [], missing: 1 } : { paths: [output_path], missing: 0 })),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("RecognizePage", () => {
  it("renders the dual PDF + image drop zone and format hint", async () => {
    render(
      <MemoryRouter>
        <RecognizePage />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("heading", { name: /recognize text/i }),
    ).toBeDefined();
    expect(screen.getByText(/Drop a PDF or image here/i)).toBeDefined();
    expect(screen.getByText(/PDF, PNG, JPEG, WebP, BMP, TIFF/i)).toBeDefined();
    // Language packs are loaded on mount.
    await waitFor(() => expect(mockTessInstalled).toHaveBeenCalled());
  });
});

describe("RecognizeChip", () => {
  it("navigates to /recognize with the file preloaded", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <RecognizeChip path="/docs/scan.pdf" />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: /recognize text/i }));
    expect(mockNavigate).toHaveBeenCalledWith("/recognize", {
      state: { recognizeInput: "/docs/scan.pdf" },
    });
  });

  it("renders nothing for non-recognizable inputs (HEIC)", () => {
    // HEIC decodes in the Image Workshop (v0.2.8) but tesseract can't
    // read it, so the chip must self-hide rather than route to a page
    // that would silently discard the file.
    const { container } = render(
      <MemoryRouter>
        <RecognizeChip path="/photos/IMG_0001.heic" />
      </MemoryRouter>,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe("RecognizeResultPane", () => {
  it("renders recognized text and copies it to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MemoryRouter>
        <RecognizeResultPane
          text="Hello recognized world"
          outputPath="/out/result.txt"
          truncated={false}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Hello recognized world")).toBeDefined();
    expect(screen.getByText(/Saved to result\.txt/i)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /copy/i }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("Hello recognized world"),
    );
  });

  it("shows an empty-state message when no text was found", () => {
    render(
      <MemoryRouter>
        <RecognizeResultPane text="   " outputPath="/out/empty.txt" truncated={false} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/No text was found/i)).toBeDefined();
  });
});

function deferred<T>() {
 let resolve!: (value: T) => void;
 let reject!: (error: Error) => void;
 const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;});
 return {promise, resolve, reject};
}

const view = () => <MemoryRouter><RecognizePage /></MemoryRouter>;
const job = (id: string, state: Job["state"] = "done"): Job => ({id, kind: "pdf", state, payload: {}, result: {output_path: "/out/result.txt", bytes: null, duration_ms: 0n, result_kind: "file", file_count: 1}, priority: 0, attempts: 1, created_at: 0n, started_at: null, finished_at: null});
async function pick(path = "/a.png") {
 vi.mocked(open).mockResolvedValue(path);
 fireEvent.click(screen.getByRole("button", {name: "Pick a file…"}));
 await screen.findByText(path.slice(1));
 await waitFor(() => expect((screen.getByRole("button", {name: "Recognize text"}) as HTMLButtonElement).disabled).toBe(false));
}
async function start() {
 vi.mocked(save).mockResolvedValue("/out/result.txt");
 fireEvent.click(screen.getByRole("button", {name: "Recognize text"}));
 await waitFor(() => expect(api.pdf.run).toHaveBeenCalled());
}
async function complete(text = "Retained text") {
 vi.mocked(api.pdf.run).mockResolvedValue("a");
 vi.mocked(api.pdf.recognizePeekText).mockResolvedValue(text);
 const page = render(view()); await pick(); await start();
 act(() => useAppStore.setState({jobs: [job("a")]}));
 await screen.findByText(text);
 return page;
}
beforeEach(() => {useAppStore.setState({jobs: []});});
it("restores acknowledgement and completion received off-route", async () => {
 const request = deferred<string>(); vi.mocked(api.pdf.run).mockReturnValue(request.promise);
 vi.mocked(api.pdf.recognizePeekText).mockResolvedValue("Retained text");
 const first = render(view()); await pick(); await start(); first.unmount();
 await act(async () => request.resolve("a"));
 act(() => useAppStore.setState({jobs: [job("a")]}));
 render(view());
 expect(await screen.findByText("Retained text")).toBeTruthy();
});
it("does not publish an old peek after selecting a newer source", async () => {
 const peek = deferred<string>(); vi.mocked(api.pdf.run).mockResolvedValue("a");
 vi.mocked(api.pdf.recognizePeekText).mockReturnValue(peek.promise);
 render(view()); await pick(); await start();
 act(() => useAppStore.setState({jobs: [job("a")]}));
 await waitFor(() => expect(api.pdf.recognizePeekText).toHaveBeenCalledTimes(1));
 await pick("/b.png");
 await act(async () => peek.resolve("Old text"));
 expect(screen.queryByText("Old text")).toBeNull();
});
it("retries a failed preview once without re-enqueueing", async () => {
 vi.mocked(api.pdf.run).mockResolvedValue("a");
 vi.mocked(api.pdf.recognizePeekText).mockRejectedValueOnce(new Error("Preview unavailable")).mockResolvedValue("Recovered");
 render(view()); await pick(); await start();
 act(() => useAppStore.setState({jobs: [job("a")]}));
 expect(await screen.findByText("Preview unavailable")).toBeTruthy();
 act(() => useAppStore.setState({jobs: [job("a")]}));
 expect(api.pdf.recognizePeekText).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole("button", {name: "Retry preview"}));
 expect(await screen.findByText("Recovered")).toBeTruthy();
 expect(api.pdf.run).toHaveBeenCalledTimes(1);
});
it("ends a cancelled session", async () => {
 vi.mocked(api.pdf.run).mockResolvedValue("a");
 render(view()); await pick(); await start();
 act(() => useAppStore.setState({jobs: [job("a", "cancelled")]}));
 expect(await screen.findByText(/Recognition cancelled/)).toBeTruthy();
 expect((screen.getByRole("button", {name: "Recognize text"}) as HTMLButtonElement).disabled).toBe(false);
});

it("requires a successful snapshot requested after acknowledgement before reporting a missing job", async () => {
 const oldSnapshot = deferred<Job[]>(); const newSnapshot = deferred<Job[]>(); const request = deferred<string>();
 vi.mocked(api.queue.list).mockReturnValueOnce(oldSnapshot.promise).mockReturnValueOnce(newSnapshot.promise);
 const refreshing = useAppStore.getState().refreshJobs();
 vi.mocked(api.pdf.run).mockReturnValue(request.promise);
 render(view()); await pick(); await start();
 await act(async () => request.resolve("a"));
 await act(async () => {oldSnapshot.resolve([]); await refreshing;});
 expect(screen.getByRole("button", {name: "Recognizing…"})).toBeTruthy();
 await act(async () => newSnapshot.reject(new Error("offline")));
 expect(screen.getByRole("button", {name: "Recognizing…"})).toBeTruthy();
 vi.mocked(api.queue.list).mockResolvedValueOnce([]);
 fireEvent.click(screen.getByRole("button", {name: "Refresh queue"}));
 expect(await screen.findByText(/no longer in the queue/)).toBeTruthy();
 expect((screen.getByRole("button", {name: "Recognize text"}) as HTMLButtonElement).disabled).toBe(false);
});
it("accepts empty text from a searchable PDF and deduplicates pending peeks", async () => {
 const peek = deferred<string>();
 vi.mocked(api.pdf.run).mockResolvedValue("a");
 vi.mocked(api.pdf.recognizePeekText).mockReturnValue(peek.promise);
 render(view()); await pick();
 fireEvent.click(screen.getByRole("button", {name: "Searchable PDF"})); await start();
 expect(api.pdf.run).toHaveBeenCalledWith(expect.objectContaining({output_kind: "searchable_pdf"}));
 act(() => useAppStore.setState({jobs: [job("a")]}));
 await waitFor(() => expect(api.pdf.recognizePeekText).toHaveBeenCalledTimes(1));
 act(() => useAppStore.setState({jobs: [job("a")]}));
 await act(async () => peek.resolve(""));
 expect(await screen.findByText(/No text was found/)).toBeTruthy();
 expect(api.pdf.recognizePeekText).toHaveBeenCalledTimes(1);
});
it("keeps a newer attempt when an old preview resolves", async () => {
 const oldPeek = deferred<string>();
 vi.mocked(api.pdf.run).mockResolvedValueOnce("a").mockResolvedValueOnce("b");
 vi.mocked(api.pdf.recognizePeekText).mockReturnValueOnce(oldPeek.promise).mockResolvedValueOnce("New result");
 render(view()); await pick(); await start();
 act(() => useAppStore.setState({jobs: [job("a")]}));
 await waitFor(() => expect(api.pdf.recognizePeekText).toHaveBeenCalledTimes(1));
 await pick("/b.png"); await start();
 act(() => useAppStore.setState({jobs: [job("b")]}));
 expect(await screen.findByText("New result")).toBeTruthy();
 await act(async () => oldPeek.resolve("Old result"));
 expect(screen.queryByText("Old result")).toBeNull();
 expect(screen.getByText("New result")).toBeTruthy();
});
it("restores a completed result when its next Save is cancelled after a route remount", async () => {
 const first = await complete();
 const completedAttempt = useRecognizeSession.getState().attempt;
 const dialog = deferred<string | null>(); vi.mocked(save).mockReturnValueOnce(dialog.promise);
 fireEvent.click(screen.getByRole("button", {name: "Recognize text"}));
 await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
 const pendingAttempt = useRecognizeSession.getState().attempt;
 expect(pendingAttempt).toBeGreaterThan(completedAttempt);
 first.unmount(); render(view());
 await act(async () => dialog.resolve(null));
 expect(screen.getByText("Retained text")).toBeTruthy();
 expect(screen.getByText(/Saved to result\.txt/)).toBeTruthy();
 expect(useRecognizeSession.getState().phase).toBe("done");
 expect(useRecognizeSession.getState().attempt).toBe(pendingAttempt);
 expect(api.pdf.run).toHaveBeenCalledTimes(1);
});

for (const [retirement, retire] of [
 ["an output edit", () => { fireEvent.click(screen.getByRole("button", {name: "Searchable PDF"})); }],
 ["an explicit session clear", () => clearRecognizeSession()],
 ["workspace retirement", () => clearWorkspaceDrafts("recognize")],
] as const) it(`does not restore a completed result after ${retirement} while Save is pending`, async () => {
 await complete();
 const dialog = deferred<string | null>(); vi.mocked(save).mockReturnValueOnce(dialog.promise);
 fireEvent.click(screen.getByRole("button", {name: "Recognize text"}));
 await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
 act(retire);
 await act(async () => dialog.resolve(null));
 expect(screen.queryByText("Retained text")).toBeNull();
 expect(useRecognizeSession.getState().phase).toBe("idle");
 expect(api.pdf.run).toHaveBeenCalledTimes(1);
});

for (const phase of ["idle", "running", "error"] as const) it(`does not fabricate a completed result when cancelling after ${phase}`, () => {
 clearRecognizeSession();
 useRecognizeSession.setState({phase});
 const attempt = beginRecognizeSession({input: "/a.png", outputKind: "text", lang: "eng"});
 cancelRecognizeSubmission(attempt);
 expect(useRecognizeSession.getState()).toMatchObject({phase: "idle", result: null});
});
it("retains an off-route enqueue error and releases a cancelled Save without changing newer fields", async () => {
 const request = deferred<string>(); vi.mocked(api.pdf.run).mockReturnValue(request.promise);
 const first = render(view()); await pick(); await start(); first.unmount();
 await act(async () => request.reject(new Error("Disk unavailable")));
 const second = render(view()); expect(await screen.findByText("Disk unavailable")).toBeTruthy();
 const dialog = deferred<string | null>(); vi.mocked(save).mockReturnValue(dialog.promise);
 fireEvent.click(screen.getByRole("button", {name: "Recognize text"}));
 second.unmount(); render(view());
 fireEvent.click(screen.getByRole("button", {name: "Searchable PDF"}));
 await act(async () => dialog.resolve(null));
 expect(screen.getByRole("button", {name: "Searchable PDF"}).getAttribute("aria-pressed")).toBe("true");
 expect((screen.getByRole("button", {name: "Recognize text"}) as HTMLButtonElement).disabled).toBe(false);
});
it("ends an errored job and caps retained preview text at 100000 characters", async () => {
 vi.mocked(api.pdf.run).mockResolvedValueOnce("a").mockResolvedValueOnce("b");
 vi.mocked(api.pdf.recognizePeekText).mockResolvedValue("x".repeat(100_005));
 const first = render(view()); await pick(); await start();
 act(() => useAppStore.setState({jobs: [job("a", {error: {message: "OCR failed", detail: null}})]}));
 expect(await screen.findByText("OCR failed")).toBeTruthy();
 expect((screen.getByRole("button", {name: "Recognize text"}) as HTMLButtonElement).disabled).toBe(false);
 await start();
 act(() => useAppStore.setState({jobs: [job("b")]}));
 await screen.findByText(/Preview truncated/); first.unmount();
 const restored = render(view());
 expect(restored.container.querySelector("pre")?.textContent?.trim().length).toBe(100_000);
 expect(api.pdf.run).toHaveBeenCalledTimes(2);
});

for (const outcome of ["acknowledged", "rejected"] as const) it(`enqueues the captured approved Save after newer visible edits (${outcome})`, async () => {
 mockTessInstalled.mockResolvedValue([
  {code: "eng", display_name: "English"}, {code: "spa", display_name: "Spanish"},
 ]);
 const dialog = deferred<string | null>(); const request = deferred<string>();
 vi.mocked(save).mockReturnValue(dialog.promise);
 vi.mocked(api.pdf.run).mockReturnValue(request.promise);
 vi.mocked(api.pdf.recognizePeekText).mockResolvedValue("Retired text");
 const first = render(view()); await pick();
 fireEvent.click(screen.getByRole("button", {name: "Recognize text"}));
 await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
 first.unmount(); render(view());
 vi.mocked(open).mockResolvedValue("/b.png");
 fireEvent.click(screen.getByRole("button", {name: "Pick a file…"}));
 await screen.findByText("b.png");
 fireEvent.click(screen.getByRole("button", {name: "Searchable PDF"}));
 fireEvent.change(await screen.findByRole("combobox"), {target: {value: "spa"}});
 await act(async () => dialog.resolve("/out/original.txt"));
 await waitFor(() => expect(api.pdf.run).toHaveBeenCalledTimes(1));
 expect(api.pdf.run).toHaveBeenCalledWith({kind: "recognize_text", input: "/a.png", output_path: "/out/original.txt", output_kind: "text", lang: "eng"});
 if (outcome === "acknowledged") {
  await act(async () => request.resolve("retired"));
  act(() => useAppStore.setState({jobs: [job("retired")]}));
 } else await act(async () => request.reject(new Error("Retired enqueue error")));
 expect(screen.getByText("b.png")).toBeTruthy();
 expect(screen.getByRole("button", {name: "Searchable PDF"}).getAttribute("aria-pressed")).toBe("true");
 expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("spa");
 expect((screen.getByRole("button", {name: "Recognize text"}) as HTMLButtonElement).disabled).toBe(false);
 expect(api.pdf.run).toHaveBeenCalledTimes(1);
 expect(api.pdf.recognizePeekText).not.toHaveBeenCalled();
 expect(screen.queryByText("Retired enqueue error")).toBeNull();
 expect(screen.queryByText("Retired text")).toBeNull();
});

it("keeps the accepted Recognize snapshot when an older Move to top list resolves last", async () => {
  const oldSnapshot = deferred<Job[]>();
  const newSnapshot = deferred<Job[]>();
  const request = deferred<string>();
  const queued = job("queued", "queued");
  const recognizing = job("recognizing", "running");
  vi.mocked(api.queue.list).mockReturnValueOnce(oldSnapshot.promise).mockReturnValueOnce(newSnapshot.promise);
  vi.mocked(api.pdf.run).mockReturnValueOnce(request.promise);
  useAppStore.setState({ jobs: [queued] });
  const row = render(<QueueRow job={queued} index={0} />);
  fireEvent.contextMenu(row.container.firstElementChild!);
  fireEvent.click(screen.getByRole("menuitem", { name: "Move to top" }));
  await waitFor(() => expect(api.queue.list).toHaveBeenCalledTimes(1));
  expect(api.queue.moveToTop).toHaveBeenCalledWith(queued.id);
  render(view());
  await pick();
  await start();
  await act(async () => request.resolve("recognizing"));
  await waitFor(() => expect(api.queue.list).toHaveBeenCalledTimes(2));
  await act(async () => newSnapshot.resolve([queued, recognizing]));
  const acceptedGeneration = useAppStore.getState().queueSnapshotGeneration;
  expect(acceptedGeneration).toBeGreaterThan(useRecognizeSession.getState().acknowledgedGeneration);
  expect(useRecognizeSession.getState().phase).toBe("running");
  await act(async () => oldSnapshot.resolve([queued]));
  expect(useAppStore.getState().jobs).toEqual([queued, recognizing]);
  expect(useAppStore.getState().queueSnapshotGeneration).toBe(acceptedGeneration);
  expect(useRecognizeSession.getState()).toMatchObject({ phase: "running", jobId: "recognizing", error: null, recovery: null });
  expect(screen.getByRole("button", { name: "Recognizing…" })).toBeTruthy();
  expect(screen.queryByText(/no longer in the queue/)).toBeNull();
});

async function drop(paths: string[]) {
 await waitFor(() => expect(dropHandlers.length).toBeGreaterThan(0));
 act(() => dropHandlers.forEach(handler => handler({payload: {type: "drop", paths}})));
}
const dropNote = () => screen.getByRole("status", {name: "Dropped files"});
describe("Recognize drops", () => {
 beforeEach(() => { clearWorkspaceDrafts("recognize"); clearRecognizeSession(); useAppStore.setState({toasts: []}); });
 it("refuses a drop of several PDFs or images and keeps the current file", async () => {
  render(view()); await pick("/a.png");
  await drop(["/b.pdf", "/c.png"]);
  await waitFor(() => expect(dropNote().textContent).toContain("Choose one PDF or image"));
  expect(screen.getByText("a.png")).toBeTruthy();
  expect(screen.queryByText("b.pdf")).toBeNull();
 });
 it("uses the one usable file in a mixed drop and names what was skipped", async () => {
  render(view());
  await drop(["/notes.txt", "/scan.pdf", "/clip.mov"]);
  expect(await screen.findByText("scan.pdf")).toBeTruthy();
  expect(dropNote().textContent).toContain("Skipped 2 files Recognize can't read");
  expect(within(dropNote()).getByText("notes.txt")).toBeTruthy();
  expect(within(dropNote()).getByText("clip.mov")).toBeTruthy();
 });
 it("says so when nothing in the drop can be read", async () => {
  render(view()); await pick("/a.png");
  await drop(["/notes.txt"]);
  await waitFor(() => expect(dropNote().textContent).toContain("Choose a PDF or image"));
  expect(within(dropNote()).getByText("notes.txt")).toBeTruthy();
  expect(screen.getByText("a.png")).toBeTruthy();
 });
 it("does not count a folder named like a PDF as a second file", async () => {
  folders.add("/Archive.pdf");
  render(view());
  await drop(["/scan.pdf", "/Archive.pdf"]);
  expect(await screen.findByText("scan.pdf")).toBeTruthy();
  expect(dropNote().textContent).not.toContain("Choose one");
  expect(within(dropNote()).getByText("Archive.pdf")).toBeTruthy();
 });
 it("lets a newer pick win over a drop that is still being checked", async () => {
  render(view());
  let finish!: (value: unknown) => void;
  mockResolve.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  await drop(["/late.pdf"]);
  await pick("/b.png");
  await act(async () => finish([{ paths: ["/late.pdf"], missing: 0 }]));
  expect(screen.getByText("b.png")).toBeTruthy();
  expect(screen.queryByText("late.pdf")).toBeNull();
 });
 it("shows every skipped name in full, even long ones", async () => {
  const long = `${"x".repeat(200)}.docx`;
  render(view());
  await drop(["/scan.pdf", `/${long}`, "/notes.txt"]);
  await screen.findByText("scan.pdf");
  expect(within(dropNote()).getByText(long)).toBeTruthy();
  expect(within(dropNote()).getByText("notes.txt")).toBeTruthy();
 });
 it("keeps a backslash that is part of a macOS file name", async () => {
  render(view());
  await drop(["/scan.pdf", "/Users/me/meeting\\notes.txt"]);
  await screen.findByText("scan.pdf");
  expect(within(dropNote()).getByText("meeting\\notes.txt")).toBeTruthy();
 });
 it("checks a large drop in batches instead of trusting file names", async () => {
  const folderPaths = Array.from({length: 200}, (_, i) => `/Folder${i}.pdf`);
  folderPaths.forEach(path => folders.add(path));
  render(view());
  await drop(["/scan.pdf", ...folderPaths]);
  expect(await screen.findByText("scan.pdf")).toBeTruthy();
  expect(dropNote().textContent).toContain("Skipped 200 files");
  expect(dropNote().textContent).toContain("and 190 more");
  expect(mockResolve.mock.calls.length).toBeGreaterThan(1);
  for (const [sources] of mockResolve.mock.calls) expect((sources as unknown[]).length).toBeLessThanOrEqual(200);
 });
 it("keeps the current file and says so when the drop can't be checked", async () => {
  render(view()); await pick("/a.png");
  mockResolve.mockRejectedValueOnce(new Error("check failed"));
  await drop(["/Archive.pdf"]);
  await waitFor(() => expect(dropNote().textContent).toContain("Couldn't check the dropped files"));
  expect(screen.getByText("a.png")).toBeTruthy();
  expect(screen.queryByText("Archive.pdf", {selector: "*:not(li)"})).toBeNull();
 });
 it("does not bring back a pending drop after Remove", async () => {
  render(view()); await pick("/a.png");
  let finish!: (value: unknown) => void;
  mockResolve.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  await drop(["/late.pdf"]);
  fireEvent.click(screen.getByRole("button", {name: "Remove"}));
  await act(async () => finish([{ paths: ["/late.pdf"], missing: 0 }]));
  expect(screen.queryByText("late.pdf")).toBeNull();
  expect(screen.queryByText("a.png")).toBeNull();
 });
 it("updates the note again when the same drop is refused twice", async () => {
  render(view());
  await drop(["/b.pdf", "/c.png"]);
  await waitFor(() => expect(dropNote().textContent).toContain("Choose one PDF or image"));
  const first = dropNote().firstElementChild;
  await drop(["/b.pdf", "/c.png"]);
  await waitFor(() => expect(dropNote().firstElementChild).not.toBe(first));
  expect(dropNote().textContent).toContain("Choose one PDF or image");
 });
});
