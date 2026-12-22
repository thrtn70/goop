import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import MetadataPage from "@/pages/MetadataPage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";
import { memoryStorage } from "@/test/memoryStorage";

type Drop = (event: { payload: { type: "drop"; paths: string[] } }) => void;
const mocks = vi.hoisted(() => ({ drop: null as Drop | null, open: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: async (callback: Drop) => { mocks.drop = callback; return () => {}; },
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: vi.fn() }));
vi.mock("@/features/metadata/MetadataEditorFlow", () => ({ default: () => null }));

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => { cleanup(); resetWorkspaceDrafts(); mocks.drop = null; vi.unstubAllGlobals(); });

const drop = (...paths: string[]) => act(() => mocks.drop?.({ payload: { type: "drop", paths } }));
const note = () => screen.getByRole("status", { name: "Dropped files" });
const listed = () => screen.queryAllByRole("button", { name: /^Remove / }).map(button => button.getAttribute("aria-label"));
async function page() {
  render(<MemoryRouter><MetadataPage /></MemoryRouter>);
  await waitFor(() => expect(mocks.drop).not.toBeNull());
}

it("adds the readable files from a mixed drop and names the ones it skipped", async () => {
  await page();
  drop("/song.mp3", "/notes.txt");
  expect(listed()).toEqual(["Remove song.mp3"]);
  expect(note().textContent).toContain("Skipped 1 file Metadata can't read");
  expect(within(note()).getByText("notes.txt")).toBeTruthy();
});

it("names an unsupported drop and keeps the files already listed", async () => {
  await page();
  drop("/song.mp3");
  drop("/notes.txt", "/Users/me/meeting\\plan.docx");
  expect(listed()).toEqual(["Remove song.mp3"]);
  expect(note().textContent).toContain("Skipped 2 files Metadata can't read");
  expect(within(note()).getByText("meeting\\plan.docx")).toBeTruthy();
});

it("clears the note after a drop with nothing to skip", async () => {
  await page();
  drop("/notes.txt");
  expect(note().textContent).toContain("notes.txt");
  drop("/song.mp3");
  expect(note().textContent).toBe("");
});

it("clears the note with the list", async () => {
  await page();
  drop("/song.mp3", "/notes.txt");
  expect(note().textContent).toContain("notes.txt");
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(listed()).toEqual([]);
  expect(note().textContent).toBe("");
});

it("names picked files it can't read", async () => {
  await page();
  mocks.open.mockResolvedValueOnce(["/song.mp3", "/notes.txt"]);
  fireEvent.click(screen.getByRole("button", { name: "Pick files…" }));
  await waitFor(() => expect(note().textContent).toContain("notes.txt"));
  expect(listed()).toEqual(["Remove song.mp3"]);
});

it("opens the skipped names past the tenth and clears them with the list", async () => {
  await page();
  drop("/song.mp3", ...Array.from({ length: 12 }, (_, i) => `/note${i}.txt`));
  const more = screen.getByText("2 more skipped files");
  fireEvent.click(more);
  expect(more.closest("details")?.open).toBe(true);
  expect(Array.from(more.closest("details")?.querySelectorAll("li") ?? [], item => item.textContent)).toEqual(["note10.txt", "note11.txt"]);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.queryByText("2 more skipped files")).toBeNull();
});
