import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import MetadataPage from "@/pages/MetadataPage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";
import { memoryStorage } from "@/test/memoryStorage";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";

const mocks = vi.hoisted(() => ({ open: vi.fn(), run: vi.fn(), read: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: vi.fn() }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, queue: { ...real.api.queue, list: async () => [] }, metadata: { ...real.api.metadata, run: mocks.run, read: mocks.read } } };
});

const DOMAINS: Record<string, MetadataDomain> = { mp3: "audio", flac: "audio", jpg: "image", mov: "video", pdf: "pdf" };
const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };

// The tags each file holds on disk. A queued write lands at once; an empty
// string removes a tag and null leaves it alone, as in the real writer.
let disk: Map<string, Partial<AudioTags>>;

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const name = path.slice(1);
  const audio = domain === "audio" ? { ...UNTAGGED, title: "Original", ...disk.get(path) } : null;
  const raw = domain === "audio" ? [] : [{ group: "Info", tag: "Tag", value: `${name} value` }];
  return { path, domain, audio, cover_art: null, raw };
}

function write(items: MetadataWriteItem[]) {
  for (const { path, audio } of items) {
    const changed = Object.entries(audio).filter(([, value]) => value !== null);
    disk.set(path, { ...disk.get(path), ...Object.fromEntries(changed.map(([tag, value]) => [tag, value === "" ? null : value])) });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
  disk = new Map();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockImplementation(async (op: { items: MetadataWriteItem[] }) => { write(op.items); return "job"; });
});
afterEach(() => { cleanup(); resetWorkspaceDrafts(); vi.unstubAllGlobals(); });

async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(screen.getByRole("button", { name: "Pick files…" }));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

const page = () => render(<MemoryRouter><MetadataPage /></MemoryRouter>);
const listed = (name: string) => screen.queryByRole("button", { name: `Remove ${name}` });
const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const applyButton = () => screen.getByRole("button", { name: "Apply to 2 tracks" }) as HTMLButtonElement;
const queued = (call: number, path: string) =>
  (mocks.run.mock.calls[call][0] as { items: MetadataWriteItem[] }).items.find(item => item.path === path)?.audio;

function deferredRead() {
  let release = () => {};
  mocks.read.mockImplementationOnce((paths: string[]) => {
    const views = paths.map(readView);
    return new Promise<MetadataView[]>(resolve => { release = () => resolve(views); });
  });
  return () => release();
}

it("saving one track's tags keeps a loaded JPEG and its viewer", async () => {
  page();
  await add("/song.mp3", "/photo.jpg");
  await change("Title", "Edited");
  fireEvent.click(screen.getByRole("button", { name: "Save in place" }));

  await waitFor(() => expect(listed("song.mp3")).toBeNull());
  expect(mocks.run).toHaveBeenCalledTimes(1);
  expect(listed("photo.jpg")).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "photo.jpg" })).toBeTruthy();
});

it("saving an album's tags keeps loaded video and PDF viewers", async () => {
  page();
  await add("/one.flac", "/clip.mov", "/two.flac", "/scan.pdf");
  await change("Artist", "Shared artist");
  fireEvent.click(applyButton());

  await waitFor(() => expect(listed("one.flac")).toBeNull());
  expect(listed("two.flac")).toBeNull();
  expect(listed("clip.mov")).toBeTruthy();
  expect(listed("scan.pdf")).toBeTruthy();
  expect(await screen.findByRole("heading", { name: "clip.mov" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "scan.pdf" })).toBeTruthy();
});

it("a saved track added again shows the tags it has now", async () => {
  page();
  await add("/song.mp3", "/photo.jpg");
  await change("Title", "Edited");
  fireEvent.click(screen.getByRole("button", { name: "Save in place" }));
  await waitFor(() => expect(listed("song.mp3")).toBeNull());

  disk.set("/song.mp3", { title: "Retagged elsewhere" });
  await add("/song.mp3");
  expect((await field("Title")).value).toBe("Retagged elsewhere");
});

