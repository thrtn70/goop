import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { WorkspaceDraftProvider, clearWorkspaceDrafts, resetWorkspaceDrafts, useWorkspaceDraftState, withWorkspaceDrafts } from "../workspaceDrafts";
afterEach(() => { cleanup(); resetWorkspaceDrafts(); vi.unstubAllGlobals(); });
const scope = (tool: "convert" | "compress", source = "pdf") => ({ children }: { children: ReactNode }) => createElement(WorkspaceDraftProvider, { tool, scope: [source] }, children);
it("retains editable values across route unmount without running work", () => {
 const run = vi.fn();
 const first = renderHook(() => useWorkspaceDraftState("test.value", ""), { wrapper: scope("convert") });
 act(() => first.result.current[1]("unfinished")); first.unmount();
 const second = renderHook(() => useWorkspaceDraftState("test.value", ""), { wrapper: scope("convert") });
 expect(second.result.current[0]).toBe("unfinished"); expect(run).not.toHaveBeenCalled();
});
it("isolates tools and sources and applies functional setters to latest value", () => {
 const a=renderHook(()=>useWorkspaceDraftState("test.count",0),{wrapper:scope("convert")});
 const b=renderHook(()=>useWorkspaceDraftState("test.count",0),{wrapper:scope("compress")});
 const c=renderHook(()=>useWorkspaceDraftState("test.count",0),{wrapper:scope("convert","other.pdf")});
 act(()=>{a.result.current[1](n=>n+1);a.result.current[1](n=>n+1);});
 expect(a.result.current[0]).toBe(2);expect(b.result.current[0]).toBe(0);expect(c.result.current[0]).toBe(0);
});
it("explicit reset clears only its scope and ignores stale setters", () => {
 const a=renderHook(()=>useWorkspaceDraftState("test.value",""),{wrapper:scope("convert")});
 const b=renderHook(()=>useWorkspaceDraftState("test.value",""),{wrapper:scope("compress")});
 act(()=>{a.result.current[1]("a");b.result.current[1]("b");});
 const stale=a.result.current[1];
 act(()=>clearWorkspaceDrafts("convert",["pdf"]));
 act(()=>stale("late completion"));
 expect(a.result.current[0]).toBe("");expect(b.result.current[0]).toBe("b");
});
it("consumes each picker command only once across tool remounts", async () => {
 const { claimWorkspaceFilePicker } = await import("../workspaceDrafts");
 expect(claimWorkspaceFilePicker(1)).toBe(true);
 expect(claimWorkspaceFilePicker(1)).toBe(false);
 expect(claimWorkspaceFilePicker(2)).toBe(true);
});


it("retires completion authority when a source scope is recreated", () => {
  const parentDone = vi.fn();
  let complete: () => void = () => {};
  function Form({ onDone }: { onDone: () => void }) {
    const [value, setValue] = useWorkspaceDraftState("test.form", "");
    complete = onDone;
    return <input aria-label="draft" value={value} onChange={event => setValue(event.target.value)} />;
  }
  const ScopedForm = withWorkspaceDrafts(Form, "image", () => ["source", "/a.png"]);
  const sibling = renderHook(() => useWorkspaceDraftState("test.value", "sibling"), { wrapper: scope("convert", "other.pdf") });
  const first = render(<ScopedForm onDone={parentDone} />);
  const stale = complete;
  first.unmount();
  act(() => clearWorkspaceDrafts("image", ["source", "/a.png"]));
  render(<ScopedForm onDone={parentDone} />);
  fireEvent.change(screen.getByLabelText("draft"), { target: { value: "new edit" } });
  act(() => stale());
  expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("new edit");
  expect(parentDone).not.toHaveBeenCalled();
  expect(sibling.result.current[0]).toBe("sibling");
  act(() => complete());
  expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("");
  expect(parentDone).toHaveBeenCalledTimes(1);
  expect(sibling.result.current[0]).toBe("sibling");
});

