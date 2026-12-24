import { formatError } from "@/ipc/error";
import { useAppStore } from "@/store/appStore";

/** Shows a failed run in its form, and as a toast because that form may no longer be on screen. */
export function usePdfFailure(what: string, setError: (message: string) => void) {
  const enqueueToast = useAppStore((s) => s.enqueueToast);
  return (error: unknown) => {
    const detail = formatError(error);
    setError(detail);
    enqueueToast({ variant: "error", title: `Couldn't queue ${what}`, detail });
  };
}
