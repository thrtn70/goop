import WorkspaceOutputSummary from "@/features/workspace/WorkspaceOutputSummary";

/** What an image operation will do. Every one asks where to save when it starts. */
export default function ImageOutputSummary({ total, all = false, settings, folder = false }: {
  total: number;
  /** Acts on every image in the list, not only the chosen one. */
  all?: boolean;
  settings: readonly string[];
  /** The results share a new folder inside the chosen one. */
  folder?: boolean;
}) {
  const count = `${total} image${total === 1 ? "" : "s"}`;
  return (
    <WorkspaceOutputSummary
      scope={[all || total === 1 ? count : `1 of ${count}`, ...settings]}
      destination={{ kind: "ask" }}
      note={folder ? "Results go in a new folder inside it. Originals are kept." : "Originals are kept."}
    />
  );
}
