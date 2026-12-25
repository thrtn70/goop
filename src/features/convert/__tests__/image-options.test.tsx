import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ConvertPage from "@/pages/ConvertPage";
import CompressPage from "@/pages/CompressPage";
import type { ImageAlphaCapabilities, ImageSettingsCapabilities, Preset } from "@/types";
import { DRAFT_STORAGE_KEY, encodeDraftEntries, loadDraftEntriesOutcome } from "@/store/workspacePersistence";
import { useWorkspaceDraftEntries } from "@/store/workspaceDrafts";

const mocks = vi.hoisted(() => ({ inspect: vi.fn(), enqueue: vi.fn(), open: vi.fn(), save: vi.fn(), preset: null as Preset | null, eligibility: vi.fn(), preview: vi.fn(), previewCancel: vi.fn(), presetSave: vi.fn() }));
vi.mock("@/ipc/commands", () => ({ api: {
  convert: { inspect: mocks.inspect, fromFile: mocks.enqueue },
  preview: { eligibility: mocks.eligibility, generate: mocks.preview, cancel: mocks.previewCancel },
  preset: { save: mocks.presetSave, list: vi.fn().mockResolvedValue([]) },
} }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => "asset://" + path }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@/features/convert/DropZone", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/features/presets/PresetChips", () => ({ default: ({ onApply }: { onApply: (p: Preset) => void }) => mocks.preset && <button onClick={() => onApply(mocks.preset!)}>Apply test preset</button> }));
export const imageCapability = { required_color_policy: null, available: true, reason: null, quality_min: 1, quality_max: 100, default_quality: 75, max_dimension: 32768, max_output_pixels: 100000000, fit_within: true, upscale: false, preview_original_available: true, preview_fit_within: false, preview_unavailable_reason: "Resized samples are unavailable" } satisfies ImageSettingsCapabilities;
const inspect = (video = false, sourceFormat = "jpeg", tagged = true, sourceHasAlpha = sourceFormat === "png" || sourceFormat === "webp") => {
  return ({
  probe: { source_kind: video ? "video" : "image", image_format: video ? null : sourceFormat, image_has_alpha: sourceHasAlpha, video_codec: video ? "h264" : null, audio_codec: video ? "aac" : null, has_video: video, has_audio: video, duration_ms: 0, file_size: 100, width: 6048, height: 8064, audio_codecs: [], subtitle_codecs: [] },
  capabilities: { targets: (video ? ["mp4"] : ["jpeg", "png"]).map(target => ({ target, available: true, reason: null, metadata_warning: null, image_settings: target === "jpeg" ? {
    ...imageCapability,
    required_color_policy: sourceFormat === "png" ? (tagged ? "convert_to_srgb" : "assume_srgb") : null,
  } : null,
    image_metadata: video ? null : {
      preserve: { available: true, reason: null, summary: "Metadata retained." },
      rgb_reencode_preserve: { available: true, reason: null as string | null, summary: "Metadata retained." },
      remove_personal: sourceFormat === "jpeg" && target === "jpeg"
        ? { available: true, reason: null, summary: "Personal metadata removed." }
        : { available: false, reason: "Remove personal data is currently available only for JPEG to JPEG processing.", summary: "Unavailable" },
      strip_all: { available: true, reason: null, summary: "All metadata removed." },
      source_has_exif: false, source_has_icc: false, orientation: "absent",
    },
    image_color: video ? null : {
      preserve: { available: true, reason: null, summary: "Keep existing color behavior." },
      convert_to_srgb: tagged ? { available: true, reason: null, summary: "Convert to tagged sRGB." } : { available: false, reason: "No embedded profile.", summary: "Unavailable." },
      assume_srgb: tagged ? { available: false, reason: "The source already has a profile.", summary: "Assume untagged pixels are sRGB." } : { available: true, reason: null, summary: "Assume untagged pixels are sRGB." },
    },
    image_alpha: !video && target === "jpeg" ? ({
      source_has_alpha: sourceHasAlpha,
      flatten: sourceFormat === "webp"
        ? { available: false, reason: "Transparent WebP is not supported yet.", summary: "Unavailable." }
        : { available: true, reason: null, summary: "Flatten transparency in linear sRGB." },
      required_color_policy: tagged ? "convert_to_srgb" : "assume_srgb",
      suggested_background: { red: 255, green: 255, blue: 255 },
    } satisfies ImageAlphaCapabilities) : null,
  })), compression: { quality: true, target_size: false, lossless: false, reason: null } },
})};
const fit = { jpeg_quality: 90, resize: { kind: "fit_within" as const, width: 2048, height: 2048 } };
const preset = (image_options: Preset["image_options"] = fit) => ({ name: "Photo", target: "jpeg", image_options, quality_preset: null, resolution_cap: null, compress_mode: null, gif_options: null, subtitle: null, metadata_policy: "preserve" }) as Preset;
beforeEach(() => {
  vi.clearAllMocks(); mocks.preset = null;
  mocks.eligibility.mockResolvedValue({available:true,reason:null});
  mocks.inspect.mockImplementation((path: string) => Promise.resolve(inspect(path.endsWith("mp4"), path.endsWith(".png") ? "png" : path.endsWith(".webp") ? "webp" : "jpeg", !path.includes("untagged"), !path.includes("opaque") && (path.endsWith(".png") || path.endsWith(".webp")))));
  mocks.open.mockResolvedValue(["/a.jpg"]); mocks.save.mockResolvedValue("/out.jpg"); mocks.enqueue.mockResolvedValue("job"); mocks.previewCancel.mockResolvedValue(null);
});
afterEach(cleanup);
let draftEntries: Record<string, { value: unknown }> = {};
/** Reads the live draft store; jsdom's localStorage is shadowed by Node's here. */
function DraftProbe() { draftEntries = useWorkspaceDraftEntries(); return null; }
const page = () => <MemoryRouter><ConvertPage /><DraftProbe /></MemoryRouter>;
async function add(paths = ["/a.jpg"]) {
  mocks.open.mockResolvedValue(paths);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await screen.findByRole("button", { name: "JPEG" });
  fireEvent.click(screen.getByRole("button", { name: "JPEG" }));
  await screen.findByRole("textbox", { name: "JPEG quality" });
}
async function setFit() {
  const user = userEvent.setup();
  await user.clear(screen.getByRole("textbox", { name: "JPEG quality" }));
  await user.type(screen.getByRole("textbox", { name: "JPEG quality" }), "90");
  await user.selectOptions(screen.getByRole("combobox", { name: "Image dimensions" }), "fit_within");
}
const disabled = (name: string) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled;
async function enabledPreview() {
  await waitFor(()=>expect(disabled("Preview sample")).toBe(false));
  return screen.getByRole("button", {name:"Preview sample"});
}

