import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/ipc/commands";
import PdfFlow from "../PdfFlow";
import type { PdfOperationKind } from "../PdfOperationPicker";
import { memoryStorage } from "@/test/memoryStorage";
import { DRAFT_STORAGE_KEY } from "@/store/draftStorageKeys";
import { useAppStore } from "@/store/appStore";
import { forgetWorkspaceSource, resetWorkspaceDrafts, useWorkspaceDraftEntries, useWorkspaceDraftState, WorkspaceDraftProvider } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), run: vi.fn(), probe: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/ipc/commands", async original => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api,
    sidecar: { ...real.api.sidecar, tessdataInstalled: vi.fn() },
    pdf: { ...real.api.pdf, run: mocks.run, probe: mocks.probe },
  } };
});
const languages = (...codes: string[]) =>
  vi.mocked(api.sidecar.tessdataInstalled).mockResolvedValue(codes.map(code => ({ code, display_name: code, bundled: false })) as Awaited<ReturnType<typeof api.sidecar.tessdataInstalled>>);
beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ toasts: [] });
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.probe.mockResolvedValue({ pages: 9 });
  mocks.save.mockResolvedValue("/out.pdf");
  mocks.open.mockResolvedValue("/out");
  mocks.run.mockResolvedValue("job");
  languages("eng");
});
afterEach(() => { cleanup(); resetWorkspaceDrafts(); vi.unstubAllGlobals(); });

const A = "/a.pdf";
const B = "/b.pdf";
const C = "/c.pdf";
const key = (...parts: string[]) => JSON.stringify(["compress", ...parts]);
const OP = key("PdfFlow.op");
const entries = () => renderHook(() => useWorkspaceDraftEntries()).result.current;
function saveDraft(saved: string, value: unknown) {
  const [, ...parts] = JSON.parse(saved) as string[];
  const slot = parts.pop()!;
  const wrapper = ({ children }: { children: ReactNode }) => <WorkspaceDraftProvider tool="compress" scope={parts}>{children}</WorkspaceDraftProvider>;
  const field = renderHook(() => useWorkspaceDraftState<unknown>(slot, value), { wrapper });
  act(() => field.result.current[1](value));
  field.unmount();
}
let setFiles: (files: string[]) => void;
const done = vi.fn();
function Host({ start, op }: { start: string[]; op: PdfOperationKind }) {
  const [files, set] = useState(start);
  setFiles = set;
  return <PdfFlow files={files} defaultOp={op} onFilesChanged={set} onDone={(finished: string[]) => { done(finished); set(now => now.filter(path => !finished.includes(path))); }} />;
}
async function open(start: string[], op: PdfOperationKind = "compress") {
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<MemoryRouter><WorkspaceDraftProvider tool="compress"><Host start={start} op={op} /></WorkspaceDraftProvider></MemoryRouter>); });
  return view;
}
const load = (files: string[]) => act(async () => setFiles(files));
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const picker = () => within(screen.getByLabelText("PDF operation"));
const operation = () => picker().getAllByRole("button", { pressed: true }).map(button => button.textContent);
const pick = (name: RegExp) => act(async () => { fireEvent.click(picker().getByRole("button", { name })); });
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const submitted = () => JSON.stringify(mocks.run.mock.calls[mocks.run.mock.calls.length - 1][0]);
function heldRun() {
  let finish!: (id: string) => void;
  mocks.run.mockReturnValue(new Promise<string>(resolve => { finish = resolve; }));
  return () => act(async () => finish("job"));
}
function failingRun() {
  let fail!: (reason: Error) => void;
  mocks.run.mockReturnValue(new Promise<string>((_, reject) => { fail = reject; }));
  return () => act(async () => fail(new Error("disk full")));
}
const errorToasts = () => useAppStore.getState().toasts.filter(toast => toast.variant === "error").map(({ title, detail }) => [title, detail]);

it("keeps Compress with two PDFs and compresses only the newest", async () => {
  await open([A, B]);
  expect(operation()).toEqual([expect.stringMatching(/^Compress/)]);
  expect(pressed("b.pdf")).toBe("true");
  expect(pressed("a.pdf")).toBe("false");
  expect(screen.getByText("Applies to b.pdf")).toBeTruthy();
  await click("Compress PDF");
  expect(submitted()).toContain(B);
  expect(submitted()).not.toContain(A);
  expect(done).toHaveBeenCalledWith([B]);
});