it("preserves completion authority across route unmount and sibling clearing", () => {
  let complete: () => void = () => {};
  const parentDone = vi.fn();
  function Form({ onDone }: { onDone: () => void }) {
    useWorkspaceDraftState("test.form", "draft");
    complete = onDone;
    return null;
  }
  const ScopedForm = withWorkspaceDrafts(Form, "image", () => ["source", "/a.png"]);
  const first = render(<ScopedForm onDone={parentDone} />);
  const pendingCompletion = complete;
  first.unmount();
  act(() => clearWorkspaceDrafts("image", ["source", "/b.png"]));
  render(<ScopedForm onDone={parentDone} />);
  act(() => pendingCompletion());
  expect(parentDone).toHaveBeenCalledTimes(1);
  act(() => pendingCompletion());
  expect(parentDone).toHaveBeenCalledTimes(1);
});

it("finishing work clears only its own slots in a shared source scope, once", () => {
  const parentDone = vi.fn();
  let complete: () => void = () => {};
  function Rotate({ onDone }: { onDone: () => void }) {
    const [value, setValue] = useWorkspaceDraftState("test.rotate.degrees", "cw90");
    complete = onDone;
    return <input aria-label="rotate" value={value} onChange={event => setValue(event.target.value)} />;
  }
  function Resize() {
    const [value, setValue] = useWorkspaceDraftState("test.resize.width", "1024");
    return <input aria-label="resize" value={value} onChange={event => setValue(event.target.value)} />;
  }
  const ScopedRotate = withWorkspaceDrafts(Rotate, "image", () => ["source", "/a.png"], ["test.rotate."]);
  const ScopedResize = withWorkspaceDrafts(Resize, "image", () => ["source", "/a.png"]);
  render(<><ScopedResize /><ScopedRotate onDone={parentDone} /></>);
  const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input("resize"), { target: { value: "987" } });
  fireEvent.change(input("rotate"), { target: { value: "cw180" } });

  const finished = complete;
  act(() => finished());
  expect(parentDone).toHaveBeenCalledTimes(1);
  expect(input("rotate").value).toBe("cw90");
  expect(input("resize").value).toBe("987");
  act(() => finished());
  expect(parentDone).toHaveBeenCalledTimes(1);
  fireEvent.change(input("resize"), { target: { value: "640" } });
  expect(input("resize").value).toBe("640");
});

it("retiring a finished source keeps its drafts but retires its runtime lifetime", async () => {
  const { getWorkspaceScopeLifetime, retireWorkspaceSource, useWorkspaceDraftEntries } = await import("../workspaceDrafts");
  const draft = renderHook(() => useWorkspaceDraftState("test.rotate.degrees", "cw90"), { wrapper: ({ children }: { children: ReactNode }) => createElement(WorkspaceDraftProvider, { tool: "image", scope: ["source", "/a.png"], sourcePaths: ["/a.png"] }, children) });
  act(() => draft.result.current[1]("cw180"));
  const scope = { tool: "image" as const, path: ["source", "/a.png"], sources: ["/a.png"] };
  const before = getWorkspaceScopeLifetime(scope);
  const entries = renderHook(() => useWorkspaceDraftEntries());

  act(() => retireWorkspaceSource("image", "/a.png"));
  expect(getWorkspaceScopeLifetime(scope)).not.toBe(before);
  expect(draft.result.current[0]).toBe("cw180");
  expect(entries.result.current[JSON.stringify(["image", "source", "/a.png", "test.rotate.degrees"])]).toEqual({ value: "cw180" });
  act(() => draft.result.current[1]("cw270"));
  expect(draft.result.current[0]).toBe("cw270");
});

const imageScope = (...path: string[]) => ({ children }: { children: ReactNode }) =>
  createElement(WorkspaceDraftProvider, { tool: "image", scope: path, sourcePaths: path.slice(1) }, children);