it("edits explicit JPEG quality and fit bounds through the inspector and submits exactly that intent", async () => {
  render(page()); await add(); await setFit();
  expect(screen.getByText(/1536 × 2048/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0].image_options).toEqual(fit);
});
it("keeps empty width through selection and remount, blocking Convert, apply, save and samples", async () => {
  const view = render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
  await userEvent.setup().clear(screen.getByRole("textbox", { name: "Image width" }));
  expect(disabled("Convert 2 files")).toBe(true); expect(disabled("Apply to all 2")).toBe(true); expect(disabled("Save as preset")).toBe(true);
  expect(disabled("Preview sample")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
  expect(disabled("Convert 2 files")).toBe(true);
  view.unmount(); render(page());
  await screen.findByRole("button", { name: "JPEG" });
  fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
  expect((screen.getByRole("textbox", { name: "Image width" }) as HTMLInputElement).value).toBe("");
  expect(disabled("Convert 2 files")).toBe(true);
});
it("retains edited JPEG draft while an older Save dialog submits an independent snapshot", async () => {
  let resolve!: (path: string) => void; mocks.save.mockImplementation(() => new Promise(r => { resolve = r; }));
  render(page()); await add(); await setFit();
  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "30" } });
  for (const name of ["Image width", "Image height"]) fireEvent.change(screen.getByRole("textbox", { name }), { target: { value: "512" } });
  await act(async () => resolve("/out.jpg"));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0].image_options).toEqual(fit);
  expect((screen.getByRole("textbox", { name: "Image width" }) as HTMLInputElement).value).toBe("512");
  expect(screen.getByText(/Earlier settings queued/)).toBeTruthy();
});
it("copies independent settings and retries only the unacknowledged JPEG", async () => {
  render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
  fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Image width" }), { target: { value: "512" } });
  mocks.enqueue.mockImplementation((r: { input_path: string }) => r.input_path === "/b.jpg" ? Promise.reject(new Error("disk full")) : Promise.resolve("a"));
  fireEvent.click(screen.getByRole("button", { name: "Convert 2 files" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Select a.jpg" })).toBeNull());
  expect(mocks.enqueue.mock.calls[1][0].image_options).toEqual(fit);
  mocks.enqueue.mockResolvedValue("b"); fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(3));
  expect(mocks.enqueue.mock.calls.map(c => c[0].input_path)).toEqual(["/a.jpg", "/b.jpg", "/b.jpg"]);
  expect(mocks.enqueue.mock.calls[2][0].image_options).toEqual(fit);
});
it("hides Apply for a single image and applies the Photo preset to the image only", async () => {
  mocks.preset = preset(); render(page()); await add(["/a.jpg", "/clip.mp4"]); await setFit();
  await seeded("/a.jpg", "/clip.mp4");
  expect(screen.queryByRole("button", { name: /^Apply to/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(outcome()).toBe("Applied Photo to 1 image. 1 video kept its settings.");
  fireEvent.click(screen.getByRole("button", { name: "Select clip.mp4" }));
  expect(screen.getByRole("button", { name: "MP4" }).className).toContain("bg-accent");
});
it("equal-value presets replace invalid raw text and legacy presets clear explicit intent", async () => {
  mocks.preset = preset(); render(page()); await add(); await setFit();
  fireEvent.change(screen.getByRole("textbox", { name: "Image width" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect((screen.getByRole("textbox", { name: "Image width" }) as HTMLInputElement).value).toBe("2048");
  expect(disabled("Convert 1 file")).toBe(false);
  mocks.preset = preset(null); fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.getByText(/Default \(75\)/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0].image_options).toBeNull();
});
it("retains unsupported target intent until the user clears it", async () => {
  render(page()); await add(); await setFit();
  fireEvent.click(screen.getByRole("button", { name: "PNG" }));
  expect(disabled("Convert 1 file")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Clear image settings" }));
  expect(disabled("Convert 1 file")).toBe(false);
});
it("recreated same-path files never inherit the removed identity's partial text", async () => {
  render(page()); await add(); await setFit();
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove a.jpg" })); await add();
  expect((screen.getByRole("textbox", { name: "JPEG quality" }) as HTMLInputElement).value).toBe("75");
  expect(disabled("Convert 1 file")).toBe(false);
});
it("Compress refuses a preset carrying meaningful image intent", async () => {
  mocks.preset = { ...preset(), compress_mode: { kind: "quality", value: 30 } };
  render(<MemoryRouter><CompressPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await screen.findByRole("slider");
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.getByRole("alert").textContent).toMatch(/image settings.*Compress/i);
  expect((screen.getByRole("slider") as HTMLInputElement).value).toBe("75");
});

it.each(["convert", "compress"] as const)("%s keeps safe metadata choices visible when legacy capabilities omit image metadata", async (tool) => {
  const legacy = inspect();
  for (const target of legacy.capabilities.targets) delete (target as { image_metadata?: unknown }).image_metadata;
  mocks.inspect.mockResolvedValue(legacy);
  render(<MemoryRouter>{tool === "convert" ? <ConvertPage /> : <CompressPage />}</MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  const metadata = await screen.findByRole("group", { name: "Metadata" });
  expect(within(metadata).getByRole("button", { name: "Preserve" })).toBeTruthy();
  expect(within(metadata).getByRole("button", { name: "Remove all" })).toBeTruthy();
  expect(within(metadata).getByRole("button", { name: "Remove personal data" }).getAttribute("aria-disabled")).toBe("true");
});

it("Compress rejects mixed-source RemovePersonal preset and Apply atomically", async () => {
  mocks.open.mockResolvedValue(["/a.jpg", "/b.png"]);
  mocks.inspect.mockImplementation((path: string) => Promise.resolve(inspect(false, path.endsWith("png") ? "png" : "jpeg")));
  mocks.preset = { ...preset(null), compress_mode: { kind: "quality", value: 30 }, metadata_policy: "remove_personal" };
  render(compressPage());
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await screen.findByRole("button", { name: "Select b.png" });
  await compressSeeded("/a.jpg", "/b.png");
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.getByRole("alert").textContent).toContain("b.png");
  fireEvent.click(screen.getByRole("button", { name: "Select b.png" }));
  expect(screen.getByText("Output: PNG")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Preserve" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove personal data" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
  expect(screen.getByRole("alert").textContent).toContain("b.png");
  fireEvent.click(screen.getByRole("button", { name: "Select b.png" }));
  expect(screen.getByText("Output: PNG")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Preserve" }).getAttribute("aria-pressed")).toBe("true");
});

it("seeds the engine's default only for newly inspected applicable drafts", async () => {
  const descriptor = { ...imageCapability, default_quality: 68 };
  const raw = inspect(); raw.probe.image_format = "dng"; raw.capabilities.targets[0].image_settings = descriptor;
  mocks.inspect.mockResolvedValue(raw);
  const first = render(page());
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await screen.findByRole("textbox", { name: "JPEG quality" });
  expect((screen.getByRole("textbox", { name: "JPEG quality" }) as HTMLInputElement).value).toBe("68");
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "90" } });
  first.unmount(); render(page());
  await screen.findByRole("textbox", { name: "JPEG quality" });
  expect((screen.getByRole("textbox", { name: "JPEG quality" }) as HTMLInputElement).value).toBe("90");
});
it("retains legacy null after preset application and fresh inspection on remount", async () => {
  mocks.preset = preset(null);
  const first = render(page()); await add();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" })); first.unmount(); render(page());
  await screen.findByText(/Default \(75\)/);
  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0].image_options).toBeNull();
});
it("saves an independent preset snapshot from the real inspector", async () => {
  const { useAppStore } = await import("@/store/appStore");
  const originalSave = useAppStore.getState().savePreset;
  const savePreset = vi.fn().mockResolvedValue(null);
  useAppStore.setState({ savePreset });
  try {
    render(page()); await add(); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Save as preset" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Image width" }), { target: { value: "512" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Preset name" }), { target: { value: "Photo export" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savePreset).toHaveBeenCalledOnce());
    expect(savePreset.mock.calls[0][0].image_options).toEqual(fit);
  } finally { useAppStore.setState({ savePreset: originalSave }); }
});
it("refuses image preset application until every source inspection is ready", async () => {
  mocks.preset = preset();
  let resolve!: (value: ReturnType<typeof inspect>) => void;
  mocks.inspect.mockImplementation((path: string) => path === "/b.jpg" ? new Promise(r => { resolve = r; }) : Promise.resolve(inspect()));
  render(page()); await add(["/a.jpg", "/b.jpg"]);
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.getByRole("alert").textContent).toBe("Wait for every file to finish inspecting.");
  expect((screen.getByRole("textbox", { name: "JPEG quality" }) as HTMLInputElement).value).toBe("75");
  await act(async () => resolve(inspect()));
});

it("a partial edit of legacy JPEG settings becomes explicit intent and cannot disappear on target change", async () => {
  mocks.preset = preset(null); render(page()); await add();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "PNG" }));
  expect(disabled("Convert 1 file")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Clear image settings" }));
  expect(disabled("Convert 1 file")).toBe(false);
});
it("large fit boxes preserve original small output without treating the box area as raster pixels", async () => {
  render(page()); await add(); await setFit();
  for (const name of ["Image width", "Image height"]) fireEvent.change(screen.getByRole("textbox", { name }), { target: { value: "32768" } });
  expect(disabled("Convert 1 file")).toBe(false);
  expect(screen.getByText(/JPEG · Quality 90 · 6048 × 8064/)).toBeTruthy();
});
it("JPEG presets copy independent nested settings to each compatible source", async () => {
  mocks.preset = preset(); render(page()); await add(["/a.jpg", "/b.jpg"]);
  await waitFor(() => expect(disabled("Apply to all 2")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Image width" }), { target: { value: "512" } });
  fireEvent.click(screen.getByRole("button", { name: "Convert 2 files" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
  expect(mocks.enqueue.mock.calls[0][0].image_options.resize.width).toBe(512);
  expect(mocks.enqueue.mock.calls[1][0].image_options).toEqual(fit);
  expect(mocks.preset.image_options).toEqual(fit);
});
it("raw-only edits made during a Save dialog retain their newer revision after enqueue", async () => {
  let resolve!: (path: string) => void; mocks.save.mockImplementation(() => new Promise(r => { resolve = r; }));
  render(page()); await add(); await setFit();
  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Image width" }), { target: { value: "" } });
  await act(async () => resolve("/out.jpg"));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0].image_options).toEqual(fit);
  expect((screen.getByRole("textbox", { name: "Image width" }) as HTMLInputElement).value).toBe("");
  expect(disabled("Convert 1 file")).toBe(true);
});

it("forwards selected JPEG quality to preview and disables Fit within with the engine reason", async () => {
  mocks.preview.mockImplementation(async request => ({...request,kind:"image",before_path:"/before.png",after_path:"/after.png",width:160,height:100,sample_bytes:100}));
  render(page()); await add();
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "30" } });
  fireEvent.click(await enabledPreview());
  await screen.findByAltText("Output sample");
  expect(mocks.preview.mock.calls[0][0].image_options).toEqual({jpeg_quality:30,resize:{kind:"original"}});
  await userEvent.setup().selectOptions(screen.getByRole("combobox", { name: "Image dimensions" }), "fit_within");
  expect(disabled("Preview sample")).toBe(true);
  expect(screen.getByText(imageCapability.preview_unavailable_reason)).toBeTruthy();
  expect(screen.queryByAltText("Output sample")).toBeNull();
  expect(mocks.preview).toHaveBeenCalledTimes(1);
});
it("uses request eligibility to block HEIC to PNG before generation", async () => {
  mocks.eligibility.mockImplementation(async (request: {input_path:string;target:string}) => (
    request.input_path.endsWith(".heic") && request.target === "png"
      ? {available:false,reason:"HEIC previews require JPEG output."}
      : {available:true,reason:null}
  ));
  render(page()); await add(["/photo.heic"]);
  fireEvent.click(screen.getByRole("button", {name:"PNG"}));
  fireEvent.click(screen.getByRole("button", {name:"Clear image settings"}));

  expect(await screen.findByText("HEIC previews require JPEG output.")).toBeTruthy();
  expect(disabled("Preview sample")).toBe(true);
  fireEvent.click(screen.getByRole("button", {name:"Preview sample"}));
  expect(mocks.preview).not.toHaveBeenCalled();
  expect(mocks.eligibility.mock.calls.at(-1)?.[0]).toMatchObject({input_path:"/photo.heic",target:"png"});
});

it("checks Compress Quality, Target size, and Lossless through the same request contract", async () => {
  const inspected=inspect();
  inspected.capabilities.compression={quality:true,target_size:true,lossless:true,reason:null};
  mocks.inspect.mockResolvedValue(inspected);
  mocks.eligibility.mockImplementation(async (request: {compress_mode:{kind:string}|null}) => {
    const kind=request.compress_mode?.kind;
    return kind === "target_size_bytes"
      ? {available:false,reason:"Target size previews cannot predict output size."}
      : kind === "lossless_reoptimize"
        ? {available:false,reason:"Lossless previews are unavailable."}
        : {available:true,reason:null};
  });
  render(<MemoryRouter><CompressPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", {name:"Add files"}));
  await screen.findByRole("slider", {name:"Compression quality"});

  await waitFor(()=>expect(disabled("Preview sample")).toBe(false));
  expect(mocks.eligibility.mock.calls.at(-1)?.[0].compress_mode).toEqual({kind:"quality",value:75});

  fireEvent.click(screen.getByRole("button", {name:"Target size"}));
  expect(await screen.findByText("Target size previews cannot predict output size.")).toBeTruthy();
  expect(disabled("Preview sample")).toBe(true);

  fireEvent.click(screen.getByRole("button", {name:"Lossless"}));
  expect(await screen.findByText("Lossless previews are unavailable.")).toBeTruthy();
  expect(disabled("Preview sample")).toBe(true);

  fireEvent.click(screen.getByRole("button", {name:"Quality"}));
  await waitFor(()=>expect(disabled("Preview sample")).toBe(false));
});
it("does not check or generate a Compress preview for a draft blocked by metadata readiness", async () => {
  const inspected=inspect();
  const jpeg=inspected.capabilities.targets.find(target=>target.target === "jpeg");
  if (!jpeg?.image_metadata) throw new Error("Expected JPEG metadata capabilities");
  jpeg.image_metadata.rgb_reencode_preserve={available:false,reason:"Metadata cannot be preserved for this source.",summary:"Unavailable"};
  mocks.inspect.mockResolvedValue(inspected);
  render(<MemoryRouter><CompressPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", {name:"Add files"}));
  await screen.findByRole("slider", {name:"Compression quality"});

  expect((await screen.findAllByText("Metadata cannot be preserved for this source.")).length).toBeGreaterThan(0);
  expect(disabled("Preview sample")).toBe(true);
  expect(mocks.eligibility).not.toHaveBeenCalled();
  expect(mocks.preview).not.toHaveBeenCalled();
});
it("forwards a directly selected sRGB conversion to preview and conversion requests", async () => {
  mocks.preview.mockImplementation(async request => ({...request,kind:"image",before_path:"/before.png",after_path:"/after.png",width:160,height:100,sample_bytes:100}));
  render(page()); await add();
  const color = within(screen.getByRole("group", { name: "Color handling" }));
  await userEvent.setup().click(color.getByRole("button", { name: "Convert to sRGB" }));

  fireEvent.click(await enabledPreview());
  await screen.findByAltText("Output sample");
  expect(mocks.preview.mock.calls[0][0]).toMatchObject({
    target: "jpeg",
    image_color_policy: "convert_to_srgb",
  });

  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0]).toMatchObject({
    target: "jpeg",
    image_color_policy: "convert_to_srgb",
  });
});
it("uses the managed PNG image-settings color requirement and permits Original preview", async () => {
  mocks.preview.mockImplementation(async request => ({...request,kind:"image",before_path:"/before.png",after_path:"/after.png",width:160,height:100,sample_bytes:100}));
  render(page()); await add(["/opaque.png"]);
  fireEvent.change(screen.getByRole("textbox", {name:"JPEG quality"}), {target:{value:"90"}});
  expect(disabled("Convert 1 file")).toBe(true);
  expect(screen.getAllByText(/Convert.*sRGB.*image settings/i)).toHaveLength(2);
  expect(disabled("Preview sample")).toBe(true);

  const color = within(screen.getByRole("group", {name:"Color handling"}));
  await userEvent.setup().click(color.getByRole("button", {name:"Convert to sRGB"}));
  expect(disabled("Convert 1 file")).toBe(false);
  fireEvent.click(await enabledPreview());
  await screen.findByAltText("Output sample");
  expect(mocks.preview.mock.calls[0][0]).toMatchObject({
    target:"jpeg",
    image_color_policy:"convert_to_srgb",
    image_options:{jpeg_quality:90,resize:{kind:"original"}},
  });
});
it("requires a deliberate background and forwards it to preview and conversion", async () => {
  mocks.preview.mockImplementation(async request => ({...request,kind:"image",before_path:"/before.png",after_path:"/after.png",width:160,height:100,sample_bytes:100}));
  render(page()); await add(["/a.png"]);
  expect(disabled("Convert 1 file")).toBe(true);
  expect(disabled("Save as preset")).toBe(true);
  expect(disabled("Preview sample")).toBe(true);
  expect(screen.getByText(/Suggested: #FFFFFF/)).toBeTruthy();
  expect(screen.getByRole("button", {name:"White"}).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByRole("button", {name:"PNG"}));
  expect(screen.queryByRole("button", {name:"White"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"JPEG"}));
  expect(screen.getByRole("button", {name:"White"}).getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(screen.getByRole("button", {name:"White"}));
  const color = within(screen.getByRole("group", { name: "Color handling" }));
  await userEvent.setup().click(color.getByRole("button", { name: "Convert to sRGB" }));
  expect(disabled("Convert 1 file")).toBe(false);
  fireEvent.click(await enabledPreview());
  await screen.findByAltText("Output sample");
  expect(mocks.preview.mock.calls[0][0].image_alpha_policy).toEqual({kind:"flatten",background:{red:255,green:255,blue:255}});
  fireEvent.click(screen.getByRole("button", {name:"Convert 1 file"}));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0].image_alpha_policy).toEqual({kind:"flatten",background:{red:255,green:255,blue:255}});
});

it("applies independent preset backgrounds across a homogeneous transparent batch", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  fireEvent.click(screen.getByRole("button", {name:"Black"}));
  fireEvent.click(screen.getByRole("button", {name:"Convert 2 files"}));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
  expect(mocks.enqueue.mock.calls[0][0].image_alpha_policy.background).toEqual({red:0,green:0,blue:0});
  expect(mocks.enqueue.mock.calls[1][0].image_alpha_policy.background).toEqual({red:255,green:255,blue:255});
  expect(mocks.preset.image_alpha_policy.background).toEqual({red:255,green:255,blue:255});
});

it("applies one alpha preset to a homogeneous opaque and transparent batch", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/transparent.png", "/opaque.jpg"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"Convert 2 files"}));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
  expect(mocks.enqueue.mock.calls.map(call => call[0].image_alpha_policy)).toEqual([
    {kind:"flatten",background:{red:255,green:255,blue:255}},
    {kind:"flatten",background:{red:255,green:255,blue:255}},
  ]);
});

it("refuses an unsupported alpha row atomically by source name", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.webp"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  expect(screen.getByRole("alert").textContent).toContain("b.webp");
  expect(screen.getByRole("alert").textContent).toContain("Transparent WebP is not supported yet.");
  expect(mocks.enqueue).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name:"Select a.png"}));
  expect(screen.getByRole("button", {name:"JPEG"}).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", {name:"White"}).getAttribute("aria-pressed")).toBe("false");
});

