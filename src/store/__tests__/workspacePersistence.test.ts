import { describe, expect, it } from "vitest";
import {
  admitDraftEntries,
  decodeDraftEntries,
  DRAFT_BYTE_LIMIT,
  DRAFT_ENTRY_LIMIT,
  DRAFT_STORAGE_KEY,
  encodeDraftEntries,
  LEGACY_DRAFT_STORAGE_KEY,
  loadDraftEntries,
  loadDraftEntriesOutcome,
  persistDraftEntries,
  readSavedDraftsRaw,
  saveDraftEntries,
  saveDraftEntriesOutcome,
  TAG_EDIT_STORAGE_KEY,
} from "../workspacePersistence";
import { draftTextHash } from "../draftPair";
import { legacyTagValues } from "../legacyTagDrafts";
import type { CausalOwner, ResponsivenessRecorder, SpanKind } from "@/performance/responsiveness";
import { NOOP_RESPONSIVENESS_RECORDER } from "@/performance/responsiveness";
import { armNextDraftWriteFailure } from "@/performance/responsivenessBootstrap";
const key = (slot: string) => JSON.stringify(["image", slot]);
const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
// Every entry is admissible on its own; together they pass the 500-entry limit.
const overEntryLimit = Object.fromEntries(Array.from({ length: 501 }, (_, i) =>
  [JSON.stringify(["image", "source", `/photo-${i}.png`, "ImageRotateFlow.degrees"]), { value: "cw90" }]));

function recordingRecorder() {
  const calls: Array<readonly unknown[]> = [];
  const owner: CausalOwner = { kind: "setup", setup_id: 1 };
  let nextSpan = 1;
  const recorder = {
    startSetup: (targetId: string) => { calls.push(["startSetup", targetId]); return owner; },
    settleSetup: (actual: CausalOwner) => { calls.push(["settleSetup", actual]); },
    cancelSetup: (actual: CausalOwner) => { calls.push(["cancelSetup", actual]); },
    startSpan: ({ kind }: { kind: SpanKind }) => { calls.push(["startSpan", kind]); return nextSpan++; },
    endSpan: (spanId: number) => { calls.push(["endSpan", spanId]); },
    cancelSpan: (spanId: number) => { calls.push(["cancelSpan", spanId]); },
  } as unknown as ResponsivenessRecorder;
  return { calls, recorder, owner };
}

