import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import WorkspaceRow from "../WorkspaceRow";
import { useRowFocus } from "../useRowFocus";

afterEach(cleanup);

function List({ initial }: { initial: string[] }) {
  const [rows, setRows] = useState(initial);
  const { list, fallback, beforeRemove } = useRowFocus(rows);
  return (
    <>
      <button type="button" ref={fallback}>Add</button>
      <ul ref={list}>
        {rows.map((row) => (
          <WorkspaceRow
            key={row}
            name={row}
            path={row}
            selected={false}
            facts=""
            onSelect={() => {}}
            onRemove={() => {
              beforeRemove(row);
              setRows((prev) => prev.filter((other) => other !== row));
            }}
          />
        ))}
      </ul>
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const removeByKeyboard = (name: string) => {
  button(`Remove ${name}`).focus();
  fireEvent.click(button(`Remove ${name}`));
};

it("moves the focus to the next row, or to the previous one at the end", () => {
  render(<List initial={["a", "b", "c"]} />);
  removeByKeyboard("b");
  expect(document.activeElement).toBe(button("Select c"));
  removeByKeyboard("c");
  expect(document.activeElement).toBe(button("Select a"));
});

it("moves the focus to the fallback when no row is left", () => {
  render(<List initial={["a"]} />);
  removeByKeyboard("a");
  expect(document.activeElement).toBe(button("Add"));
});

it("leaves the focus alone when the removed row did not have it", () => {
  render(<List initial={["a", "b"]} />);
  button("Add").focus();
  fireEvent.click(button("Remove a"));
  expect(document.activeElement).toBe(button("Add"));
  fireEvent.click(button("Remove b"));
  expect(document.activeElement).toBe(button("Add"));
});
