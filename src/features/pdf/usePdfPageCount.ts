import { useEffect, useState } from "react";
import { api } from "@/ipc/commands";
import { formatError } from "@/ipc/error";

export function usePdfPageCount(files: string[], setError: (message: string) => void): number {
  // A page count belongs to the PDF it was read from; a newer source has none
  // until its own probe returns.
  const [pageCount, setPageCount] = useState<{ path: string; pages: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Each selection reads its own count, even when it returns to a PDF that
    // was probed before: the file may have changed in between.
    setPageCount(null);
    if (files.length !== 1) return;
    const path = files[0];
    void api.pdf
      .probe(path)
      .then((res) => {
        if (!cancelled) setPageCount({ path, pages: Number(res.pages) });
      })
      .catch((e) => {
        if (!cancelled) setError(formatError(e));
      });
    return () => {
      cancelled = true;
    };
  }, [files, setError]);

  return files.length === 1 && pageCount?.path === files[0] ? pageCount.pages : 0;
}
