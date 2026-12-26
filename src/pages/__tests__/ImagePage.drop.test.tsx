import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  expect(note().textContent).toContain("Skipped 2 files Image Workshop can't read");
  expect(within(note()).getByText("b.txt")).toBeTruthy();
  expect(within(note()).getByText("clip.mov")).toBeTruthy();
});

it("names an unsupported drop and keeps the images, choice and operation", async () => {
  await page();
  drop("/a.png", "/b.png");
  fireEvent.click(screen.getByRole("button", { name: "Select a.png" }));
  fireEvent.click(screen.getByRole("button", { name: /^Resize/ }));
  drop("/notes.txt");
  expect(note().textContent).toContain("Skipped 1 file Image Workshop can't read");
  expect(within(note()).getByText("notes.txt")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  expect(pressed("Select a.png")).toBe("true");
  expect(screen.getByRole("button", { name: /^Resize/, pressed: true })).toBeTruthy();
});

it("clears the note after a drop with nothing to skip", async () => {
  await page();
  drop("/b.txt");
  expect(note().textContent).toContain("b.txt");
  drop("/a.png");
  expect(note().textContent).toBe("");
});

it("names picked files it can't read", async () => {
  await page();
  dialog.open.mockResolvedValueOnce(["/a.png", "/b.txt"]);
  fireEvent.click(screen.getByRole("button", { name: "Add images" }));
  await waitFor(() => expect(note().textContent).toContain("b.txt"));
  expect(pressed("Select a.png")).toBe("true");
});

it("announces the same skipped drop again", async () => {
  await page();
  drop("/b.txt");
  const first = note().firstElementChild;
  expect(first).not.toBeNull();
  drop("/b.txt");
  expect(note().firstElementChild).not.toBe(first);
  expect(note().textContent).toContain("b.txt");
});

it("lists ten skipped names and opens the rest on request", async () => {
  await page();
  const names = Array.from({ length: 12 }, (_, i) => `note${i}.txt`);
  drop(...names.map(name => `/${name}`));
  expect(note().textContent).toContain("Skipped 12 files");
  expect(within(note()).getAllByRole("listitem").map(item => item.textContent)).toEqual(names.slice(0, 10));
  const more = screen.getByText("2 more skipped files");
  const rest = more.closest("details");
  expect(more.tagName).toBe("SUMMARY");
  expect(rest?.open).toBe(false);
  fireEvent.click(more);
  expect(rest?.open).toBe(true);
  expect(Array.from(rest?.querySelectorAll("li") ?? [], item => item.textContent)).toEqual(["note10.txt", "note11.txt"]);
});

it("closes the opened names on the next drop and drops them with the note", async () => {
  await page();
  const many = Array.from({ length: 11 }, (_, i) => `/note${i}.txt`);
  drop(...many);
  fireEvent.click(screen.getByText("1 more skipped file"));
  drop(...many);
  expect(screen.getByText("1 more skipped file").closest("details")?.open).toBe(false);
  drop("/a.png");
  expect(screen.queryByText("1 more skipped file")).toBeNull();
});

it("offers nothing to open for ten skipped names", async () => {
  await page();
  drop(...Array.from({ length: 10 }, (_, i) => `/note${i}.txt`));
  expect(within(note()).getAllByRole("listitem")).toHaveLength(10);
  expect(screen.queryByText(/more skipped/)).toBeNull();
});

it("says an image was already added and changes nothing else", async () => {
  await page();
  drop("/a.png", "/b.png");
  fireEvent.click(screen.getByRole("button", { name: "Select a.png" }));
  drop("/b.png");
  expect(note().textContent).toBe("1 image was already added.");
  expect(within(note()).queryByRole("listitem")).toBeNull();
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
  expect(within(note()).getAllByRole("listitem").map(item => item.textContent)).toEqual(["b.txt"]);
});
