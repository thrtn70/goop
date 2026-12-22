/**
 * Windows paths start with a drive letter or "\\"; macOS paths start with "/".
 * Only Windows splits folders on a backslash, so on macOS it belongs to the name.
 */
export const WINDOWS_PATH = /^[A-Za-z]:[\\/]|^\\\\/;

/**
 * Where the file name starts in `path`: after its last "/", or in a Windows
 * path after its last "/" or "\". The text before it is the folder.
 */
export function nameStart(path: string): number {
  const last = WINDOWS_PATH.test(path) ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) : path.lastIndexOf("/");
  return last + 1;
}

export function fileName(path: string): string {
  return path.slice(nameStart(path)) || path;
}
