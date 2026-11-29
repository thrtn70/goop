import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import SettingsPage from "@/pages/SettingsPage";
import { useAppStore } from "@/store/appStore";
import { restoreStoreActions } from "@/test/storeActions";
import type { Settings } from "@/types";

function renderPage(initialEntries: string[] = ["/settings"]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <SettingsPage />
    </MemoryRouter>,
  );
}

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
}));

// SettingsPage touches several IPC surfaces — mock them broadly so the
// component renders without exploding. Only the `settings.set` mock
// matters for the Browse-picker interaction.
const apiMocks = vi.hoisted(() => ({
  settings: {
    set: vi.fn(),
    get: vi.fn(),
    openLogsFolder: vi.fn(),
  },
  update: {
    openReleasesPage: vi.fn(),
    openAboutLink: vi.fn(),
  },
  // Mirror the real sidecar IPC surface: loadVersions fans out over all of
  // these, so a missing stub surfaces as "not a function" rather than a
  // meaningful assertion failure if a test ever exercises it for real.
  sidecar: {
    updateYtDlp: vi.fn(),
    updateGalleryDl: vi.fn(),
    ytDlpVersion: vi.fn(),
    ffmpegVersion: vi.fn(),
    galleryDlVersion: vi.fn(),
    ghostscriptVersion: vi.fn(),
    mutoolVersion: vi.fn(),
    tesseractVersion: vi.fn(),
    tessdataInstalled: vi.fn(),
    tessdataAvailable: vi.fn(),
    tessdataRemove: vi.fn(),
  },
  preset: { list: vi.fn(), save: vi.fn(), delete: vi.fn() },
  thumbnail: { get: vi.fn() },
}));

vi.mock("@/ipc/commands", () => ({
  api: apiMocks,
}));

vi.mock("@/hooks/useAppVersion", () => ({
  useAppVersion: () => ({
    goop: "0.2.1",
    ytDlp: "2024.11.18",
    galleryDl: "1.32.0",
    ffmpeg: "n7.1",
    ghostscript: "10.04.0",
    mutool: "1.27.0",
    os: "darwin",
  }),
}));

// Captured before any test swaps it out, so `beforeEach` can put it back.
const realPatchSettings = useAppStore.getState().patchSettings;

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    output_dir: "/Users/example/Downloads",
    theme: "system",
    yt_dlp_last_update_ms: null,
    extract_concurrency: 2,
    convert_concurrency: 1,
    auto_check_updates: true,
    yt_dlp_auto_update: true,
    dismissed_update_version: null,
    history_view_mode: "list",
    queue_sidebar_width: 288,
    hw_acceleration_enabled: true,
    cookies_from_browser: null,
    has_seen_onboarding: true,
    notifications_enabled: false,
    media_player_enabled: true,
    output_dir_extract: null,
    extract_naming_scheme: "title",
    default_metadata_policy: "preserve",
    torbox_api_key: null,
    ...overrides,
  };
}

beforeEach(() => {
  apiMocks.settings.set.mockReset();
  apiMocks.settings.openLogsFolder.mockReset();
  apiMocks.sidecar.updateYtDlp.mockReset();
  apiMocks.sidecar.updateGalleryDl.mockReset();
  // Settings loads the OCR details for Copy diagnostics when it opens.
  apiMocks.sidecar.tesseractVersion.mockReset().mockResolvedValue("5.5.4");
  apiMocks.sidecar.tessdataInstalled.mockReset().mockResolvedValue([]);
  apiMocks.sidecar.tessdataAvailable.mockReset().mockResolvedValue([]);
  apiMocks.sidecar.tessdataRemove.mockReset().mockResolvedValue(undefined);
  // The sidecar-update tests swap in a stubbed loadVersions; put every action
  // back so each test starts from the store's actual implementations.
  restoreStoreActions();
  // Mirror the Rust backend's apply_patch: regular Option<T> fields use
  // `if let Some(v)` and so a `null` on the wire means "no change", not
  // "set to null". Spreading the patch verbatim would overwrite theme,
  // cookies, etc. to null on every save and trigger React controlled-input
  // warnings on re-render.
  //
  // Caveat for future tests: the tri-state fields (cookies_from_browser,
  // output_dir_extract, torbox_api_key) deliberately use `null` to mean
  // "clear" on the wire. Tests that exercise the clear flow on those
  // fields will need a different mock that preserves explicit-null for
  // those keys. Today's tests only patch regular Option<T> fields.
  apiMocks.settings.set.mockImplementation(async (patch: Partial<Settings>) => {
    const current = useAppStore.getState().settings ?? makeSettings();
    const applied = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== null),
    );
    return { ...current, ...applied } as Settings;
  });
  apiMocks.preset.list.mockResolvedValue([]);
  dialogMocks.open.mockReset();
  useAppStore.setState({
    settings: makeSettings(),
    presets: [],
    updateInfo: null,
    // Restored every test: several cases below swap this for a spy, and
    // without putting the real one back the next test that relies on it
    // patching through to `api.settings.set` silently does nothing.
    patchSettings: realPatchSettings,
  });
});