it("retiring a finished source drops only its untouched seeded drafts and retires their setters", async () => {
  const { retireWorkspaceSource, useWorkspaceDraftEntries } = await import("../workspaceDrafts");
  const key = (...parts: string[]) => JSON.stringify(["image", ...parts]);
  const untouched = renderHook(() => useWorkspaceDraftState("test.resize.width", 1024), { wrapper: imageScope("source", "/a.png") });
  const edited = renderHook(() => useWorkspaceDraftState("test.rotate.degrees", "cw90"), { wrapper: imageScope("source", "/a.png") });
  const editedToDefault = renderHook(() => useWorkspaceDraftState("test.watermark.opacity", 50), { wrapper: imageScope("source", "/a.png") });
  const batch = renderHook(() => useWorkspaceDraftState("test.quality", 75), { wrapper: imageScope("batch", "/a.png", "/b.png") });
  const otherSource = renderHook(() => useWorkspaceDraftState("test.resize.width", 1024), { wrapper: imageScope("source", "/b.png") });
  const page = renderHook(() => useWorkspaceDraftState("test.page.op", "rotate"), { wrapper: imageScope() });
  act(() => edited.result.current[1]("cw180"));
  act(() => editedToDefault.result.current[1](10));
  act(() => editedToDefault.result.current[1](50));
  const staleSetter = untouched.result.current[1];
  untouched.unmount(); edited.unmount(); editedToDefault.unmount(); batch.unmount();
  const entries = renderHook(() => useWorkspaceDraftEntries());

  act(() => retireWorkspaceSource("image", "/a.png"));
  expect(Object.keys(entries.result.current).sort()).toEqual([
    key("source", "/a.png", "test.rotate.degrees"),
    key("source", "/a.png", "test.watermark.opacity"),
    key("source", "/b.png", "test.resize.width"),
    key("test.page.op"),
  ].sort());
  expect(otherSource.result.current[0]).toBe(1024);
  expect(page.result.current[0]).toBe("rotate");
  act(() => staleSetter(2048));
  expect(entries.result.current[key("source", "/a.png", "test.resize.width")]).toBeUndefined();
});

it("retiring a finished source keeps its drafts restored from saved storage, and its untouched defaults never fill storage", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const restoredKey = JSON.stringify(["image", "source", "/a.png", "ImageResizeFlow.width"]);
  const earlier = Object.fromEntries(Array.from({ length: 494 }, (_, i) => [JSON.stringify(["image", "source", `/${i}.png`, "ImageRotateFlow.degrees"]), { value: "cw180" }]));
  const values = new Map([[v2Key, JSON.stringify({ version: 2, entries: { ...earlier, [restoredKey]: { value: 1024 } } })]]);
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => { values.set(storageKey, value); },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image", scope: ["source", "/a.png"], sourcePaths: ["/a.png"] }, children);
  const persistence = renderHook(() => drafts.useDraftPersistence());
  const forms = renderHook(() => [
    drafts.useWorkspaceDraftState("ImageResizeFlow.width", 1024),
    drafts.useWorkspaceDraftState("ImageResizeFlow.height", 1024),
    drafts.useWorkspaceDraftState("ImageResizeFlow.mode", "fit_within"),
    drafts.useWorkspaceDraftState("ImageResizeFlow.scale", 100),
    drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "cw90"),
    drafts.useWorkspaceDraftState("ImageWatermarkFlow.opacity", 50),
    drafts.useWorkspaceDraftState("ImageWatermarkFlow.text", "Goop"),
  ], { wrapper });
  expect(persistence.result.current.kind).toBe("ok");
  forms.unmount();

  act(() => drafts.retireWorkspaceSource("image", "/a.png"));
  expect(persistence.result.current.kind).toBe("ok");
  const entries = renderHook(() => drafts.useWorkspaceDraftEntries());
  expect(Object.keys(entries.result.current).filter(key => key.includes("/a.png"))).toEqual([restoredKey]);
  const saved = (JSON.parse(values.get(v2Key) ?? "{}") as { entries: Record<string, unknown> }).entries;
  expect(Object.keys(saved)).toHaveLength(495);
  expect(saved[restoredKey]).toEqual({ value: 1024 });
});

