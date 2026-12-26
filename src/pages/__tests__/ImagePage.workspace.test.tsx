import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ImagePage from "@/pages/ImagePage";
import { useAppStore } from "@/store/appStore";
import { resetWorkspaceDrafts, useWorkspaceDraftState, WorkspaceDraftProvider } from "@/store/workspaceDrafts";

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

beforeEach(() => {
  vi.resetAllMocks();
  mocks.image.mockResolvedValue("job");
  mocks.save.mockResolvedValue("/out.jpg");
});
afterEach(() => {
  cleanup();
  resetWorkspaceDrafts();
  useAppStore.setState({ pendingFilePicker: 0 });
});

const page = (route = "/image") => render(<MemoryRouter initialEntries={[route]}><ImagePage /></MemoryRouter>);
const button = (name: string) => screen.getByRole("button", { name });
const inspector = () => within(screen.getByRole("complementary", { name: "Operation" }));
const operation = (name: string) => within(screen.getByRole("group", { name: "Image operation" })).getByRole("button", { name });
const choose = (name: string) => fireEvent.click(operation(name));
const pressed = (name: string) => button(name).getAttribute("aria-pressed");
/** Changes a setting from its default and leaves it behind, as an earlier session would. */
function leave<T>(slot: string, initial: T, value: T, scope: string[] = []) {
  const earlier = renderHook(() => useWorkspaceDraftState<T>(slot, initial), {
    wrapper: ({ children }) => <WorkspaceDraftProvider tool="image" scope={scope}>{children}</WorkspaceDraftProvider>,
  });
  act(() => earlier.result.current[1](value));
  earlier.unmount();
}
const remove = (name: string) => { button(`Remove ${name}`).focus(); fireEvent.click(button(`Remove ${name}`)); };
async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(button("Add images"));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

describe("the shared layout", () => {
  it("starts empty with nothing to run", () => {
    page();
    expect(screen.getByRole("heading", { level: 2, name: "Image Workshop" })).toBeTruthy();
    expect(button("Add images")).toBeTruthy();
    expect(button("Pick from your computer")).toBeTruthy();
    expect(inspector().getByText("Select an image to get started.")).toBeTruthy();
    expect(inspector().getByText("Add images or drop them into the list.")).toBeTruthy();
    expect(inspector().queryAllByRole("button")).toEqual([]);
    expect(screen.getByText("No images yet")).toBeTruthy();
    expect(screen.queryByText(/Choose a destination/)).toBeNull();
  });

  it("lists each image with its format and the image being edited", async () => {
    page();
    await add("/a.jpeg", "/b.PNG");
    const list = within(screen.getByRole("region", { name: "Sources" }));
    expect(list.getByRole("button", { name: "Select a.jpeg", description: "JPEG image" })).toBeTruthy();
    expect(list.getByRole("button", { name: "Select b.PNG", description: "PNG image" })).toBeTruthy();
    expect(inspector().getByText("Editing b.PNG")).toBeTruthy();
    expect(inspector().getByText("Applies to b.PNG")).toBeTruthy();

    fireEvent.click(button("Select a.jpeg"));
    expect(inspector().getByText("Editing a.jpeg")).toBeTruthy();
    expect(inspector().getByText("Applies to a.jpeg")).toBeTruthy();

    choose("Recompress");
    expect(inspector().getByText("Editing a.jpeg")).toBeTruthy();
    expect(inspector().getByText("Applies to all 2 images")).toBeTruthy();
  });

  it("keeps the full path and the text recognition shortcut with the image being edited", async () => {
    page();
    mocks.open.mockResolvedValueOnce(["/photos/2026/a.jpg"]);
    fireEvent.click(button("Add images"));
    await screen.findByRole("button", { name: "Select a.jpg" });
    const path = inspector().getByText("Full path").closest("details");
    expect(path?.open).toBe(false);
    expect(path?.textContent).toContain("/photos/2026/a.jpg");
    expect(inspector().getByRole("button", { name: /Recognize text/ })).toBeTruthy();
  });

  it("keeps a very long name whole in the labels and the tooltips", async () => {
    const name = `${"long-name-".repeat(25)}.jpg`;
    page();
    await add(`/${name}`);
    expect(button(`Select ${name}`)).toBeTruthy();
    expect(inspector().getByText(`Editing ${name}`).getAttribute("title")).toBe(name);
    expect(inspector().getByText(`Applies to ${name}`).getAttribute("title")).toBe(name);
  });
});