describe("durable editable drafts", () => {
  it("roundtrips editable source lists and app-icon sets", () => {
    const entries = { [key("ImagePage.files")]: {value:["/photo.png"]},
      [key("ImageAppIconFlow.selected")]: {value:new Set(["macos", "windows"])} };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect(restored).toEqual(entries);
  });
  it("rejects corruption, unknown versions and oversized snapshots", () => {
    expect(decodeDraftEntries("{")).toEqual({});
    expect(decodeDraftEntries('{"version":99,"entries":{}}')).toEqual({});
    expect(decodeDraftEntries("x".repeat(524289))).toEqual({});
  });
  it("drops malformed file lists and unknown runtime slots independently", () => {
    const raw = JSON.stringify({version:1, entries:{
      [key("ImagePage.files")]:{value:[null]},
      [key("ImageRotateFlow.degrees")]:{value:"cw90"},
      [key("Runtime.promise")]:{value:{}},
    }});
    expect(decodeDraftEntries(raw)).toEqual({[key("ImageRotateFlow.degrees")]:{value:"cw90"}});
  });
  it("persists removal without resurrecting older files", () => {
    const values=new Map<string,string>();
    const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};
    expect(saveDraftEntries(storage,{[key("ImagePage.files")]:{value:["/a.png"]}})).toBe(true);
    expect(saveDraftEntries(storage,{})).toBe(true);
    expect(loadDraftEntries(storage)).toEqual({});
  });
  it("handles unavailable storage without losing in-memory state", () => {
    const storage={getItem:()=>{throw Error("unavailable");},setItem:()=>{throw Error("quota");}};
    expect(loadDraftEntries(storage)).toEqual({});
    expect(saveDraftEntries(storage,{})).toBe(false);
  });
  it("injects exactly one performance-mode write failure before restoring normal storage", () => {
    const writes: string[] = [];
    const storage = { getItem: () => null, setItem: (_key: string, value: string) => { writes.push(value); } };
    armNextDraftWriteFailure();

    expect(persistDraftEntries(storage, {}, NOOP_RESPONSIVENESS_RECORDER)).toEqual({ ok: false, phase: "write" });
    expect(writes).toHaveLength(0);
    expect(persistDraftEntries(storage, {}, NOOP_RESPONSIVENESS_RECORDER).ok).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it("writes a version-2 envelope in a new namespace", () => {
    const entries = { [key("ImageRotateFlow.degrees")]: { value: "cw90" } };
    const raw = encodeDraftEntries(entries);
    expect(JSON.parse(raw)).toMatchObject({ version: 2, entries });
    expect(DRAFT_STORAGE_KEY).toBe("goop.workspace-drafts.v2");
    expect(LEGACY_DRAFT_STORAGE_KEY).toBe("goop.workspace-drafts.v1");
    expect(decodeDraftEntries(raw)).toEqual(entries);
  });

  it("migrates validated v1 once while retaining its exact bytes", () => {
    const oldSlot = JSON.stringify(["convert", "source", "/movie.mp4", "VideoOptionsPanel.savedCustom"]);
    const newSlot = JSON.stringify(["convert", "source", "/movie.mp4", "VideoOptionsPanel.savedSoftware"]);
    const software = { kind: "encode", codec: "h264", processor: "software", speed: "medium",
      rate_control: { kind: "constant_quality", crf: 23 } };
    const legacyRaw = JSON.stringify({ version: 1, entries: {
      [oldSlot]: { value: software },
      [key("ImageRotateFlow.degrees")]: { value: "cw90" },
    } });
    const values = new Map([[LEGACY_DRAFT_STORAGE_KEY, legacyRaw]]);
    const storage = {
      getItem: (storageKey: string) => values.get(storageKey) ?? null,
      setItem: (storageKey: string, value: string) => { values.set(storageKey, value); },
    };

    expect(loadDraftEntriesOutcome(storage)).toEqual({
      kind: "ready",
      entries: {
        [newSlot]: { value: software },
        [key("ImageRotateFlow.degrees")]: { value: "cw90" },
      },
    });
    expect(values.get(LEGACY_DRAFT_STORAGE_KEY)).toBe(legacyRaw);
    expect(decodeDraftEntries(values.get(DRAFT_STORAGE_KEY) ?? "")).toEqual({
      [newSlot]: { value: software },
      [key("ImageRotateFlow.degrees")]: { value: "cw90" },
    });
  });

  it("migrates an intentional null saved Custom value into null saved Software", () => {
    const oldSlot = JSON.stringify(["convert", "source", "/movie.mp4", "VideoOptionsPanel.savedCustom"]);
    const newSlot = JSON.stringify(["convert", "source", "/movie.mp4", "VideoOptionsPanel.savedSoftware"]);
    const legacyRaw = JSON.stringify({ version: 1, entries: { [oldSlot]: { value: null } } });
    const values = new Map([[LEGACY_DRAFT_STORAGE_KEY, legacyRaw]]);

    expect(loadDraftEntriesOutcome({
      getItem: storageKey => values.get(storageKey) ?? null,
      setItem: (storageKey, value) => { values.set(storageKey, value); },
    })).toEqual({ kind: "ready", entries: { [newSlot]: { value: null } } });
    expect(values.get(LEGACY_DRAFT_STORAGE_KEY)).toBe(legacyRaw);
    expect(decodeDraftEntries(values.get(DRAFT_STORAGE_KEY) ?? "")).toEqual({ [newSlot]: { value: null } });
  });

  it("reports a failed migration without changing v1 or claiming readiness", () => {
    const legacyRaw = JSON.stringify({ version: 1, entries: {
      [key("ImageRotateFlow.degrees")]: { value: "cw90" },
    } });
    const writes: string[] = [];
    const outcome = loadDraftEntriesOutcome({
      getItem: storageKey => storageKey === LEGACY_DRAFT_STORAGE_KEY ? legacyRaw : null,
      setItem: (_storageKey, value) => { writes.push(value); throw new Error("quota"); },
    });

    expect(outcome).toEqual({
      kind: "migration_pending",
      entries: { [key("ImageRotateFlow.degrees")]: { value: "cw90" } },
      legacy_raw: legacyRaw,
    });
    expect(writes).toHaveLength(1);
  });

  it.each([
    ["malformed", "{"],
    ["future", JSON.stringify({ version: 99, entries: {} })],
  ] as const)("protects %s v2 data and never falls back to stale v1", (reason, v2Raw) => {
    const reads: string[] = [];
    const outcome = loadDraftEntriesOutcome({
      getItem: storageKey => {
        reads.push(storageKey);
        if (storageKey === DRAFT_STORAGE_KEY) return v2Raw;
        if (storageKey !== LEGACY_DRAFT_STORAGE_KEY) return null;
        return JSON.stringify({ version: 1, entries: { [key("ImageRotateFlow.degrees")]: { value: "cw90" } } });
      },
      setItem: () => { throw new Error("must not write"); },
    });
    expect(outcome).toEqual({ kind: "protected", reason });
    // The tag save is still read: a newer Goop's save there outranks this one.
    expect(reads).toEqual([DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY]);
  });

  const oversizedEntries = { [key("ImagePage.files")]: { value: ["x".repeat(600 * 1024)] } };
  it.each([
    ["a newer version first", DRAFT_STORAGE_KEY, JSON.stringify({ version: 3, entries: oversizedEntries }), "future"],
    ["a newer version first, over the limit only in bytes", DRAFT_STORAGE_KEY, JSON.stringify({ version: 3, entries: { [key("ImagePage.files")]: { value: ["€".repeat(200 * 1024)] } } }), "future"],
    ["a newer version after the entries", DRAFT_STORAGE_KEY, JSON.stringify({ entries: oversizedEntries, version: 3 }), "future"],
    ["a newer version in the older slot", LEGACY_DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: oversizedEntries }), "future"],
    ["the current version too far from the start", DRAFT_STORAGE_KEY, `{${" ".repeat(64)}${JSON.stringify({ version: 2, entries: oversizedEntries }).slice(1)}`, "future"],
    ["no envelope", DRAFT_STORAGE_KEY, "x".repeat(600 * 1024), "future"],
    ["the current version first", DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: oversizedEntries }), "oversized"],
    ["an older version first", DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: oversizedEntries }), "oversized"],
    ["the older version first in the older slot", LEGACY_DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: oversizedEntries }), "oversized"],
    ["more entries than a save holds", DRAFT_STORAGE_KEY, JSON.stringify({ version: 2, entries: overEntryLimit }), "oversized"],
    // Recovery reads such a save at its own version, where the limit still applies.
    ["more entries than a save holds at an older version", DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, entries: overEntryLimit }), "oversized"],
  ] as const)("protects saved drafts over the size limit that hold %s", (_label, storageKey, raw, reason) => {
    const outcome = loadDraftEntriesOutcome({
      getItem: candidate => candidate === storageKey ? raw : null,
      setItem: () => { throw new Error("must not write"); },
    });
    expect(outcome).toEqual({ kind: "protected", reason });
  });

  it("protects v2 when a known slot is invalid instead of silently erasing it", () => {
    const invalid = JSON.stringify({ version: 2, entries: {
      [key("ImageRotateFlow.degrees")]: { value: "cw90" },
      [JSON.stringify(["convert", "source", "/movie.mp4", "VideoOptionsPanel.savedSoftware"])]: {
        value: { kind: "hardware_encode", codec: "h264", hardware_policy: { kind: "required" },
          rate_control: { kind: "average_bitrate", kbps: 5000 } },
      },
    } });
    expect(loadDraftEntriesOutcome({ getItem: storageKey => storageKey === DRAFT_STORAGE_KEY ? invalid : null, setItem: () => undefined }))
      .toEqual({ kind: "protected", reason: "malformed" });
  });

  it("restores a remembered Compress quality and protects one that is not a number", () => {
    const slot = JSON.stringify(["compress", "source", "/a.jpg", "CompressControls.lastQuality"]);
    const load = (value: unknown) => {
      const raw = JSON.stringify({ version: 2, entries: { [slot]: { value } } });
      return loadDraftEntriesOutcome({ getItem: storageKey => storageKey === DRAFT_STORAGE_KEY ? raw : null, setItem: () => undefined });
    };
    expect(load(63)).toEqual({ kind: "ready", entries: { [slot]: { value: 63 } } });
    expect(load("63")).toEqual({ kind: "protected", reason: "malformed" });
    expect(load(null)).toEqual({ kind: "protected", reason: "malformed" });
  });

  it("restores PDF page drafts with the rotations page cards write and protects any other", () => {
    const slot = JSON.stringify(["compress", "pdf", "/doc.pdf", "PdfRotateFlow.pages"]);
    const load = (rotation: unknown) => {
      const raw = JSON.stringify({ version: 2, entries: { [slot]: { value: [{ originalPage: 1, deleted: false, rotation }] } } });
      return loadDraftEntriesOutcome({ getItem: storageKey => storageKey === DRAFT_STORAGE_KEY ? raw : null, setItem: () => { throw new Error("strict v2 load must not write"); } });
    };
    for (const rotation of [null, "cw90", "cw180", "cw270"]) expect(load(rotation).kind).toBe("ready");
    // The old numeric degrees, an unknown turn, and a missing field (JSON drops undefined).
    for (const rotation of [0, 90, "cw45", undefined]) expect(load(rotation)).toEqual({ kind: "protected", reason: "malformed" });
  });

  it("does not inspect v1 when the v2 read itself fails", () => {
    const reads: string[] = [];
    const outcome = loadDraftEntriesOutcome({
      getItem: storageKey => {
        reads.push(storageKey);
        if (storageKey === DRAFT_STORAGE_KEY) throw new Error("disabled");
        return null;
      },
      setItem: () => undefined,
    });
    expect(outcome).toEqual({ kind: "protected", reason: "read_error" });
    expect(reads).toEqual([DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY]);
  });
});

describe("write-side admission", () => {
  const valid = key("ImageRotateFlow.degrees");
  const refused = {
    unknownSlot: key("Runtime.promise"),
    tooManyKeyParts: JSON.stringify(["compress", "pdf", ...Array.from({ length: 18 }, (_, i) => `/doc-${i}.pdf`), "PdfFlow.op"]),
    longKeyPart: JSON.stringify(["extract", "source", "x".repeat(4097), "UrlHero.lastUrl"]),
    longList: key("ImagePage.files"),
    longText: JSON.stringify(["recognize", "RecognizePage.input"]),
    unsafeNumber: key("ImageResizeFlow.width"),
  };
  const entries = {
    [valid]: { value: "cw90" },
    [refused.unknownSlot]: { value: {} },
    [refused.tooManyKeyParts]: { value: "merge" },
    [refused.longKeyPart]: { value: "https://example.com/video" },
    [refused.longList]: { value: Array.from({ length: 1001 }, (_, i) => `/photo-${i}.png`) },
    [refused.longText]: { value: "x".repeat(65537) },
    [refused.unsafeNumber]: { value: 0x20_0000_0000_0000n },
  };

  it("names every entry a strict load would refuse and admits the rest", () => {
    const { admitted, skipped } = admitDraftEntries(entries);
    expect(admitted).toEqual({ [valid]: { value: "cw90" } });
    expect(skipped).toEqual(Object.values(refused));
  });

  it("saves only admissible entries, so the saved store always loads strictly", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    expect(persistDraftEntries(storage, entries, NOOP_RESPONSIVENESS_RECORDER).ok).toBe(true);
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { [valid]: { value: "cw90" } } });
  });

  it("drops a previously saved value once its entry becomes inadmissible", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    const files = key("ImagePage.files");
    expect(saveDraftEntries(storage, { [files]: { value: ["/a.png"] } })).toBe(true);
    expect(saveDraftEntries(storage, { [files]: { value: Array.from({ length: 1001 }, (_, i) => `/p-${i}.png`) } })).toBe(true);
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: {} });
  });
});