it("runs on the PDF you select, with that PDF's own settings", async () => {
  saveDraft(key("pdf-source", A, "compress", "PdfFlow.quality"), "printer");
  await open([A, B]);
  await click("a.pdf");
  expect(screen.getByText("Applies to a.pdf")).toBeTruthy();
  expect(screen.getByRole("radio", { name: /Printer/ }).getAttribute("aria-checked")).toBe("true");
  await click("Compress PDF");
  expect(submitted()).toContain(A);
  expect(submitted()).not.toContain(B);
});

it("offers every operation whatever number of PDFs is loaded", async () => {
  await open([A, B]);
  expect(picker().getAllByRole<HTMLButtonElement>("button").filter(button => button.disabled)).toEqual([]);
  expect(screen.queryByText(/drop a single PDF/)).toBeNull();
});

it("keeps the operation when a PDF is added or removed", async () => {
  await open([A], "merge");
  await pick(/^Split/);
  await load([A, B]);
  expect(operation()).toEqual([expect.stringMatching(/^Split/)]);
  await click("Remove a.pdf");
  expect(operation()).toEqual([expect.stringMatching(/^Split/)]);
  expect(screen.queryByRole("button", { name: "a.pdf" })).toBeNull();
});

it("finishing one PDF keeps the others, their settings and older groups' drafts", async () => {
  const kept = [key("pdf-source", B, "compress", "PdfFlow.quality"), key("pdf", A, B, "PdfFlow.quality"), key("pdf", A, "PdfFlow.quality")];
  kept.forEach(saved => saveDraft(saved, "printer"));
  saveDraft(key("pdf-source", A, "compress", "PdfFlow.quality"), "screen");
  await open([A, B]);
  await click("a.pdf");
  await click("Compress PDF");
  expect(done).toHaveBeenCalledWith([A]);
  expect(screen.getByRole("button", { name: "b.pdf" })).toBeTruthy();
  const now = entries();
  kept.forEach(saved => expect(now[saved]?.value).toBe("printer"));
  expect(now[key("pdf-source", A, "compress", "PdfFlow.quality")]).toBeUndefined();
});

it("keeps the picked images when the PDF list changes", async () => {
  mocks.open.mockResolvedValue(["/one.png"]);
  await open([A], "images_to_pdf");
  await click("Pick images…");
  await load([A, B]);
  expect(screen.getByText("one.png")).toBeTruthy();
  expect(screen.getByText("Uses the images you pick below, not the PDFs above")).toBeTruthy();
});

it("opens an older group with the operation and images saved for exactly that group", async () => {
  saveDraft(key("pdf", A, B, "PdfFlow.op"), "images_to_pdf");
  saveDraft(key("pdf", A, B, "ImagesToPdfFlow.images"), ["/old.png"]);
  await open([B, A]);
  expect(operation()).toEqual([expect.stringMatching(/^Images to PDF/)]);
  expect(screen.getByText("old.png")).toBeTruthy();
  expect(entries()[key("pdf", A, B, "ImagesToPdfFlow.images")]?.value).toEqual(["/old.png"]);
});

it("does not switch to an older group's Merge when a PDF is added", async () => {
  saveDraft(key("pdf", A, B, "PdfFlow.op"), "merge");
  await open([A]);
  await load([A, B]);
  expect(operation()).toEqual([expect.stringMatching(/^Compress/)]);
  expect(entries()[OP]?.value).toBe("compress");
});

it("does not pull in an older group's images or language when a PDF is added", async () => {
  languages("eng", "deu");
  saveDraft(key("pdf", A, B, "ImagesToPdfFlow.images"), ["/old.png"]);
  saveDraft(key("pdf", A, B, "ImageOcrFlow.lang"), "deu");
  await open([A], "images_to_pdf");
  await load([A, B]);
  expect(screen.queryByText("old.png")).toBeNull();
  await load([A]);
  await pick(/^(Image OCR|OCR images)/);
  const language = () => screen.getByRole<HTMLSelectElement>("combobox").value;
  expect(language()).toBe("eng");
  await load([A, B]);
  expect(language()).toBe("eng");
});

