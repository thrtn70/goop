import { describe, expect, it } from "vitest";
import { readDraftEntriesOutcome, saveDraftEntries } from "../workspacePersistence";
import { readDraftEntriesOutcome as readAsReleased } from "./fixtures/releasedV0312WorkspacePersistence";

// Goop v0.3.12 refuses every draft when one entry is a kind it does not know.
// Saves from this version must stay readable there after a rollback.
describe("drafts saved now and read by the released v0.3.12", () => {
  const solo = (slot: string) => JSON.stringify(["metadata", "source", "/a.flac", slot]);
  const batch = (slot: string) => JSON.stringify(["metadata", "batch", "/a.flac", "/b.flac", slot]);
  const shared = {
    [JSON.stringify(["convert", "ConvertActionBar.overrideDir"])]: { value: "/out" },
    [JSON.stringify(["metadata", "MetadataPage.files"])]: { value: ["/a.flac", "/b.flac"] },
  };
  const edits = {
    [solo("AudioTagForm.edits")]: { value: { title: { value: "New", base: "Song" } } },
    [batch("AudioBatchEditor.titleEdits")]: { value: { "/a.flac": { value: "One", base: "" } } },
    [batch("AudioBatchEditor.trackEdits")]: { value: { "/b.flac": { value: "2", base: null } } },
  };
  const emptied = { [JSON.stringify(["metadata", "source", "/b.flac", "AudioTagForm.edits"])]: { value: {} } };

  function memory() {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => { items.set(key, value); },
    };
  }

  it("reads every draft except the tag edits it has no place for", () => {
    const storage = memory();
    expect(saveDraftEntries(storage, { ...shared, ...edits, ...emptied })).toBe(true);
    expect(readAsReleased(storage)).toEqual({ kind: "v2", entries: shared });
  });

  it("still restores the tag edits in this version", () => {
    const storage = memory();
    saveDraftEntries(storage, { ...shared, ...edits, ...emptied });
    expect(readDraftEntriesOutcome(storage)).toEqual({ kind: "v2", entries: { ...shared, ...edits } });
  });
});

describe("PDF drafts kept per PDF and operation, read by v0.3.12", () => {
  it("restores the older drafts beside them", () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => { items.set(key, value); },
    };
    const entries = {
      [JSON.stringify(["compress", "CompressPage.pdfs"])]: { value: ["/a.pdf"] },
      [JSON.stringify(["compress", "pdf", "/a.pdf", "PdfFlow.quality"])]: { value: "ebook" },
      [JSON.stringify(["compress", "pdf-source", "/a.pdf", "compress", "PdfFlow.quality"])]: { value: "printer" },
      [JSON.stringify(["compress", "pdf-source", "/a.pdf", "extract_pages", "PdfExtractFlow", "/a.pdf", "PdfSplitEditor.input"])]: { value: "2-3" },
    };
    expect(saveDraftEntries(storage, entries)).toBe(true);
    expect(readAsReleased(storage)).toEqual({ kind: "v2", entries });
  });
});
