import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ImagePage from "@/pages/ImagePage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), image: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  convertFileSrc: (path: string) => `asset://${path}`,
}));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, image: { ...real.api.image, run: mocks.image } } };
});

const TALL_BOX = 384;
const LOW_BOX = 256;
let boxHeight: number;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.image.mockResolvedValue("job");
  mocks.save.mockResolvedValue("/out.jpg");
  boxHeight = TALL_BOX;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly notify: () => void) {}
    observe() { this.notify(); }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, boxHeight));
});
afterEach(() => {
  cleanup();
  resetWorkspaceDrafts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });
const select = (name: string) => fireEvent.click(button(`Select ${name}`));
const choose = (name: string) =>
  fireEvent.click(within(screen.getByRole("group", { name: "Image operation" })).getByRole("button", { name }));
const picture = () => document.querySelector<HTMLImageElement>("img.reactEasyCrop_Image")!;
async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(button("Add images"));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}
async function cropPage(...paths: string[]) {
  render(<MemoryRouter><ImagePage /></MemoryRouter>);
  await add(...paths);
  choose("Crop");
}
function load(image: HTMLImageElement) {
  Object.defineProperties(image, {
    naturalWidth: { value: 4000 }, naturalHeight: { value: 3000 },
    offsetWidth: { value: 400 }, offsetHeight: { value: 300 },
  });
  fireEvent.load(image);
}
async function zoomAndDrag() {
  fireEvent.change(screen.getByRole("slider", { name: /Zoom/ }), { target: { value: "2" } });
  fireEvent.mouseDown(screen.getByTestId("cropper"), { clientX: 400, clientY: 192 });
  fireEvent.mouseMove(document, { clientX: 500, clientY: 192 });
  await waitFor(() => expect(picture().style.transform).toContain("translate(100px"));
  fireEvent.mouseUp(document);
}
function expectNothingToCrop() {
  expect(button("Adjust the crop")).toHaveProperty("disabled", true);
  expect(screen.getByText("1 of 2 images · Crop")).toBeTruthy();
}

describe("the part a crop keeps", () => {
  it("is measured again when the image is opened in a box of another size", async () => {
    await cropPage("/a.jpg", "/b.jpg");
    load(picture());
    await zoomAndDrag();
    expect(button("Crop to 2000×1500")).toHaveProperty("disabled", false);

    select("a.jpg");
    boxHeight = LOW_BOX;
    select("b.jpg");
    expectNothingToCrop();

    load(picture());
    expect(screen.getByRole("slider", { name: /Zoom/ })).toHaveProperty("value", "2");
    fireEvent.click(button("Crop to 2000×1500"));
    await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
    expect(mocks.image.mock.lastCall![0]).toMatchObject({ rect: { x: 414, y: 750, width: 2000, height: 1500 } });
  });

  it("stays the same when the image is clicked again while its picture loads", async () => {
    await cropPage("/a.jpg", "/b.jpg");
    load(picture());
    await zoomAndDrag();
    select("a.jpg");
    select("b.jpg");
    select("b.jpg");

    load(picture());
    fireEvent.click(button("Crop to 2000×1500"));
    await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
    expect(mocks.image.mock.lastCall![0]).toMatchObject({ rect: { x: 609, y: 750, width: 2000, height: 1500 } });
  });

  it("is measured again after another operation", async () => {
    await cropPage("/a.jpg", "/b.jpg");
    load(picture());
    expect(button("Crop to 4000×3000")).toHaveProperty("disabled", false);
    choose("Rotate");
    choose("Crop");
    expectNothingToCrop();
  });

  it("is unknown when the picture can't be shown again", async () => {
    await cropPage("/a.jpg", "/b.jpg");
    load(picture());
    select("a.jpg");
    select("b.jpg");
    fireEvent.error(picture());
    expect(screen.getByText("This image can't be shown here, so it can't be cropped.")).toBeTruthy();
    expectNothingToCrop();
  });

  it("is unknown when the picture loads after its image was left", async () => {
    await cropPage("/a.jpg", "/b.jpg");
    const late = picture();
    select("a.jpg");
    load(late);
    select("b.jpg");
    expectNothingToCrop();
  });

  it("is known at once for a picture that is already loaded", async () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(4000);
    vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(3000);
    await cropPage("/a.jpg", "/b.jpg");
    expect(button("Crop to 4000×3000")).toHaveProperty("disabled", false);
    select("a.jpg");
    select("b.jpg");
    expect(button("Crop to 4000×3000")).toHaveProperty("disabled", false);
  });
});

it("offers PNG for a cropped photo in a format Goop can only open", async () => {
  await cropPage("/phone.heic");
  load(picture());
  expect(screen.getByText("1 image · Crop to 4000 × 3000 px · PNG")).toBeTruthy();
  fireEvent.click(button("Crop to 4000×3000"));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ defaultPath: "phone-cropped.png", title: "Save cropped image" }));
});

describe("the crop box above a long list", () => {
  /** Tells how often the box was brought into view since the call. */
  function watchBox() {
    let reveals = 0;
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      if (this.contains(picture())) reveals += 1;
    });
    return () => reveals;
  }

  it("comes into view when Crop is chosen", async () => {
    render(<MemoryRouter><ImagePage /></MemoryRouter>);
    await add("/a.jpg", "/b.jpg");
    const reveals = watchBox();
    choose("Crop");
    expect(reveals()).toBe(1);
  });

  it("comes into view when a row is clicked, even the chosen one, and leaves the focus there", async () => {
    await cropPage("/a.jpg", "/b.jpg");
    const reveals = watchBox();
    button("Select a.jpg").focus();
    select("a.jpg");
    expect(reveals()).toBe(1);
    select("a.jpg");
    expect(reveals()).toBe(2);
    expect(document.activeElement).toBe(button("Select a.jpg"));
  });

  it("comes into view for an added image, not for a repeated one", async () => {
    await cropPage("/a.jpg");
    const reveals = watchBox();
    await add("/b.jpg");
    expect(reveals()).toBe(1);
    await add("/a.jpg");
    await screen.findByText("1 image was already added.");
    expect(reveals()).toBe(1);
  });

  it("can be left where scrolling returns a promise, as newer browsers do", async () => {
    await cropPage("/a.jpg");
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => Promise.resolve());
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    select("a.jpg");
    expect(() => cleanup()).not.toThrow();
    expect(errors).not.toHaveBeenCalled();
  });

  it("stays where it is when an image is removed or finished", async () => {
    await cropPage("/a.jpg", "/b.jpg", "/c.jpg");
    const reveals = watchBox();
    fireEvent.click(button("Remove c.jpg"));
    load(picture());
    fireEvent.click(button("Crop to 4000×3000"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove b.jpg" })).toBeNull());
    expect(picture().src).toBe("asset:///a.jpg");
    expect(reveals()).toBe(0);
  });
});
