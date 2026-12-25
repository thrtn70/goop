import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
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
    sidecar: { ...real.api.sidecar, tessdataInstalled: vi.fn().mockResolvedValue([{ code: "eng", display_name: "English" }]) },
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
const key = (...parts: string[]) => JSON.stringify(["compress", ...parts]);
const source = (file: string, op: PdfOperationKind, ...rest: string[]) => key("pdf-source", file, op, ...rest);
const alone = (file: string, ...rest: string[]) => key("pdf", file, ...rest);
const SPLIT_A = source(A, "split", "PdfSplitEditor.input");
const QUALITY_A = source(A, "compress", "PdfFlow.quality");
const entries = () => renderHook(() => useWorkspaceDraftEntries()).result.current;
function saveDraft(saved: string, value: unknown, before: unknown = value === "" ? "x" : value) {
  const [, ...parts] = JSON.parse(saved) as string[];
  const slot = parts.pop()!;
  const wrapper = ({ children }: { children: ReactNode }) => <WorkspaceDraftProvider tool="compress" scope={parts}>{children}</WorkspaceDraftProvider>;
  const field = renderHook(() => useWorkspaceDraftState<unknown>(slot, value), { wrapper });
  // A value changed from another one is an edit, unlike the one a form starts with.
  act(() => field.result.current[1](before));
  act(() => field.result.current[1](value));
  field.unmount();
}
let setFiles: (files: string[]) => void;
function Host({ start, op }: { start: string[]; op: PdfOperationKind }) {
  const [files, set] = useState(start);
  setFiles = set;
  if (files.length === 0) return null;
  return <PdfFlow files={files} defaultOp={op}
    onFilesChanged={next => { files.filter(path => !next.includes(path)).forEach(path => forgetWorkspaceSource("compress", path)); set(next); }}
    onDone={finished => set(now => now.filter(path => !finished.includes(path)))} />;
}
const open = (start: string[], op: PdfOperationKind = "compress") =>
  act(async () => { render(<MemoryRouter><WorkspaceDraftProvider tool="compress"><Host start={start} op={op} /></WorkspaceDraftProvider></MemoryRouter>); });
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const pick = (name: RegExp) => act(async () => { fireEvent.click(within(screen.getByLabelText("PDF operation")).getByRole("button", { name })); });
const loaded = (name: string) => screen.queryByRole("button", { name: `Remove ${name}` }) !== null;
const note = () => screen.queryByText(/^Other edits kept/)?.textContent ?? null;
const type = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const ranges = () => screen.getByLabelText<HTMLInputElement>("Page ranges");
const page = (originalPage: number, change = {}) => ({ originalPage, deleted: false, rotation: null, ...change });