describe("instrumented draft persistence", () => {
  it("encodes and writes once with ordered bounded spans", () => {
    const { calls, recorder, owner } = recordingRecorder();
    const writes: Array<[string, string]> = [];
    const entries = { [key("ImagePage.files")]: { value: ["/a.png"] } };
    const result = persistDraftEntries(
      { getItem: () => null, setItem: (storageKey, value) => { writes.push([storageKey, value]); } },
      entries,
      recorder,
    );
    expect(result).toEqual({
      ok: true,
      encoded_bytes: new TextEncoder().encode(writes[0][1]).length,
    });
    expect(writes).toHaveLength(1);
    expect(decodeDraftEntries(writes[0][1])).toEqual(entries);
    expect(calls).toEqual([
      ["startSetup", "workspace_drafts"],
      ["startSpan", "draft_encode"],
      ["endSpan", 1],
      ["startSpan", "storage_write"],
      ["endSpan", 2],
      ["settleSetup", owner],
    ]);
  });

  it("reports encode failure with the counts over the limit, without writing or retaining exception text", () => {
    const { calls, recorder, owner } = recordingRecorder();
    let writes = 0;
    const result = persistDraftEntries(
      { getItem: () => null, setItem: () => { writes += 1; } },
      overEntryLimit,
      recorder,
    );
    expect(result).toEqual({ ok: false, phase: "encode", limit: { entries: 501, bytes: utf8Bytes(JSON.stringify({ version: 2, entries: overEntryLimit })) } });
    expect(writes).toBe(0);
    expect(JSON.stringify(result)).not.toContain("storage limit");
    expect(calls).toEqual([
      ["startSetup", "workspace_drafts"],
      ["startSpan", "draft_encode"],
      ["cancelSpan", 1],
      ["cancelSetup", owner],
    ]);
  });

  it("reports one failed write after a successful single encode", () => {
    const { calls, recorder, owner } = recordingRecorder();
    let writes = 0;
    const result = persistDraftEntries(
      { getItem: () => null, setItem: () => { writes += 1; throw new Error("private quota detail"); } },
      {},
      recorder,
    );
    expect(result).toEqual({ ok: false, phase: "write" });
    expect(writes).toBe(1);
    expect(JSON.stringify(result)).not.toContain("private quota detail");
    expect(calls).toEqual([
      ["startSetup", "workspace_drafts"],
      ["startSpan", "draft_encode"],
      ["endSpan", 1],
      ["startSpan", "storage_write"],
      ["cancelSpan", 2],
      ["cancelSetup", owner],
    ]);
  });

  it("reports a save over the byte limit with its size", () => {
    const large = { [key("ImagePage.files")]: { value: Array.from({ length: 150 }, () => "x".repeat(4000)) } };
    expect(persistDraftEntries({ getItem: () => null, setItem: () => { throw new Error("must not write"); } }, large, NOOP_RESPONSIVENESS_RECORDER))
      .toEqual({ ok: false, phase: "encode", limit: { entries: 1, bytes: utf8Bytes(JSON.stringify({ version: 2, entries: large })) } });
  });

  it("names why a save failed: storage refused it, or it is over the limit", () => {
    const values = new Map<string, string>();
    let refuse = false;
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { if (refuse) throw new Error("quota"); values.set(k, v); } };
    expect(saveDraftEntriesOutcome(storage, {})).toEqual({ kind: "ok" });
    refuse = true;
    expect(saveDraftEntriesOutcome(storage, {})).toEqual({ kind: "write_failed" });
    expect(saveDraftEntriesOutcome(storage, overEntryLimit))
      .toEqual({ kind: "full", entries: 501, bytes: utf8Bytes(JSON.stringify({ version: 2, entries: overEntryLimit })) });
    expect(DRAFT_ENTRY_LIMIT).toBe(500);
    expect(DRAFT_BYTE_LIMIT).toBe(512 * 1024);
  });
});

describe("JPEG draft persistence", () => {
  const fileKey = JSON.stringify(["convert", "ConvertPage.files"]);
  const file = { id: "photo-1", revision: 2, path: "/photo.jpg", sourceDir: "/", target: "jpeg",
    qualityPreset: "original", resolutionCap: "original", imageOptions: {
      jpeg_quality: 90, resize: { kind: "fit_within", width: 2048, height: 2048 } } };
  it("restores full options and partial numeric text under each file identity", () => {
    const entries = { [fileKey]: { value: [file] },
      [JSON.stringify(["convert", "file", "photo-1", "ImageOptionsPanel.widthDraft"])]: { value: "-" },
      [JSON.stringify(["convert", "file", "photo-1", "ImageOptionsPanel.heightDraft"])]: { value: "" },
      [JSON.stringify(["convert", "file", "photo-2", "ImageOptionsPanel.qualityDraft"])]: { value: "1e" },
      [JSON.stringify(["convert", "file", "photo-1", "ImageOptionsPanel.appliedWidth"])]: { value: "2048" } };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual({
      ...entries,
      [fileKey]: { value: [{ ...file, metadataPolicy: "preserve", imageColorPolicy: "preserve" }] },
    });
  });
  it("drops malformed options instead of restoring an ineffective draft", () => {
    const entries = { [fileKey]: { value: [{ ...file, imageOptions: { jpeg_quality: -1, resize: { kind: "original" } } }] } };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual({});
  });
  it("continues restoring legacy drafts without image options", () => {
    const entries = { [fileKey]: { value: [{ ...file, imageOptions: undefined }] } };
    const { imageOptions: _imageOptions, ...withoutImageOptions } = file;
    expect(decodeDraftEntries(encodeDraftEntries(entries))[fileKey]).toEqual({
      value: [{ ...withoutImageOptions, metadataPolicy: "preserve", imageColorPolicy: "preserve" }],
    });
  });
  it.each([true, undefined])("normalizes legacy metadata absence to Preserve when optionsReady is %s", (optionsReady) => {
    const legacy = { ...file, optionsReady };
    delete (legacy as { metadataPolicy?: unknown }).metadataPolicy;
    const entries = { [fileKey]: { value: [legacy] } };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect((restored[fileKey].value as Array<{ metadataPolicy: string }>)[0].metadataPolicy).toBe("preserve");
  });
  it("restores remove-personal intent for both Convert and Compress", () => {
    const compressKey = JSON.stringify(["compress", "CompressPage.files"]);
    const entries = {
      [fileKey]: { value: [{ ...file, metadataPolicy: "remove_personal" }] },
      [compressKey]: { value: [{
        ...file,
        imageOptions: null,
        metadataPolicy: "remove_personal",
        mode: { kind: "target_size_bytes", value: 2000n },
      }] },
    };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect(restored).toEqual(Object.fromEntries(Object.entries(entries).map(([key, entry]) => [
      key,
      { value: (entry.value as Array<Record<string, unknown>>).map(file => ({ ...file, imageColorPolicy: "preserve" })) },
    ])));
    const files = restored[compressKey].value as Array<{ mode: { kind: string; value: unknown } }>;
    expect(typeof files[0].mode.value).toBe("bigint");
  });
  it("rejects compression drafts carrying meaningful image options", () => {
    const entries = { [JSON.stringify(["compress", "CompressPage.files"])]: {
      value: [{ ...file, mode: { kind: "quality", value: 75 } }] } };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual({});
  });

  it("round-trips an exact custom alpha background without seeding absent policy", () => {
    const alpha = { kind: "flatten", background: { red: 17, green: 34, blue: 51 } };
    const entries = { [fileKey]: { value: [{ ...file, imageColorPolicy: "assume_srgb", imageAlphaPolicy: alpha }] } };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect(restored[fileKey].value).toEqual([expect.objectContaining({ imageAlphaPolicy: alpha })]);
    const restoredAlpha = (restored[fileKey].value as Array<{imageAlphaPolicy: typeof alpha}>)[0].imageAlphaPolicy;
    expect(restoredAlpha).not.toBe(alpha);
    expect(restoredAlpha.background).not.toBe(alpha.background);

    const absent = decodeDraftEntries(encodeDraftEntries({ [fileKey]: { value: [file] } }));
    expect((absent[fileKey].value as Array<Record<string, unknown>>)[0]).not.toHaveProperty("imageAlphaPolicy");
  });

  it("retains exact alpha intent while its target or color selection is temporarily incompatible", () => {
    const alpha = { kind: "flatten", background: { red: 17, green: 34, blue: 51 } };
    const rows = [
      {...file,imageColorPolicy:"preserve",imageAlphaPolicy:alpha},
      {...file,id:"photo-2",target:"png",imageColorPolicy:"assume_srgb",imageAlphaPolicy:alpha},
    ];
    const restored = decodeDraftEntries(encodeDraftEntries({[fileKey]:{value:rows}}));
    expect(restored[fileKey].value).toEqual(rows.map(row => ({...row,metadataPolicy:"preserve"})));
  });

  it.each([
    { kind: "flatten", background: { red: -1, green: 0, blue: 0 } },
    { kind: "flatten", background: { red: 0, green: 256, blue: 0 } },
    { kind: "flatten", background: { red: 0, green: 0, blue: 0 }, extra: true },
    { kind: "flatten", background: { red: "0", green: 0, blue: 0 } },
    { kind: "flatten", background: { red: null, green: 0, blue: 0 } },
    { kind: "flatten", background: [] },
  ])("drops malformed alpha policy drafts: %j", (imageAlphaPolicy) => {
    const entries = { [fileKey]: { value: [{ ...file, imageAlphaPolicy }] } };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual({});
  });
  it("keeps a well-formed batch stamp through a strict v2 restart", () => {
    const stamped = { ...file, batch: { id: "s1", label: "Web Image", revision: 2 } };
    const values = new Map<string, string>();
    const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    expect(saveDraftEntries(storage as Storage, { [fileKey]: { value: [stamped] } })).toBe(true);
    const outcome = loadDraftEntriesOutcome(storage as Storage);
    expect(outcome.kind).toBe("ready");
    expect((outcome as { entries: Record<string, { value: Array<{ batch?: unknown }> }> }).entries[fileKey].value[0].batch).toEqual(stamped.batch);
  });
  it("drops only a malformed batch stamp and keeps the file and the store", () => {
    for (const batch of [{ id: "", label: "x", revision: 1 }, { id: "s", label: "l".repeat(257), revision: 1 }, { id: "s", label: "x", revision: -1 }, "stamp"]) {
      const values = new Map<string, string>();
      const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
      values.set(DRAFT_STORAGE_KEY, encodeDraftEntries({ [fileKey]: { value: [{ ...file, batch }] } }));
      const outcome = loadDraftEntriesOutcome(storage as Storage);
      expect(outcome.kind).toBe("ready");
      const restored = (outcome as { entries: Record<string, { value: Array<Record<string, unknown>> }> }).entries[fileKey].value[0];
      expect("batch" in restored).toBe(false);
      expect(restored.imageOptions).toEqual(file.imageOptions);
    }
  });
  it("adds no batch key to an entry that never had one", () => {
    const restored = decodeDraftEntries(encodeDraftEntries({ [fileKey]: { value: [file] } }))[fileKey].value as Array<Record<string, unknown>>;
    expect("batch" in restored[0]).toBe(false);
  });
});