it("owns nested video draft settings independently of caller objects", () => {
  const value = {kind:"encode" as const,codec:"h264" as const,processor:"software" as const,speed:"medium" as const,rate_control:{kind:"constant_quality" as const,crf:23},resize:{kind:"fit_within" as const,width:1920,height:1080},frame_rate:{kind:"constant" as const,numerator:24000,denominator:1001}};
  const saved = renderHook(() => useWorkspaceDraftState("VideoOptionsPanel.savedSoftware",value),{wrapper:scope("convert","video")});
  value.rate_control.crf=44;
  value.resize.width=640;
  value.frame_rate.numerator=60;
  expect(saved.result.current[0].rate_control.crf).toBe(23);
  expect(saved.result.current[0].resize.width).toBe(1920);
  expect(saved.result.current[0].frame_rate.numerator).toBe(24000);
  const next = {...value,rate_control:{kind:"constant_quality" as const,crf:30},resize:{...value.resize,width:1280},frame_rate:{...value.frame_rate,numerator:30000}};
  act(() => saved.result.current[1](next));
  next.rate_control.crf=50;
  next.resize.width=320;
  next.frame_rate.numerator=25;
  expect(saved.result.current[0].rate_control.crf).toBe(30);
  expect(saved.result.current[0].resize.width).toBe(1280);
  expect(saved.result.current[0].frame_rate.numerator).toBe(30000);
});

it("owns selected track identity independently of caller objects", () => {
  const trackOptions = {kind:"audio" as const,stream_index:1,source:{version:1,canonical_path:"/movie.mkv",size_bytes:"4096",modified_unix_ns:"1700000000000000000",inventory:{version:1,streams:[{index:1,codec_type:"audio",codec_name:{kind:"value" as const,value:"aac"},container_stream_id:{kind:"missing" as const},language:{kind:"value" as const,value:"eng"},title:{kind:"value" as const,value:"Commentary"},disposition:{default:false,forced:false,attached_pic:false,other:{},malformed:false}}]}}};
  const files = [{path:"/movie.mkv",sourceDir:"/",target:"mp3",trackOptions}];
  const saved = renderHook(() => useWorkspaceDraftState("ConvertPage.files", files), {wrapper:scope("convert","movie")});
  trackOptions.source.inventory.streams[0].title.value = "Changed";
  (trackOptions.source.inventory.streams[0].disposition.other as Record<string, boolean>).commentary = true;
  const owned = saved.result.current[0][0].trackOptions;
  expect(owned.source.inventory.streams[0].title.value).toBe("Commentary");
  expect(owned.source.inventory.streams[0].disposition.other).toEqual({});
});

it("blocks autosave, Retry writes and ordinary reset after an unreadable v2 initialization", async () => {
  const reads: string[] = [];
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => {
      reads.push(storageKey);
      if (storageKey === "goop.workspace-drafts.v2") throw new Error("private read detail");
      return null;
    },
    setItem: (_storageKey: string, value: string) => { writes.push(value); },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const failed = renderHook(() => drafts.useDraftPersistenceFailed());
  const edit = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "cw90"), { wrapper });

  expect(failed.result.current).toBe(true);
  act(() => edit.result.current[1]("ccw90"));
  expect(edit.result.current[0]).toBe("ccw90");
  act(() => drafts.retryDraftPersistence());
  expect(edit.result.current[0]).toBe("ccw90");
  act(() => drafts.resetWorkspaceDrafts());
  expect(writes).toEqual([]);
  expect(failed.result.current).toBe(true);
  // Load and Retry each read both saves; the stale tag check reads only the
  // shared one. None looks past the refused save to the older key.
  expect(reads.filter(key => key === "goop.workspace-drafts.tag-edits.v1")).toHaveLength(2);
  expect(new Set(reads)).toEqual(new Set(["goop.workspace-drafts.v2", "goop.workspace-drafts.tag-edits.v1"]));
});

it.each([
  ["malformed", "{"],
  ["future", JSON.stringify({ version: 99, entries: {} })],
] as const)("keeps %s v2 protected through edits, Retry and ordinary reset", async (_reason, raw) => {
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => storageKey === "goop.workspace-drafts.v2" ? raw : null,
    setItem: (_storageKey: string, value: string) => { writes.push(value); },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const failed = renderHook(() => drafts.useDraftPersistenceFailed());
  const edit = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "cw90"), { wrapper });

  expect(failed.result.current).toBe(true);
  act(() => edit.result.current[1]("ccw90"));
  act(() => drafts.retryDraftPersistence());
  act(() => drafts.resetWorkspaceDrafts());
  expect(failed.result.current).toBe(true);
  expect(writes).toEqual([]);
});

