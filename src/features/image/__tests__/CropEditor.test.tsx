import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withWorkspaceDrafts } from "@/store/workspaceDrafts";
import { CropCanvas, CropControls, type EditorRect } from "../CropEditor";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => `asset://${path}` }));

const PICTURE = { width: 4000, height: 3000 };
let boxHeight: number;
let resized: () => void;

beforeEach(() => {
  boxHeight = 384;
  vi.stubGlobal("ResizeObserver", class {
    constructor(notify: () => void) { resized = notify; }
    observe() { resized(); }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, boxHeight));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Editor = withWorkspaceDrafts(({ onChange }: { onChange: (rect: EditorRect | null) => void }) => (
  <>
    <CropCanvas file="/photo.jpg" onChange={onChange} />
    <CropControls />
  </>
), "image");

function showPicture(container: HTMLElement) {
  const picture = container.querySelector("img")!;
  Object.defineProperties(picture, {
    naturalWidth: { value: PICTURE.width }, naturalHeight: { value: PICTURE.height },
    offsetWidth: { value: 400 }, offsetHeight: { value: 300 },
  });
  fireEvent.load(picture);
}

async function zoomAndDrag(container: HTMLElement) {
  fireEvent.change(screen.getByRole("slider", { name: /Zoom/ }), { target: { value: "2" } });
  fireEvent.mouseDown(screen.getByTestId("cropper"), { clientX: 400, clientY: 192 });
  fireEvent.mouseMove(document, { clientX: 500, clientY: 192 });
  await waitFor(() => expect(container.querySelector("img")!.style.transform).toContain("translate(100px"));
  fireEvent.mouseUp(document);
}

it("reports the part of the picture that is shown after the window changes size", async () => {
  const onChange = vi.fn<(rect: EditorRect | null) => void>();
  const { container } = render(<Editor onChange={onChange} />);
  showPicture(container);
  await zoomAndDrag(container);
  const chosen = onChange.mock.lastCall![0]!;
  expect(chosen).toEqual({ x: 609, y: 750, width: 2000, height: 1500 });

  boxHeight = 256;
  act(() => resized());

  expect(onChange.mock.lastCall![0]).toEqual(chosen);
});

it("keeps the chosen part when the window changes size before the picture is shown again", async () => {
  const onChange = vi.fn<(rect: EditorRect | null) => void>();
  const first = render(<Editor onChange={onChange} />);
  showPicture(first.container);
  await zoomAndDrag(first.container);
  const chosen = onChange.mock.lastCall![0]!;
  first.unmount();

  const second = render(<Editor onChange={onChange} />);
  act(() => resized());
  expect(onChange.mock.lastCall![0]).toBeNull();
  showPicture(second.container);

  expect(onChange.mock.lastCall![0]).toEqual(chosen);
});
