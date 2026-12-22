import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import MetadataPage from "@/pages/MetadataPage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";
import { memoryStorage } from "@/test/memoryStorage";
import type { AudioTags, MetadataDomain, MetadataOperation, MetadataView } from "@/types";

const mocks = vi.hoisted(() => ({ open: vi.fn(), run: vi.fn(), read: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: vi.fn() }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, queue: { ...real.api.queue, list: async () => [] }, metadata: { ...real.api.metadata, run: mocks.run, read: mocks.read } } };
});

const DOMAINS: Record<string, MetadataDomain> = { mp3: "audio", flac: "audio", jpg: "image", mov: "video", pdf: "pdf" };
const TAGS: AudioTags = { title: "Original", artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  return { path, domain, audio: domain === "audio" ? TAGS : null, cover_art: null, raw: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockResolvedValue("job");
});
afterEach(() => { cleanup(); resetWorkspaceDrafts(); vi.unstubAllGlobals(); });

const page = () => render(<MemoryRouter><MetadataPage /></MemoryRouter>);

async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(screen.getByRole("button", { name: "Pick files…" }));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

const saveButton = (name: string) => screen.findByRole("button", { name });
const describedBy = (button: HTMLElement) =>
  (button.getAttribute("aria-describedby") ?? "").split(" ").map(id => document.getElementById(id)?.textContent).join(" ");
const sent = () => mocks.run.mock.calls[0][0] as MetadataOperation;

it("one track says it is updated in place with backup off", async () => {
  page();
  await add("/song.mp3");
  const button = await saveButton("Save in place");
  expect(button.parentElement?.textContent).toContain("Updates 1 audio file in place · backup off");
  expect(describedBy(button)).toBe("Updates 1 audio file in place · backup off");
});

it("an album counts every track the save writes and no viewers", async () => {
  page();
  await add("/one.flac", "/photo.jpg", "/two.flac", "/clip.mov", "/three.flac", "/scan.pdf");
  const button = await saveButton("Apply to 3 tracks");
  expect(button.parentElement?.textContent).toContain("Updates 3 audio files in place · backup off");
  expect(describedBy(button)).toBe("Updates 3 audio files in place · backup off");

  fireEvent.change(await screen.findByLabelText("Artist"), { target: { value: "Shared" } });
  fireEvent.click(button);
  await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
  expect(sent().items).toHaveLength(3);
});

it("a track beside viewers still counts as one audio file", async () => {
  page();
  await add("/photo.jpg", "/song.mp3", "/scan.pdf");
  expect(describedBy(await saveButton("Save in place"))).toBe("Updates 1 audio file in place · backup off");
});

it("viewers alone show no update line", async () => {
  page();
  await add("/photo.jpg", "/scan.pdf");
  await screen.findByRole("heading", { name: "photo.jpg" });
  expect(screen.queryByText(/^Updates /)).toBeNull();
});

for (const { files, button, checkbox, count } of [
  { files: ["/song.mp3"], button: "Save in place", checkbox: "Keep a .bak backup", count: "1 audio file" },
  { files: ["/one.flac", "/two.flac"], button: "Apply to 2 tracks", checkbox: "Keep .bak backups", count: "2 audio files" },
]) {
  it(`"${button}" follows the backup choice, which is what the save sends`, async () => {
    page();
    await add(...files);
    const save = await saveButton(button);
    const backup = screen.getByRole("checkbox", { name: checkbox });

    fireEvent.click(backup);
    expect(describedBy(save)).toBe(`Updates ${count} in place · backup on`);
    fireEvent.click(backup);
    expect(describedBy(save)).toBe(`Updates ${count} in place · backup off`);
    fireEvent.click(backup);

    fireEvent.change(await screen.findByLabelText("Artist"), { target: { value: "New" } });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(sent().backup).toBe(true);
  });

  it(`"${button}" shows a restored backup choice`, async () => {
    const first = page();
    await add(...files);
    fireEvent.click(await screen.findByRole("checkbox", { name: checkbox }));
    first.unmount();

    page();
    expect(describedBy(await saveButton(button))).toBe(`Updates ${count} in place · backup on`);
  });
}

it("removing a track lowers the count", async () => {
  page();
  await add("/one.flac", "/two.flac", "/three.flac");
  expect(describedBy(await saveButton("Apply to 3 tracks"))).toBe("Updates 3 audio files in place · backup off");
  fireEvent.click(screen.getByRole("button", { name: "Remove three.flac" }));
  expect(describedBy(await saveButton("Apply to 2 tracks"))).toBe("Updates 2 audio files in place · backup off");
});
