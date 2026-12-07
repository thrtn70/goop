import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ImagePage from "@/pages/ImagePage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), image: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, image: { ...real.api.image, run: mocks.image } } };
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.image.mockResolvedValue("job");
  mocks.save.mockResolvedValue("/out.jpg");
});
afterEach(() => { cleanup(); resetWorkspaceDrafts(); });

function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  return { promise, resolve };
}

const page = () => render(<MemoryRouter><ImagePage /></MemoryRouter>);
async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(screen.getByRole("button", { name: "Pick images…" }));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}
const chooseOperation = (name: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`) }));
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const width = () => (screen.getByLabelText(/Width/) as HTMLInputElement).value;
const quality = () => (screen.getByRole("slider") as HTMLInputElement).value;

it("keeps an unfinished Rotate draft when Recompress on the same image is accepted, clearing only Recompress", async () => {
  page();
  await add("/a.jpg");
  fireEvent.click(screen.getByRole("button", { name: "180°" }));
  await add("/b.jpg");
  fireEvent.change(screen.getByRole("slider"), { target: { value: "40" } });
  mocks.open.mockResolvedValueOnce("/output");
  fireEvent.click(screen.getByRole("button", { name: "Recompress 2 images" }));
  await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());
  expect(screen.queryByRole("button", { name: "Remove b.jpg" })).toBeNull();

  await add("/a.jpg", "/b.jpg");
  expect(quality()).toBe("75");
  fireEvent.click(screen.getByRole("button", { name: "Remove b.jpg" }));
  chooseOperation("Rotate");
  expect(pressed("180°")).toBe("true");
});

it("keeps an unfinished Resize draft when Rotate on the same image is accepted, clearing only Rotate", async () => {
  page();
  await add("/a.jpg");
  chooseOperation("Resize");
  fireEvent.change(screen.getByLabelText(/Width/), { target: { value: "987" } });
  chooseOperation("Rotate");
  fireEvent.click(screen.getByRole("button", { name: "180°" }));
  fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
  await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());

  await add("/a.jpg");
  expect(pressed("90° CW")).toBe("true");
  chooseOperation("Resize");
  expect(width()).toBe("987");
});

it("still clears every draft for an image the user removes", async () => {
  page();
  await add("/a.jpg");
  chooseOperation("Resize");
  fireEvent.change(screen.getByLabelText(/Width/), { target: { value: "987" } });
  chooseOperation("Rotate");
  fireEvent.click(screen.getByRole("button", { name: "180°" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove a.jpg" }));

  await add("/a.jpg");
  expect(pressed("90° CW")).toBe("true");
  chooseOperation("Resize");
  expect(width()).not.toBe("987");
});

it("an older Rotate completion keeps a newer Rotate edit and the image", async () => {
  const request = deferred();
  mocks.image.mockReturnValue(request.promise);
  const first = page();
  await add("/a.jpg");
  fireEvent.click(screen.getByRole("button", { name: "180°" }));
  fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
  await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
  first.unmount();
  page();
  fireEvent.click(screen.getByRole("button", { name: "90° CCW" }));
  await act(async () => request.resolve("job"));
  expect(pressed("90° CCW")).toBe("true");
  expect(screen.getByRole("button", { name: "Remove a.jpg" })).toBeTruthy();
});
