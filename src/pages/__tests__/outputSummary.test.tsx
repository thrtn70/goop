import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ConvertPage from "@/pages/ConvertPage";
import CompressPage from "@/pages/CompressPage";
import { clearWorkspaceDrafts } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ inspect: vi.fn(), enqueue: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("@/ipc/commands", () => ({
  api: {
    convert: { inspect: mocks.inspect, fromFile: mocks.enqueue },
    preview: {
      eligibility: vi.fn().mockResolvedValue({ available: true, reason: null }),
      cancel: vi.fn().mockResolvedValue(undefined),
    },
    queue: { list: vi.fn().mockResolvedValue([]) },
    pdf: { probe: vi.fn().mockResolvedValue({ pages: 3 }) },
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/features/presets/PresetChips", () => ({ default: () => null }));

const inspection = {
  probe: {
    source_kind: "video", video_codec: "h264", audio_codec: "aac", has_video: true, has_audio: true,
    duration_ms: 1000, file_size: 100, width: 2, height: 2, audio_codecs: ["aac"], subtitle_codecs: [],
  },
  capabilities: {
    targets: ["mp4", "mkv"].map((target) => ({ target, available: true, reason: null, metadata_warning: null })),
    compression: { quality: true, target_size: true, lossless: false, reason: null },
  },
};
const FOLDER = "/Users/me/Exports/March";
const BESIDE = "Outputs go beside each source unless you choose a folder.";
const ASK = "Choose a destination when you start.";
const PDF_ASK = "PDF tools ask where to save when you start.";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inspect.mockResolvedValue(inspection);
  mocks.enqueue.mockResolvedValue("job");
});
afterEach(() => {
  cleanup();
  clearWorkspaceDrafts("convert");
  clearWorkspaceDrafts("compress");
});

const footer = () => [...document.querySelectorAll(".workspace-output p")].map((p) => p.textContent);

for (const tool of ["convert", "compress"] as const) {
  const label = tool === "convert" ? "Convert" : "Compress";
  const page = () => <MemoryRouter>{tool === "convert" ? <ConvertPage /> : <CompressPage />}</MemoryRouter>;
  const add = (paths: string[]) => {
    mocks.open.mockResolvedValue(paths);
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  };
  const ready = (n: number) => waitFor(() =>
    expect((screen.getByRole("button", { name: `${label} ${n} file${n === 1 ? "" : "s"}` }) as HTMLButtonElement).disabled).toBe(false));
  const chooseFolder = async (folder = FOLDER) => {
    mocks.open.mockResolvedValue(folder);
    fireEvent.click(screen.getByRole("button", { name: "Change output folder..." }));
    await screen.findByRole("button", { name: /^→ / });
  };

  describe(`${tool} output summary`, () => {
    it("names the chosen folder, which is where the batch is sent", async () => {
      render(page()); add(["/a.mp4", "/b.mp4"]); await ready(2);
      expect(footer()[1]).toBe(BESIDE);
      await chooseFolder();
      expect(footer()[1]).toBe(`Save to ${FOLDER}`);
      fireEvent.click(screen.getByRole("button", { name: `${label} 2 files` }));
      await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
      expect(mocks.enqueue.mock.calls.map((c) => c[0].output_path)).toEqual([FOLDER, FOLDER]);
    });

    it("keeps naming the folder after the page is left and reopened", async () => {
      const view = render(page()); add(["/a.mp4", "/b.mp4"]); await ready(2); await chooseFolder();
      view.unmount(); render(page());
      expect(footer()[1]).toBe(`Save to ${FOLDER}`);
    });

    it("stops naming the folder when one file is left, because that file asks for its own location", async () => {
      render(page()); add(["/a.mp4", "/b.mp4"]); await ready(2); await chooseFolder();
      fireEvent.click(screen.getByRole("button", { name: "Remove b.mp4" }));
      await ready(1);
      expect(footer()[0]).toMatch(/^1 media file/);
      expect(footer()[1]).toBe(ASK);
    });

    it("counts media and PDFs apart and never gives PDFs the media folder", async () => {
      render(page()); add(["/a.mp4", "/b.mp4", "/c.pdf"]); await ready(2); await chooseFolder();
      expect(footer()[0]).toMatch(/^2 media files · /);
      expect(footer()[0]).toMatch(/1 PDF$/);
      expect(footer().slice(1)).toEqual([`Save to ${FOLDER}`, PDF_ASK]);
    });

    it("describes a list that holds only PDFs", async () => {
      render(page()); add(["/c.pdf", "/d.pdf"]);
      await waitFor(() => expect(footer()).toEqual(["2 PDFs", PDF_ASK]));
    });

    it("promises nothing while the list is empty", () => {
      render(page());
      expect(footer()).toEqual(["No files yet"]);
    });
  });
}

it("shows the output format of a single Convert file", async () => {
  render(<MemoryRouter><ConvertPage /></MemoryRouter>);
  mocks.open.mockResolvedValue(["/a.mp4"]);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await waitFor(() => expect(footer()).toEqual(["1 media file · 1 → MP4", ASK]));
});