afterEach(() => {
  cleanup();
});

describe("SettingsPage sidecar updates refresh the version cache", () => {
  it("force-refreshes cached versions after yt-dlp actually updates", async () => {
    const loadVersions = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ loadVersions });
    apiMocks.sidecar.updateYtDlp.mockResolvedValue({
      attempted: true,
      previous_version: "2024.10.07",
      new_version: "2024.11.18",
      message: "Updated yt-dlp to 2024.11.18",
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Update yt-dlp" }));

    // `true` matters: the cache is warmed at boot, so an unforced call would
    // hand back the pre-update version and leave About stale.
    await waitFor(() => expect(loadVersions).toHaveBeenCalledWith(true));
  });

  it("force-refreshes cached versions after gallery-dl actually updates", async () => {
    const loadVersions = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ loadVersions });
    apiMocks.sidecar.updateGalleryDl.mockResolvedValue({
      attempted: true,
      previous_version: "1.32.0",
      new_version: "1.32.4",
      message: "Updated gallery-dl to 1.32.4",
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Update gallery-dl" }));

    await waitFor(() => expect(loadVersions).toHaveBeenCalledWith(true));
  });

  it("keeps the success message when the version refresh fails", async () => {
    const loadVersions = vi.fn().mockRejectedValue(new Error("spawn failed"));
    useAppStore.setState({ loadVersions });
    apiMocks.sidecar.updateYtDlp.mockResolvedValue({
      attempted: true,
      previous_version: "2024.10.07",
      new_version: "2024.11.18",
      message: "Updated yt-dlp to 2024.11.18",
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Update yt-dlp" }));

    // The update itself succeeded; a failed re-read must not overwrite that
    // with an error, and must not surface as an unhandled rejection.
    await waitFor(() => expect(loadVersions).toHaveBeenCalledWith(true));
    expect(screen.getByText("Updated yt-dlp to 2024.11.18")).toBeTruthy();
  });

  it("skips the refresh when the update was a no-op", async () => {
    const loadVersions = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ loadVersions });
    apiMocks.sidecar.updateYtDlp.mockResolvedValue({
      attempted: true,
      previous_version: "2024.11.18",
      new_version: "2024.11.18",
      message: "yt-dlp is up to date.",
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Update yt-dlp" }));

    await screen.findByText("yt-dlp is up to date.");
    expect(loadVersions).not.toHaveBeenCalled();
  });

  it("switching off the automatic yt-dlp check patches the setting", async () => {
    const patchSettings = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ patchSettings });
    renderPage();

    await userEvent.click(
      screen.getByRole("checkbox", { name: /Keep yt-dlp up to date automatically/i }),
    );
    expect(patchSettings).toHaveBeenCalledWith(
      expect.objectContaining({ yt_dlp_auto_update: false }),
    );
  });

  it("reflects the stored value rather than defaulting the checkbox on", () => {
    useAppStore.setState({ settings: makeSettings({ yt_dlp_auto_update: false }) });
    renderPage();
    // The DOM property, not the `checked` attribute: React only syncs that
    // attribute on the initial mount, so asserting on it would quietly stop
    // discriminating the moment this became a re-render rather than a mount.
    const box = screen.getByRole("checkbox", {
      name: /Keep yt-dlp up to date automatically/i,
    }) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });

  it("shows the deferral and skips the refresh when the binary was in use", async () => {
    const loadVersions = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ loadVersions });
    // Windows refuses to rename over a running executable, so the download
    // succeeds but the swap doesn't: `attempted` is true while `new_version`
    // stays null. Nothing changed on disk, so re-reading the version would
    // only confirm the old one — and the message must reach the user rather
    // than being rendered as a completed update.
    apiMocks.sidecar.updateYtDlp.mockResolvedValue({
      attempted: true,
      previous_version: "2026.06.09",
      new_version: null,
      message:
        "yt-dlp is in use right now, so the update was deferred. It will be applied the next time you check.",
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Update yt-dlp" }));

    await screen.findByText(/the update was deferred/);
    expect(loadVersions).not.toHaveBeenCalled();
  });

  it("skips the refresh when the update failed", async () => {
    const loadVersions = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ loadVersions });
    apiMocks.sidecar.updateYtDlp.mockRejectedValue(new Error("network down"));
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Update yt-dlp" }));

    await waitFor(() =>
      expect(screen.getByText(/network down/)).toBeTruthy(),
    );
    expect(loadVersions).not.toHaveBeenCalled();
  });
});

