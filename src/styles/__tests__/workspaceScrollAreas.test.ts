import { expect, it } from "vitest";
import styles from "@/styles/index.css?raw";

// Hidden labels are position:absolute. In a scroll area without a position they escape it,
// and the whole window gets a scrollbar once the list is longer than the window.
it.each([".workspace-source-scroll", ".workspace-inspector-scroll"])(
  "keeps hidden labels inside %s",
  (area) => {
    const rule = styles.split("\n").find((line) => line.startsWith(`${area} {`));
    expect(rule).toContain("position:relative");
  },
);