for (const viewer of ["/photo.jpg", "/clip.mov", "/scan.pdf"]) {
  for (const order of [["/one.flac", "/two.flac"], ["/two.flac", "/one.flac"]]) {
    it(`an album saved beside ${viewer.slice(1)} and added again (${order.join(", ")}) starts clean and changes only what is edited`, async () => {
      disk.set("/one.flac", { title: null, track: null });
      disk.set("/two.flac", { title: "Song 2", track: "2" });
      page();
      await add("/one.flac", "/two.flac", viewer);
      await change("Title for one.flac", "New title");
      await change("Track number for one.flac", "12");
      await change("Track number for two.flac", "22");
      fireEvent.click(applyButton());
      await waitFor(() => expect(listed("one.flac")).toBeNull());
      await screen.findByText(`${viewer.slice(1)} value`);

      await add(...order);
      expect((await field("Title for one.flac")).value).toBe("New title");
      expect((await field("Track number for one.flac")).value).toBe("12");
      expect((await field("Title for two.flac")).value).toBe("Song 2");
      expect((await field("Track number for two.flac")).value).toBe("22");
      expect(applyButton().disabled).toBe(true);

      await change("Artist", "New artist");
      fireEvent.click(applyButton());
      await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(2));
      for (const path of ["/one.flac", "/two.flac"]) {
        expect(queued(1, path)).toMatchObject({ title: null, track: null, artist: "New artist" });
      }
    });
  }
}

it("saving a song keeps the video and PDF tags on screen without reading them again", async () => {
  page();
  await add("/song.mp3", "/clip.mov", "/scan.pdf");
  await screen.findByText("clip.mov value");
  await screen.findByText("scan.pdf value");
  mocks.read.mockImplementation(() => new Promise(() => {}));

  await change("Title", "Edited");
  fireEvent.click(screen.getByRole("button", { name: "Save in place" }));
  await waitFor(() => expect(listed("song.mp3")).toBeNull());
  await act(async () => {});

  expect(screen.getByText("clip.mov value")).toBeTruthy();
  expect(screen.getByText("scan.pdf value")).toBeTruthy();
  expect(mocks.read).toHaveBeenCalledTimes(1);
});

it("adding a file reads only that file and keeps the loaded viewer on screen", async () => {
  page();
  await add("/photo.jpg");
  await screen.findByText("photo.jpg value");
  const release = deferredRead();

  await add("/scan.pdf");
  expect(mocks.read).toHaveBeenLastCalledWith(["/scan.pdf"]);
  expect(screen.getByText("photo.jpg value")).toBeTruthy();
  expect(screen.getByText("Reading metadata…")).toBeTruthy();

  await act(async () => release());
  expect(await screen.findByText("scan.pdf value")).toBeTruthy();
  expect(screen.queryByText("Reading metadata…")).toBeNull();
});

it("a read that finishes after its file was removed and added again does not replace the newer read", async () => {
  page();
  await add("/photo.jpg");
  await screen.findByText("photo.jpg value");
  const release = deferredRead();
  await add("/song.mp3");
  fireEvent.click(screen.getByRole("button", { name: "Remove song.mp3" }));

  disk.set("/song.mp3", { title: "Fresh" });
  await add("/song.mp3");
  expect((await field("Title")).value).toBe("Fresh");
  await act(async () => release());
  expect((await field("Title")).value).toBe("Fresh");
});

it("an album save keeps an unsent single-track edit for the next time that track is added", async () => {
  page();
  await add("/one.mp3");
  await change("Title", "Unsent");
  await add("/two.mp3");
  await change("Artist", "Shared artist");
  fireEvent.click(applyButton());
  await waitFor(() => expect(listed("one.mp3")).toBeNull());
  expect(queued(0, "/one.mp3")).toMatchObject({ title: null, artist: "Shared artist" });

  await add("/one.mp3");
  expect((await field("Title")).value).toBe("Unsent");
  expect((await field("Artist")).value).toBe("Shared artist");
});

it("Remove still discards a track's unsent edits", async () => {
  page();
  await add("/song.mp3", "/photo.jpg");
  await change("Title", "Unsent");
  fireEvent.click(screen.getByRole("button", { name: "Remove song.mp3" }));

  await add("/song.mp3");
  expect((await field("Title")).value).toBe("Original");
});

it("Clear still removes every file, viewers included, and discards unsent edits", async () => {
  page();
  await add("/song.mp3", "/photo.jpg");
  await change("Title", "Unsent");
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));

  expect(listed("song.mp3")).toBeNull();
  expect(listed("photo.jpg")).toBeNull();
  expect(mocks.run).not.toHaveBeenCalled();
  await add("/song.mp3");
  expect((await field("Title")).value).toBe("Original");
});