it("copies independent alpha backgrounds through Apply to all", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  const custom = screen.getByRole("textbox", {name:"Custom background"});
  fireEvent.change(custom, {target:{value:"#112233"}});
  fireEvent.keyDown(custom, {key:"Enter"});
  fireEvent.click(screen.getByRole("button", {name:"Apply to all 2"}));
  fireEvent.click(screen.getByRole("button", {name:"Black"}));
  fireEvent.click(screen.getByRole("button", {name:"Convert 2 files"}));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
  expect(mocks.enqueue.mock.calls[0][0].image_alpha_policy.background).toEqual({red:0,green:0,blue:0});
  expect(mocks.enqueue.mock.calls[1][0].image_alpha_policy.background).toEqual({red:17,green:34,blue:51});
  expect(mocks.preset.image_alpha_policy.background).toEqual({red:255,green:255,blue:255});
});

it("blocks every effective action while custom background text differs from the saved policy", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  fireEvent.click(screen.getByRole("button", {name:"White"}));
  mocks.preview.mockImplementation(async request => ({...request,kind:"image",before_path:"/before.png",after_path:"/white.png",width:160,height:100,sample_bytes:100}));
  expect(disabled("Convert 2 files")).toBe(false);
  expect(disabled("Save as preset")).toBe(false);
  expect(disabled("Apply to all 2")).toBe(false);
  fireEvent.click(await enabledPreview());
  await screen.findByAltText("Output sample");
  const displayedRequest = mocks.preview.mock.calls[0][0];

  const custom = screen.getByRole("textbox", {name:"Custom background"});
  fireEvent.change(custom, {target:{value:"#12zz34"}});
  expect((custom as HTMLInputElement).value).toBe("#12zz34");
  expect(disabled("Convert 2 files")).toBe(true);
  expect(disabled("Save as preset")).toBe(true);
  expect(disabled("Apply to all 2")).toBe(true);
  expect(disabled("Preview sample")).toBe(true);
  expect(screen.queryByAltText("Output sample")).toBeNull();
  expect(mocks.previewCancel).toHaveBeenCalledWith(displayedRequest.request_id);
  fireEvent.click(screen.getByRole("button", {name:"Convert 2 files"}));
  expect(mocks.enqueue).not.toHaveBeenCalled();

  fireEvent.change(custom, {target:{value:"#112233"}});
  fireEvent.keyDown(custom, {key:"Enter"});
  expect(disabled("Convert 2 files")).toBe(false);
  expect(disabled("Save as preset")).toBe(false);
  expect(disabled("Apply to all 2")).toBe(false);
  expect(await enabledPreview()).toBeTruthy();
});

