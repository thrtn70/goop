import { useWorkspaceOutcomeState } from "@/store/workspaceOutcomes";
import { useWorkspaceOperation } from "@/store/workspaceOperations";
import { useAppStore } from "@/store/appStore";
import { formatError } from "@/ipc/error";
import type { PdfOperationKind } from "./PdfOperationPicker";

/** `submit` returns false when the user backed out or the form isn't ready. */
export function usePdfRun(op: PdfOperationKind, onDone: () => void) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const { busy, begin } = useWorkspaceOperation();
  const [error, setError] = useWorkspaceOutcomeState<string | null>("PdfFlow." + op + ".error", null);

  async function run(submit: () => Promise<boolean>) {
    const finish = begin();
    if (!finish) return;
    setError(null);
    try {
      if (!(await submit())) return;
      enqueueToast({ variant: "success", title: `PDF ${op} queued` });
      onDone();
    } catch (e) {
      setError(formatError(e));
    } finally {
      finish();
    }
  }

  return { busy, error, setError, run };
}