describe("video draft persistence", () => {
  it("retains dormant Automatic quality, incompatible target, Custom settings and blank text", () => {
    const custom = {kind:"encode",codec:"h264",processor:"software",speed:"medium",rate_control:{kind:"constant_quality",crf:23},resize:{kind:"fit_within",width:1920,height:1080},frame_rate:{kind:"constant",numerator:24000,denominator:1001}};
    const entries = {
      [JSON.stringify(["convert","ConvertPage.files"])]:{value:[{path:"/v.mp4",sourceDir:"/",target:"webm",qualityPreset:"balanced",videoOptions:custom}]},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.crfDraft"])]:{value:""},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.bitrateDraft"])]:{value:"-"},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.widthDraft"])]:{value:""},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.heightDraft"])]:{value:"-"},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.appliedWidth"])]:{value:"1920"},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.appliedHeight"])]:{value:"1080"},
      [JSON.stringify(["convert","source","/v.mp4","id","VideoOptionsPanel.savedSoftware"])]:{value:custom},
    };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual(entries);
  });

  it("retains active Hardware required intent, raw bitrate text and inactive Software settings only in v2", () => {
    const hardware = { kind: "hardware_encode", codec: "h264", hardware_policy: { kind: "required" },
      rate_control: { kind: "average_bitrate", kbps: 5000 }, resize: { kind: "original" }, frame_rate: { kind: "preserve" } };
    const software = { kind: "encode", codec: "h264", processor: "software", speed: "medium",
      rate_control: { kind: "constant_quality", crf: 23 } };
    const entries = {
      [JSON.stringify(["convert", "ConvertPage.files"])]: { value: [{
        path: "/v.mp4", sourceDir: "/", target: "mp4", qualityPreset: null, resolutionCap: null, videoOptions: hardware,
      }] },
      [JSON.stringify(["convert", "source", "/v.mp4", "id", "VideoOptionsPanel.hardwareBitrateDraft"])]: { value: "" },
      [JSON.stringify(["convert", "source", "/v.mp4", "id", "VideoOptionsPanel.savedSoftware"])]: { value: software },
    };
    const raw = encodeDraftEntries(entries);
    expect(JSON.parse(raw).version).toBe(2);
    expect(decodeDraftEntries(raw)).toEqual(entries);
  });

  it("retains an intentional null inactive Software value across a strict v2 restart", () => {
    const savedSoftware = JSON.stringify(["convert", "source", "/v.mp4", "id", "VideoOptionsPanel.savedSoftware"]);
    const entries = {
      [JSON.stringify(["convert", "ConvertPage.files"])]: { value: [{
        path: "/v.mp4", sourceDir: "/", target: "mp4", qualityPreset: "original", videoOptions: null,
      }] },
      [savedSoftware]: { value: null },
    };
    const raw = encodeDraftEntries(entries);
    const values = new Map([[DRAFT_STORAGE_KEY, raw]]);

    expect(loadDraftEntriesOutcome({
      getItem: storageKey => values.get(storageKey) ?? null,
      setItem: () => { throw new Error("strict v2 load must not write"); },
    })).toEqual({ kind: "ready", entries });
  });
});

describe("audio draft persistence", () => {
  const audio = {
    kind: "encode",
    bitrate: { kind: "target", kbps: 320 },
    channels: { kind: "mono" },
    sample_rate: { kind: "exact", hz: 44_100 },
  };
  const fileKey = JSON.stringify(["convert", "ConvertPage.files"]);

  it("restores independently owned per-file and saved Custom options", () => {
    const entries = {
      [fileKey]: { value: [{ path: "/song.wav", sourceDir: "/", target: "mp3", audioOptions: audio }] },
      [JSON.stringify(["convert", "source", "/song.wav", "id", "AudioOptionsPanel.savedCustom"])]: { value: audio },
    };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect(restored).toEqual(entries);
    expect(restored[fileKey].value).not.toBe(entries[fileKey].value);
  });

  it("drops malformed audio options without affecting legacy files", () => {
    const malformed = { [fileKey]: { value: [{ path: "/song.wav", sourceDir: "/", target: "mp3", audioOptions: { ...audio, extra: true } }] } };
    expect(decodeDraftEntries(encodeDraftEntries(malformed))).toEqual({});
    const legacy = { [fileKey]: { value: [{ path: "/song.wav", sourceDir: "/", target: "mp3" }] } };
    expect(decodeDraftEntries(encodeDraftEntries(legacy))).toEqual(legacy);
  });
});