it("discards an invalid custom background draft when batch settings are restored", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  fireEvent.change(screen.getByRole("textbox", {name:"Custom background"}), {target:{value:"#12zz34"}});
  expect(disabled("Convert 2 files")).toBe(true);

  await userEvent.setup().click(screen.getByRole("button", {name:"Use batch settings"}));
  expect(screen.queryByRole("button", {name:"Use batch settings"})).toBeNull();
  expect((screen.getByRole("textbox", {name:"Custom background"}) as HTMLInputElement).value).toBe("#FFFFFF");
  expect(screen.queryByText(/six hexadecimal digits/)).toBeNull();
  expect(disabled("Convert 2 files")).toBe(false);
});

it("an equal-background preset replaces an invalid custom background draft", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  fireEvent.change(screen.getByRole("textbox", {name:"Custom background"}), {target:{value:"#12zz34"}});
  expect(disabled("Convert 2 files")).toBe(true);

  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  expect((screen.getByRole("textbox", {name:"Custom background"}) as HTMLInputElement).value).toBe("#FFFFFF");
  expect(disabled("Convert 2 files")).toBe(false);
});

it("keeps an invalid custom background draft through an ordinary edit", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/a.png", "/b.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  fireEvent.change(screen.getByRole("textbox", {name:"Custom background"}), {target:{value:"#12zz34"}});
  expect(disabled("Convert 2 files")).toBe(true);

  fireEvent.click(screen.getByRole("button", {name:"Remove all"}));
  expect((screen.getByRole("textbox", {name:"Custom background"}) as HTMLInputElement).value).toBe("#12zz34");
  expect(disabled("Convert 2 files")).toBe(true);
});