it("brings back a PDF's older settings after a restart in which only its defaults were shown", async () => {
  const older = { [key("pdf", A, "PdfFlow.quality")]: { value: "printer" } };
  window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: older }));
  const launch = async (files: string[]) => {
    cleanup();
    vi.resetModules();
    const { default: Flow } = await import("../PdfFlow");
    const store = await import("@/store/workspaceDrafts");
    await act(async () => { render(<MemoryRouter><store.WorkspaceDraftProvider tool="compress"><Flow files={files} defaultOp="compress" onFilesChanged={() => {}} onDone={() => {}} /></store.WorkspaceDraftProvider></MemoryRouter>); });
  };
  const printer = () => screen.getByRole("radio", { name: /Printer/ }).getAttribute("aria-checked");
  await launch([A, B]);
  await click("a.pdf");
  expect(printer()).toBe("false");
  await pick(/^Images to PDF/);
  await launch([A]);
  await pick(/^Compress/);
  expect(printer()).toBe("true");
});

it("keeps the PDF when the operation changes while its job is being queued", async () => {
  const finish = heldRun();
  await open([A, B]);
  await click("Compress PDF");
  await pick(/^Split/);
  await finish();
  expect(done).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "b.pdf" })).toBeTruthy();
});

it("finishes the submitted PDF when another one is selected meanwhile", async () => {
  const finish = heldRun();
  await open([A, B]);
  await click("Compress PDF");
  await click("a.pdf");
  await finish();
  expect(done.mock.calls).toEqual([[[B]]]);
  expect(pressed("a.pdf")).toBe("true");
});

it.each([["split", "Split PDF"], ["extract_pages", "Extract to single PDF"]] as const)("finishes %s after another PDF was looked at meanwhile", async (op, button) => {
  const finish = heldRun();
  await open([A, B], op);
  fireEvent.change(screen.getByLabelText("Page ranges"), { target: { value: "1-2" } });
  await click(button);
  await click("a.pdf");
  await click("b.pdf");
  await finish();
  expect(done.mock.calls).toEqual([[[B]]]);
});

it("keeps a PDF whose page ranges were edited while its split was being queued", async () => {
  const finish = heldRun();
  await open([A, B], "split");
  const type = (value: string) => fireEvent.change(screen.getByLabelText("Page ranges"), { target: { value } });
  type("1-2");
  await click("Split PDF");
  type("3-4");
  await finish();
  expect(done).not.toHaveBeenCalled();
});

const pageOne = (change = {}) => ({ originalPage: 1, deleted: false, rotation: null, ...change });
const pageTwo = { originalPage: 2, deleted: false, rotation: null };
it.each([
  ["compress", "Compress PDF", null, null],
  ["split", "Split PDF", "PdfSplitEditor.input", "1"],
  ["extract_pages", "Extract to single PDF", ["PdfExtractFlow", "/b.pdf", "PdfSplitEditor.input"], "1"],
  ["reorder", "Apply reorder", "PdfReorderFlow.pages", [pageTwo, pageOne()]],
  ["delete_pages", /^Delete 1 page/, "PdfDeleteFlow.pages", [pageOne({ deleted: true }), pageTwo]],
  ["rotate", "Apply 1 rotation", "PdfRotateFlow.pages", [pageOne({ rotation: "cw90" }), pageTwo]],
  ["insert_blank", "Insert 1 blank page", "PdfInsertBlankFlow.positions", [1]],
  ["set_metadata", "Save metadata", "PdfMetadataForm.title", "Title"],
  ["extract_text", "Extract text", null, null],
  ["extract_images", "Extract images", null, null],
  ["pdf_ocr", "Run OCR", null, null],
] as const)("names the PDF when %s fails while another one is selected", async (op, button, slot, value) => {
  mocks.probe.mockResolvedValue({ pages: 2 });
  if (slot) saveDraft(key("pdf-source", B, op, ...[slot].flat()), value);
  const fail = failingRun();
  await open([A, B], op);
  const action = screen.getAllByRole("button", { name: button }).filter(found => !found.hasAttribute("aria-pressed"));
  await act(async () => { fireEvent.click(action[action.length - 1]); });
  expect(mocks.run).toHaveBeenCalledTimes(1);
  await click("a.pdf");
  await fail();
  expect(errorToasts()).toEqual([["Couldn't queue b.pdf", expect.stringContaining("disk full")]]);
  expect(done).not.toHaveBeenCalled();
});

it("says a merge failed when another operation is on screen", async () => {
  const fail = failingRun();
  await open([A, B], "merge");
  await click("Merge PDFs");
  await pick(/^Compress/);
  await fail();
  expect(errorToasts()).toEqual([["Couldn't queue the merge of 2 PDFs", expect.stringContaining("disk full")]]);
});