describe("Cmd+O", () => {
  const pressCmdO = (token: number) => act(() => { useAppStore.setState({ pendingFilePicker: token }); });

  it("opens the image picker once per press", async () => {
    mocks.open.mockResolvedValueOnce(["/a.jpg"]).mockResolvedValueOnce(["/b.jpg"]);
    page();
    pressCmdO(1);
    expect(await screen.findByRole("button", { name: "Select a.jpg" })).toBeTruthy();
    cleanup();
    page();
    expect(mocks.open).toHaveBeenCalledTimes(1);
    pressCmdO(2);
    expect(await screen.findByRole("button", { name: "Select b.jpg" })).toBeTruthy();
    expect(mocks.open).toHaveBeenCalledTimes(2);
  });

  it("leaves the press to another tool that is on screen", () => {
    page("/convert");
    pressCmdO(1);
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("changes nothing when the picker is cancelled", async () => {
    page();
    await add("/a.jpg", "/b.jpg");
    fireEvent.click(button("Select a.jpg"));
    choose("Resize");
    mocks.open.mockResolvedValueOnce(null);
    pressCmdO(1);
    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
    expect(screen.getAllByRole("button", { name: /^Select / })).toHaveLength(2);
    expect(pressed("Select a.jpg")).toBe("true");
    expect(operation("Resize").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status", { name: "Dropped files" }).textContent).toBe("");
  });
});

describe("the list", () => {
  it("selects the next image when the chosen one is removed, or the one before the end", async () => {
    page();
    await add("/a.jpg", "/b.jpg", "/c.jpg");
    fireEvent.click(button("Select a.jpg"));
    remove("a.jpg");
    expect(pressed("Select b.jpg")).toBe("true");
    fireEvent.click(button("Select c.jpg"));
    remove("c.jpg");
    expect(pressed("Select b.jpg")).toBe("true");
  });

  it("keeps the chosen image when another one is removed", async () => {
    page();
    await add("/a.jpg", "/b.jpg", "/c.jpg");
    fireEvent.click(button("Select b.jpg"));
    remove("a.jpg");
    expect(pressed("Select b.jpg")).toBe("true");
  });

  it("keeps the keyboard in the list after a removal, then on Add images", async () => {
    page();
    await add("/a.jpg", "/b.jpg");
    remove("a.jpg");
    expect(document.activeElement).toBe(button("Select b.jpg"));
    remove("b.jpg");
    expect(document.activeElement).toBe(button("Add images"));
  });
});

describe("the operation", () => {
  it("explains the chosen operation and names the others on hover", async () => {
    page();
    await add("/a.jpg");
    expect(inspector().getByText("Spin 90°, 180°, or 270° clockwise")).toBeTruthy();
    expect(operation("Resize").getAttribute("title")).toBe("Change pixel dimensions or scale by %");
    choose("Resize");
    expect(inspector().getByText("Change pixel dimensions or scale by %")).toBeTruthy();
    expect(inspector().queryByText("Spin 90°, 180°, or 270° clockwise")).toBeNull();
  });

  it("keeps the keyboard on the operation that was just chosen", async () => {
    page();
    await add("/a.jpg");
    const crop = operation("Crop");
    crop.focus();
    fireEvent.click(crop);
    expect(document.activeElement).toBe(operation("Crop"));
  });

  it("treats a saved operation it does not know as Rotate", async () => {
    const saved = renderHook(() => useWorkspaceDraftState<string>("ImagePage.op", "rotate"), {
      wrapper: ({ children }) => <WorkspaceDraftProvider tool="image">{children}</WorkspaceDraftProvider>,
    });
    act(() => saved.result.current[1]("sharpen"));
    page();
    await add("/a.jpg");
    expect(operation("Rotate").getAttribute("aria-pressed")).toBe("true");
    expect(button("Rotate image")).toBeTruthy();
  });

  it("lists an image once when an older draft holds it twice", () => {
    leave<string[]>("ImagePage.files", [], ["/a.jpg", "/b.jpg", "/a.jpg"]);
    page();
    const rows = () => screen.getAllByRole("button", { name: /^Select / });
    expect(rows()).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^Select /, pressed: true })).toHaveLength(1);
    expect(screen.getByText("1 of 2 images · Rotate 90° CW · JPG")).toBeTruthy();

    remove("a.jpg");
    expect(rows()).toHaveLength(1);
    expect(pressed("Select b.jpg")).toBe("true");
  });

  it.each([
    ["alone", 75],
    ["beside a quality for the same images held once", 92],
  ])("keeps the quality of an older draft that holds an image twice, %s", async (_history, single) => {
    const quality = (value: number, ...files: string[]) => leave("ImageRecompressFlow.quality", 75, value, ["ImageRecompressFlow", ...files]);
    leave<string[]>("ImagePage.files", [], ["/a.jpg", "/b.jpg", "/a.jpg", "/c.jpg"]);
    leave("ImagePage.op", "rotate", "recompress");
    quality(31, "/a.jpg", "/a.jpg", "/b.jpg", "/c.jpg");
    if (single !== 75) quality(single, "/a.jpg", "/b.jpg", "/c.jpg");
    page();
    const slider = () => screen.getByRole<HTMLInputElement>("slider").value;
    expect(slider()).toBe("31");
    expect(screen.getByText("3 images · Recompress · JPEG quality 31")).toBeTruthy();

    mocks.open.mockResolvedValueOnce("/out");
    fireEvent.click(button("Recompress 3 images"));
    await screen.findByText("No images yet");
    expect(mocks.image.mock.calls).toEqual([[
      { kind: "recompress", inputs: ["/a.jpg", "/b.jpg", "/c.jpg"], output_dir: "/out", quality: 31 },
    ]]);

    // The list without the repeat is another list, with its own quality.
    await add("/a.jpg", "/b.jpg", "/c.jpg");
    expect(slider()).toBe(String(single));
  });

  it("shows the crop above the list and its controls in the inspector", async () => {
    const { container } = page();
    await add("/a.jpg");
    choose("Crop");
    const preview = container.querySelector("img");
    const aside = screen.getByRole("complementary", { name: "Operation" });
    expect(preview).not.toBeNull();
    expect(aside.contains(preview)).toBe(false);
    expect(preview!.compareDocumentPosition(screen.getByRole("region", { name: "Sources" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(inspector().getByRole("button", { name: "1:1" }));
    expect(inspector().getByRole("button", { name: "1:1" }).getAttribute("aria-pressed")).toBe("true");
    expect(inspector().getByRole("slider", { name: /Zoom/ })).toBeTruthy();
    expect(inspector().getByRole("button", { name: "Adjust the crop" })).toHaveProperty("disabled", true);
  });

  it("says so when an image can't be shown for cropping, until another one is chosen", async () => {
    const { container } = page();
    await add("/a.jxl", "/b.jpg");
    fireEvent.click(button("Select a.jxl"));
    choose("Crop");
    fireEvent.error(container.querySelector("img")!);
    expect(screen.getByText("This image can't be shown here, so it can't be cropped.")).toBeTruthy();
    expect(button("Adjust the crop")).toHaveProperty("disabled", true);
    fireEvent.click(button("Select b.jpg"));
    expect(screen.queryByText(/can't be shown here/)).toBeNull();
  });
});

describe("the output line", () => {
  const originals = "Choose a destination when you start. Originals are kept.";
  const folder = "Choose a destination when you start. Results go in a new folder inside it. Originals are kept.";

  it.each([
    ["Rotate", "1 image · Rotate 90° CW · JPG", originals],
    ["Resize", "1 image · Fit within 1024 × 1024 px · JPG", originals],
    ["Crop", "1 image · Crop", originals],
    ["Watermark", "1 image · Watermark “© goop” · Bottom right · JPG", originals],
    ["Recompress", "1 image · Recompress · JPEG quality 75", folder],
    ["App icon", "1 image · App icon · macOS, Windows, Web", folder],
  ])("says what %s will do before it runs", async (name, scope, destination) => {
    page();
    await add("/a.jpg");
    choose(name);
    expect(screen.getByText(scope)).toBeTruthy();
    expect(screen.getByText(destination)).toBeTruthy();
  });

  it.each([
    ["JPEGs", ["/a.jpg", "/b.JPEG"], "JPEGs are compressed again at this quality."],
    ["a mix", ["/a.jpg", "/b.png"], "JPEGs are compressed again at this quality. Other formats have no quality setting."],
  ])("ties the Recompress quality to JPEGs for %s", async (_kind, paths, explanation) => {
    page();
    await add(...paths);
    choose("Recompress");
    expect(inspector().getByRole("slider", { name: /^JPEG quality/ })).toBeTruthy();
    expect(inspector().getByText(explanation)).toBeTruthy();
    expect(screen.getByText("2 images · Recompress · JPEG quality 75")).toBeTruthy();
  });

  it("names no quality when none of the images to recompress uses one", async () => {
    page();
    await add("/b.png", "/c.webp");
    choose("Recompress");
    expect(inspector().queryByRole("slider")).toBeNull();
    expect(inspector().getByText("Only JPEGs have a quality setting, and none are loaded.")).toBeTruthy();
    expect(screen.getByText("2 images · Recompress")).toBeTruthy();

    mocks.open.mockResolvedValueOnce("/output");
    fireEvent.click(button("Recompress 2 images"));
    await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
    expect(mocks.image.mock.calls[0]?.[0]).toMatchObject({ inputs: ["/b.png", "/c.webp"] });
  });

  it("promises neither a shared quality nor every format in the hint for Recompress", async () => {
    page();
    await add("/a.jpg", "/b.png");
    choose("Recompress");
    expect(inspector().getByText("Save images again without changing their format")).toBeTruthy();
  });

  it("counts the images each operation works on", async () => {
    page();
    await add("/a.jpg", "/b.webp", "/c.png");
    expect(screen.getByText("1 of 3 images · Rotate 90° CW · PNG")).toBeTruthy();
    fireEvent.click(button("Select b.webp"));
    expect(screen.getByText("1 of 3 images · Rotate 90° CW · WEBP")).toBeTruthy();
    choose("Recompress");
    expect(screen.getByText("3 images · Recompress · JPEG quality 75")).toBeTruthy();
  });

  it("follows the rotation and resize settings", async () => {
    page();
    await add("/a.jpg");
    fireEvent.click(button("180°"));
    expect(screen.getByText("1 image · Rotate 180° · JPG")).toBeTruthy();

    choose("Resize");
    fireEvent.change(screen.getByLabelText(/Width/), { target: { value: "800" } });
    expect(screen.getByText("1 image · Fit within 800 × 1024 px · JPG")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Fit exact/ }));
    expect(screen.getByText("1 image · Stretch to exactly 800 × 1024 px · JPG")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Scale %/ }));
    expect(screen.getByText("1 image · Scale to 50% · JPG")).toBeTruthy();
  });

  it("follows the watermark, quality and platform settings", async () => {
    page();
    await add("/a.jpg");
    choose("Watermark");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: " Kept " } });
    fireEvent.click(button("Center"));
    expect(screen.getByText("1 image · Watermark “Kept” · Center · JPG")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  " } });
    expect(screen.getByText("1 image · Watermark")).toBeTruthy();

    choose("Recompress");
    fireEvent.change(screen.getByRole("slider"), { target: { value: "40" } });
    expect(screen.getByText("1 image · Recompress · JPEG quality 40")).toBeTruthy();

    choose("App icon");
    fireEvent.click(screen.getByRole("button", { name: /^Windows/ }));
    expect(screen.getByText("1 image · App icon · macOS, Web")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^macOS/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Web/ }));
    expect(screen.getByText("1 image · App icon")).toBeTruthy();
  });
});