it.each([
  ["found at launch", true],
  ["found after launch", false],
] as const)("never recovers over newer-format v2 data that exceeds the size limit, %s", async (_label, atLaunch) => {
  const v2Key = "goop.workspace-drafts.v2";
  const newer = JSON.stringify({ version: 3, entries: { [JSON.stringify(["image", "ImagePage.files"])]: { value: ["x".repeat(600 * 1024)] } } });
  const values = new Map([[v2Key, atLaunch ? newer : "{"]]);
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => { writes.push(storageKey); values.set(storageKey, value); },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const available = renderHook(() => drafts.useDraftRecoveryAvailable());
  const edit = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "cw90"), { wrapper });
  act(() => edit.result.current[1]("ccw90"));
  values.set(v2Key, newer);

  let recovered = true;
  act(() => { recovered = drafts.recoverSavedDrafts(); });
  expect(recovered).toBe(false);
  expect(available.result.current).toBe(false);
  expect(values.get(v2Key)).toBe(newer);
  expect(writes).toEqual([]);
});

const oversizedFiles = { [JSON.stringify(["image", "ImagePage.files"])]: { value: ["x".repeat(600 * 1024)] } };
const tooManyRotations = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [JSON.stringify(["image", "source", `/${i}.png`, "ImageRotateFlow.degrees"]), { value: "cw90" }]));
it.each([
  ["newer-format data with its version after the entries", "goop.workspace-drafts.v2", JSON.stringify({ entries: oversizedFiles, version: 3 })],
  ["newer-format data in the older slot", "goop.workspace-drafts.v1", JSON.stringify({ version: 2, entries: oversizedFiles })],
  // A save no writer here produces, and none of which a recovery could read.
  ["current-format data", "goop.workspace-drafts.v2", JSON.stringify({ version: 2, entries: oversizedFiles })],
  ["current-format data with more entries than a save holds", "goop.workspace-drafts.v2", JSON.stringify({ version: 2, entries: tooManyRotations })],
  ["older-format data with more entries than a save holds", "goop.workspace-drafts.v2", JSON.stringify({ version: 1, entries: tooManyRotations })],
] as const)("never recovers over oversized %s", async (_label, slot, newer) => {
  const values = new Map<string, string>([[slot, "{"]]);
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => { writes.push(storageKey); values.set(storageKey, value); },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const available = renderHook(() => drafts.useDraftRecoveryAvailable());
  expect(available.result.current).toBe(true);
  values.set(slot, newer);

  let recovered = true;
  act(() => { recovered = drafts.recoverSavedDrafts(); });
  expect(recovered).toBe(false);
  expect(available.result.current).toBe(false);
  expect(values.get(slot)).toBe(newer);
  expect(writes).toEqual([]);
});

async function renderPendingRotation(values: Map<string, string>, failWrites: { current: boolean }) {
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => {
      if (failWrites.current) throw new Error("quota");
      values.set(storageKey, value);
    },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const parentDone = vi.fn();
  let complete: () => void = () => {};
  function Form({ onDone }: { onDone: () => void }) {
    const [degrees, setDegrees] = drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "cw90");
    complete = onDone;
    return <input aria-label="degrees" value={degrees} onChange={event => setDegrees(event.target.value)} />;
  }
  const ScopedForm = drafts.withWorkspaceDrafts(Form, "image", () => ["source", "/a.png"]);
  render(<ScopedForm onDone={parentDone} />);
  fireEvent.change(screen.getByLabelText("degrees"), { target: { value: "cw180" } });
  return { drafts, parentDone, pending: complete, complete: () => complete(), degrees: () => (screen.getByLabelText("degrees") as HTMLInputElement).value };
}
const rotationKey = JSON.stringify(["image", "source", "/a.png", "ImageRotateFlow.degrees"]);
const savedRotation = (version: 1 | 2) => JSON.stringify({ version, entries: { [rotationKey]: { value: "cw270" } } });