it("refuses an alpha preset atomically across different required color-policy groups", async () => {
  mocks.preset = preset(null);
  mocks.preset.image_color_policy = "convert_to_srgb";
  mocks.preset.image_alpha_policy = {kind:"flatten",background:{red:255,green:255,blue:255}};
  render(page()); await add(["/tagged.png", "/untagged.png"]);
  fireEvent.click(screen.getByRole("button", {name:"Apply test preset"}));
  expect(screen.getByRole("alert").textContent).toContain("untagged.png");
  fireEvent.click(screen.getByRole("button", {name:"Select untagged.png"}));
  expect(screen.getByRole("button", {name:"PNG"}).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("button", {name:"White"})).toBeNull();
});
it("retains explicit color intent when a target makes it unavailable and blocks until cleared", async () => {
  const inspected = inspect();
  const png = inspected.capabilities.targets.find(target => target.target === "png")!;
  const pngColor = png.image_color as { convert_to_srgb: { available: boolean; reason: string | null; summary: string } };
  pngColor.convert_to_srgb = {
    available: false,
    reason: "This PNG path cannot transform the embedded profile.",
    summary: "Color conversion unavailable.",
  };
  mocks.inspect.mockResolvedValue(inspected);
  mocks.preset = preset(null);
  render(page()); await add();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  const color = within(screen.getByRole("group", { name: "Color handling" }));
  await userEvent.setup().click(color.getByRole("button", { name: "Convert to sRGB" }));
  fireEvent.click(screen.getByRole("button", { name: "PNG" }));

  expect(color.getByRole("button", { name: "Convert to sRGB" }).getAttribute("aria-pressed")).toBe("true");
  expect(color.getByRole("button", { name: "Convert to sRGB" }).getAttribute("aria-disabled")).toBe("true");
  expect(color.getByText(/This PNG path cannot transform the embedded profile\./)).toBeTruthy();
  expect(disabled("Convert 1 file")).toBe(true);

  await userEvent.setup().click(color.getByRole("button", { name: "Preserve" }));
  expect(disabled("Convert 1 file")).toBe(false);
});
it("retires an in-flight preview on a raw invalid edit and ignores its late response after correction", async () => {
  let resolve!: (value:unknown) => void;
  mocks.preview.mockImplementationOnce(() => new Promise(r => {resolve = r;}));
  render(page()); await add();
  fireEvent.click(await enabledPreview());
  const request = mocks.preview.mock.calls[0][0];
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "" } });
  expect(disabled("Preview sample")).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "JPEG quality" }), { target: { value: "90" } });
  await act(async () => resolve({...request,kind:"image",before_path:"/before.png",after_path:"/stale.png",width:160,height:100,sample_bytes:100}));
  expect(screen.queryByAltText("Output sample")).toBeNull();
  await waitFor(()=>expect(disabled("Preview sample")).toBe(false));
});

