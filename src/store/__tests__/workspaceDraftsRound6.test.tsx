import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAFT_STORAGE_KEY as V2, TAG_EDIT_STORAGE_KEY as SIDE } from "../draftStorageKeys";

// Round 6: older tag values a launch takes in are saved by that launch, even
// when no form opens, so a later Goop 0.3.12 session cannot replace the only
// copy. A refused save leaves them in memory as an unsaved change.

const legacyTitle = JSON.stringify(["metadata", "source", "/a.flac", "AudioTagForm.title"]);
const soloEdits = JSON.stringify(["metadata", "source", "/a.flac", "AudioTagForm.edits"]);
const shared = (values: Record<string, unknown>) =>
  JSON.stringify({ version: 2, entries: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }])) });
const OLDER = shared({ [legacyTitle]: "Old title" });
const TAKEN = { [soloEdits]: { value: { title: { value: "Old title", base: null } } } };

type Control = { refuseWrite: string | null; failReadKey: string | null };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetModules(); });

async function boot(saved: Record<string, string>, control: Control) {
  vi.resetModules();
  const values = new Map(Object.entries(saved));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (key === control.failReadKey) throw new Error("storage unavailable");
      return values.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (key === control.refuseWrite) throw new Error("quota");
      values.set(key, value);
    },
    removeItem: (key: string) => { values.delete(key); },
  });
  const drafts = await import("../workspaceDrafts");
  const status = renderHook(() => ({ persistence: drafts.useDraftPersistence(), entries: drafts.useWorkspaceDraftEntries() }));
  return { values, drafts, status };
}

describe("older values a launch takes in", () => {
  it("stay unsaved in memory when the launch's save is refused, and Try again saves them", async () => {
    const control: Control = { refuseWrite: SIDE, failReadKey: null };
    const env = await boot({ [V2]: OLDER }, control);
    expect(env.status.result.current.persistence).toEqual({ kind: "write_failed" });
    expect(env.status.result.current.entries).toEqual(TAKEN);
    expect(env.values.get(V2)).toBe(OLDER);

    control.refuseWrite = null;
    act(() => env.drafts.retryDraftPersistence());
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(JSON.parse(env.values.get(SIDE) ?? "null")).toMatchObject({ entries: TAKEN });
    expect(env.values.get(V2)).not.toContain("AudioTagForm.title");
  });

  it("are saved when Try again first reads them after a launch read error", async () => {
    const control: Control = { refuseWrite: null, failReadKey: V2 };
    const env = await boot({ [V2]: OLDER }, control);
    expect(env.status.result.current.persistence).toEqual({ kind: "write_failed" });

    control.failReadKey = null;
    act(() => env.drafts.retryDraftPersistence());
    expect(env.status.result.current.persistence).toEqual({ kind: "ok" });
    expect(env.status.result.current.entries).toEqual(TAKEN);
    expect(JSON.parse(env.values.get(SIDE) ?? "null")).toMatchObject({ entries: TAKEN });
    expect(env.values.get(V2)).not.toContain("AudioTagForm.title");
  });
});
