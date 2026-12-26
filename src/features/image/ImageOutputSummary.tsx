import WorkspaceOutputSummary from "@/features/workspace/WorkspaceOutputSummary";
import { imageCount } from "./imageNames";

/** What an image operation will do. Every one asks where to save when it starts. */
export default function ImageOutputSummary({ total, included = 1, settings, folder = false }: {
  total: number;
  /** How many images in the list it acts on; just the chosen one by default. */
  included?: number;
  settings: readonly string[];
  /** The results share a new folder inside the chosen one. */
  folder?: boolean;
}) {
  const count = imageCount(total);
  return (
    <WorkspaceOutputSummary
      scope={[included === total ? count : `${included} of ${count}`, ...settings]}
      destination={{ kind: "ask" }}
      note={folder ? "Results go in a new folder inside it. Originals are kept." : "Originals are kept."}
    />
  );
}
