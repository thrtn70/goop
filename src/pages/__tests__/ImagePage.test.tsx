import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ImagePage from "@/pages/ImagePage";
import { resetWorkspaceDrafts, useWorkspaceDraftEntries } from "@/store/workspaceDrafts";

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
  fireEvent.click(screen.getByRole("button", { name: "Add images" }));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}
const operation = (name: string) => within(screen.getByRole("group", { name: "Image operation" })).getByRole("button", { name: new RegExp(`^${name}`) });
const chooseOperation = (name: string) => fireEvent.click(operation(name));
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const width = () => (screen.getByLabelText(/Width/) as HTMLInputElement).value;
const quality = () => (screen.getByRole("slider") as HTMLInputElement).value;
const selectImage = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Select ${name}` }));
const operationPressed = (name: string) => operation(name).getAttribute("aria-pressed");

it("keeps Crop chosen when a second image is added, and crops the newly added image", async () => {
  const rendered = page();
  await add("/a.jpg");
  chooseOperation("Crop");
  await add("/b.jpg");
  expect(operationPressed("Crop")).toBe("true");
  expect(pressed("Select b.jpg")).toBe("true");
  expect(rendered.container.querySelector("img")?.getAttribute("src")).toBe("asset:///b.jpg");
  expect(screen.getByText(/Applies to b\.jpg/)).toBeTruthy();
});

it("rotates only the selected image and keeps the other loaded", async () => {
  page();
  await add("/a.jpg", "/b.jpg");
  expect(operationPressed("Rotate")).toBe("true");
  selectImage("a.jpg");
  fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
  await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
  expect(mocks.image.mock.calls[0][0]).toMatchObject({ kind: "rotate", input: "/a.jpg" });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());
  expect(screen.getByRole("button", { name: "Remove b.jpg" })).toBeTruthy();
  expect(pressed("Select b.jpg")).toBe("true");
});

it("switching the selected image restores that image's own draft", async () => {
  page();
  await add("/a.jpg");
  fireEvent.click(screen.getByRole("button", { name: "180°" }));
  await add("/b.jpg");
  expect(pressed("90° CW")).toBe("true");
  selectImage("a.jpg");
  expect(pressed("180°")).toBe("true");
});

it("Recompress acts on every loaded image only when chosen", async () => {
  page();
  await add("/a.jpg", "/b.jpg");
  expect(screen.queryByRole("button", { name: "Recompress 2 images" })).toBeNull();
  chooseOperation("Recompress");
  expect(screen.getByRole("button", { name: "Recompress 2 images" })).toBeTruthy();
  expect(screen.getByText(/Applies to all 2 images/)).toBeTruthy();
});

it("removing the selected image selects the last remaining one", async () => {
  page();
  await add("/a.jpg", "/b.jpg", "/c.jpg");
  selectImage("b.jpg");
  fireEvent.click(screen.getByRole("button", { name: "Remove b.jpg" }));
  expect(pressed("Select c.jpg")).toBe("true");
});

it("keeps an unfinished Rotate draft when Recompress on the same image is accepted, clearing only Recompress", async () => {
  page();
  await add("/a.jpg");
  fireEvent.click(screen.getByRole("button", { name: "180°" }));
  await add("/b.jpg");
  chooseOperation("Recompress");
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

it("finishing Recompress on one image keeps the Recompress draft of a larger set that includes it", async () => {
  page();
  await add("/a.jpg", "/b.jpg");
  chooseOperation("Recompress");
  fireEvent.change(screen.getByRole("slider"), { target: { value: "40" } });
  await add("/c.jpg");
  mocks.open.mockResolvedValueOnce("/output");
  fireEvent.click(screen.getByRole("button", { name: "Recompress 3 images" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());

  await add("/a.jpg");
  mocks.open.mockResolvedValueOnce("/output");
  fireEvent.click(screen.getByRole("button", { name: "Recompress 1 image" }));
  await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());

  await add("/a.jpg", "/b.jpg");
  expect(quality()).toBe("40");
});

it("drops untouched defaults of other operations for a finished image, keeping edited ones", async () => {
  const entries = renderHook(() => useWorkspaceDraftEntries());
  page();
  await add("/a.jpg");
  chooseOperation("Resize");
  fireEvent.change(screen.getByLabelText(/Width/), { target: { value: "987" } });
  chooseOperation("Watermark");
  chooseOperation("App icon");
  chooseOperation("Rotate");
  fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());

  const kept = Object.keys(entries.result.current).filter(key => (JSON.parse(key) as string[]).includes("/a.jpg"));
  expect(kept).toEqual([JSON.stringify(["image", "source", "/a.jpg", "ImageResizeFlow.width"])]);
  await add("/a.jpg");
  chooseOperation("Resize");
  expect(width()).toBe("987");
});

it("never saves untouched defaults, so they cannot fill draft storage, and saves the emptied list after finishing", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const saved = Object.fromEntries(Array.from({ length: 495 }, (_, i) => [JSON.stringify(["image", "source", `/${i}.png`, "ImageRotateFlow.degrees"]), { value: "cw180" }]));
  const values = new Map([[v2Key, JSON.stringify({ version: 2, entries: saved })]]);
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => { values.set(storageKey, value); },
    removeItem: (storageKey: string) => { values.delete(storageKey); },
  });
  vi.resetModules();
  try {
    const drafts = await import("@/store/workspaceDrafts");
    const { default: FreshImagePage } = await import("@/pages/ImagePage");
    const persistence = renderHook(() => drafts.useDraftPersistence());
    render(<MemoryRouter><FreshImagePage /></MemoryRouter>);
    await add("/a.jpg");
    chooseOperation("Resize");
    chooseOperation("Rotate");
    expect(persistence.result.current.kind).toBe("ok");
    fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());

    expect(persistence.result.current.kind).toBe("ok");
    const stored = (JSON.parse(values.get(v2Key) ?? "{}") as { entries: Record<string, { value: unknown }> }).entries;
    expect(stored[JSON.stringify(["image", "ImagePage.files"])]).toEqual({ value: [] });
    expect(Object.keys(stored).filter(key => key.includes("/a.jpg"))).toEqual([]);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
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

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  convertFileSrc: (path: string) => `asset://${path}`,
}));

