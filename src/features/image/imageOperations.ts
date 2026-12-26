import * as app_icon from "./ImageAppIconFlow";
import * as crop from "./ImageCropFlow";
import type { ImageOperationKind } from "./ImageOperationPicker";
import * as recompress from "./ImageRecompressFlow";
import * as resize from "./ImageResizeFlow";
import * as rotate from "./ImageRotateFlow";
import * as watermark from "./ImageWatermarkFlow";
import type { ImageOperationParts } from "./imageParts";

export const IMAGE_OPERATIONS: Record<ImageOperationKind, ImageOperationParts> = {
  rotate,
  resize,
  crop,
  watermark,
  recompress,
  app_icon,
};
