import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";
import { useWorkspaceOperation } from "@/store/workspaceOperations";
import { useWorkspaceOutcomeState } from "@/store/workspaceOutcomes";

interface ImageActionButtonProps {
  errorSlot: string;
  label: string;
  /** False while the settings are not complete enough to start. */
  ready?: boolean;
  queuedMessage: string;
  /** Asks where to save and queues the work. False when the picker was cancelled. */
  run: () => Promise<boolean>;
  onDone: () => void;
}

/** The one submit path every image operation shares, with its failure beside the button. */
export default function ImageAction({ errorSlot, label, ready = true, queuedMessage, run, onDone }: ImageActionButtonProps) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const { busy, begin } = useWorkspaceOperation();
  const [error, setError] = useWorkspaceOutcomeState<string | null>(errorSlot, null);

  async function submit() {
    if (busy || !ready) return;
    const finish = begin();
    if (!finish) return;
    setError(null);
    try {
      if (!(await run())) return;
      enqueueToast({ variant: "success", title: queuedMessage });
      onDone();
    } catch (e) {
      setError(formatError(e));
    } finally {
      finish();
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        disabled={busy || !ready}
        onClick={() => void submit()}
        className="btn-press rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition duration-fast ease-out enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? "Saving…" : label}
      </button>
      {error && <p role="alert" className="max-w-full break-words text-xs text-error">{error}</p>}
    </div>
  );
}