it("keeps recovered drafts when an operation submitted before recovery completes", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const refused = JSON.stringify({ version: 2, entries: { [rotationKey]: { value: "cw270" }, [JSON.stringify(["image", "Unknown.slot"])]: { value: "x" } } });
  const values = new Map([[v2Key, refused]]);
  const rotation = await renderPendingRotation(values, { current: false });

  let recovered = false;
  act(() => { recovered = rotation.drafts.recoverSavedDrafts(); });
  expect(recovered).toBe(true);
  expect(rotation.degrees()).toBe("cw270");
  act(() => rotation.pending());
  expect(rotation.degrees()).toBe("cw270");
  expect(rotation.parentDone).not.toHaveBeenCalled();
  const persistence = await import("../workspacePersistence");
  expect(persistence.decodeDraftEntries(values.get(v2Key) ?? "")[rotationKey]).toEqual({ value: "cw270" });

  act(() => rotation.complete());
  expect(rotation.degrees()).toBe("cw90");
  expect(rotation.parentDone).toHaveBeenCalledTimes(1);
});

it.each([
  ["unreadable v2 is repaired", [["goop.workspace-drafts.v2", "{"]], false, (values: Map<string, string>) => values.set("goop.workspace-drafts.v2", savedRotation(2))],
  ["a failed migration finds v2", [["goop.workspace-drafts.v1", savedRotation(1).replace("cw270", "cw90")]], true, (values: Map<string, string>) => values.set("goop.workspace-drafts.v2", savedRotation(2))],
  ["a failed migration finds changed v1", [["goop.workspace-drafts.v1", savedRotation(1).replace("cw270", "cw90")]], true, (values: Map<string, string>) => values.set("goop.workspace-drafts.v1", savedRotation(1))],
  ["a failed write finds only v1", [], true, (values: Map<string, string>) => values.set("goop.workspace-drafts.v1", savedRotation(1))],
] as const)("keeps drafts Retry hydrates when %s under a pending operation", async (_label, initial, failAtLaunch, change) => {
  const values = new Map<string, string>(initial);
  const failWrites = { current: failAtLaunch };
  const rotation = await renderPendingRotation(values, failWrites);
  expect(rotation.degrees()).toBe("cw180");

  change(values);
  failWrites.current = false;
  act(() => rotation.drafts.retryDraftPersistence());
  expect(rotation.degrees()).toBe("cw270");
  act(() => rotation.pending());
  expect(rotation.degrees()).toBe("cw270");
  expect(rotation.parentDone).not.toHaveBeenCalled();

  act(() => rotation.complete());
  expect(rotation.degrees()).toBe("cw90");
  expect(rotation.parentDone).toHaveBeenCalledTimes(1);
});

const refusedSave = (entries: Record<string, { value: unknown }>, tool: string) =>
  JSON.stringify({ version: 2, entries: { ...entries, [JSON.stringify([tool, "Unknown.slot"])]: { value: "x" } } });

it("keeps another source's recovered drafts from a pending operation whose parent forgets every source", async () => {
  const otherKey = JSON.stringify(["image", "source", "/b.png", "ImageRotateFlow.degrees"]);
  const values = new Map([["goop.workspace-drafts.v2", refusedSave({ [otherKey]: { value: "cw270" } }, "image")]]);
  const rotation = await renderPendingRotation(values, { current: false });
  rotation.parentDone.mockImplementation(() => {
    rotation.drafts.forgetWorkspaceSource("image", "/a.png");
    rotation.drafts.forgetWorkspaceSource("image", "/b.png");
  });
  const entries = renderHook(() => rotation.drafts.useWorkspaceDraftEntries());

  act(() => { rotation.drafts.recoverSavedDrafts(); });
  expect(entries.result.current[otherKey]).toEqual({ value: "cw270" });
  act(() => rotation.pending());
  expect(rotation.parentDone).not.toHaveBeenCalled();
  expect(entries.result.current[otherKey]).toEqual({ value: "cw270" });
});