describe("selected audio track draft persistence", () => {
  const missing = { kind: "missing" };
  const source = {
    version: 1,
    canonical_path: "/media/movie.mkv",
    size_bytes: "4096",
    modified_unix_ns: "1700000000000000000",
    inventory: {
      version: 1,
      streams: [
        {
          index: 1,
          codec_type: "audio",
          codec_name: { kind: "value", value: "aac" },
          container_stream_id: missing,
          language: { kind: "value", value: "eng" },
          title: { kind: "value", value: "Commentary" },
          disposition: { default: false, forced: false, attached_pic: false, other: {}, malformed: false },
        },
      ],
    },
  };
  const trackOptions = { kind: "audio", source, stream_index: 1 };
  const fileKey = JSON.stringify(["convert", "ConvertPage.files"]);

  it("deep-copies a source-bound choice across restart without persisting readiness", () => {
    const entries = { [fileKey]: { value: [{
      path: "/media/movie.mkv", sourceDir: "/media", target: "mp3",
      qualityPreset: null, resolutionCap: null, audioOptions: { kind: "copy" },
      trackOptions,
    }] } };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect(restored).toEqual(entries);
    expect(restored[fileKey].value).not.toBe(entries[fileKey].value);
    const restoredTrack = (restored[fileKey].value as Array<{trackOptions: typeof trackOptions}>)[0].trackOptions;
    expect(restoredTrack).not.toBe(trackOptions);
    expect(restoredTrack.source).not.toBe(source);
    expect(restoredTrack.source.inventory).not.toBe(source.inventory);
    expect(restoredTrack.source.inventory.streams).not.toBe(source.inventory.streams);
    expect((restored[fileKey].value as Array<Record<string, unknown>>)[0]).not.toHaveProperty("trackPlan");
  });

  it("rejects malformed nested identity without discarding an unrelated valid entry", () => {
    const badFile = { path: "/media/movie.mkv", sourceDir: "/media", target: "mp3",
      qualityPreset: null, resolutionCap: null, audioOptions: { kind: "copy" },
      trackOptions: { ...trackOptions, source: { ...source, inventory: {
        ...source.inventory,
        streams: [{ ...source.inventory.streams[0], index: 2, extra: true }],
      } } },
    };
    const validKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
    const raw = JSON.stringify({ version: 1, entries: {
      [fileKey]: { value: [badFile] },
      [validKey]: { value: "cw90" },
    } });
    expect(decodeDraftEntries(raw)).toEqual({ [validKey]: { value: "cw90" } });
  });
});

describe("video track policy draft persistence", () => {
  const missing = { kind: "missing" as const };
  const identity = (index: number, codec_type: string) => ({
    index, codec_type, codec_name: { kind: "value" as const, value: codec_type === "video" ? "h264" : "aac" },
    container_stream_id: missing, language: missing, title: missing,
    disposition: { default: false, forced: false, attached_pic: false, other: {}, malformed: false },
  });
  const source = { version: 1 as const, canonical_path: "/media/movie.mkv", size_bytes: "4096", modified_unix_ns: "7",
    inventory: { version: 1 as const, streams: [identity(0, "video"), identity(1, "audio"), identity(2, "audio"), identity(3, "subtitle")] } };
  const trackOptions = { kind: "video" as const, source, audio: { kind: "choose" as const, stream_indices: [1, 2] }, subtitles: { kind: "none" as const } };
  const fileKey = JSON.stringify(["convert", "ConvertPage.files"]);

  it("roundtrips an independently owned exact source-bound policy", () => {
    const entries = { [fileKey]: { value: [{ path: "/media/movie.mkv", sourceDir: "/media", target: "mkv", videoOptions: { kind: "copy" }, trackOptions }] } };
    const restored = decodeDraftEntries(encodeDraftEntries(entries));
    expect(restored).toEqual(entries);
    const owned = (restored[fileKey].value as typeof entries[typeof fileKey]["value"])[0].trackOptions;
    expect(owned).not.toBe(trackOptions);
    expect(owned.audio.stream_indices).not.toBe(trackOptions.audio.stream_indices);
    expect(owned.source).not.toBe(source);
  });

  it.each([
    { ...trackOptions, audio: { kind: "choose", stream_indices: [] } },
    { ...trackOptions, audio: { kind: "choose", stream_indices: [2, 1] } },
    { ...trackOptions, subtitles: { kind: "choose", stream_indices: [1] } },
    { ...trackOptions, extra: true },
  ])("rejects malformed nested policy without erasing a valid sibling entry", (candidate) => {
    const goodKey = JSON.stringify(["image", "ImageRotateFlow.degrees"]);
    const raw = JSON.stringify({ version: 1, entries: {
      [fileKey]: { value: [{ path: "/media/movie.mkv", sourceDir: "/media", target: "mkv", videoOptions: { kind: "copy" }, trackOptions: candidate }] },
      [goodKey]: { value: "cw90" },
    } });
    expect(decodeDraftEntries(raw)).toEqual({ [goodKey]: { value: "cw90" } });
  });

  it("retains unresolved Choose per file intent across restart and rejects exact indices in it", () => {
    const pendingTrackPolicy = { kind: "video" as const, audio: { kind: "choose_per_file" as const }, subtitles: { kind: "keep_all" as const } };
    const entries = { [fileKey]: { value: [{ path: "/media/movie.mkv", sourceDir: "/media", target: "mkv", videoOptions: { kind: "copy" }, trackOptions: null, pendingTrackPolicy }] } };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual(entries);
    const malformed = structuredClone(entries);
    (malformed[fileKey].value[0].pendingTrackPolicy.audio as Record<string, unknown>).stream_indices = [1];
    expect(decodeDraftEntries(encodeDraftEntries(malformed))).toEqual({});
  });

  it("retains a source-bound partial UI choice without treating it as wire options", () => {
    const pendingTrackPolicy = { kind: "video" as const, audio: { kind: "choose_per_file" as const }, subtitles: { kind: "choose_per_file" as const } };
    const videoTrackPolicyDraft = { source, audio: { kind: "choose" as const, stream_indices: [1] }, subtitles: { kind: "choose" as const, stream_indices: [] } };
    const entries = { [fileKey]: { value: [{ path: "/media/movie.mkv", sourceDir: "/media", target: "mkv", videoOptions: { kind: "copy" }, trackOptions: null, pendingTrackPolicy, videoTrackPolicyDraft }] } };
    expect(decodeDraftEntries(encodeDraftEntries(entries))).toEqual(entries);
  });
});

