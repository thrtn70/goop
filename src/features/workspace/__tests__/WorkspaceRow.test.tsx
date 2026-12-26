import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceRow from "../WorkspaceRow";

afterEach(cleanup);
const renderRow = (props: Partial<ComponentProps<typeof WorkspaceRow>> = {}) => render(
  <ul><WorkspaceRow name="a.jpg" path="/p/a.jpg" selected={false} facts="JPG image" onSelect={() => {}} onRemove={() => {}} {...props} /></ul>,
);
const description = (button: HTMLElement) =>
  (button.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);

it("names both buttons, marks the selected row and describes it with its facts", () => {
  renderRow({ selected: true });
  const select = screen.getByRole("button", { name: "Select a.jpg" });
  expect(select.getAttribute("aria-pressed")).toBe("true");
  expect(description(select)).toEqual(["JPG image"]);
  expect(screen.getByRole("button", { name: "Remove a.jpg" })).toBeTruthy();
});

it("adds the summary to the description only when there is one", () => {
  renderRow({ summary: "→ JPEG" });
  expect(description(screen.getByRole("button", { name: "Select a.jpg" }))).toEqual(["JPG image", "→ JPEG"]);
});

it("truncates a long name and keeps the full path in its title", () => {
  const name = `${"n".repeat(246)}.jpg`;
  renderRow({ name, path: `/p/${name}` });
  const shown = screen.getByText(name);
  expect(shown.className).toContain("truncate");
  expect(shown.getAttribute("title")).toBe(`/p/${name}`);
});

it("reports select and remove separately", () => {
  const onSelect = vi.fn();
  const onRemove = vi.fn();
  renderRow({ onSelect, onRemove });
  fireEvent.click(screen.getByRole("button", { name: "Select a.jpg" }));
  expect([onSelect.mock.calls.length, onRemove.mock.calls.length]).toEqual([1, 0]);
  fireEvent.click(screen.getByRole("button", { name: "Remove a.jpg" }));
  expect([onSelect.mock.calls.length, onRemove.mock.calls.length]).toEqual([1, 1]);
});

it("shows notices under the row", () => {
  renderRow({ children: <p>Could not read it</p> });
  expect(screen.getByText("Could not read it").closest("li")).toBeTruthy();
});
