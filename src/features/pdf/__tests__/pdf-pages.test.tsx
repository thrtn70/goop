import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConvertPage from "@/pages/ConvertPage";
import CompressPage from "@/pages/CompressPage";
import { memoryStorage } from "@/test/memoryStorage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), run: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/features/presets/PresetChips", () => ({ default: () => null }));
vi.mock("@/ipc/commands", async original => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api,
    queue: { ...real.api.queue, list: async () => [] },
    pdf: { ...real.api.pdf, run: mocks.run, probe: vi.fn().mockResolvedValue({ pages: 3 }) },
  } };
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.save.mockResolvedValue("/out.pdf");
  mocks.run.mockResolvedValue("job");
});
afterEach(() => { cleanup(); resetWorkspaceDrafts(); vi.unstubAllGlobals(); });

type Tool = "convert" | "compress";
const A = "/a.pdf";
const B = "/b.pdf";
const C = "/c.pdf";
function Recognized() {
  return <output>{(useLocation().state as { recognizeInput: string }).recognizeInput}</output>;
}
async function open(tool: Tool, handed?: string[]) {
  const state = handed && { handoff: {
    id: handed.join(), destination: tool, items: handed.map(path => ({ sourceJobId: "job", path })),
    skipped: { failed: 0, cancelled: 0, unfinished: 0, noFileList: 0, folder: 0, missing: 0 },
  } };
  await act(async () => { render(
    <MemoryRouter initialEntries={[{ pathname: `/${tool}`, state }]}>
      <Routes>
        <Route path="/convert" element={<ConvertPage />} />
        <Route path="/compress" element={<CompressPage />} />
        <Route path="/recognize" element={<Recognized />} />
      </Routes>
    </MemoryRouter>,
  ); });
}
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
async function add(...paths: string[]) {
  mocks.open.mockResolvedValue(paths);
  await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Add files" })[0]); });
}
const operation = () => within(screen.getByLabelText("PDF operation")).getAllByRole("button", { pressed: true }).map(button => button.textContent);
const pick = (name: RegExp) => act(async () => { fireEvent.click(within(screen.getByLabelText("PDF operation")).getByRole("button", { name })); });
const applies = (name: string) => expect(screen.getByText(`Applies to ${name}`)).toBeTruthy();

it("Compress keeps compressing when several PDFs are added, one at a time", async () => {
  await open("compress");
  await add(A, B);
  expect(operation()).toEqual([expect.stringMatching(/^Compress/)]);
  applies("b.pdf");
  await click("Compress PDF");
  expect(JSON.stringify(mocks.run.mock.calls)).toContain(B);
  expect(JSON.stringify(mocks.run.mock.calls)).not.toContain(A);
  expect(screen.queryByRole("button", { name: "b.pdf" })).toBeNull();
  applies("a.pdf");
});

it("Compress keeps compressing when several PDFs are handed over", async () => {
  await open("compress", [A, B]);
  expect(operation()).toEqual([expect.stringMatching(/^Compress/)]);
  applies("b.pdf");
});

it.each(["convert", "compress"] as const)("%s selects the last PDF added, also when it was already loaded", async tool => {
  await open(tool);
  await add(A, B);
  await pick(/^Split/);
  applies("b.pdf");
  await add(A);
  applies("a.pdf");
  await add(C, B);
  applies("b.pdf");
  expect(screen.getAllByRole("button", { name: "b.pdf" })).toHaveLength(1);
});

it.each(["convert", "compress"] as const)("%s selects the last PDF handed over, also when it was already loaded", async tool => {
  await open(tool);
  await add(A, B);
  await pick(/^Split/);
  cleanup();
  await open(tool, [C, A]);
  applies("a.pdf");
  expect(operation()).toEqual([expect.stringMatching(/^Split/)]);
});

it.each([["convert", /^Merge/], ["compress", /^Compress/]] as const)("%s starts with its own operation again once every PDF is gone", async (tool, first) => {
  await open(tool);
  await add(A);
  await pick(/^Split/);
  await click("Remove a.pdf");
  await add(B);
  expect(operation()).toEqual([expect.stringMatching(first)]);
});

it("Convert offers text recognition for the selected PDF", async () => {
  await open("convert");
  await add(A, B);
  await pick(/^Split/);
  await click("a.pdf");
  await click("Recognize text?");
  expect(screen.getByRole("status", { name: "" }).textContent).toBe(A);
});