describe("audio tag edit drafts", () => {
  const solo = (slot: string, path = "/a.flac") => JSON.stringify(["metadata", "source", path, slot]);
  const batch = (slot: string) => JSON.stringify(["metadata", "batch", "/a.flac", "/b.flac", slot]);
  const filesKey = JSON.stringify(["metadata", "MetadataPage.files"]);
  const files = { [filesKey]: { value: ["/a.flac", "/b.flac"] } };
  type EditMaps = Record<string, { value: Record<string, { value: string; base: string | null }> }>;
  const edits: EditMaps = {
    [solo("AudioTagForm.edits")]: { value: { title: { value: "New", base: "Song" }, album_artist: { value: "", base: null } } },
    [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: "" } } },
    [batch("AudioBatchEditor.trackEdits")]: { value: { "/b.flac": { value: "2", base: null } } },
  };
  const envelope = (version: number, entries: Record<string, unknown>) => JSON.stringify({ version, entries });
  // Edits from a tag save with no record of its shared save: each is checked
  // against the file again, so no replaced value is known.
  const unchecked = (maps: EditMaps): EditMaps => Object.fromEntries(Object.entries(maps).map(([slot, entry]) =>
    [slot, { value: Object.fromEntries(Object.entries(entry.value).map(([field, edit]) => [field, { ...edit, base: null }])) }]));

  // Storage that records which keys each save wrote, in order.
  function memory(initial: Record<string, string> = {}) {
    const items = new Map(Object.entries(initial));
    const writes: string[] = [];
    let refused: string | null = null;
    return {
      items,
      writes,
      refuse: (storageKey: string) => { refused = storageKey; },
      getItem: (storageKey: string) => items.get(storageKey) ?? null,
      setItem: (storageKey: string, value: string) => {
        if (storageKey === refused) throw new Error("quota");
        writes.push(storageKey);
        items.set(storageKey, value);
      },
    };
  }
  const stored = (storage: ReturnType<typeof memory>, storageKey: string) =>
    JSON.parse(storage.items.get(storageKey) ?? "null") as unknown;
  // The pair a finished tag save keeps: only the shared text now stored.
  const finishedAt = (storage: ReturnType<typeof memory>) => {
    const hash = draftTextHash(storage.items.get(DRAFT_STORAGE_KEY) ?? null);
    return { before: hash, after: hash };
  };

  it("saves edits apart from the drafts an older version reads, and restores both", () => {
    const storage = memory();
    expect(saveDraftEntriesOutcome(storage, { ...files, ...edits })).toEqual({ kind: "ok" });
    expect(stored(storage, DRAFT_STORAGE_KEY)).toEqual({ version: 2, entries: files });
    expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toEqual({ version: 1, entries: edits, pair: finishedAt(storage) });
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, ...edits } });
  });

  it("writes the edits before the drafts that may still hold the values they replace, then marks the save finished", () => {
    const storage = memory();
    saveDraftEntries(storage, { ...files, ...edits });
    expect(storage.writes).toEqual([TAG_EDIT_STORAGE_KEY, DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY]);
    storage.writes.length = 0;
    saveDraftEntries(storage, { ...files, ...edits });
    expect(storage.writes).toEqual([TAG_EDIT_STORAGE_KEY, DRAFT_STORAGE_KEY]);
  });

  it("does not take an older Goop's rebuild of the replaced text for a save cut halfway", () => {
    const rotation = { [JSON.stringify(["image", "ImageRotateFlow.degrees"])]: { value: "cw90" } };
    const older = encodeDraftEntries({ ...files, ...rotation });
    const storage = memory({ [DRAFT_STORAGE_KEY]: older });
    expect(saveDraftEntriesOutcome(storage, { ...files, ...edits })).toEqual({ kind: "ok" });
    storage.items.set(DRAFT_STORAGE_KEY, older);
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, ...rotation, ...unchecked(edits) } });
  });

  it("reports a failed save when the finish mark cannot be written, and still loads the save as complete", () => {
    const storage = memory();
    const failing = { ...storage, setItem: (storageKey: string, value: string) => {
      if (storageKey === TAG_EDIT_STORAGE_KEY && storage.writes.includes(DRAFT_STORAGE_KEY)) throw new Error("quota");
      storage.setItem(storageKey, value);
    } };
    expect(saveDraftEntriesOutcome(failing, { ...files, ...edits })).toEqual({ kind: "write_failed" });
    expect(storage.writes).toEqual([TAG_EDIT_STORAGE_KEY, DRAFT_STORAGE_KEY]);
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, ...edits } });
  });

  it("keeps an older version's value when the edit replacing it cannot be written", () => {
    const legacy = envelope(2, { ...files, [solo("AudioTagForm.title")]: { value: "Old title" } });
    const storage = memory({ [DRAFT_STORAGE_KEY]: legacy });
    storage.refuse(TAG_EDIT_STORAGE_KEY);
    expect(saveDraftEntriesOutcome(storage, { ...files, ...edits })).toEqual({ kind: "write_failed" });
    expect(storage.items.get(DRAFT_STORAGE_KEY)).toBe(legacy);
    expect(storage.writes).toEqual([]);
  });

  it("writes no edit storage until an edit exists, and empties it once none is left", () => {
    const storage = memory();
    saveDraftEntries(storage, files);
    expect(storage.items.has(TAG_EDIT_STORAGE_KEY)).toBe(false);
    saveDraftEntries(storage, { ...files, ...edits });
    saveDraftEntries(storage, files);
    expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toEqual({ version: 1, entries: {}, pair: finishedAt(storage) });
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: files });
  });

  it("records the shared save each tag save goes with, and asks about every edit when a write cut between them left text an older Goop could write again", () => {
    const before = envelope(2, files);
    const storage = memory({ [DRAFT_STORAGE_KEY]: before });
    storage.refuse(DRAFT_STORAGE_KEY);
    const rotation = { [JSON.stringify(["image", "ImageRotateFlow.degrees"])]: { value: "cw90" } };
    expect(saveDraftEntriesOutcome(storage, { ...files, ...rotation, ...edits })).toEqual({ kind: "write_failed" });
    expect(storage.writes).toEqual([TAG_EDIT_STORAGE_KEY]);
    expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toEqual({
      version: 1,
      entries: edits,
      pair: { before: draftTextHash(before), after: draftTextHash(encodeDraftEntries({ ...files, ...rotation }) + "\n") },
    });
    // Goop 0.3.12 writes exactly this text again after a Clear, so the cut write
    // and that visit look the same: every edit is kept and asked about.
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, ...unchecked(edits) } });
  });

  it("keeps every edit's file value after a write cut between the saves while there is still no shared save", () => {
    const storage = memory();
    storage.refuse(DRAFT_STORAGE_KEY);
    expect(saveDraftEntriesOutcome(storage, { ...files, ...edits })).toEqual({ kind: "write_failed" });
    expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toMatchObject({ pair: { before: "-" } });
    // No older Goop removes the shared save, so only the cut write leaves it missing.
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: edits });
  });

  it("records absorbed values only until the shared write succeeds", () => {
    const legacyTitle = solo("AudioTagForm.title");
    const titles = batch("AudioBatchEditor.titles");
    const older = { [legacyTitle]: { value: "Old title" }, [titles]: { value: { "/a.flac": "Old one" } } };
    const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, { ...files, ...older }) });
    const original = storage.setItem;
    let first: unknown;
    storage.setItem = (key, value) => {
      if (!storage.writes.length) first = JSON.parse(value);
      original(key, value);
    };
    expect(saveDraftEntriesOutcome(storage, { ...files, ...edits })).toEqual({ kind: "ok" });
    expect(first).toMatchObject({ absorbed: legacyTagValues(older) });
    expect(Object.keys(legacyTagValues(older))).toHaveLength(2);
    expect(storage.items.get(DRAFT_STORAGE_KEY)).not.toContain("AudioTagForm.title");
    expect(stored(storage, TAG_EDIT_STORAGE_KEY)).not.toHaveProperty("absorbed");
  });

  it("starts a tag save to record older values even before any edit exists", () => {
    const older = { [solo("AudioTagForm.title")]: { value: "Old title" } };
    const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, { ...files, ...older }) });
    saveDraftEntries(storage, files);
    expect(storage.writes).toEqual([TAG_EDIT_STORAGE_KEY, DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY]);
    expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toEqual({ version: 1, entries: {}, pair: finishedAt(storage) });
  });

  it("writes nothing when the shared save cannot be read first", () => {
    const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, files) });
    const failing = { ...storage, getItem: (storageKey: string) => {
      if (storageKey === DRAFT_STORAGE_KEY) throw new Error("storage unavailable");
      return storage.getItem(storageKey);
    } };
    expect(saveDraftEntriesOutcome(failing, { ...files, ...edits })).toEqual({ kind: "write_failed" });
    expect(storage.writes).toEqual([]);
  });

  describe("at the size limit", () => {
    const smallEdits = { [solo("AudioTagForm.edits")]: { value: { title: { value: "New", base: "Song" } } } };
    const older = { [solo("AudioTagForm.title")]: { value: "Old title" } };
    const pairText = (entries: Record<string, unknown>) =>
      JSON.stringify({ version: 1, entries, pair: { before: draftTextHash(""), after: draftTextHash("") } });
    // Shared drafts whose saved text is exactly `chars` long.
    function sharedOfLength(chars: number) {
      const imageFiles = JSON.stringify(["image", "ImagePage.files"]);
      const at = (paths: string[]) => ({ [imageFiles]: { value: paths } });
      // Each 2,000-character path adds itself, two quotes and a comma. The last
      // path takes the 2,000 to 4,003 left, under the 4,096 a stored path may hold.
      const count = Math.floor((chars - encodeDraftEntries(at([])).length - 2_000) / 2_003);
      const paths = Array.from({ length: count }, (_, i) => `/${String(i).padStart(4, "0")}-${"x".repeat(1_990)}.png`);
      const tail = chars - encodeDraftEntries(at([...paths, "/"])).length;
      const entries = at([...paths, `/${"y".repeat(tail)}`]);
      expect(encodeDraftEntries(entries).length).toBe(chars);
      return entries;
    }

    // The record of the older values the save retires, as the tag save writes it.
    const absorbedBytes = `,"absorbed":${JSON.stringify(legacyTagValues(older))}`.length;

    it("writes nothing and reports full when the pair fits exactly but the older values' record does not", () => {
      const before = envelope(2, older);
      const storage = memory({ [DRAFT_STORAGE_KEY]: before });
      const shared = sharedOfLength(DRAFT_BYTE_LIMIT - pairText(smallEdits).length - 1);
      // Without the record, the shared text and the pair come to exactly 524,288 bytes.
      expect(encodeDraftEntries(shared).length + 1 + pairText(smallEdits).length).toBe(524_288);
      expect(saveDraftEntriesOutcome(storage, { ...shared, ...smallEdits }))
        .toEqual({ kind: "full", entries: 2, bytes: DRAFT_BYTE_LIMIT + absorbedBytes });
      expect(storage.writes).toEqual([]);
      expect(storage.items.get(DRAFT_STORAGE_KEY)).toBe(before);
    });

    it("never keeps an edit without the record of an older value it retired once the shared write fails", () => {
      const shared = sharedOfLength(DRAFT_BYTE_LIMIT - pairText(smallEdits).length - 1);
      const before = envelope(2, { ...shared, ...older });
      const storage = memory({ [DRAFT_STORAGE_KEY]: before });
      const loaded = loadDraftEntriesOutcome(storage);
      storage.refuse(DRAFT_STORAGE_KEY);
      // The user dismissed the older title, so only their own edit is left.
      expect(saveDraftEntriesOutcome(storage, { ...shared, ...smallEdits })).toMatchObject({ kind: "full" });
      expect(loadDraftEntriesOutcome(storage)).toEqual(loaded);
      expect(storage.writes).toEqual([]);
    });

    it("saves the edit and the record together when the record fits", () => {
      const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, older) });
      const shared = sharedOfLength(DRAFT_BYTE_LIMIT - pairText(smallEdits).length - 1 - absorbedBytes);
      storage.refuse(DRAFT_STORAGE_KEY);
      expect(saveDraftEntriesOutcome(storage, { ...shared, ...smallEdits })).toEqual({ kind: "write_failed" });
      expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toMatchObject({ entries: smallEdits, absorbed: legacyTagValues(older) });
      // The shared save still holds the older slot, so the load owes the same save again
      // and sets the older title aside: the record says it was taken in, and no edit holds it.
      expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "save_pending", entries: {
        [solo("AudioTagForm.edits")]: { value: { title: { value: "New", base: null } } },
        [solo("AudioTagForm.setAside")]: { value: { title: ["Old title"] } },
      } });
    });

    it("counts the final pair size even when the shared key is absent", () => {
      const storage = memory();
      const shared = sharedOfLength(DRAFT_BYTE_LIMIT - pairText(smallEdits).length - 1 + 1);
      expect(saveDraftEntriesOutcome(storage, { ...shared, ...smallEdits }))
        .toEqual({ kind: "full", entries: 2, bytes: DRAFT_BYTE_LIMIT + 1 });
      expect(storage.writes).toEqual([]);
    });

    it("writes nothing and reports full when the pair itself would not fit", () => {
      const before = envelope(2, files);
      const storage = memory({ [DRAFT_STORAGE_KEY]: before });
      const shared = sharedOfLength(DRAFT_BYTE_LIMIT - pairText(smallEdits).length - 1 + 1);
      expect(saveDraftEntriesOutcome(storage, { ...shared, ...smallEdits }))
        .toEqual({ kind: "full", entries: 2, bytes: DRAFT_BYTE_LIMIT + 1 });
      expect(storage.writes).toEqual([]);
      expect(storage.items.get(DRAFT_STORAGE_KEY)).toBe(before);
    });
  });

  it("restores edits saved without any other draft", () => {
    const storage = memory({ [TAG_EDIT_STORAGE_KEY]: envelope(1, edits) });
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: unchecked(edits) });
  });

  it("moves an older version's drafts forward alongside saved edits", () => {
    const rotation = { [JSON.stringify(["image", "source", "/a.png", "ImageRotateFlow.degrees"])]: { value: "cw90" } };
    const storage = memory({ [LEGACY_DRAFT_STORAGE_KEY]: envelope(1, rotation), [TAG_EDIT_STORAGE_KEY]: envelope(1, edits) });
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...rotation, ...unchecked(edits) } });
    expect(stored(storage, DRAFT_STORAGE_KEY)).toEqual({ version: 2, entries: rotation });
  });

  it("keeps no entry for an edit map left empty", () => {
    expect(admitDraftEntries({ [solo("AudioTagForm.edits")]: { value: {} } })).toEqual({ admitted: {}, skipped: [] });
  });

  it("keeps the edits that fit when one value is too long to keep", () => {
    const key = solo("AudioTagForm.edits");
    const value = { title: { value: "Kept", base: "" }, comment: { value: "x".repeat(65_537), base: "" } };
    expect(admitDraftEntries({ [key]: { value } })).toEqual({ admitted: { [key]: { value: { title: { value: "Kept", base: "" } } } }, skipped: [] });
  });

  it("forgets a very long replaced value instead of keeping it", () => {
    const key = solo("AudioTagForm.edits");
    const value = { comment: { value: "", base: "y".repeat(4_097) } };
    expect(admitDraftEntries({ [key]: { value } }).admitted).toEqual({ [key]: { value: { comment: { value: "", base: null } } } });
  });

  it.each([
    ["malformed", "{"],
    ["future", envelope(2, {})],
    ["malformed", envelope(1, { [solo("AudioTagForm.edits")]: { value: { title: "New" } } })],
    ["malformed", envelope(1, files)],
    ["oversized", envelope(1, { pad: "x".repeat(DRAFT_BYTE_LIMIT) })],
  ] as const)("protects every draft when saved edits are %s", (reason, side) => {
    const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, files), [TAG_EDIT_STORAGE_KEY]: side });
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "protected", reason });
  });

  it("protects drafts that hold edits where an older version reads them", () => {
    const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, { ...files, ...edits }) });
    expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "protected", reason: "malformed" });
  });

  it("applies the entry limit to edits and other drafts together", () => {
    const soloEdits = Object.fromEntries(Array.from({ length: 300 }, (_, i) =>
      [solo("AudioTagForm.edits", `/a-${i}.flac`), { value: { title: { value: "T", base: "" } } }]));
    const rotations = Object.fromEntries(Object.entries(overEntryLimit).slice(0, 201));
    expect(saveDraftEntriesOutcome(memory(), { ...soloEdits, ...rotations })).toMatchObject({ kind: "full", entries: 501 });
  });

  it("restores drafts older versions saved under the full-value slots as edits to check against the file", () => {
    const entries = {
      [solo("AudioTagForm.title")]: { value: "Old title" },
      [batch("AudioBatchEditor.titles")]: { value: { "/a.flac": "One", "/b.flac": "Two" } },
    };
    expect(loadDraftEntriesOutcome(memory({ [DRAFT_STORAGE_KEY]: envelope(2, entries) }))).toEqual({ kind: "ready", entries: {
      [solo("AudioTagForm.edits")]: { value: { title: { value: "Old title", base: null } } },
      [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: null }, "/b.flac": { value: "Two", base: null } } },
    } });
  });

  describe("older values a load takes in", () => {
    const older = { [solo("AudioTagForm.title")]: { value: "Old title" } };
    const taken = { [solo("AudioTagForm.edits")]: { value: { title: { value: "Old title", base: null } } } };

    it("are saved at once, so a later older session cannot replace the only copy", () => {
      const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, { ...files, ...older }) });
      const outcome = loadDraftEntriesOutcome(storage);
      expect(outcome).toEqual({ kind: "ready", entries: { ...files, ...taken } });
      expect(stored(storage, DRAFT_STORAGE_KEY)).toEqual({ version: 2, entries: files });
      expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toEqual({ version: 1, entries: taken, pair: finishedAt(storage) });
      storage.writes.length = 0;
      expect(loadDraftEntriesOutcome(storage)).toEqual(outcome);
      expect(storage.writes).toEqual([]);
    });

    it("stay in memory as an unsaved change when that save is refused, and storage keeps the older text", () => {
      const legacy = envelope(2, { ...files, ...older });
      const storage = memory({ [DRAFT_STORAGE_KEY]: legacy });
      storage.refuse(TAG_EDIT_STORAGE_KEY);
      expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "save_pending", entries: { ...files, ...taken } });
      expect(storage.items.get(DRAFT_STORAGE_KEY)).toBe(legacy);
      expect(storage.writes).toEqual([]);
    });

    it("are saved again until the shared save holds no older slot, then not again", () => {
      const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, { ...files, ...older }) });
      storage.refuse(DRAFT_STORAGE_KEY);
      expect(saveDraftEntriesOutcome(storage, files)).toEqual({ kind: "write_failed" });
      storage.refuse("");
      storage.writes.length = 0;
      expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: {
        ...files, [solo("AudioTagForm.setAside")]: { value: { title: ["Old title"] } },
      } });
      expect(storage.writes).toEqual([TAG_EDIT_STORAGE_KEY, DRAFT_STORAGE_KEY, TAG_EDIT_STORAGE_KEY]);
      expect(stored(storage, DRAFT_STORAGE_KEY)).toEqual({ version: 2, entries: files });
      storage.writes.length = 0;
      expect(loadDraftEntriesOutcome(storage)).toMatchObject({ kind: "ready" });
      expect(storage.writes).toEqual([]);
    });
  });

  it("drops an edit of another shape or for a field the form does not have, and keeps its neighbours", () => {
    const genre = { genre: { value: "Disco", base: "" } };
    const two = { "/b.flac": { value: "Two", base: "" } };
    for (const [slot, value, kept] of [
      [solo("AudioTagForm.edits"), { title: "New", ...genre }, genre],
      [solo("AudioTagForm.edits"), { title: { value: "New", base: 1 }, ...genre }, genre],
      [solo("AudioTagForm.edits"), { titles: { value: "New", base: "" }, ...genre }, genre],
      [batch("AudioBatchEditor.titleEdits"), { "/a.flac": { value: "One" }, ...two }, two],
      [batch("AudioBatchEditor.titleEdits"), { "": { value: "One", base: "" }, ...two }, two],
    ] as const) {
      expect(admitDraftEntries({ [slot]: { value } })).toEqual({ admitted: { [slot]: { value: kept } }, skipped: [] });
    }
  });

  it("keeps no entry once every edit is dropped, and refuses a value that is not a record", () => {
    expect(admitDraftEntries({ [solo("AudioTagForm.edits")]: { value: { title: "New" } } })).toEqual({ admitted: {}, skipped: [] });
    const tracks = batch("AudioBatchEditor.trackEdits");
    for (const value of [["2"], "2", 2, null]) {
      expect(admitDraftEntries({ [tracks]: { value } })).toEqual({ admitted: {}, skipped: [tracks] });
    }
  });

  describe("a stored record a draft can't keep", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ tag: "TrackArtist", value: `A${index}` }));

    it("is left out, and every edit is still saved", () => {
      const key = solo("AudioTagForm.edits");
      const value = { artist: { value: "B", base: "A0", stored: many(65) }, genre: { value: "Disco", base: "" } };
      expect(admitDraftEntries({ [key]: { value } })).toEqual({
        admitted: { [key]: { value: { artist: { value: "B", base: null }, genre: { value: "Disco", base: "" } } } }, skipped: [],
      });
    });

    it("is left out when one item is longer than a draft reads, with the long replaced value", () => {
      const key = solo("AudioTagForm.edits");
      const long = "x".repeat(65_537);
      const value = { comment: { value: "Short", base: long, stored: [{ tag: "Comment", value: long }] }, genre: { value: "Disco", base: "" } };
      expect(admitDraftEntries({ [key]: { value } })).toEqual({
        admitted: { [key]: { value: { comment: { value: "Short", base: null }, genre: { value: "Disco", base: "" } } } }, skipped: [],
      });
    });

    it("leaves every row's edit in an album save", () => {
      const key = batch("AudioBatchEditor.titleEdits");
      const value = { "/a.flac": { value: "One", base: "A0", stored: many(65) }, "/b.flac": { value: "Two", base: "" } };
      expect(admitDraftEntries({ [key]: { value } })).toEqual({
        admitted: { [key]: { value: { "/a.flac": { value: "One", base: null }, "/b.flac": { value: "Two", base: "" } } } }, skipped: [],
      });
    });

    it("is kept at the items a draft reads, and the save reads back", () => {
      const key = solo("AudioTagForm.edits");
      const value = { artist: { value: "B", base: "A0", stored: many(64) } };
      const storage = memory();
      expect(saveDraftEntriesOutcome(storage, { ...files, [key]: { value } })).toEqual({ kind: "ok" });
      expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, [key]: { value } } });
    });
  });

  describe("set-aside older values", () => {
    const soloAside = solo("AudioTagForm.setAside");
    const titlesAside = batch("AudioBatchEditor.titlesSetAside");

    it("refuses lists of another shape or for a field the form does not have", () => {
      for (const [slot, value] of [
        [soloAside, { title: "Old" }],
        [soloAside, { title: ["Old", "Old"] }],
        [soloAside, { titles: ["Old"] }],
        [titlesAside, { "": ["One"] }],
        [batch("AudioBatchEditor.tracksSetAside"), ["2"]],
      ] as const) {
        expect(admitDraftEntries({ [slot]: { value } }).skipped).toEqual([slot]);
      }
    });

    it("keeps no empty list, and no entry once every list is empty", () => {
      expect(admitDraftEntries({ [soloAside]: { value: { title: [], artist: ["Band"] } }, [titlesAside]: { value: { "/a.flac": [] } } }))
        .toEqual({ admitted: { [soloAside]: { value: { artist: ["Band"] } } }, skipped: [] });
    });

    it("are saved in the tag save, never where an older Goop reads, and read back", () => {
      const lists = { [soloAside]: { value: { title: ["Old"] } }, [titlesAside]: { value: { "/a.flac": ["One"] } } };
      const storage = memory({ [DRAFT_STORAGE_KEY]: envelope(2, files) });
      expect(saveDraftEntriesOutcome(storage, { ...files, ...lists })).toMatchObject({ kind: "ok" });
      expect(stored(storage, DRAFT_STORAGE_KEY)).toEqual({ version: 2, entries: files });
      expect(stored(storage, TAG_EDIT_STORAGE_KEY)).toMatchObject({ entries: lists });
      expect(loadDraftEntriesOutcome(storage)).toEqual({ kind: "ready", entries: { ...files, ...lists } });
    });
  });

  describe("the saved copy recovery and Forget back up", () => {
    it("is the stored drafts alone while no edit is saved", () => {
      const main = envelope(2, files);
      expect(readSavedDraftsRaw(memory({ [DRAFT_STORAGE_KEY]: main }))).toBe(main);
      const legacy = envelope(1, files);
      expect(readSavedDraftsRaw(memory({ [LEGACY_DRAFT_STORAGE_KEY]: legacy }))).toBe(legacy);
      expect(readSavedDraftsRaw(memory())).toBeNull();
    });

    it("holds both parts once edits are saved, and recovery reads what it can of each", () => {
      const main = envelope(2, files);
      const good = { [solo("AudioTagForm.edits")]: edits[solo("AudioTagForm.edits")] };
      const side = envelope(1, { ...good, [solo("AudioTagForm.edits", "/b.flac")]: { value: { title: "Bad" } } });
      const raw = readSavedDraftsRaw(memory({ [DRAFT_STORAGE_KEY]: main, [TAG_EDIT_STORAGE_KEY]: side }));
      expect(JSON.parse(raw ?? "null")).toEqual({ parts: { [DRAFT_STORAGE_KEY]: main, [TAG_EDIT_STORAGE_KEY]: side } });
      expect(decodeDraftEntries(raw ?? "")).toEqual({ ...files, ...unchecked(good) });
    });
  });
});