describe("running the operation", () => {
  it("reports a failure once, beside the button, and clears it on the next try", async () => {
    page();
    await add("/a.jpg");
    mocks.image.mockRejectedValueOnce(new Error("The disk is full"));
    fireEvent.click(button("Rotate image"));
    const alert = await inspector().findByRole("alert");
    expect(alert.textContent).toContain("The disk is full");
    expect(screen.getAllByRole("alert")).toEqual([alert]);
    expect(button("Select a.jpg")).toBeTruthy();

    fireEvent.click(button("Rotate image"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Select a.jpg" })).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["Rotate", "Rotate image", "save"],
    ["Resize", "Resize image", "save"],
    ["Watermark", "Apply watermark", "save"],
    ["Recompress", "Recompress 2 images", "open"],
    ["App icon", "Generate 3 icon sets", "open"],
  ] as const)("does nothing when the destination for %s is cancelled", async (name, label, dialog) => {
    page();
    await add("/a.jpg", "/b.jpg");
    choose(name);
    mocks[dialog].mockResolvedValueOnce(null);
    fireEvent.click(button(label));
    await waitFor(() => expect(button(label)).toHaveProperty("disabled", false));
    expect(mocks[dialog]).toHaveBeenCalledTimes(dialog === "open" ? 2 : 1);
    expect(mocks.image).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: /^Select / })).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["Rotate", "Rotate image", "photo.v2-rotated.jpg", "Save rotated image"],
    ["Resize", "Resize image", "photo.v2-resized.jpg", "Save resized image"],
    ["Watermark", "Apply watermark", "photo.v2-watermarked.jpg", "Save watermarked image"],
  ])("suggests a new name for %s", async (name, label, defaultPath, title) => {
    page();
    await add("/photo.v2.JPG");
    choose(name);
    fireEvent.click(button(label));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ defaultPath, title }));
  });

  it.each([
    ["Rotate", "Rotate image", "Rotate 90° CW", "phone-rotated.png"],
    ["Resize", "Resize image", "Fit within 1024 × 1024 px", "phone-resized.png"],
    ["Watermark", "Apply watermark", "Watermark “© goop” · Bottom right", "phone-watermarked.png"],
  ])("offers PNG when %s gets a photo format Goop can only open", async (name, label, setting, defaultPath) => {
    page();
    await add("/phone.heif", "/phone.HEIC");
    choose(name);
    expect(button("Select phone.HEIC").textContent).toContain("HEIC image");
    expect(screen.getByText(`1 of 2 images · ${setting} · PNG`)).toBeTruthy();
    fireEvent.click(button(label));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath })));
  });

  it("keeps the same action button for the next image", async () => {
    page();
    await add("/a.jpg", "/b.jpg");
    const action = button("Rotate image");
    fireEvent.click(action);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Select b.jpg" })).toBeNull());
    expect(pressed("Select a.jpg")).toBe("true");
    expect(button("Rotate image")).toBe(action);
  });
});

