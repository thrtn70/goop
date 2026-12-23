import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PdfOperationKind } from "../PdfOperationPicker";
import { memoryStorage } from "@/test/memoryStorage";

const mocks = vi.hoisted(() => ({ probe: vi.fn(), languages: vi.fn(), save: vi.fn(), run: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: mocks.save }));
vi.mock("@/ipc/commands", async original => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api,
    sidecar: { ...real.api.sidecar, tessdataInstalled: mocks.languages },
    pdf: { ...real.api.pdf, run: mocks.run, probe: mocks.probe, pageThumbs: vi.fn().mockResolvedValue([]) },
  } };
});

const A = "/a.pdf";
const B = "/b.pdf";
const SAVE_DELAY = 1000;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.probe.mockResolvedValue({ pages: 3 });
  mocks.languages.mockResolvedValue([{ code: "deu", display_name: "German" }, { code: "pol", display_name: "Polish" }]);
  mocks.save.mockResolvedValue("/out.pdf");
  mocks.run.mockResolvedValue("job");
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function launch() {
  cleanup();
  vi.resetModules();
  const store = await import("@/store/workspaceDrafts");
  const { default: PdfFlow } = await import("../PdfFlow");
  const page = (op: PdfOperationKind, file: string) => (
    <MemoryRouter>
      <store.WorkspaceDraftProvider tool="compress">
        <PdfFlow files={[file]} defaultOp={op} onFilesChanged={() => {}} onDone={() => {}} />
      </store.WorkspaceDraftProvider>
    </MemoryRouter>
  );
  const open = async (op: PdfOperationKind) => {
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(page(op, A)); });
    return { ...view, show: (file: string) => act(async () => { view.rerender(page(op, file)); }) };
  };
  return { store, open };
}
type App = Awaited<ReturnType<typeof launch>>;

async function saveOld(slot: string, value: unknown, extra: Record<string, unknown> = {}) {
  const { DRAFT_STORAGE_KEY } = await import("@/store/workspacePersistence");
  const key = JSON.stringify(["compress", "pdf", A, slot]);
  window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: { [key]: { value }, ...extra } }));
}
const recoveries = {
  "Try again": async (slot: string, value: unknown, extra: Record<string, unknown> = {}) => {
    await saveOld(slot, value, extra);
    const get = window.localStorage.getItem.bind(window.localStorage);
    let blocked = true;
    window.localStorage.getItem = key => { if (blocked) throw new Error("blocked"); return get(key); };
    return (app: App) => { blocked = false; app.store.retryDraftPersistence(); };
  },
  Recover: async (slot: string, value: unknown, extra: Record<string, unknown> = {}) => {
    await saveOld(slot, value, { ...extra, "not a key": { value: 1 } });
    return (app: App) => { app.store.recoverSavedDrafts(); };
  },
};
type Recovery = keyof typeof recoveries;
const recover = async (app: App, run: (app: App) => void) => {
  await act(async () => { run(app); });
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY); });
};

const page = (originalPage: number, change = {}) => ({ originalPage, deleted: false, rotation: null, ...change });
const pageOrder = () => screen.getAllByText(/^Page \d$/).map(card => card.textContent);
const forms: [PdfOperationKind, string, unknown, () => unknown, unknown][] = [
  ["reorder", "PdfReorderFlow.pages", [page(3), page(1), page(2)], pageOrder, ["Page 3", "Page 1", "Page 2"]],
  ["delete_pages", "PdfDeleteFlow.pages", [page(1), page(2, { deleted: true }), page(3)], () => screen.queryAllByRole("button", { name: /^Restore page/ }).map(button => button.getAttribute("aria-label")), ["Restore page 2"]],
  ["rotate", "PdfRotateFlow.pages", [page(1), page(2, { rotation: "cw90" }), page(3)], () => screen.queryAllByText("90°").length, 1],
  ["pdf_ocr", "PdfOcrFlow.lang", "pol", () => screen.getByRole<HTMLSelectElement>("combobox").value, "pol"],
  ["split", "PdfSplitEditor.input", "1-2", () => screen.getByLabelText<HTMLInputElement>("Page ranges").value, "1-2"],
];
const each = (Object.keys(recoveries) as Recovery[]).flatMap(how => forms.map(form => [how, ...form] as const));