it.each([
  ["preserve", fit, true],
  ["strip_all", fit, false],
  ["preserve", null, false],
] as const)("gates the real producer Jpeg preservation notice for %s and %j", async (policy, options, visible) => {
  const inspected = inspect(); inspected.probe.image_format = "Jpeg";
  mocks.inspect.mockResolvedValue(inspected);
  mocks.preset = { ...preset(options), metadata_policy: policy };
  render(page()); await add();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.queryByText(/JPEG preservation removes the EXIF thumbnail reference/) !== null).toBe(visible);
});

it.each([
  [2200, 583, 1500, 1500, 1500, 398],
  [22, 11, 15, 15, 15, 8],
  [583, 2200, 1500, 1500, 398, 1500],
  [11, 22, 15, 15, 8, 15],
  [90, 120, 2048, 2048, 90, 120],
  [400, 300, 101, 101, 101, 76],
  [32768, 3051, 16384, 32768, 16384, 1526],
])("shows engine fit geometry for %i × %i into %i × %i", async (sw, sh, width, height, ow, oh) => {
  const inspected = inspect(); inspected.probe.width = sw; inspected.probe.height = sh;
  mocks.inspect.mockResolvedValue(inspected);
  mocks.preset = preset({ jpeg_quality: 90, resize: { kind: "fit_within", width, height } });
  render(page()); await add();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.getByText(`JPEG · Quality 90 · ${ow} × ${oh} px upright`)).toBeTruthy();
});

