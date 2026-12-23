import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryStorage } from "@/test/memoryStorage";
import { DRAFT_STORAGE_KEY } from "../workspacePersistence";

type Store = typeof import("../workspaceDrafts");
const SLOT = "PdfSplitEditor.input";
const oldKey = JSON.stringify(["compress", "pdf", "/a.pdf", SLOT]);
const newKey = JSON.stringify(["compress", "pdf-source", "/a.pdf", "split", SLOT]);
const saved = (entries: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, { value }])) });

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function launch(): Promise<Store> {
  cleanup();
  vi.resetModules();
  return import("../workspaceDrafts");
}
function openField(store: Store, nested: readonly string[] = [], slot = SLOT) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(store.WorkspaceDraftProvider, {
      tool: "compress", scope: ["pdf-source", "/a.pdf", "split"], sourcePaths: ["/a.pdf"], legacyScope: ["pdf", "/a.pdf"],
    }, createElement(store.WorkspaceDraftProvider, { scope: nested }, children));
  return renderHook(() => store.useWorkspaceDraftState<string>(slot, ""), { wrapper });
}
const entriesOf = (store: Store) => renderHook(() => store.useWorkspaceDraftEntries()).result.current;

it("fills a new field from the matching old draft and leaves the old draft alone", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const store = await launch();
  expect(openField(store).result.current[0]).toBe("1-2");
  expect(entriesOf(store)).toEqual({ [oldKey]: { value: "1-2" }, [newKey]: { value: "1-2" } });
});

it("follows the old draft through a nested form", async () => {
  const nested = ["PdfExtractFlow", "/a.pdf"];
  const oldNested = JSON.stringify(["compress", "pdf", "/a.pdf", ...nested, SLOT]);
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1", [oldNested]: "3" }));
  const store = await launch();
  expect(openField(store, nested).result.current[0]).toBe("3");
});

it("keeps a new edit over the old draft after a restart", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const first = openField(await launch());
  act(() => first.result.current[1]("5"));
  const store = await launch();
  expect(openField(store).result.current[0]).toBe("5");
  expect(entriesOf(store)[oldKey]).toEqual({ value: "1-2" });
});

it("keeps a field the user emptied over the old draft after a restart", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const first = openField(await launch());
  act(() => first.result.current[1](""));
  expect(openField(await launch()).result.current[0]).toBe("");
});

it("clears an imported field and its old draft together when the file is removed", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const store = await launch();
  const field = openField(store);
  act(() => store.forgetWorkspaceSource("compress", "/a.pdf"));
  expect(field.result.current[0]).toBe("");
  expect(entriesOf(store)[oldKey]).toBeUndefined();
});

const unreadable = () => {
  const storage = window.localStorage;
  const get = storage.getItem.bind(storage);
  let blocked = true;
  storage.getItem = key => { if (blocked) throw new Error("blocked"); return get(key); };
  return () => { blocked = false; };
};

it("fills an untouched field when Try again brings the old draft back", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const allow = unreadable();
  const store = await launch();
  const field = openField(store);
  expect(field.result.current[0]).toBe("");
  allow();
  act(() => store.retryDraftPersistence());
  expect(field.result.current[0]).toBe("1-2");
  expect(entriesOf(store)[newKey]).toEqual({ value: "1-2" });
});

it("keeps an edit made before Try again brings the old draft back", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const allow = unreadable();
  const store = await launch();
  const field = openField(store);
  act(() => field.result.current[1]("7"));
  allow();
  act(() => store.retryDraftPersistence());
  expect(field.result.current[0]).toBe("7");
  expect(entriesOf(store)[oldKey]).toEqual({ value: "1-2" });
});

it("fills an untouched field when Recover brings the old draft back", async () => {
  const raw = JSON.parse(saved({ [oldKey]: "1-2" })) as { entries: Record<string, unknown> };
  raw.entries["not a key"] = { value: 1 };
  window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(raw));
  const store = await launch();
  const field = openField(store);
  expect(field.result.current[0]).toBe("");
  act(() => { store.recoverSavedDrafts(); });
  expect(field.result.current[0]).toBe("1-2");
  expect(entriesOf(store)[newKey]).toEqual({ value: "1-2" });
});

it("edits an untouched field from the recovered old draft, not from the default", async () => {
  window.localStorage.setItem(DRAFT_STORAGE_KEY, saved({ [oldKey]: "1-2" }));
  const store = await launch();
  const field = openField(store);
  act(() => field.result.current[1](value => value + ", 4"));
  expect(field.result.current[0]).toBe("1-2, 4");
});

it("does not save a closed field's default over the old draft when Recover runs", async () => {
  const raw = JSON.parse(saved({ [oldKey]: "1-2" })) as { entries: Record<string, unknown> };
  raw.entries["not a key"] = { value: 1 };
  window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(raw));
  const store = await launch();
  openField(store).unmount();
  act(() => { store.recoverSavedDrafts(); });
  expect(entriesOf(store)).toEqual({ [oldKey]: { value: "1-2" } });
  expect(openField(await launch()).result.current[0]).toBe("1-2");
});

it("keeps a closed field's edit when Recover brings the old draft back", async () => {
  const raw = JSON.parse(saved({ [oldKey]: "1-2" })) as { entries: Record<string, unknown> };
  raw.entries["not a key"] = { value: 1 };
  window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(raw));
  const store = await launch();
  const field = openField(store);
  act(() => field.result.current[1]("7"));
  field.unmount();
  act(() => { store.recoverSavedDrafts(); });
  expect(openField(await launch()).result.current[0]).toBe("7");
});