describe("a list with images Recompress can't save", () => {
  const leftOut = () => within(screen.getByRole("list", { name: "Images Recompress leaves out" }))
    .getAllByRole("listitem").map((item) => item.textContent);

  it.each(["heic", "HEIF", "jxl", "avif"])("names a .%s beside a JPEG, saves the JPEG and keeps the other listed", async (extension) => {
    page();
    await add("/a.jpg", `/photo.${extension}`);
    choose("Recompress");
    expect(inspector().getByText("1 image can't be recompressed and stays in the list:")).toBeTruthy();
    expect(leftOut()).toEqual([`photo.${extension}`]);
    expect(inspector().getByText("Applies to 1 of 2 images")).toBeTruthy();
    expect(screen.getByText("1 of 2 images · Recompress · JPEG quality 75")).toBeTruthy();

    mocks.open.mockResolvedValueOnce("/output");
    fireEvent.click(button("Recompress 1 image"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Select a.jpg" })).toBeNull());
    expect(mocks.image.mock.calls.map(([request]) => request)).toEqual([
      { kind: "recompress", inputs: ["/a.jpg"], output_dir: "/output", quality: 75 },
    ]);
    expect(button(`Select photo.${extension}`)).toBeTruthy();
  });

  it("can't start when no image can be saved", async () => {
    page();
    await add("/a.heic", "/b.jxl");
    choose("Recompress");
    expect(inspector().getByText("2 images can't be recompressed and stay in the list:")).toBeTruthy();
    expect(leftOut()).toEqual(["a.heic", "b.jxl"]);
    expect(inspector().getByText("Applies to 0 of 2 images")).toBeTruthy();
    expect(inspector().queryByText(/Only JPEGs have a quality setting/)).toBeNull();
    expect((button("Recompress 0 images") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("Recompress 0 images"));
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });

  it("doesn't count them as other formats that will be saved", async () => {
    page();
    await add("/a.jpg", "/b.heic");
    choose("Recompress");
    expect(inspector().getByText("JPEGs are compressed again at this quality.")).toBeTruthy();
  });

  it("tells images with the same name apart", async () => {
    page();
    mocks.open.mockResolvedValueOnce(["/one/a.heic", "/two/a.heic", "/b.jpg"]);
    fireEvent.click(button("Add images"));
    await screen.findByRole("button", { name: "Select b.jpg" });
    choose("Recompress");
    expect(leftOut()).toEqual(["/one/a.heic", "/two/a.heic"]);
  });

  it("lets the keyboard scroll a long list of them", async () => {
    page();
    await add("/a.heic");
    choose("Recompress");
    expect(screen.getByRole("list", { name: "Images Recompress leaves out" }).tabIndex).toBe(0);
  });

  it("keeps every image when the start fails", async () => {
    page();
    await add("/a.jpg", "/b.heic");
    choose("Recompress");
    mocks.open.mockResolvedValueOnce("/output");
    mocks.image.mockRejectedValueOnce(new Error("no room"));
    fireEvent.click(button("Recompress 1 image"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(button("Select a.jpg")).toBeTruthy();
    expect(button("Select b.heic")).toBeTruthy();
  });

  describe("while the start is pending", () => {
    const quality = () => inspector().getByRole("slider") as HTMLInputElement;
    /** Starts Recompress on a.jpg beside b.heic and holds the reply. */
    async function start() {
      page();
      await add("/a.jpg", "/b.heic");
      choose("Recompress");
      let accept!: (job: string) => void;
      let reject!: (error: Error) => void;
      mocks.image.mockReturnValueOnce(new Promise<string>((resolve, fail) => { accept = resolve; reject = fail; }));
      mocks.open.mockResolvedValueOnce("/output");
      fireEvent.click(button("Recompress 1 image"));
      await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(1));
      return {
        accept: () => act(async () => accept("job")),
        reject: () => act(async () => reject(new Error("no room"))),
      };
    }

    it("finishes the JPEG when a left-out image is removed, so it can't be sent twice", async () => {
      const { accept } = await start();
      remove("b.heic");
      expect((button("Saving…") as HTMLButtonElement).disabled).toBe(true);
      await accept();
      expect(screen.queryByRole("button", { name: "Select a.jpg" })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Recompress \d/ })).toBeNull();
      expect(mocks.image).toHaveBeenCalledTimes(1);
    });

    it("shows the failure and keeps the JPEG when a left-out image is removed", async () => {
      const { reject } = await start();
      remove("b.heic");
      await reject();
      expect(inspector().getByRole("alert").textContent).toContain("no room");
      expect(button("Select a.jpg")).toBeTruthy();
      expect((button("Recompress 1 image") as HTMLButtonElement).disabled).toBe(false);
    });

    it("finishes the JPEG when another left-out image is added", async () => {
      const { accept } = await start();
      await add("/c.jxl");
      await accept();
      expect(screen.queryByRole("button", { name: "Select a.jpg" })).toBeNull();
      expect(button("Select b.heic")).toBeTruthy();
      expect(button("Select c.jxl")).toBeTruthy();
    });

    it("shows the failure when another left-out image is added", async () => {
      const { reject } = await start();
      await add("/c.jxl");
      await reject();
      expect(inspector().getByRole("alert").textContent).toContain("no room");
    });

    it.each([false, true])("keeps the JPEG when its quality changes, left-out image removed: %s", async (removed) => {
      const { accept } = await start();
      if (removed) remove("b.heic");
      fireEvent.change(quality(), { target: { value: "40" } });
      await accept();
      expect(button("Select a.jpg")).toBeTruthy();
      expect(quality().value).toBe("40");
    });

    it("keeps a JPEG that was removed and added again", async () => {
      const { accept } = await start();
      remove("a.jpg");
      await add("/a.jpg");
      await accept();
      expect(button("Select a.jpg")).toBeTruthy();
    });

    it("stays quiet about a JPEG that was removed and added again", async () => {
      const { reject } = await start();
      remove("a.jpg");
      await add("/a.jpg");
      await reject();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("starts the same list at the default quality after it was saved", async () => {
    page();
    await add("/a.jpg", "/b.heic");
    choose("Recompress");
    fireEvent.change(inspector().getByRole("slider"), { target: { value: "40" } });
    mocks.open.mockResolvedValueOnce("/output");
    fireEvent.click(button("Recompress 1 image"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Select a.jpg" })).toBeNull());
    await add("/a.jpg");
    expect((inspector().getByRole("slider") as HTMLInputElement).value).toBe("75");
  });

  it("leaves them alone in the other operations", async () => {
    page();
    await add("/a.jpg", "/b.heic");
    expect(screen.queryByRole("list", { name: "Images Recompress leaves out" })).toBeNull();
    expect(screen.getByText("1 of 2 images · Rotate 90° CW · PNG")).toBeTruthy();
  });
});
