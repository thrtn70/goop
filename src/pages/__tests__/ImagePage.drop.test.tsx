import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ImagePage from "@/pages/ImagePage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";

type Drop = (event: { payload: { type: "drop"; paths: string[] } }) => void;
const receiver = vi.hoisted(() => ({ drop: null as Drop | null }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: async (callback: Drop) => { receiver.drop = callback; return () => {}; },
  }),
}));
const dialog = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: dialog.open, save: vi.fn() }));

afterEach(() => { cleanup(); resetWorkspaceDrafts(); receiver.drop = null; });

const drop = (...paths: string[]) => act(() => receiver.drop?.({ payload: { type: "drop", paths } }));
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const note = () => screen.getByRole("status", { name: "Dropped files" });
const names = () => screen.queryByText(/^File names?$/)?.closest("details") ?? null;
const skipped = () => Array.from(names()?.querySelectorAll("li") ?? [], item => item.textContent);
async function page() {
  render(<MemoryRouter><ImagePage /></MemoryRouter>);
  await waitFor(() => expect(receiver.drop).not.toBeNull());
}

it("dropping an already-loaded image keeps the chosen image", async () => {
  render(<MemoryRouter><ImagePage /></MemoryRouter>);
  await waitFor(() => expect(receiver.drop).not.toBeNull());
  drop("/a.jpg", "/b.jpg");
  fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
  drop("/b.jpg");
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  expect(pressed("Select a.jpg")).toBe("true");
});

it("dropping a new image selects it", async () => {
  render(<MemoryRouter><ImagePage /></MemoryRouter>);
  await waitFor(() => expect(receiver.drop).not.toBeNull());
  drop("/a.jpg");
  drop("/b.jpg");
  fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
  drop("/c.jpg");
  expect(pressed("Select c.jpg")).toBe("true");
});

it("adds the images from a mixed drop and names the files it skipped", async () => {
  await page();
  drop("/a.png", "/b.txt", "/Users/me/clip.mov");
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(1);
  expect(pressed("Select a.png")).toBe("true");
  expect(note().textContent).toBe("Skipped 2 files Image Workshop can't read");
  expect(skipped()).toEqual(["b.txt", "clip.mov"]);
});

it("names an unsupported drop and keeps the images, choice and operation", async () => {
  await page();
  drop("/a.png", "/b.png");
  fireEvent.click(screen.getByRole("button", { name: "Select a.png" }));
  fireEvent.click(screen.getByRole("button", { name: /^Resize/ }));
  drop("/notes.txt");
  expect(note().textContent).toBe("Skipped 1 file Image Workshop can't read");
  expect(skipped()).toEqual(["notes.txt"]);
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  expect(pressed("Select a.png")).toBe("true");
  expect(screen.getByRole("button", { name: /^Resize/, pressed: true })).toBeTruthy();
});

it("clears the note after a drop with nothing to skip", async () => {
  await page();
  drop("/b.txt");
  expect(skipped()).toEqual(["b.txt"]);
  drop("/a.png");
  expect(note().textContent).toBe("");
  expect(names()).toBeNull();
});

it("names picked files it can't read", async () => {
  await page();
  dialog.open.mockResolvedValueOnce(["/a.png", "/b.txt"]);
  fireEvent.click(screen.getByRole("button", { name: "Add images" }));
  await waitFor(() => expect(skipped()).toEqual(["b.txt"]));
  expect(pressed("Select a.png")).toBe("true");
});

it("announces the same skipped drop again", async () => {
  await page();
  drop("/b.txt");
  const first = note().firstElementChild;
  expect(first).not.toBeNull();
  drop("/b.txt");
  expect(note().firstElementChild).not.toBe(first);
  expect(note().textContent).toBe("Skipped 1 file Image Workshop can't read");
});

it("keeps the note and its names above a long list, outside the part that scrolls", async () => {
  await page();
  drop(...Array.from({ length: 20 }, (_, i) => `/photo${i}.png`));
  drop("/photo0.png", "/b.txt");
  const scroll = document.querySelector(".workspace-source-scroll");
  expect(scroll?.contains(screen.getByRole("button", { name: "Select photo19.png" }))).toBe(true);
  for (const part of [note(), names()]) {
    expect(scroll!.contains(part)).toBe(false);
    expect(part!.compareDocumentPosition(scroll!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

it("opens every skipped name on request, in a list the keyboard can scroll", async () => {
  await page();
  const all = Array.from({ length: 12 }, (_, i) => `note${i}.txt`);
  drop(...all.map(name => `/${name}`));
  expect(note().textContent).toBe("Skipped 12 files Image Workshop can't read");
  const toggle = screen.getByText("File names");
  expect(toggle.tagName).toBe("SUMMARY");
  expect(names()?.open).toBe(false);
  fireEvent.click(toggle);
  expect(names()?.open).toBe(true);
  expect(skipped()).toEqual(all);
  expect(screen.getByRole("list", { name: "Skipped files" }).tabIndex).toBe(0);
});

it("closes the opened names on the next drop and drops them with the note", async () => {
  await page();
  drop("/b.txt");
  fireEvent.click(screen.getByText("File name"));
  expect(names()?.open).toBe(true);
  drop("/b.txt");
  expect(names()?.open).toBe(false);
  drop("/a.png");
  expect(names()).toBeNull();
});

it("says an image was already added and changes nothing else", async () => {
  await page();
  drop("/a.png", "/b.png");
  fireEvent.click(screen.getByRole("button", { name: "Select a.png" }));
  drop("/b.png");
  expect(note().textContent).toBe("1 image was already added.");
  expect(names()).toBeNull();
  drop("/a.png", "/b.png");
  expect(note().textContent).toBe("2 images were already added.");
  expect(screen.getAllByRole("button", { name: /^Select / })).toHaveLength(2);
  expect(pressed("Select a.png")).toBe("true");
});

it("adds the new images from a drop that repeats some", async () => {
  await page();
  drop("/a.png");
  drop("/a.png", "/b.png");
  expect(note().textContent).toBe("1 image was already added.");
  expect(pressed("Select b.png")).toBe("true");
});

it("mentions repeats next to the files it skipped", async () => {
  await page();
  drop("/a.png");
  drop("/a.png", "/b.txt");
  expect(note().textContent).toContain("Skipped 1 file Image Workshop can't read");
  expect(note().textContent).toContain("1 image was already added.");
  expect(skipped()).toEqual(["b.txt"]);
});
