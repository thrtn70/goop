import { useCallback, useEffect, useRef } from "react";

/**
 * Keeps the keyboard in a list of WorkspaceRows when the row that holds it is
 * removed. `rows` are the row keys in display order. Call `beforeRemove` right
 * before removing one: its neighbour's select button takes the focus, or
 * `fallback` when no row is left. A removal elsewhere moves nothing.
 */
export function useRowFocus(rows: readonly string[]) {
  const list = useRef<HTMLUListElement>(null);
  const fallback = useRef<HTMLButtonElement>(null);
  const next = useRef<{ row: string | null } | null>(null);

  useEffect(() => {
    const target = next.current;
    if (!target) return;
    next.current = null;
    if (target.row === null) fallback.current?.focus();
    else list.current?.children[rows.indexOf(target.row)]?.querySelector("button")?.focus();
  }, [rows]);

  const beforeRemove = useCallback((row: string) => {
    const index = rows.indexOf(row);
    if (!list.current?.children[index]?.contains(document.activeElement)) return;
    next.current = { row: rows[index + 1] ?? rows[index - 1] ?? null };
  }, [rows]);

  return { list, fallback, beforeRemove };
}