it("an untouched Crop preview saves nothing for the image, so finishing Rotate leaves no draft for it", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const saved = Object.fromEntries(Array.from({ length: 498 }, (_, i) => [JSON.stringify(["image", "source", `/${i}.png`, "ImageRotateFlow.degrees"]), { value: "cw180" }]));
  const values = new Map([[v2Key, JSON.stringify({ version: 2, entries: saved })]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 600));
  vi.resetModules();
  try {
    const drafts = await import("@/store/workspaceDrafts");
    const { default: FreshImagePage } = await import("@/pages/ImagePage");
    const persistence = renderHook(() => drafts.useDraftPersistence());
    const entries = renderHook(() => drafts.useWorkspaceDraftEntries());
    const rendered = render(<MemoryRouter><FreshImagePage /></MemoryRouter>);
    await add("/a.jpg");
    chooseOperation("Crop");
    const preview = rendered.container.querySelector("img");
    expect(preview).not.toBeNull();
    Object.defineProperties(preview!, {
      naturalWidth: { value: 800 }, naturalHeight: { value: 600 },
      offsetWidth: { value: 800 }, offsetHeight: { value: 600 },
    });
    fireEvent.load(preview!);
    expect(await screen.findByRole("button", { name: /Crop to/ })).toHaveProperty("disabled", false);
    const editedForA = () => Object.keys(entries.result.current).filter(key => key.includes("/a.jpg") && !key.includes("ImageCropFlow.error"));
    expect(Object.keys(entries.result.current).filter(key => key.includes("ImageCropFlow.rect"))).toEqual([]);

    chooseOperation("Rotate");
    expect(persistence.result.current.kind).toBe("ok");
    fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());

    expect(persistence.result.current.kind).toBe("ok");
    expect(editedForA()).toEqual([]);
    const stored = (JSON.parse(values.get(v2Key) ?? "{}") as { entries: Record<string, { value: unknown }> }).entries;
    expect(stored[JSON.stringify(["image", "ImagePage.files"])]).toEqual({ value: [] });
    expect(Object.keys(stored).filter(key => key.includes("/a.jpg"))).toEqual([]);
  } finally {
    bounds.mockRestore();
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("after a restart, finishing Rotate leaves no untouched form for the image but keeps a Resize edit, even one back to the default", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  const savedForA = () => Object.keys((JSON.parse(values.get(v2Key)!) as { entries: Record<string, unknown> }).entries).filter(key => key.includes("/a.jpg"));
  const widthKey = JSON.stringify(["image", "source", "/a.jpg", "ImageResizeFlow.width"]);
  try {
    vi.resetModules();
    const { default: First } = await import("@/pages/ImagePage");
    const first = render(<MemoryRouter><First /></MemoryRouter>);
    await add("/a.jpg");
    chooseOperation("Watermark");
    chooseOperation("Resize");
    const original = width();
    expect(original).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Width/), { target: { value: "987" } });
    fireEvent.change(screen.getByLabelText(/Width/), { target: { value: original } });
    first.unmount();
    expect(savedForA()).toEqual([widthKey]);

    vi.resetModules();
    const { default: Second } = await import("@/pages/ImagePage");
    render(<MemoryRouter><Second /></MemoryRouter>);
    await screen.findByRole("button", { name: "Remove a.jpg" });
    chooseOperation("Rotate");
    fireEvent.click(screen.getByRole("button", { name: "Rotate image" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull());
    expect(savedForA()).toEqual([widthKey]);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("an Image draft saved before selection existed restores with its operation and the newest image selected", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const saved = {
    [JSON.stringify(["image", "ImagePage.files"])]: { value: ["/a.jpg", "/b.jpg"] },
    [JSON.stringify(["image", "ImagePage.op"])]: { value: "crop" },
  };
  const values = new Map([[v2Key, JSON.stringify({ version: 2, entries: saved })]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  vi.resetModules();
  try {
    const { default: FreshImagePage } = await import("@/pages/ImagePage");
    render(<MemoryRouter><FreshImagePage /></MemoryRouter>);
    await screen.findByRole("button", { name: "Remove b.jpg" });
    expect(operationPressed("Crop")).toBe("true");
    expect(pressed("Select b.jpg")).toBe("true");
    expect(pressed("Select a.jpg")).toBe("false");
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

function stubDrafts(entries: Record<string, { value: unknown }>) {
  const v2Key = "goop.workspace-drafts.v2";
  const values = new Map([[v2Key, JSON.stringify({ version: 2, entries })]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  return () => (JSON.parse(values.get(v2Key) ?? "{}") as { entries: Record<string, { value: unknown }> }).entries;
}

it("visiting Image and choosing an image saves no selection, so older Goop versions still read the drafts", async () => {
  const stored = stubDrafts({ [JSON.stringify(["convert", "PdfFlow.op"])]: { value: "split" } });
  vi.resetModules();
  try {
    const { default: FreshImagePage } = await import("@/pages/ImagePage");
    render(<MemoryRouter><FreshImagePage /></MemoryRouter>);
    await add("/a.jpg", "/b.jpg");
    selectImage("a.jpg");
    expect(Object.keys(stored()).filter(key => key.includes("ImagePage.selected"))).toEqual([]);
    expect(stored()[JSON.stringify(["convert", "PdfFlow.op"])]).toEqual({ value: "split" });
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("a full saved workspace still saves a changed Image operation", async () => {
  const opKey = JSON.stringify(["image", "ImagePage.op"]);
  const stored = stubDrafts({
    [JSON.stringify(["image", "ImagePage.files"])]: { value: ["/a.jpg"] },
    [opKey]: { value: "rotate" },
    ...Object.fromEntries(Array.from({ length: 498 }, (_, i) => [JSON.stringify(["image", "source", `/draft-${i}.jpg`, "ImageRotateFlow.degrees"]), { value: "cw180" }])),
  });
  vi.resetModules();
  try {
    const drafts = await import("@/store/workspaceDrafts");
    const { default: FreshImagePage } = await import("@/pages/ImagePage");
    const persistence = renderHook(() => drafts.useDraftPersistence());
    render(<MemoryRouter><FreshImagePage /></MemoryRouter>);
    await screen.findByRole("button", { name: "Remove a.jpg" });
    chooseOperation("Resize");
    expect(stored()[opKey]).toEqual({ value: "resize" });
    expect(persistence.result.current.kind).toBe("ok");
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("the chosen image stays chosen when Image is left and opened again", async () => {
  const first = page();
  await add("/a.jpg", "/b.jpg");
  selectImage("a.jpg");
  first.unmount();
  page();
  expect(pressed("Select a.jpg")).toBe("true");
  expect(screen.getByText("Applies to a.jpg")).toBeTruthy();
});

it("images with the same name show their full paths in the list and the scope", async () => {
  page();
  mocks.open.mockResolvedValueOnce(["/photos/export.jpg", "/downloads/export.jpg"]);
  fireEvent.click(screen.getByRole("button", { name: "Add images" }));
  await screen.findByRole("button", { name: "Select /downloads/export.jpg" });
  expect(screen.getByText("Applies to /downloads/export.jpg")).toBeTruthy();
  selectImage("/photos/export.jpg");
  expect(pressed("Select /photos/export.jpg")).toBe("true");
  expect(screen.getByText("Applies to /photos/export.jpg")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove /photos/export.jpg" })).toBeTruthy();
});