it.each([
  ["images_to_pdf", "Combine 1 image into PDF", "Couldn't queue the PDF of 1 image"],
  ["image_ocr", "Run OCR", "Couldn't queue text recognition of 1 image"],
] as const)("says %s failed when an image is added while it is being queued", async (op, button, title) => {
  mocks.open.mockResolvedValue(["/one.png"]);
  const fail = failingRun();
  await open([A], op);
  await click("Pick images…");
  await click(button);
  expect(mocks.run).toHaveBeenCalledTimes(1);
  mocks.open.mockResolvedValue(["/two.png"]);
  await click("Add more…");
  await fail();
  expect(errorToasts()).toEqual([[title, expect.stringContaining("disk full")]]);
  expect(done).not.toHaveBeenCalled();
});

it("does not add blank pages to a PDF whose pages could not be read", async () => {
  saveDraft(key("pdf-source", A, "insert_blank", "PdfInsertBlankFlow.positions"), [1]);
  mocks.probe.mockRejectedValue(new Error("no pages read"));
  await open([A], "insert_blank");
  expect(screen.getByText(/no pages read/)).toBeTruthy();
  const save = screen.getAllByRole<HTMLButtonElement>("button").filter(button => /^(Insert|Apply|Save)/.test(button.textContent ?? "") && !button.hasAttribute("aria-pressed"));
  expect(save.map(button => button.disabled)).toEqual([true]);
});

it.each(["compress", "merge"] as const)("keeps a PDF removed and added again while %s is being queued", async op => {
  const finish = heldRun();
  await open([A, B], op);
  await click(op === "merge" ? "Merge PDFs" : "Compress PDF");
  act(() => forgetWorkspaceSource("compress", B));
  await load([A]);
  await load([A, B]);
  await finish();
  expect(done).not.toHaveBeenCalled();
});

it("a finished merge removes only the PDFs it was given", async () => {
  const finish = heldRun();
  await open([A, B], "merge");
  expect(screen.getByText("Merges every PDF in this order")).toBeTruthy();
  await click("Merge PDFs");
  await load([A, B, C]);
  await finish();
  expect(done.mock.calls).toEqual([[[A, B]]]);
});

it("keeps the selected PDF when the merge order changes", async () => {
  await open([A, B], "merge");
  const rows = screen.getAllByRole("listitem");
  fireEvent.dragStart(rows[1]);
  await act(async () => { fireEvent.drop(rows[0]); });
  await pick(/^Compress/);
  expect(screen.getByText("Applies to b.pdf")).toBeTruthy();
});

it.each(["compress", "merge"] as const)("tells PDFs with the same name apart in %s", async op => {
  await open(["/x/a.pdf", "/y/a.pdf", B], op);
  expect(screen.getByRole("button", { name: "Remove /x/a.pdf" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove /y/a.pdf" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove b.pdf" })).toBeTruthy();
});

it.each([
  ["reorder", "PdfReorderFlow.pages", [{ originalPage: 2, deleted: false, rotation: null }, { originalPage: 1, deleted: false, rotation: null }]],
  ["delete_pages", "PdfDeleteFlow.pages", [{ originalPage: 1, deleted: true, rotation: null }, { originalPage: 2, deleted: false, rotation: null }]],
  ["rotate", "PdfRotateFlow.pages", [{ originalPage: 1, deleted: false, rotation: "cw90" }]],
] as const)("does not let %s run when the PDF's pages could not be read", async (op, slot, pages) => {
  saveDraft(key("pdf-source", A, op, slot), pages);
  mocks.probe.mockRejectedValue(new Error("no pages read"));
  await open([A], op);
  expect(screen.getByText(/no pages read/)).toBeTruthy();
  const buttons = screen.getAllByRole<HTMLButtonElement>("button").filter(button => !button.hasAttribute("aria-pressed") && /^(Apply|Save|Delete|Rotate|Reorder)/.test(button.textContent ?? ""));
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons.filter(button => !button.disabled).map(button => button.textContent)).toEqual([]);
});

it("reads images with an installed language without saving it as your choice", async () => {
  languages("pol");
  mocks.open.mockResolvedValue(["/one.png"]);
  await open([A], "image_ocr");
  await click("Pick images…");
  await waitFor(() => expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("pol"));
  expect(entries()[key("pdf-images", "ImageOcrFlow.lang")]?.value).toBe("eng");
  await click("Run OCR");
  expect(submitted()).toContain("pol");
});