it("clears only the finished operation and keeps the PDF for its other edits", async () => {
  saveDraft(SPLIT_A, "2-3");
  saveDraft(QUALITY_A, "printer");
  await open([A]);
  await click("Compress PDF");
  expect(entries()[SPLIT_A]?.value).toBe("2-3");
  expect(loaded("a.pdf")).toBe(true);
  expect(note()).toBe("Other edits kept: a.pdf (Split)");
  expect(screen.getByRole("radio", { name: /eBook/i }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Compress PDF" }).disabled).toBe(false);
  expect(mocks.run).toHaveBeenCalledTimes(1);
});

it("removes the PDF once its last edits are queued", async () => {
  saveDraft(SPLIT_A, "2-3");
  await open([A, B]);
  await click("a.pdf");
  await click("Compress PDF");
  await pick(/^Split/);
  expect(ranges().value).toBe("2-3");
  expect(note()).toBeNull();
  await click("Split PDF");
  expect(loaded("a.pdf")).toBe(false);
  expect(loaded("b.pdf")).toBe(true);
  expect(entries()[SPLIT_A]).toBeUndefined();
});

it("starts Split empty after its job was queued while another edit keeps the PDF", async () => {
  saveDraft(SPLIT_A, "2-3");
  saveDraft(QUALITY_A, "printer");
  await open([A], "split");
  await click("Split PDF");
  expect(ranges().value).toBe("");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Split PDF" }).disabled).toBe(true);
  expect(entries()[QUALITY_A]?.value).toBe("printer");
  expect(note()).toBe("Other edits kept: a.pdf (Compress)");
});

it.each<[string, PdfOperationKind, string[], unknown]>([
  ["Split", "split", ["PdfSplitEditor.input"], "x"],
  ["Extract pages", "extract_pages", ["PdfExtractFlow", A, "PdfSplitEditor.input"], "4"],
  ["Reorder pages", "reorder", ["PdfReorderFlow.pages"], [page(2), page(1)]],
  ["Delete pages", "delete_pages", ["PdfDeleteFlow.pages"], [page(1, { deleted: true }), page(2)]],
  ["Rotate pages", "rotate", ["PdfRotateFlow.pages"], [page(1, { rotation: "cw90" }), page(2)]],
  ["Insert blank pages", "insert_blank", ["PdfInsertBlankFlow.positions"], [2]],
  ["Edit metadata", "set_metadata", ["PdfMetadataForm.title"], "Title"],
  ["Extract images", "extract_images", ["PdfToImagesFlow.format"], "jpeg"],
  ["OCR", "pdf_ocr", ["PdfOcrFlow.lang"], "pol"],
])("keeps the PDF for unfinished %s edits, new or saved before", async (label, op, rest, value) => {
  for (const saved of [source(A, op, ...rest), alone(A, ...rest)]) {
    saveDraft(saved, value);
    await open([A]);
    await click("Compress PDF");
    expect(note()).toBe(`Other edits kept: a.pdf (${label})`);
    expect(entries()[saved]?.value).toEqual(value);
    cleanup();
    act(() => resetWorkspaceDrafts());
  }
});

it.each<[string, string]>([["new", "pdf-source"], ["old", "pdf"]])("does not keep the PDF for %s settings that equal the defaults", async (_, kind) => {
  const at = (op: PdfOperationKind, ...rest: string[]) => kind === "pdf" ? alone(A, ...rest) : source(A, op, ...rest);
  saveDraft(at("split", "PdfSplitEditor.input"), "");
  saveDraft(at("split", "PdfFlow.ranges"), []);
  saveDraft(at("rotate", "PdfRotateFlow.pages"), [page(1), page(2)]);
  saveDraft(at("extract_images", "PdfToImagesFlow.format"), "png");
  saveDraft(at("extract_images", "PdfToImagesFlow.dpi"), 150);
  saveDraft(at("pdf_ocr", "PdfOcrFlow.lang"), "eng");
  saveDraft(at("set_metadata", "PdfMetadataForm.title"), "");
  await open([A, B]);
  await act(async () => setFiles([A]));
  await click("Compress PDF");
  expect(screen.queryByLabelText("PDF operation")).toBeNull();
});

it("retires the old settings of the finished operation only", async () => {
  saveDraft(alone(A, "PdfFlow.quality"), "printer");
  saveDraft(alone(A, "PdfSplitEditor.input"), "5");
  await open([A]);
  await click("Compress PDF");
  expect(entries()[alone(A, "PdfFlow.quality")]).toBeUndefined();
  expect(entries()[QUALITY_A]?.value).toBe("ebook");
  await pick(/^Split/);
  expect(ranges().value).toBe("5");
});

it("ignores an old setting whose newer copy was put back to the default", async () => {
  saveDraft(alone(A, "PdfSplitEditor.input"), "5");
  saveDraft(SPLIT_A, "");
  await open([A]);
  await click("Compress PDF");
  expect(screen.queryByLabelText("PDF operation")).toBeNull();
  await act(async () => setFiles([A]));
  await pick(/^Split/);
  expect(ranges().value).toBe("");
});

it("queues the default chosen over an old setting after a merge and adding the PDF again", async () => {
  saveDraft(alone(A, "PdfFlow.quality"), "printer");
  saveDraft(QUALITY_A, "ebook", "printer");
  await open([A], "merge");
  await click("Merge PDFs");
  expect(screen.queryByLabelText("PDF operation")).toBeNull();
  await act(async () => setFiles([A]));
  await pick(/^Compress/);
  await click("Compress PDF");
  expect(JSON.stringify(mocks.run.mock.lastCall)).toContain('"ebook"');
});

it("a finished merge keeps only the PDFs with other edits", async () => {
  saveDraft(SPLIT_A, "2-3");
  await open([A, B], "merge");
  await click("Merge PDFs");
  expect(loaded("a.pdf")).toBe(true);
  expect(loaded("b.pdf")).toBe(false);
  expect(note()).toBe("Other edits kept: a.pdf (Split)");
});

it("counts the PDFs when a merge keeps many", async () => {
  const files = ["/1.pdf", "/2.pdf", "/3.pdf", "/4.pdf"];
  files.forEach(file => saveDraft(source(file, "split", "PdfSplitEditor.input"), "1"));
  await open(files, "merge");
  await click("Merge PDFs");
  expect(note()).toBe("Other edits kept for 4 PDFs");
});

it("forgets the explanation when the PDF is removed and added again", async () => {
  saveDraft(SPLIT_A, "2-3");
  await open([A, B]);
  await click("a.pdf");
  await click("Compress PDF");
  expect(note()).not.toBeNull();
  await click("Remove a.pdf");
  await act(async () => setFiles([B, A]));
  saveDraft(SPLIT_A, "7");
  expect(note()).toBeNull();
});

it("says nothing about edits before a job was queued", async () => {
  saveDraft(SPLIT_A, "2-3");
  await open([A]);
  expect(note()).toBeNull();
});

it.each<[string, RegExp]>([["Split", /^Split/], ["Extract pages", /^Extract pages/]])("does not keep the PDF for %s text that was cleared again", async (_, operation) => {
  await open([A]);
  await pick(operation);
  await type("Page ranges", "2-3");
  await type("Page ranges", "");
  await pick(/^Compress/);
  await click("Compress PDF");
  expect(screen.queryByLabelText("PDF operation")).toBeNull();
});

it("does not keep the PDF for a metadata field with only spaces", async () => {
  saveDraft(source(A, "set_metadata", "PdfMetadataForm.title"), "  ");
  await open([A]);
  await click("Compress PDF");
  expect(screen.queryByLabelText("PDF operation")).toBeNull();
});

it("forgets edits put back to their defaults when the PDF leaves", async () => {
  const title = source(A, "set_metadata", "PdfMetadataForm.title");
  saveDraft(title, "");
  saveDraft(source(B, "set_metadata", "PdfMetadataForm.title"), "");
  await open([A, B]);
  await click("a.pdf");
  await click("Compress PDF");
  expect(loaded("a.pdf")).toBe(false);
  expect(entries()[title]).toBeUndefined();
  expect(entries()[source(B, "set_metadata", "PdfMetadataForm.title")]).toBeDefined();
});

it("keeps older settings when a PDF is merged alone", async () => {
  saveDraft(alone(A, "PdfSplitEditor.input"), "2-3");
  await open([A], "merge");
  await click("Merge PDFs");
  expect(entries()[alone(A, "PdfSplitEditor.input")]?.value).toBe("2-3");
  expect(note()).toBe("Other edits kept: a.pdf (Split)");
});

it("starts from the defaults after older settings were queued beside another PDF", async () => {
  saveDraft(alone(A, "PdfSplitEditor.input"), "2-3");
  saveDraft(QUALITY_A, "printer");
  await open([A], "split");
  expect(ranges().value).toBe("2-3");
  await act(async () => setFiles([A, B]));
  await click("a.pdf");
  await pick(/^Split/);
  await click("Split PDF");
  await click("Remove b.pdf");
  await pick(/^Split/);
  expect(ranges().value).toBe("");
});

it("keeps older settings that differ from the ones queued beside another PDF", async () => {
  saveDraft(alone(A, "PdfSplitEditor.input"), "2-3");
  await open([A, B], "split");
  await click("a.pdf");
  await type("Page ranges", "5");
  await click("Split PDF");
  expect(loaded("a.pdf")).toBe(false);
  expect(entries()[alone(A, "PdfSplitEditor.input")]?.value).toBe("2-3");
});

it("keeps every older setting of an operation when one differs from what was queued beside another PDF", async () => {
  const [format, dpi] = ["PdfToImagesFlow.format", "PdfToImagesFlow.dpi"];
  saveDraft(alone(A, format), "jpeg");
  saveDraft(alone(A, dpi), 300);
  saveDraft(source(A, "extract_images", format), "jpeg", "png");
  saveDraft(source(A, "extract_images", dpi), 200, 150);
  await open([A, B], "extract_images");
  await click("a.pdf");
  await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Extract images" }).at(-1)!); });
  expect(mocks.run).toHaveBeenCalledTimes(1);
  expect(entries()[alone(A, format)]?.value).toBe("jpeg");
  expect(entries()[alone(A, dpi)]?.value).toBe(300);
});

it("keeps the PDF for older settings behind a default that was only shown", async () => {
  saveDraft(alone(A, "PdfSplitEditor.input"), "2-3");
  await open([A, B], "split");
  await click("a.pdf");
  expect(ranges().value).toBe("");
  await pick(/^Compress/);
  await click("Remove b.pdf");
  await pick(/^Compress/);
  await click("Compress PDF");
  expect(note()).toBe("Other edits kept: a.pdf (Split)");
  await pick(/^Split/);
  expect(ranges().value).toBe("2-3");
});
