import { expect, it } from "vitest";
import styles from "@/styles/index.css?raw";

const ruleOf = (selector: string) => styles.split("\n").find((line) => line.startsWith(`${selector} {`));

// Hidden labels are position:absolute. In a scroll area without a position they escape it,
// and the whole window gets a scrollbar once the list is longer than the window.
it.each([".workspace-notice", ".workspace-source-scroll", ".workspace-inspector-scroll"])(
  "keeps hidden labels inside %s",
  (area) => {
    expect(ruleOf(area)).toContain("position:relative");
  },
);

// Opened names and an open Queue together need more height than the smallest window has.
it("lets a tall notice scroll, so the list below it keeps room for a row", () => {
  expect(ruleOf(".workspace-notice")).toMatch(/flex:0 1 auto;.*min-height:0;.*overflow:auto;/);
  expect(ruleOf(".workspace-notice + .workspace-source-scroll")).toMatch(/min-height:\d+px;/);
});