describe("SettingsPage Output folder Browse picker", () => {
  it("renders the current path and a Browse button (no typed input)", () => {
    renderPage();
    expect(screen.getByText("/Users/example/Downloads")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Browse for output folder" })).toBeTruthy();
    // No typed-input affordance for output_dir.
    expect(screen.queryByDisplayValue("/Users/example/Downloads")).toBeNull();
  });

  it("opens directory picker and patches output_dir on success", async () => {
    dialogMocks.open.mockResolvedValue("/picked/folder");
    const user = userEvent.setup();

    renderPage();
    await user.click(screen.getByRole("button", { name: "Browse for output folder" }));

    await waitFor(() => {
      expect(dialogMocks.open).toHaveBeenCalledWith(
        expect.objectContaining({ directory: true }),
      );
      expect(apiMocks.settings.set).toHaveBeenCalledWith(
        expect.objectContaining({ output_dir: "/picked/folder" }),
      );
    });
  });

  it("does not patch when the user cancels the picker", async () => {
    dialogMocks.open.mockResolvedValue(null);
    const user = userEvent.setup();

    renderPage();
    await user.click(screen.getByRole("button", { name: "Browse for output folder" }));

    await waitFor(() => expect(dialogMocks.open).toHaveBeenCalled());
    expect(apiMocks.settings.set).not.toHaveBeenCalled();
  });
});

describe("SettingsPage log folder", () => {
  it("opens the log folder", async () => {
    // The logs only pay for themselves if a user can hand them over, and
    // "go to your application support directory" is not an instruction most
    // people should have to follow.
    apiMocks.settings.openLogsFolder.mockResolvedValue(undefined);
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Open log folder" }));

    await waitFor(() => expect(apiMocks.settings.openLogsFolder).toHaveBeenCalled());
  });

  it("says so when the folder cannot be opened", async () => {
    // A button that silently does nothing reads as a broken app, and this
    // one fails for real reasons — an unwritable data dir, no file manager.
    // Reported the way the rest of this page reports failures.
    //
    // Rejected with the shape Tauri actually delivers: the command returns
    // `IpcError::Config`, which `formatError` maps to friendly prose rather
    // than echoing the raw message. Rejecting with a bare `Error` here would
    // take the raw-text fallback instead and prove the wrong path.
    apiMocks.settings.openLogsFolder.mockRejectedValue({
      code: "config",
      message: "log folder unavailable: /data/goop/logs (permission denied)",
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Open log folder" }));

    expect(
      await screen.findByText(/Check that the selected folder exists/),
    ).toBeTruthy();
  });
});

describe("SettingsPage Copy diagnostics", () => {
  it("writes to the clipboard within the click, even while OCR details are still loading", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    apiMocks.sidecar.tesseractVersion.mockReturnValue(new Promise(() => {}));
    apiMocks.sidecar.tessdataInstalled.mockReturnValue(new Promise(() => {}));
    renderPage();

    screen.getByRole("button", { name: "Copy diagnostics" }).click();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain("Tesseract unavailable");
  });

  it("copies a report with no personal values and confirms it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    apiMocks.sidecar.tesseractVersion.mockResolvedValue("5.5.4");
    apiMocks.sidecar.tessdataInstalled.mockResolvedValue([
      { code: "eng", display_name: "English", size_bytes: 1, bundled: true },
      { code: "deu", display_name: "German", size_bytes: 1, bundled: false },
    ]);
    useAppStore.setState({
      settings: { ...makeSettings(), output_dir: "/Users/someone/Goop", torbox_api_key: "tb_SECRET" },
      toasts: [],
    });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = writeText.mock.calls[0][0] as string;
    expect(text).toMatch(/^Goop diagnostics\nGoop 0\.2\.1\n/);
    expect(text).toContain("Tesseract 5.5.4");
    expect(text).toContain("OCR languages installed: 2");
    expect(text).not.toContain("someone");
    expect(text).not.toContain("tb_SECRET");
    expect(useAppStore.getState().toasts.at(-1)?.title).toBe("Diagnostics copied");
  });

  it("says so when there is no clipboard at all", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    useAppStore.setState({ toasts: [] });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() =>
      expect(useAppStore.getState().toasts.at(-1)).toMatchObject({ variant: "error", title: "Couldn't copy diagnostics" }),
    );
  });

  it("keeps the newest OCR language count when two reloads finish out of order", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const pack = (code: string, display_name: string) => ({ code, display_name, size_bytes: 1, bundled: false });
    type Packs = ReturnType<typeof pack>[];
    const reloads: Array<(packs: Packs) => void> = [];
    apiMocks.sidecar.tessdataInstalled
      .mockResolvedValueOnce([pack("eng", "English"), pack("deu", "German"), pack("fra", "French")])
      .mockImplementation(() => new Promise<Packs>(done => { reloads.push(done); }));
    const removals: Array<() => void> = [];
    apiMocks.sidecar.tessdataRemove.mockImplementation(() => new Promise<void>(done => { removals.push(done); }));
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Remove German language pack" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove French language pack" }));
    expect(removals).toHaveLength(2);
    await act(async () => removals[0]());
    await waitFor(() => expect(reloads).toHaveLength(1));
    await act(async () => removals[1]());
    await waitFor(() => expect(reloads).toHaveLength(2));
    await act(async () => {
      reloads[1]([pack("eng", "English")]);
      reloads[0]([pack("eng", "English"), pack("fra", "French")]);
    });
    await userEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("OCR languages installed: 1");
    expect(screen.queryByRole("button", { name: "Remove French language pack" })).toBeNull();
  });

  it("reports the OCR language count the section shows after a removal", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const pack = (code: string, display_name: string) => ({ code, display_name, size_bytes: 1, bundled: false });
    let removed = false;
    apiMocks.sidecar.tessdataInstalled.mockImplementation(async () =>
      removed ? [pack("eng", "English")] : [pack("eng", "English"), pack("deu", "German")],
    );
    apiMocks.sidecar.tessdataRemove.mockImplementation(async () => {
      removed = true;
    });
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Remove German language pack" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove German language pack" })).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("OCR languages installed: 1");
  });

  it("says so when the clipboard refuses", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    apiMocks.sidecar.tesseractVersion.mockRejectedValue(new Error("missing"));
    apiMocks.sidecar.tessdataInstalled.mockRejectedValue(new Error("missing"));
    useAppStore.setState({ toasts: [] });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));

    await waitFor(() =>
      expect(useAppStore.getState().toasts.at(-1)).toMatchObject({ variant: "error", title: "Couldn't copy diagnostics" }),
    );
  });
});

describe("SettingsPage media player switch", () => {
  it("is on by default and turning it off patches the setting", async () => {
    // The kill switch for the panel player: if the player ever misbehaves on
    // someone's files, this is how they get today's inspector back.
    const patchSettings = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ patchSettings });
    renderPage();

    // The DOM property, not the `checked` attribute (see the yt-dlp case above).
    const box = screen.getByRole("checkbox", { name: "Media player" }) as HTMLInputElement;
    expect(box.checked).toBe(true);

    await userEvent.click(box);

    expect(patchSettings).toHaveBeenCalledWith({ media_player_enabled: false });
  });

  it("reflects the stored value rather than defaulting the checkbox on", () => {
    useAppStore.setState({ settings: makeSettings({ media_player_enabled: false }) });
    renderPage();
    const box = screen.getByRole("checkbox", { name: "Media player" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });
});
