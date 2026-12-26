import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import WorkspaceOutputSummary from "../WorkspaceOutputSummary";

afterEach(cleanup);
const text = (view: ReturnType<typeof render>) => [...view.container.querySelectorAll("p")].map((p) => p.textContent);

it("reads scope first, then destination", () => {
  const view = render(<WorkspaceOutputSummary scope={["2 media files", "2 → JPEG"]} destination={{ kind: "folder", path: "/Users/me/Out" }} />);
  expect(text(view)).toEqual(["2 media files · 2 → JPEG", "Save to /Users/me/Out"]);
});

it("says so when the location is not decided yet or stays beside the source", () => {
  const view = render(<WorkspaceOutputSummary scope={["1 media file"]} destination={{ kind: "ask" }} />);
  expect(text(view)[1]).toBe("Choose a destination when you start.");
  view.rerender(<WorkspaceOutputSummary scope={["2 media files"]} destination={{ kind: "beside" }} />);
  expect(text(view)[1]).toBe("Outputs go beside each source unless you choose a folder.");
});

it("keeps the PDF location apart from the media folder", () => {
  const view = render(<WorkspaceOutputSummary scope={["2 media files", "1 PDF"]} destination={{ kind: "folder", path: "/Users/me/Out" }} hasPdfs />);
  expect(text(view).slice(1)).toEqual(["Save to /Users/me/Out", "PDF tools ask where to save when you start."]);
  view.rerender(<WorkspaceOutputSummary scope={["1 media file", "1 PDF"]} destination={{ kind: "ask" }} hasPdfs />);
  expect(text(view).slice(1)).toEqual(["Choose a destination when you start.", "PDF tools ask where to save when you start."]);
  view.rerender(<WorkspaceOutputSummary scope={["1 PDF"]} destination={null} hasPdfs />);
  expect(text(view)[1]).toBe("PDF tools ask where to save when you start.");
});

it("adds a note about the results to the destination line", () => {
  const view = render(<WorkspaceOutputSummary scope={["1 image"]} destination={{ kind: "ask" }} note="Originals are kept." />);
  expect(text(view)).toEqual(["1 image", "Choose a destination when you start. Originals are kept."]);
});

it("claims no destination for an empty list", () => {
  expect(text(render(<WorkspaceOutputSummary scope={["No files yet"]} destination={null} />))).toEqual(["No files yet"]);
});

it("shortens a long folder on screen and keeps the full path for hover and screen readers", () => {
  const path = "/Users/me/" + "nested-folder/".repeat(10) + "Final Exports";
  render(<WorkspaceOutputSummary scope={["2 media files"]} destination={{ kind: "folder", path }} />);
  expect(screen.getByTitle(path)).toBeTruthy();
  expect(screen.getByText(path).className).toContain("sr-only");
  expect(screen.getByText(/^…\/.*\/Final Exports$/).getAttribute("aria-hidden")).toBe("true");
});