it("leaves a pending operation's completion alone when recovered drafts belong to another tool", async () => {
  const convertKey = JSON.stringify(["convert", "source", "/c.mov", "ConvertActionBar.overrideDir"]);
  const values = new Map([["goop.workspace-drafts.v2", refusedSave({ [convertKey]: { value: "/out" } }, "convert")]]);
  const rotation = await renderPendingRotation(values, { current: false });
  const entries = renderHook(() => rotation.drafts.useWorkspaceDraftEntries());

  act(() => { rotation.drafts.recoverSavedDrafts(); });
  expect(entries.result.current[convertKey]).toEqual({ value: "/out" });
  act(() => rotation.pending());
  expect(rotation.degrees()).toBe("cw90");
  expect(rotation.parentDone).toHaveBeenCalledTimes(1);
  expect(entries.result.current[convertKey]).toEqual({ value: "/out" });
});

it("leaves a pending operation's completion alone when Retry hydrates no saved drafts", async () => {
  const values = new Map([["goop.workspace-drafts.v2", "{"]]);
  const rotation = await renderPendingRotation(values, { current: false });

  values.set("goop.workspace-drafts.v2", JSON.stringify({ version: 2, entries: {} }));
  act(() => rotation.drafts.retryDraftPersistence());
  act(() => rotation.pending());
  expect(rotation.parentDone).toHaveBeenCalledTimes(1);
});

it("retains immediate edits after a failed migration and retries only after re-reading exact v1", async () => {
  const legacyKey = "goop.workspace-drafts.v1";
  const v2Key = "goop.workspace-drafts.v2";
  const entryKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
  const legacyRaw = JSON.stringify({ version: 1, entries: { [entryKey]: { value: "cw90" } } });
  const values = new Map([[legacyKey, legacyRaw]]);
  let failWrites = true;
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => {
      if (failWrites) throw new Error("quota");
      values.set(storageKey, value);
    },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const persistence = await import("../workspacePersistence");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const failed = renderHook(() => drafts.useDraftPersistenceFailed());
  const edit = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "none"), { wrapper });

  expect(edit.result.current[0]).toBe("cw90");
  expect(failed.result.current).toBe(true);
  act(() => edit.result.current[1]("ccw90"));
  expect(values.get(legacyKey)).toBe(legacyRaw);
  expect(values.has(v2Key)).toBe(false);

  failWrites = false;
  act(() => drafts.retryDraftPersistence());
  expect(failed.result.current).toBe(false);
  expect(edit.result.current[0]).toBe("ccw90");
  expect(persistence.decodeDraftEntries(values.get(v2Key) ?? "")).toEqual({
    [entryKey]: { value: "ccw90" },
  });
  expect(values.get(legacyKey)).toBe(legacyRaw);
});

it("re-hydrates repaired protected v2 data before allowing persistence", async () => {
  const v2Key = "goop.workspace-drafts.v2";
  const entryKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
  const values = new Map([[v2Key, "{"]]);
  const writes: string[] = [];
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => { writes.push(value); values.set(storageKey, value); },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const persistence = await import("../workspacePersistence");
  const failed = renderHook(() => drafts.useDraftPersistenceFailed());
  expect(failed.result.current).toBe(true);

  const repaired = persistence.encodeDraftEntries({ [entryKey]: { value: "ccw90" } });
  values.set(v2Key, repaired);
  act(() => drafts.retryDraftPersistence());

  expect(failed.result.current).toBe(false);
  expect(writes).toEqual([]);
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const restored = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "none"), { wrapper });
  expect(restored.result.current[0]).toBe("ccw90");
});

