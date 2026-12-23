import { useWorkspaceOutcomeState } from "@/store/workspaceOutcomes";
import { useWorkspaceOperation } from "@/store/workspaceOperations";
import { useAppStore } from "@/store/appStore";
import type { PdfOperationKind } from "./PdfOperationPicker";
import { usePdfFailure } from "./usePdfFailure";

/** `what` names the input in a failure. `submit` returns false when the user backed out or the form isn't ready. */
export function usePdfRun(op: PdfOperationKind, what: string, onDone: () => void) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  const { busy, begin } = useWorkspaceOperation();
  const [error, setError] = useWorkspaceOutcomeState<string | null>("PdfFlow." + op + ".error", null);
  const fail = usePdfFailure(what, setError);

  async function run(submit: () => Promise<boolean>) {
    const finish = begin();
    if (!finish) return;
    setError(null);
    try {
      if (!(await submit())) return;
      enqueueToast({ variant: "success", title: `PDF ${op} queued` });
      onDone();
    } catch (e) {
      fail(e);
    } finally {
      finish();
    }
  }

  return { busy, error, setError, run };
}
