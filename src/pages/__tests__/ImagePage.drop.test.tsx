import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ImagePage from "@/pages/ImagePage";
import { resetWorkspaceDrafts } from "@/store/workspaceDrafts";

type Drop = (event: { payload: { type: "drop"; paths: string[] } }) => void;
const receiver = vi.hoisted(() => ({ drop: null as Drop | null }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: async (callback: Drop) => { receiver.drop = callback; return () => {}; },
  }),
}));

afterEach(() => { cleanup(); resetWorkspaceDrafts(); receiver.drop = null; });

const drop = (...paths: string[]) => act(() => receiver.drop?.({ payload: { type: "drop", paths } }));
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

it("dropping an already-loaded image keeps the chosen image", async () => {
  render(<MemoryRouter><ImagePage /></MemoryRouter>);
  await waitFor(() => expect(receiver.drop).not.toBeNull());
  drop("/a.jpg", "/b.jpg");
  fireEvent.click(screen.getByRole("button", { name: "a.jpg" }));
  drop("/b.jpg");
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  expect(pressed("a.jpg")).toBe("true");
});

it("dropping a new image selects it", async () => {
  render(<MemoryRouter><ImagePage /></MemoryRouter>);
  await waitFor(() => expect(receiver.drop).not.toBeNull());
  drop("/a.jpg");
  drop("/b.jpg");
  fireEvent.click(screen.getByRole("button", { name: "a.jpg" }));
  drop("/c.jpg");
  expect(pressed("c.jpg")).toBe("true");
});
