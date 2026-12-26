import { describe, expect, it } from "vitest";
import { canRecompress, displayNames, extensionOf, resultFormat, resultName } from "../imageNames";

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
    ["/photos/phone.HEIC", "phone-rotated.png"],
    ["/photos/phone.heif", "phone-rotated.png"],
    ["/photos/art.jxl", "art-rotated.jxl"],
  ])("names the result of %s %j", (path, expected) => {
    expect(resultName(path, "rotated")).toBe(expected);
  });
});

it("labels the format of a result like its default name", () => {
  expect(resultFormat("/photos/Holiday.jpg")).toBe("JPG");
  expect(resultFormat("/photos/scan")).toBe("PNG");
  expect(resultFormat("/photos/phone.HEIC")).toBe("PNG");
  expect(resultFormat("/photos/art.jxl")).toBe("JXL");
});

it.each(["png", "jpg", "JPEG", "webp", "bmp", "gif", "tiff", "tif"])("can recompress a .%s", (extension) => {
  expect(canRecompress(`/photos/a.${extension}`)).toBe(true);
});

it.each(["heic", "HEIC", "heif", "jxl", "avif"])("can't recompress a .%s", (extension) => {
  expect(canRecompress(`/photos/a.${extension}`)).toBe(false);
});

it("shows full paths only for images that share a name", () => {
  expect([...displayNames(["/one/a.jpg", "/two/a.jpg", "/b.jpg"]).values()]).toEqual(["/one/a.jpg", "/two/a.jpg", "b.jpg"]);
});