it.each(each)("%s fills an open %s form with its old settings, also after a restart", async (how, op, slot, value, shown, expected) => {
  const run = await recoveries[how](slot, value);
  const app = await launch();
  await app.open(op);
  expect(shown()).not.toEqual(expected);
  await recover(app, run);
  expect(shown()).toEqual(expected);
  await (await launch()).open(op);
  expect(shown()).toEqual(expected);
});

it.each(each)("%s keeps the old settings of a closed %s form for the next launch", async (how, op, slot, value, shown, expected) => {
  const run = await recoveries[how](slot, value);
  const app = await launch();
  (await app.open(op)).unmount();
  await recover(app, run);
  await (await launch()).open(op);
  expect(shown()).toEqual(expected);
});

const shownOperation = () => screen.getAllByRole("button", { pressed: true }).map(button => button.textContent ?? "").filter(text => !text.endsWith(".pdf"));
const otherPdf = (slot: string, value: unknown) => ({ [JSON.stringify(["compress", "pdf", B, slot])]: { value } });
it.each(Object.keys(recoveries) as Recovery[])("%s opens another PDF with its saved operation, not the default shown before", async how => {
  const run = await recoveries[how]("PdfMetadataForm.title", "Title", otherPdf("PdfFlow.op", "split"));
  const app = await launch();
  const { show } = await app.open("compress");
  await recover(app, run);
  expect(shownOperation()).toEqual([expect.stringMatching(/^Compress/)]);
  await show(B);
  expect(shownOperation()).toEqual([expect.stringMatching(/^Split/)]);
});

it.each(Object.keys(recoveries) as Recovery[])("%s opens another PDF with its saved images, not the empty list shown before", async how => {
  const run = await recoveries[how]("PdfMetadataForm.title", "Title", otherPdf("ImagesToPdfFlow.images", ["/old.png"]));
  const app = await launch();
  const { show } = await app.open("images_to_pdf");
  await recover(app, run);
  expect(screen.queryByText("old.png")).toBeNull();
  await show(B);
  expect(screen.getByText("old.png")).toBeTruthy();
});

const pageForms: PdfOperationKind[] = ["reorder", "delete_pages", "rotate"];
it.each(pageForms)("keeps every page on screen in %s when Try again finds no old pages", async op => {
  const run = await recoveries["Try again"]("PdfMetadataForm.title", "Title");
  const app = await launch();
  await app.open(op);
  await recover(app, run);
  expect(pageOrder()).toEqual(["Page 1", "Page 2", "Page 3"]);
});

it.each(pageForms)("does not show one PDF's pages for another PDF that fails to load in %s", async op => {
  const view = await (await launch()).open(op);
  expect(pageOrder()).toHaveLength(3);
  mocks.probe.mockRejectedValue(new Error("unreadable"));
  await view.show(B);
  expect(screen.queryAllByText(/^Page \d$/)).toEqual([]);
});

it("runs text recognition in the language shown when the saved one is not installed", async () => {
  await saveOld("PdfOcrFlow.lang", "fra");
  const app = await launch();
  await app.open("pdf_ocr");
  expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("deu");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Run OCR" })); });
  expect(JSON.stringify(mocks.run.mock.calls)).toContain('"deu"');
});

it("goes back to the saved language once its pack is installed again", async () => {
  await saveOld("PdfOcrFlow.lang", "fra");
  const app = await launch();
  (await app.open("pdf_ocr")).unmount();
  mocks.languages.mockResolvedValue([{ code: "deu", display_name: "German" }, { code: "fra", display_name: "French" }]);
  await app.open("pdf_ocr");
  expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("fra");
});