it("describes legacy null StripAll without promising upright output geometry from an oriented Jpeg probe", async () => {
  // The orientation-6 producer reports upright 1600 × 2400 for stored 2400 × 1600.
  const inspected = inspect();
  Object.assign(inspected.probe, { image_format: "Jpeg", width: 1600, height: 2400 });
  mocks.inspect.mockResolvedValue(inspected);
  mocks.preset = { ...preset(null), metadata_policy: "strip_all" };
  render(page()); await add();
  expect(screen.getByText("JPEG · Quality 75 · 1600 × 2400 px upright")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
  expect(screen.getByText("Default (75), Original size")).toBeTruthy();
  expect(screen.queryByText(/px upright/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Convert 1 file" }));
  await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledOnce());
  expect(mocks.enqueue.mock.calls[0][0]).toMatchObject({ image_options: null, metadata_policy: "strip_all" });
});

type StoredRow = { path: string; revision: number; target: string; optionsReady?: boolean; batch?: { id: string; label: string; revision: number } };
const stored = (tool: "convert" | "compress" = "convert") => draftEntries[JSON.stringify([tool, tool === "convert" ? "ConvertPage.files" : "CompressPage.files"])].value as StoredRow[];
const row = (path: string) => stored().find(file => file.path === path)!;
const seeded = (...paths: string[]) => waitFor(() => paths.forEach(path => expect(row(path).optionsReady).toBe(true)));
const slots = () => new Set(Object.keys(draftEntries).map(key => (JSON.parse(key) as string[]).at(-1)!));
/** Encodes the live drafts and reads them back through the strict v2 loader. */
const strictReload = () => {
  const values = new Map([[DRAFT_STORAGE_KEY, encodeDraftEntries(draftEntries as never)]]);
  return loadDraftEntriesOutcome({ getItem: (key: string) => values.get(key) ?? null, setItem: () => {} } as unknown as Storage).kind;
};
/** Several controls already own a status region, so the outcome is found by its words. */
const outcome = () => {
  const node = screen.queryByText(/^Applied /);
  if (node) expect(node.closest("[role=status]")).not.toBeNull();
  return node?.textContent ?? null;
};

const tag = (name: string) => within(screen.getByRole("button", { name: `Select ${name}` }).closest("li")!);
/** What a screen reader hears after a row's name: the button's aria-describedby text. */
const description = (name: string) => (screen.getByRole("button", { name: `Select ${name}` }).getAttribute("aria-describedby") ?? "")
  .split(" ").filter(Boolean).map(id => document.getElementById(id)?.textContent ?? "").join(" ");
async function typeQuality(value: string) {
  const user = userEvent.setup();
  await user.clear(screen.getByRole("textbox", { name: "JPEG quality" }));
  await user.type(screen.getByRole("textbox", { name: "JPEG quality" }), value);
  await user.tab();
}

describe("mixed batches in Convert", () => {
  it("tags rows, flags an edit and restores batch settings", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    expect(tag("a.jpg").getByText("Batch")).toBeTruthy(); expect(tag("b.jpg").getByText("Batch")).toBeTruthy();
    expect(tag("b.jpg").getByText("→ JPEG · Quality 90 · Fit 2048 × 2048")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    await typeQuality("70");
    expect(tag("b.jpg").getByText("Edited")).toBeTruthy(); expect(tag("a.jpg").getByText("Batch")).toBeTruthy();
    expect(tag("b.jpg").getByText("→ JPEG · Quality 70 · Fit 2048 × 2048")).toBeTruthy();
    expect(screen.getByText("Changed for this file.")).toBeTruthy();
    const focus = HTMLElement.prototype.focus;
    const focusedText: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      focusedText.push(this.textContent ?? ""); focus.call(this, options);
    });
    try { fireEvent.click(screen.getByRole("button", { name: "Use batch settings" })); } finally { spy.mockRestore(); }
    expect(tag("b.jpg").getByText("Batch")).toBeTruthy();
    // Focus moves after the re-render, so it lands on the restored words.
    expect(focusedText).toEqual(["Batch settings from a.jpg."]);
    expect(document.activeElement?.textContent).toBe("Batch settings from a.jpg.");
    expect((screen.getByRole("textbox", { name: "JPEG quality" }) as HTMLInputElement).value).toBe("90");
  });
  it("keeps a long name to one line in the inspector, with the full text in its title", async () => {
    const name = `${"a-very-long-batch-label-".repeat(8)}end.jpg`;
    render(page()); await add([`/${name}`, "/b.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    const editing = screen.getByText(`Editing ${name}`);
    const status = screen.getByText(`Batch settings from ${name}.`);
    for (const line of [editing, status]) {
      expect(line.getAttribute("title")).toBe(line.textContent);
      expect(line.className).toContain("truncate");
    }
  });
  it("describes each row's tag and settings to screen readers", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    expect(description("b.jpg")).toContain("Batch");
    expect(description("b.jpg")).toContain("→ JPEG · Quality 90 · Fit 2048 × 2048");
  });
  it("announces a repeated outcome again", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    const first = screen.getByText("Applied to all 2 files.");
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    expect(screen.getByText("Applied to all 2 files.")).not.toBe(first);
  });
  it("clears the outcome once the list changes", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg", "/c.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 3" }));
    expect(outcome()).toBe("Applied to all 3 files.");
    fireEvent.click(screen.getByRole("button", { name: "Remove c.jpg" }));
    expect(outcome()).toBeNull();
  });
  it("keeps tags across a route remount and drops reset when no unedited member is left", async () => {
    const view = render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    view.unmount(); render(page());
    expect(await screen.findByText("Batch settings from a.jpg.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    await typeQuality("70");
    fireEvent.click(screen.getByRole("button", { name: "Remove a.jpg" }));
    expect(tag("b.jpg").getByText("Edited")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use batch settings" })).toBeNull();
  });
  it("leaves settings that do not apply to a row's new format out of its line", async () => {
    render(page()); await add(["/a.jpg"]);
    await typeQuality("70");
    fireEvent.click(screen.getByRole("button", { name: "Remove personal data" }));
    expect(tag("a.jpg").getByText("→ JPEG · Quality 70 · No personal data")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "PNG" }));
    expect(tag("a.jpg").getByText(/Image settings are unavailable/)).toBeTruthy();
    expect(tag("a.jpg").getByText("→ PNG")).toBeTruthy();
    expect(description("a.jpg")).not.toContain("Quality");
    expect(description("a.jpg")).not.toContain("No personal data");
  });
  it("summarises outputs by format", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg", "/clip.mp4"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 images" }));
    expect(screen.getByText("3 media files · 2 → JPEG · 1 → MP4")).toBeTruthy();
    expect(screen.getByText("Outputs go beside each source unless you choose a folder.")).toBeTruthy();
  });
  it("applies a preset only to the files that can take its format", async () => {
    mocks.preset = preset(); render(page()); await add(["/a.jpg", "/b.jpg", "/clip.mp4"]);
    await seeded("/a.jpg", "/b.jpg", "/clip.mp4");
    const clipBefore = row("/clip.mp4");
    fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
    expect(outcome()).toBe("Applied Photo to 2 images. 1 video kept its settings.");
    expect(row("/clip.mp4")).toEqual(clipBefore);
    expect(row("/a.jpg").batch?.label).toBe("Photo");
  });
  it("refuses a preset no file can take", async () => {
    mocks.preset = { ...preset(), target: "webp" } as Preset; render(page()); await add(["/a.jpg", "/clip.mp4"]);
    await seeded("/a.jpg", "/clip.mp4");
    const before = stored();
    fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
    expect(screen.getByRole("alert").textContent).toBe("None of these files can become WebP.");
    expect(stored()).toEqual(before);
  });
  it("applies the selected file's settings, not the first file's", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg"]);
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    fireEvent.click(await screen.findByRole("button", { name: "JPEG" })); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Convert 2 files" }));
    await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
    expect(mocks.enqueue.mock.calls.map(call => call[0].image_options)).toEqual([fit, fit]);
    for (const [request] of mocks.enqueue.mock.calls) expect(request).not.toHaveProperty("batch");
  });
  it("applies to the selected kind only, leaves other rows untouched and writes no new draft slot", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg", "/clip.mp4"]); await setFit();
    await seeded("/a.jpg", "/b.jpg", "/clip.mp4");
    const clipBefore = row("/clip.mp4"); const before = slots();
    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 images" }));
    expect(outcome()).toBe("Applied to 2 images. 1 other file kept its settings.");
    expect(row("/clip.mp4")).toEqual(clipBefore);
    expect(row("/b.jpg").batch).toMatchObject({ label: "a.jpg", revision: row("/b.jpg").revision });
    expect([...slots()].filter(slot => !before.has(slot))).toEqual([]);
    expect(strictReload()).toBe("ready");
  });
  it("stays all-or-nothing within the scope", async () => {
    render(page()); await add(["/a.jpg", "/b.png", "/clip.mp4"]); await setFit();
    await seeded("/b.png", "/clip.mp4");
    const pngBefore = row("/b.png");
    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 images" }));
    expect(screen.getByRole("alert").textContent).toContain("b.png");
    expect(row("/b.png")).toEqual(pngBefore);
    expect(outcome()).toBeNull();
  });
  it("stays enabled when another file has a problem and fixes it", async () => {
    render(page()); await add(["/a.jpg", "/b.jpg"]); await setFit();
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    fireEvent.click(await screen.findByRole("button", { name: "JPEG" })); await setFit();
    await userEvent.setup().clear(screen.getByRole("textbox", { name: "Image width" }));
    fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
    expect(disabled("Apply to all 2")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    await waitFor(() => expect(disabled("Convert 2 files")).toBe(false));
  });
  it("waits for every inspection before Apply", async () => {
    let release!: (value: ReturnType<typeof inspect>) => void;
    mocks.inspect.mockImplementation((path: string) => path === "/slow.jpg" ? new Promise(resolve => { release = resolve; }) : Promise.resolve(inspect(false)));
    render(page());
    try {
      await add(["/a.jpg", "/slow.jpg"]);
      const pending = screen.getByRole("button", { name: "Apply to matching files" }) as HTMLButtonElement;
      expect(pending.disabled).toBe(true); expect(pending.title).toBe("Wait for every file to finish inspecting.");
      expect(pending.className).toContain("disabled:opacity-50");
    } finally {
      // Inspections run one at a time app-wide; a stuck one would starve later tests.
      await act(async () => release?.(inspect(false)));
    }
    expect(await screen.findByRole("button", { name: "Apply to all 2" })).toBeTruthy();
  });
  it("leaves a file whose inspection failed out of the scope", async () => {
    mocks.inspect.mockImplementation((path: string) => path === "/bad.jpg" ? Promise.reject(new Error("Unreadable")) : Promise.resolve(inspect(false)));
    render(page()); await add(["/a.jpg", "/b.jpg", "/bad.jpg"]); await setFit();
    fireEvent.click(await screen.findByRole("button", { name: "Apply to 2 images" }));
    expect(outcome()).toBe("Applied to 2 images. 1 other file kept its settings.");
  });
});

