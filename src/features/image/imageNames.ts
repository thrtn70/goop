import { fileName } from "@/features/metadata/pathNames";

function splitName(path: string): { stem: string; extension: string } {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? { stem: name.slice(0, dot), extension: name.slice(dot + 1).toLowerCase() }
    : { stem: name, extension: "" };
}

const resultExtension = (path: string) => splitName(path).extension || "png";

/** Lower-case and without its dot; "" when the name has none. */
export function extensionOf(path: string): string {
  return splitName(path).extension;
}

/** The name a save dialog starts with: "a.JPG" rotated becomes "a-rotated.jpg". */
export function resultName(path: string, suffix: string): string {
  return `${splitName(path).stem}-${suffix}.${resultExtension(path)}`;
}

/** The format that name keeps, for labels: "JPG". */
export function imageFormat(path: string): string {
  return resultExtension(path).toUpperCase();
}
