import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PdfFlow from "../PdfFlow";
import type { PdfOperationKind } from "../PdfOperationPicker";
import { memoryStorage } from "@/test/memoryStorage";
import { forgetWorkspaceSource, resetWorkspaceDrafts, useWorkspaceDraftEntries, useWorkspaceDraftState, WorkspaceDraftProvider } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), run: vi.fn(), probe: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/ipc/commands", async original => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api,
    sidecar: { ...real.api.sidecar, tessdataInstalled: vi.fn().mockResolvedValue([{ code: "eng", display_name: "English" }, { code: "pol", display_name: "Polish" }]) },
    pdf: { ...real.api.pdf, run: mocks.run, probe: mocks.probe },
  } };
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.probe.mockResolvedValue({ pages: 9 });
  mocks.save.mockResolvedValue("/out.pdf");
  mocks.open.mockResolvedValue("/out");
  mocks.run.mockResolvedValue("job");
});
afterEach(() => { cleanup(); resetWorkspaceDrafts(); vi.unstubAllGlobals(); });

const A = "/a.pdf";
const B = "/b.pdf";
const oldKey = (files: readonly string[], ...rest: string[]) => JSON.stringify(["compress", "pdf", ...files, ...rest]);
const newKey = (file: string, op: PdfOperationKind, ...rest: string[]) => JSON.stringify(["compress", "pdf-source", file, op, ...rest]);
const entries = () => renderHook(() => useWorkspaceDraftEntries()).result.current;
function saveDraft(key: string, value: unknown) {
  const [, ...parts] = JSON.parse(key) as string[];
  const slot = parts.pop()!;
  const wrapper = ({ children }: { children: ReactNode }) => <WorkspaceDraftProvider tool="compress" scope={parts}>{children}</WorkspaceDraftProvider>;
  const field = renderHook(() => useWorkspaceDraftState<unknown>(slot, value), { wrapper });
  act(() => field.result.current[1](value));
  field.unmount();
}
async function open(files: string[], op: PdfOperationKind, onDone = () => {}) {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<MemoryRouter><WorkspaceDraftProvider tool="compress"><PdfFlow files={files} defaultOp={op} onFilesChanged={() => {}} onDone={onDone} /></WorkspaceDraftProvider></MemoryRouter>);
  });
  return view;
}
const pagesField = () => screen.getByLabelText<HTMLInputElement>("Page ranges");

const imports: [PdfOperationKind, string[], unknown][] = [
  ["split", ["PdfSplitEditor.input"], "2-3"],
  ["split", ["PdfFlow.ranges"], [{ start: 2, end: 3 }]],
  ["compress", ["PdfFlow.quality"], "printer"],
  ["extract_pages", ["PdfExtractFlow", A, "PdfSplitEditor.input"], "4"],
  ["insert_blank", ["PdfInsertBlankFlow.positions"], [2]],
  ["set_metadata", ["PdfMetadataForm.title"], "Saved title"],
  ["pdf_ocr", ["PdfOcrFlow.lang"], "pol"],
  ["extract_images", ["PdfToImagesFlow.dpi"], 300],
];
it.each(imports)("opens %s with the settings saved before for that PDF alone (%j)", async (op, rest, value) => {
  saveDraft(oldKey([A], ...rest), value);
  if (rest[0] === "PdfFlow.ranges") saveDraft(oldKey([A], "PdfSplitEditor.input"), "2-3");
  await open([A], op);
  expect(entries()[newKey(A, op, ...rest)]?.value).toEqual(value);
  expect(entries()[oldKey([A], ...rest)]?.value).toEqual(value);
});

it.each([["reorder", "PdfReorderFlow.pages"], ["delete_pages", "PdfDeleteFlow.pages"], ["rotate", "PdfRotateFlow.pages"]] as const)("opens %s with the pages saved before for that PDF alone", async (op, slot) => {
  const pages = [{ originalPage: 2, deleted: false, rotation: null }, { originalPage: 1, deleted: false, rotation: null }];
  saveDraft(oldKey([A], slot), pages);
  await open([A], op);
  expect((entries()[newKey(A, op, slot)]?.value as unknown[]).slice(0, 2)).toEqual(pages);
  expect(entries()[oldKey([A], slot)]?.value).toEqual(pages);
});

