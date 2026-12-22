import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { AudioTags, MetadataDomain, MetadataView, MetadataWriteItem } from "@/types";

// A saved album must not leave drafts behind that a restart brings back
// over the tags the save wrote. Each start loads a fresh draft store from
// the same storage.
const mocks = vi.hoisted(() => ({ open: vi.fn(), run: vi.fn(), read: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: vi.fn() }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/ipc/commands", async (original) => {
  const real = await original<typeof import("@/ipc/commands")>();
  return { ...real, api: { ...real.api, queue: { ...real.api.queue, list: async () => [] }, metadata: { ...real.api.metadata, run: mocks.run, read: mocks.read } } };
});

const DOMAINS: Record<string, MetadataDomain> = { flac: "audio", jpg: "image", mov: "video", pdf: "pdf" };
const UNTAGGED: AudioTags = { title: null, artist: null, album: null, album_artist: null, track: null, disc: null, year: null, genre: null, comment: null, composer: null };

let disk: Map<string, Partial<AudioTags>>;

function readView(path: string): MetadataView {
  const domain = DOMAINS[path.slice(path.lastIndexOf(".") + 1)];
  const audio = domain === "audio" ? { ...UNTAGGED, ...disk.get(path) } : null;
  const raw = domain === "audio" ? [] : [{ group: "Info", tag: "Tag", value: `${path.slice(1)} value` }];
  return { path, domain, audio, cover_art: null, raw };
}

function write(items: MetadataWriteItem[]) {
  for (const { path, audio } of items) {
    const changed = Object.entries(audio).filter(([, value]) => value !== null);
    disk.set(path, { ...disk.get(path), ...Object.fromEntries(changed.map(([tag, value]) => [tag, value === "" ? null : value])) });
  }
}

beforeEach(() => {
  disk = new Map([["/one.flac", { title: null, track: null }], ["/two.flac", { title: "Song 2", track: "2" }]]);
  mocks.open.mockReset();
  mocks.read.mockReset().mockImplementation(async (paths: string[]) => paths.map(readView));
  mocks.run.mockReset().mockImplementation(async (op: { items: MetadataWriteItem[] }) => { write(op.items); return "job"; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function start() {
  vi.resetModules();
  const { default: Page } = await import("@/pages/MetadataPage");
  return render(<StrictMode><MemoryRouter><Page /></MemoryRouter></StrictMode>);
}

async function add(...paths: string[]) {
  mocks.open.mockResolvedValueOnce(paths);
  fireEvent.click(screen.getByRole("button", { name: "Pick files…" }));
  for (const path of paths) await screen.findByRole("button", { name: `Remove ${path.slice(1)}` });
}

const listed = (name: string) => screen.queryByRole("button", { name: `Remove ${name}` });
const field = async (label: string) => (await screen.findByLabelText(label)) as HTMLInputElement;
const change = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const applyButton = () => screen.getByRole("button", { name: "Apply to 2 tracks" }) as HTMLButtonElement;

for (const viewer of ["/photo.jpg", "/clip.mov", "/scan.pdf"]) {
  for (const order of [["/one.flac", "/two.flac"], ["/two.flac", "/one.flac"]]) {
    it(`after a restart, an album saved beside ${viewer.slice(1)} and added again (${order.join(", ")}) starts clean`, async () => {
      const stored = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => { stored.set(key, value); },
        removeItem: (key: string) => { stored.delete(key); },
      });

      const first = await start();
      await add("/one.flac", "/two.flac", viewer);
      await change("Title for one.flac", "New title");
      await change("Track number for one.flac", "12");
      await change("Track number for two.flac", "22");
      fireEvent.click(applyButton());
      await waitFor(() => expect(listed("one.flac")).toBeNull());
      await screen.findByText(`${viewer.slice(1)} value`);
      first.unmount();

      await start();
      await screen.findByText(`${viewer.slice(1)} value`);
      await add(...order);
      expect((await field("Title for one.flac")).value).toBe("New title");
      expect((await field("Track number for one.flac")).value).toBe("12");
      expect((await field("Track number for two.flac")).value).toBe("22");
      expect(applyButton().disabled).toBe(true);

      await change("Artist", "New artist");
      fireEvent.click(applyButton());
      await waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(2));
      const items = (mocks.run.mock.calls[1][0] as { items: MetadataWriteItem[] }).items;
      for (const path of ["/one.flac", "/two.flac"]) {
        expect(items.find(item => item.path === path)?.audio).toMatchObject({ title: null, track: null, artist: "New artist" });
      }
    });
  }
}