it.each([
  ["malformed", "{", false],
  ["future", JSON.stringify({ version: 99, entries: {} }), false],
  ["read error", JSON.stringify({ version: 2, entries: {} }), true],
] as const)("enters protected mode when Retry discovers %s v2 after an ordinary write failure", async (_reason, protectedRaw, readError) => {
  const v2Key = "goop.workspace-drafts.v2";
  const entryKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
  const values = new Map([[v2Key, JSON.stringify({ version: 2, entries: { [entryKey]: { value: "cw90" } } })]]);
  const writes: string[] = [];
  let failWrites = true;
  let failReads = false;
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => {
      if (failReads && storageKey === v2Key) throw new Error("unavailable");
      return values.get(storageKey) ?? null;
    },
    setItem: (storageKey: string, value: string) => {
      writes.push(value);
      if (failWrites) throw new Error("quota");
      values.set(storageKey, value);
    },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const failed = renderHook(() => drafts.useDraftPersistenceFailed());
  const edit = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "none"), { wrapper });

  act(() => edit.result.current[1]("ccw90"));
  expect(failed.result.current).toBe(true);
  expect(writes).toHaveLength(1);
  values.set(v2Key, protectedRaw);
  failReads = readError;
  failWrites = false;
  act(() => drafts.retryDraftPersistence());
  act(() => edit.result.current[1]("rotate180"));
  act(() => drafts.resetWorkspaceDrafts());
  expect(failed.result.current).toBe(true);
  expect(writes).toHaveLength(1);
  expect(values.get(v2Key)).toBe(protectedRaw);
});

it("keeps a failed migration pending when its retained v1 disappears before Retry", async () => {
  const legacyKey = "goop.workspace-drafts.v1";
  const v2Key = "goop.workspace-drafts.v2";
  const entryKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
  const values = new Map([[legacyKey, JSON.stringify({ version: 1, entries: { [entryKey]: { value: "cw90" } } })]]);
  const writes: string[] = [];
  let failWrites = true;
  vi.stubGlobal("localStorage", {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => {
      writes.push(value);
      if (failWrites) throw new Error("quota");
      values.set(storageKey, value);
    },
  });
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const wrapper = ({ children }: { children: ReactNode }) => createElement(drafts.WorkspaceDraftProvider, { tool: "image" }, children);
  const failed = renderHook(() => drafts.useDraftPersistenceFailed());
  const edit = renderHook(() => drafts.useWorkspaceDraftState("ImageRotateFlow.degrees", "none"), { wrapper });
  expect(failed.result.current).toBe(true);

  values.delete(legacyKey);
  failWrites = false;
  act(() => drafts.retryDraftPersistence());
  act(() => edit.result.current[1]("ccw90"));
  expect(failed.result.current).toBe(true);
  expect(values.has(v2Key)).toBe(false);
  expect(writes).toHaveLength(1);
});

it("recovers the readable edits when only the saved edits are damaged, backing up both parts", async () => {
  const keys = await import("../draftStorageKeys");
  const filesKey = JSON.stringify(["metadata", "MetadataPage.files"]);
  const editKey = (path: string) => JSON.stringify(["metadata", "source", path, "AudioTagForm.edits"]);
  const files = { [filesKey]: { value: ["/a.flac"] } };
  const good = { [editKey("/a.flac")]: { value: { title: { value: "New", base: "" } } } };
  const main = JSON.stringify({ version: 2, entries: files });
  const side = JSON.stringify({ version: 1, entries: { ...good, [editKey("/b.flac")]: { value: { title: "Bad" } } } });
  const values = new Map([[keys.DRAFT_STORAGE_KEY, main], [keys.TAG_EDIT_STORAGE_KEY, side]]);
  const storage = {
    getItem: (storageKey: string) => values.get(storageKey) ?? null,
    setItem: (storageKey: string, value: string) => { values.set(storageKey, value); },
  };
  vi.stubGlobal("localStorage", storage);
  vi.resetModules();
  const drafts = await import("../workspaceDrafts");
  const persistence = await import("../workspacePersistence");
  const available = renderHook(() => drafts.useDraftRecoveryAvailable());
  expect(available.result.current).toBe(true);

  let recovered = false;
  act(() => { recovered = drafts.recoverSavedDrafts(); });
  expect(recovered).toBe(true);
  expect(JSON.parse(values.get(`${keys.DRAFT_BACKUP_KEY}.0`) ?? "null"))
    .toEqual({ parts: { [keys.DRAFT_STORAGE_KEY]: main, [keys.TAG_EDIT_STORAGE_KEY]: side } });
  // The damaged save had no record of its shared save, so the edit it keeps is checked against the file again.
  const unchecked = { [editKey("/a.flac")]: { value: { title: { value: "New", base: null } } } };
  expect(persistence.loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, ...unchecked } });
});
