export function basename(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? p;
}

export function stemOf(p: string): string {
  const name = basename(p);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** File names, or the full path where two loaded files share a name. */
export function displayNames(files: readonly string[]): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const path of files) counts.set(basename(path), (counts.get(basename(path)) ?? 0) + 1);
  return new Map(files.map(path => [path, (counts.get(basename(path)) ?? 0) > 1 ? path : basename(path)]));
}