it("saves a new edit for its PDF and operation only", async () => {
  await open([A], "split");
  fireEvent.change(pagesField(), { target: { value: "1-2" } });
  expect(entries()[newKey(A, "split", "PdfSplitEditor.input")]?.value).toBe("1-2");
  expect(entries()[newKey(A, "split", "PdfFlow.ranges")]?.value).toEqual([{ start: 1, end: 2 }]);
  expect(entries()[oldKey([A], "PdfSplitEditor.input")]).toBeUndefined();
  expect(entries()[oldKey([A], "PdfFlow.ranges")]).toBeUndefined();
});

it("does not take settings from another PDF or from a group that holds the PDF", async () => {
  saveDraft(oldKey([A, B], "PdfSplitEditor.input"), "7");
  saveDraft(oldKey([B], "PdfSplitEditor.input"), "8");
  await open([A], "split");
  expect(pagesField().value).toBe("");
});

it("keeps Split and Extract page text apart", async () => {
  const first = await open([A], "split");
  fireEvent.change(pagesField(), { target: { value: "1-2" } });
  fireEvent.click(screen.getByRole("button", { name: /Extract pages/ }));
  await waitFor(() => expect(pagesField().value).toBe(""));
  fireEvent.change(pagesField(), { target: { value: "5" } });
  first.unmount();
  expect(entries()[newKey(A, "split", "PdfSplitEditor.input")]?.value).toBe("1-2");
  expect(entries()[newKey(A, "extract_pages", "PdfExtractFlow", A, "PdfSplitEditor.input")]?.value).toBe("5");
});

it("clears both copies of the queued operation only", async () => {
  saveDraft(oldKey([A], "PdfFlow.quality"), "printer");
  saveDraft(oldKey([A], "PdfMetadataForm.title"), "Old title");
  saveDraft(newKey(A, "set_metadata", "PdfMetadataForm.title"), "Title");
  saveDraft(newKey(B, "compress", "PdfFlow.quality"), "screen");
  const done = vi.fn();
  const view = await open([A], "compress", () => { done(); view.unmount(); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Compress PDF" })); });
  expect(mocks.run).toHaveBeenCalledTimes(1);
  expect(done).toHaveBeenCalledTimes(1);
  expect(Object.keys(entries()).filter(key => key.includes(A)).sort()).toEqual([oldKey([A], "PdfMetadataForm.title"), newKey(A, "set_metadata", "PdfMetadataForm.title")].sort());
  expect(entries()[newKey(B, "compress", "PdfFlow.quality")]?.value).toBe("screen");
});

it("keeps settings changed while the job was being queued", async () => {
  let finish!: (id: string) => void;
  mocks.run.mockReturnValue(new Promise<string>(resolve => { finish = resolve; }));
  const done = vi.fn();
  await open([A], "compress", done);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Compress PDF" })); });
  fireEvent.click(screen.getByRole("radio", { name: /Printer/ }));
  await act(async () => finish("job"));
  expect(done).not.toHaveBeenCalled();
  expect(entries()[newKey(A, "compress", "PdfFlow.quality")]?.value).toBe("printer");
});

it("leaves each PDF's own settings alone when a merge is queued", async () => {
  saveDraft(newKey(A, "compress", "PdfFlow.quality"), "printer");
  saveDraft(oldKey([B], "PdfFlow.quality"), "screen");
  const done = vi.fn();
  const view = await open([A, B], "merge", () => { done(); view.unmount(); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Merge PDFs" })); });
  expect(done).toHaveBeenCalledTimes(1);
  expect(entries()[newKey(A, "compress", "PdfFlow.quality")]?.value).toBe("printer");
  expect(entries()[oldKey([B], "PdfFlow.quality")]?.value).toBe("screen");
});

it("clears both copies when the PDF is removed", async () => {
  saveDraft(oldKey([A], "PdfSplitEditor.input"), "2");
  const view = await open([A], "split");
  view.unmount();
  act(() => forgetWorkspaceSource("compress", A));
  expect(Object.keys(entries()).filter(key => key.includes(A))).toEqual([]);
});

it("shows a page count failure and a failed save beside the operation's button", async () => {
  mocks.probe.mockRejectedValue(new Error("no pages read"));
  await open([A], "compress");
  expect(screen.getByText(/no pages read/)).toBeTruthy();
  mocks.run.mockRejectedValue(new Error("queue refused"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Compress PDF" })); });
  expect(screen.getByText(/queue refused/)).toBeTruthy();
});
