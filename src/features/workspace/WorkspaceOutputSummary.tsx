import { boundedPath, type OutputDestination } from "./batchCopy";

function FolderPath({ path }: { path: string }) {
  const short = boundedPath(path);
  if (short === path) return <>{path}</>;
  return (
    <span title={path}>
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{path}</span>
    </span>
  );
}

function MediaDestination({ destination }: { destination: OutputDestination }) {
  if (destination.kind === "folder") return <>Save to <FolderPath path={destination.path} /></>;
  return <>{destination.kind === "ask"
    ? "Choose a destination when you start."
    : "Outputs go beside each source unless you choose a folder."}</>;
}

/** The footer every tool shares: what goes in, then where it will be saved. Never predicts an output size. */
export default function WorkspaceOutputSummary({ scope, destination, hasPdfs = false }: {
  scope: readonly string[];
  destination: OutputDestination | null;
  hasPdfs?: boolean;
}) {
  return (
    <div className="text-sm text-fg-secondary">
      <p>{scope.join(" · ")}</p>
      {(destination || hasPdfs) && (
        <p>
          {destination && <MediaDestination destination={destination} />}
          {destination && hasPdfs && " · "}
          {hasPdfs && "PDF tools ask where to save when you start."}
        </p>
      )}
    </div>
  );
}