const compressPage = () => <MemoryRouter><CompressPage /><DraftProbe /></MemoryRouter>;
type StoredCompressRow = { path: string; target: string; revision: number; optionsReady?: boolean; mode: { kind: string; value: number }; batch?: { label: string } };
const crow = (path: string) => (stored("compress") as unknown as StoredCompressRow[]).find(file => file.path === path)!;
const compressSeeded = (...paths: string[]) => waitFor(() => paths.forEach(path => expect(crow(path).optionsReady).toBe(true)));
async function addCompress(paths: string[]) {
  mocks.open.mockResolvedValue(paths);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  await screen.findByRole("slider", { name: "Compression quality" });
  await compressSeeded(...paths);
}

describe("mixed batches in Compress", () => {
  it("applies the selected file's compression and keeps every file's format", async () => {
    render(compressPage()); await addCompress(["/a.png", "/b.jpg"]);
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    fireEvent.change(await screen.findByRole("slider", { name: "Compression quality" }), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Compress 2 files" }));
    await waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));
    const byPath = Object.fromEntries(mocks.enqueue.mock.calls.map(([request]) => [request.input_path, request]));
    expect(byPath["/a.png"]).toMatchObject({ target: "png", compress_mode: { kind: "quality", value: 60 } });
    expect(byPath["/b.jpg"]).toMatchObject({ target: "jpeg", compress_mode: { kind: "quality", value: 60 } });
    for (const [request] of mocks.enqueue.mock.calls) expect(request).not.toHaveProperty("batch");
  });
  it("shows the batch's target size again after restoring or reapplying over an emptied field", async () => {
    mocks.inspect.mockImplementation(() => {
      const inspected = inspect(false);
      inspected.capabilities.compression = { quality: true, target_size: true, lossless: false, reason: null };
      return Promise.resolve(inspected);
    });
    render(compressPage()); await addCompress(["/a.jpg", "/b.jpg"]);
    const size = () => screen.getByRole("spinbutton", { name: "Target size value" }) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Target size" }));
    fireEvent.change(size(), { target: { value: "5" } }); fireEvent.blur(size());
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    expect(size().value).toBe("5");
    fireEvent.change(size(), { target: { value: "" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Target size unit" }), { target: { value: "kb" } });
    expect(tag("b.jpg").getByText("Edited")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use batch settings" }));
    expect(tag("b.jpg").getByText("Batch")).toBeTruthy();
    expect(size().value).toBe("5");
    expect((screen.getByRole("combobox", { name: "Target size unit" }) as HTMLSelectElement).value).toBe("mb");
    expect(Number(crow("/b.jpg").mode.value)).toBe(5 * 1024 * 1024);

    fireEvent.change(size(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    expect(size().value).toBe("5");
  });
  it("keeps a remembered target size when applying another compression mode", async () => {
    mocks.inspect.mockImplementation(() => {
      const inspected = inspect(false);
      inspected.capabilities.compression = { quality: true, target_size: true, lossless: false, reason: null };
      return Promise.resolve(inspected);
    });
    render(compressPage()); await addCompress(["/a.jpg", "/b.jpg"]);
    const size = () => screen.getByRole("spinbutton", { name: "Target size value" }) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Target size" }));
    fireEvent.change(size(), { target: { value: "500" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Target size unit" }), { target: { value: "kb" } });
    fireEvent.click(screen.getByRole("button", { name: "Quality" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Target size" }));
    expect(size().value).toBe("500");
    expect(Number(crow("/a.jpg").mode.value)).toBe(500 * 1024);
  });
  it("applies to images only in a mixed batch, and tags and restores like Convert", async () => {
    render(compressPage()); await addCompress(["/a.png", "/b.jpg", "/clip.mp4"]);
    const clipBefore = crow("/clip.mp4");
    fireEvent.change(screen.getByRole("slider", { name: "Compression quality" }), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply to 2 images" }));
    expect(outcome()).toBe("Applied to 2 images. 1 other file kept its settings.");
    expect(crow("/clip.mp4")).toEqual(clipBefore);
    expect(tag("b.jpg").getByText("→ JPEG · Quality 60")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
    fireEvent.change(screen.getByRole("slider", { name: "Compression quality" }), { target: { value: "40" } });
    expect(tag("b.jpg").getByText("Edited")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use batch settings" }));
    expect(tag("b.jpg").getByText("Batch")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Batch settings from a.png.");
    expect((screen.getByRole("slider", { name: "Compression quality" }) as HTMLInputElement).value).toBe("60");
    expect(crow("/b.jpg").target).toBe("jpeg");
  });
  it("offers no Apply for subtitle files, which Compress cannot shrink", async () => {
    const subtitle = inspect(false);
    Object.assign(subtitle.probe, { source_kind: "subtitle", image_format: null, width: null, height: null });
    subtitle.capabilities = { targets: [], compression: { quality: false, target_size: false, lossless: false, reason: "Subtitles cannot be compressed." } } as never;
    mocks.inspect.mockResolvedValue(subtitle);
    mocks.open.mockResolvedValue(["/a.srt", "/b.srt"]);
    render(compressPage());
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    expect(await screen.findByRole("button", { name: "Select b.srt" })).toBeTruthy();
    await waitFor(() => expect(screen.queryAllByText("Inspecting source…")).toEqual([]));
    expect(screen.queryByRole("button", { name: /^Apply to/ })).toBeNull();
  });
  it("saves a preset from the selected file, not the first", async () => {
    const { useAppStore } = await import("@/store/appStore");
    const originalSave = useAppStore.getState().savePreset;
    const savePreset = vi.fn().mockResolvedValue(null);
    useAppStore.setState({ savePreset });
    try {
      render(compressPage()); await addCompress(["/a.png", "/b.jpg"]);
      fireEvent.click(screen.getByRole("button", { name: "Select b.jpg" }));
      fireEvent.change(await screen.findByRole("slider", { name: "Compression quality" }), { target: { value: "60" } });
      fireEvent.click(screen.getByRole("button", { name: "Remove all" }));
      fireEvent.click(screen.getByRole("button", { name: "Save as preset" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Preset name" }), { target: { value: "Small JPEG" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(savePreset).toHaveBeenCalledOnce());
      expect(savePreset.mock.calls[0][0]).toMatchObject({ target: "jpeg", compress_mode: { kind: "quality", value: 60 }, metadata_policy: "strip_all" });
    } finally { useAppStore.setState({ savePreset: originalSave }); }
  });
  it("scopes a Compress preset to the files that can take its format", async () => {
    mocks.preset = { ...preset(null), compress_mode: { kind: "quality", value: 50 } } as Preset;
    render(compressPage()); await addCompress(["/a.png", "/clip.mp4"]);
    fireEvent.click(screen.getByRole("button", { name: "Apply test preset" }));
    expect(outcome()).toBe("Applied Photo to 1 image. 1 video kept its settings.");
  });
});
