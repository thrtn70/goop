import { describe, expect, it } from "vitest";
import { extensionOf, imageFormat, resultName } from "../imageNames";

describe("extensionOf", () => {
  it.each([
    ["/photos/Holiday.JPG", "jpg"],
    ["C:\\Photos\\scan.v2.tiff", "tiff"],
    ["/photos/archive.old/scan", ""],
    ["/photos/.hidden", ""],
  ])("reads %s as %j", (path, expected) => {
    expect(extensionOf(path)).toBe(expected);
  });
});

describe("resultName", () => {
  it.each([
    ["/photos/Holiday.JPG", "Holiday-rotated.jpg"],
    ["C:\\Photos\\scan.v2.tiff", "scan.v2-rotated.tiff"],
    ["/photos/a\\b.png", "a\\b-rotated.png"],
    ["/photos/scan", "scan-rotated.png"],
    ["/photos/.hidden", ".hidden-rotated.png"],
  ])("names the result of %s %j", (path, expected) => {
    expect(resultName(path, "rotated")).toBe(expected);
  });
});

it("labels the format a result keeps, falling back like its default name", () => {
  expect(imageFormat("/photos/Holiday.jpg")).toBe("JPG");
  expect(imageFormat("/photos/scan")).toBe("PNG");
});
